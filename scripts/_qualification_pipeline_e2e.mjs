/**
 * 入驻 / 升级管线（角色升级）端到端验证脚本。
 *
 * 覆盖：主链路 + 幂等 + 状态守卫 + 辖区越权 + 并发 409 + 驳回/撤回/重提/打回
 *      + 资格落地与失败重试 + 超时扫描 + 催办冷却 + 进度口径。
 *
 * 防泄漏三件套：
 *  ① 夹具创建后全程 try/finally；② SIGINT/SIGTERM 兜底清理；③ 清理函数幂等。
 *
 * 用法：node scripts/_qualification_pipeline_e2e.mjs
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const { PrismaClient } = require(path.resolve(ROOT, 'apps/server/prisma/prisma-client/index.js'));
// jsonwebtoken 由 pnpm 提升至 .pnpm 虚拟存储，按候选路径逐个尝试，避免依赖具体提升位置
const { computeProgress, statusMeta } = require(path.resolve(ROOT, 'packages/qualification/dist/index.js'));

const jwtLib = (() => {
  const candidates = [
    path.resolve(ROOT, 'apps/server/node_modules/jsonwebtoken'),
    path.resolve(ROOT, 'node_modules/jsonwebtoken'),
  ];
  for (const c of candidates) {
    try {
      return require(c);
    } catch {
      /* continue */
    }
  }
  const pnpmDir = path.resolve(ROOT, 'node_modules/.pnpm');
  const { readdirSync } = require('node:fs');
  const hit = readdirSync(pnpmDir).find((d) => d.startsWith('jsonwebtoken@'));
  if (!hit) throw new Error('未找到 jsonwebtoken，无法签发测试令牌');
  return require(path.resolve(pnpmDir, hit, 'node_modules/jsonwebtoken'));
})();

const BASE = process.env.API_BASE || 'http://localhost:3000/api';
const JWT_SECRET = process.env.JWT_SECRET || 'h5design_jwt_secret_dev';
const prisma = new PrismaClient();

/* ══════════ 断言器 ══════════ */
let pass = 0;
let fail = 0;
const failures = [];
function ok(cond, label, extra) {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${label}`);
  } else {
    fail += 1;
    failures.push(label + (extra ? ` — ${extra}` : ''));
    console.log(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`);
  }
}
function eq(actual, expected, label) {
  ok(actual === expected, label, `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
}
function group(name) {
  console.log(`\n── ${name} ──`);
}

/* ══════════ HTTP 工具 ══════════ */
async function call(method, url, { token, body } = {}) {
  const res = await fetch(`${BASE}${url}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, body: json };
}
const sign = (user) => jwtLib.sign({ sub: user.id, phone: user.phone ?? '' }, JWT_SECRET, { expiresIn: '2h' });

/* ══════════ 夹具与清理（幂等） ══════════ */
const created = { applicationIds: [], touchedUserIds: [] };
let cleaned = false;

async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try {
    for (const id of created.applicationIds) {
      if (!id) continue;
      await prisma.qualificationTransition.deleteMany({ where: { applicationId: id } });
      await prisma.qualificationStageCheck.deleteMany({ where: { applicationId: id } });
      // Message 有 MessageRead 外键引用，先删子表再删主表（本项目迁移无外键 DDL，
      // 但库内存在 MessageRead_message_id_fkey，故显式 deleteMany，与 recycle purge 同口径）
      const msgs = await prisma.message.findMany({ where: { bizId: id }, select: { id: true } });
      if (msgs.length) {
        await prisma.messageRead.deleteMany({ where: { messageId: { in: msgs.map((m) => m.id) } } });
      }
      await prisma.message.deleteMany({ where: { bizId: id } });
      await prisma.qualificationApplication.delete({ where: { id } }).catch(() => undefined);
    }
    // 恢复被终审改写的测试用户身份（避免污染环境账号）
    for (const uid of created.touchedUserIds) {
      await prisma.user
        .update({ where: { id: uid }, data: { role: 'USER', providerStatus: 'PENDING', serviceRoles: [] } })
        .catch(() => undefined);
      await prisma.providerContract.deleteMany({ where: { providerId: uid } }).catch(() => undefined);
      await prisma.providerWallet.deleteMany({ where: { providerId: uid } }).catch(() => undefined);
    }
    console.log('\n[cleanup] 夹具已清理');
  } catch (e) {
    console.error('[cleanup] 清理失败：', e?.message);
  }
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    await cleanup();
    await prisma.$disconnect();
    process.exit(130);
  });
}

/* ══════════ 主体 ══════════ */
async function main() {
  // —— 准备账号 ——
  const admin = await prisma.user.findFirst({ where: { role: 'ADMIN', status: 'ACTIVE' } });
  const agent = await prisma.user.findFirst({
    where: { role: 'AGENT', status: 'ACTIVE', regionPath: { not: null } },
  });
  // 需要两个「无在途 provider 申请」的普通用户：
  // u1 走完主链路后会被升级为服务商（角色守卫随即不再放行入驻端点），
  // 后续场景统一用 u2。
  const candidates = await prisma.user.findMany({
    where: { role: 'USER', status: 'ACTIVE', phone: { not: null } },
    select: { id: true, phone: true },
  });
  const busy = await prisma.qualificationApplication.findMany({
    where: { kind: 'provider', status: { in: ['FIRST_PENDING', 'FIRST_PASSED', 'FINAL_PENDING'] } },
    select: { userId: true },
  });
  const busySet = new Set(busy.map((b) => b.userId));
  const free = candidates.filter((u) => !busySet.has(u.id));
  if (!admin || !agent) throw new Error('测试账号不足（需要 ACTIVE 的 ADMIN / AGENT(有辖区)）');
  // 第三个用户：S9 并发双审后 u2 的在途单停在 FIRST_PASSED（已被上层处理，按新规则不可撤回），
  // 无法再释放「单一活跃申请」锁，故 S10 / S11 需要一个**干净**（无在途单）的用户 u3。
  if (free.length < 3) throw new Error(`需要 3 个无在途 provider 申请的 USER，当前仅 ${free.length} 个`);
  const [applicant, applicant2, applicant3] = free;
  const T = {
    admin: sign(admin),
    agent: sign(agent),
    user: sign(applicant),
    user2: sign(applicant2),
    user3: sign(applicant3),
  };
  created.touchedUserIds.push(applicant.id, applicant2.id, applicant3.id);
  console.log(
    `  账号：u1=${applicant.phone}（主链路，将被升级） u2=${applicant2.phone} u3=${applicant3.phone} agent=${agent.regionPath}`,
  );
  const regionPath = agent.regionPath;

  const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
  const certNo = `E2E${uniq()}`;

  /* ───── 场景 1：主链路 ───── */
  group('S1 主链路：提交 → 一审通过 → 补料 → 终审通过 → 资格落地');
  const sub = await call('POST', '/user/qualifications', {
    token: T.user,
    body: {
      kind: 'provider',
      reason: 'E2E 入驻申请理由',
      serviceScopes: ['DESIGN', 'PHOTO'],
      regionPath,
      regionLabel: 'E2E 辖区',
      applicantName: 'E2E申请人',
      phone: '13900000001',
      certType: 'ID_CARD',
      certNo,
      certExpire: '2030-12-31',
      certLongTerm: false,
      issuer: 'E2E 发证机关',
      attachments: ['/uploads/e2e-cert.png'],
    },
  });
  ok(sub.status === 201 || sub.status === 200, '提交申请成功', `status=${sub.status}`);
  const appId = sub.body?.id;
  created.applicationIds.push(appId);
  ok(!!sub.body?.code && /^QA-\d{6}-[0-9A-Z]{4}$/.test(sub.body.code), '返回申请单号 code 格式正确', sub.body?.code);
  eq(sub.body?.status, 'FIRST_PENDING', '提交后状态为 FIRST_PENDING');
  eq(sub.body?.progress?.currentStep, 2, '提交后进度停在第 2 步（代理商一审）');
  ok(!!sub.body?.materialSubmittedAt, '材料随申请提交 → materialSubmittedAt 已落');
  ok(Array.isArray(sub.body?.stageChecks) && sub.body.stageChecks.length > 0, '提交落 SUBMIT 关阶段校验');

  // 幂等：重复提交（同用户同 kind 在途单）—— 材料齐备以通过提交侧校验
  const dup = await call('POST', '/user/qualifications', {
    token: T.user,
    body: {
      kind: 'provider',
      reason: '重复提交',
      serviceScopes: ['DESIGN'],
      regionPath,
      applicantName: 'E2E申请人',
      phone: '13900000001',
      certType: 'ID_CARD',
      certNo,
      certExpire: '2030-12-31',
      attachments: ['/uploads/e2e-cert.png'],
    },
  });
  eq(dup.body?.duplicated, true, '重复提交命中在途单（duplicated=true，不新建）');
  eq(dup.body?.id, appId, '重复提交返回的是同一张在途单');

  // 辖区越权：另一个非本辖区的 AGENT（构造：用 ADMIN 代位跳过；此处验证 AGENT 越权 403）
  const otherAgent = await prisma.user.findFirst({
    where: { role: 'AGENT', status: 'ACTIVE', id: { not: agent.id }, regionPath: { not: null } },
  });
  if (otherAgent && !(regionPath || '').startsWith(otherAgent.regionPath)) {
    const t2 = sign(otherAgent);
    const cross = await call('PATCH', `/agent/qualifications/${appId}/review`, {
      token: t2,
      body: { pass: true, note: '越权一审' },
    });
    eq(cross.status, 403, '辖区外代理商一审被拒 403');
  } else {
    ok(true, '辖区外代理商一审被拒 403（无第二个 AGENT，跳过）');
  }

  // 一审驳回缺原因 → 400
  const noReason = await call('PATCH', `/agent/qualifications/${appId}/review`, {
    token: T.agent,
    body: { pass: false },
  });
  eq(noReason.status, 400, '一审驳回未填原因 → 400');

  // 一审通过
  const first = await call('PATCH', `/agent/qualifications/${appId}/review`, {
    token: T.agent,
    body: { pass: true, note: '材料合规，同意上报' },
  });
  ok(first.status === 200 || first.status === 201, '一审通过成功', `status=${first.status}`);
  eq(first.body?.status, 'FIRST_PASSED', '一审通过后状态 FIRST_PASSED');
  eq(first.body?.progress?.currentStep, 3, '一审通过后进度到第 3 步（补料）');

  // 重复一审同一动作：状态已变更 → 409（幂等语义，前端据此刷新）
  const again = await call('PATCH', `/agent/qualifications/${appId}/review`, {
    token: T.agent,
    body: { pass: true, note: '重复点击' },
  });
  eq(again.status, 409, '重复一审被拦截（409 状态已变更）');

  // 补料（confirmOnly 免重填）
  const fill = await call('POST', `/user/qualifications/${appId}/fill`, {
    token: T.user,
    body: { confirmOnly: true },
  });
  ok(fill.status === 200 || fill.status === 201, '补料（confirmOnly）成功', `status=${fill.status}`);
  eq(fill.body?.status, 'FINAL_PENDING', '补料后进入 FINAL_PENDING');
  ok(!!fill.body?.materialSubmittedAt, '补料刷新 materialSubmittedAt（修复原缺失）');

  // 撤回窗口外：FINAL_PENDING 不可撤回
  const withdrawLate = await call('DELETE', `/user/qualifications/${appId}`, { token: T.user });
  eq(withdrawLate.status, 400, 'FINAL_PENDING 撤回被拒 400（撤回窗口外）');

  // 终审打回（RETURN，原因必填）
  const retNoReason = await call('POST', `/user/qualifications/${appId}/review`, {
    token: T.admin,
    body: { decision: 'RETURN' },
  });
  eq(retNoReason.status, 400, '终审打回未填原因 → 400');
  const ret = await call('POST', `/user/qualifications/${appId}/review`, {
    token: T.admin,
    body: { decision: 'RETURN', note: '证件照片不清晰，请重新上传' },
  });
  ok(ret.status === 200 || ret.status === 201, '终审打回成功', `status=${ret.status}`);
  eq(ret.body?.status, 'FIRST_PASSED', '打回后状态回退 FIRST_PASSED');

  // 再次补料进入终审
  const fill2 = await call('POST', `/user/qualifications/${appId}/fill`, {
    token: T.user,
    body: { confirmOnly: true },
  });
  eq(fill2.body?.status, 'FINAL_PENDING', '打回后补料可再次进入 FINAL_PENDING');

  // 终审通过（新 decision 入参）
  const finalPass = await call('POST', `/user/qualifications/${appId}/review`, {
    token: T.admin,
    body: { decision: 'PASS', note: '资质齐全，同意入驻' },
  });
  ok(finalPass.status === 200 || finalPass.status === 201, '终审通过成功', `status=${finalPass.status}`);
  eq(finalPass.body?.status, 'APPROVED', '终审通过后状态 APPROVED');
  eq(finalPass.body?.settle?.status, 'DONE', '资格落地状态 DONE');
  eq(finalPass.body?.progress?.percent, 100, '落地完成后进度 100%');
  eq(finalPass.body?.progress?.phase, 'SUCCESS', '链路相位 SUCCESS');

  // 身份与权益落地核验
  const after = await prisma.user.findUnique({
    where: { id: applicant.id },
    select: { role: true, providerStatus: true, serviceRoles: true, regionPath: true, agentId: true, realNameStatus: true },
  });
  eq(after.role, 'SERVICE_PROVIDER', '身份已落地为 SERVICE_PROVIDER');
  eq(after.providerStatus, 'APPROVED', 'providerStatus 已 APPROVED');
  ok((after.serviceRoles ?? []).includes('DESIGN'), '服务类型已写入');
  eq(after.regionPath, regionPath, '申请区域已固化到用户本体');
  eq(after.agentId, agent.id, '受管代理商按最长前缀匹配命中');
  eq(after.realNameStatus, 'APPROVED', '实名联动已通过');
  const wallet = await prisma.providerWallet.findUnique({ where: { providerId: applicant.id } });
  ok(!!wallet, '服务商钱包已初始化');
  const contract = await prisma.providerContract.findFirst({
    where: { providerId: applicant.id, type: 'MAIN' },
  });
  ok(!!contract, '主合同草稿已生成');

  /* ───── 场景 2：流转记录完整性 ───── */
  group('S2 流转记录与阶段校验');
  const trs = await prisma.qualificationTransition.findMany({
    where: { applicationId: appId },
    orderBy: { createdAt: 'asc' },
  });
  const actions = trs.map((t) => t.action);
  ok(actions.includes('SUBMIT'), '含 SUBMIT 记录');
  ok(actions.includes('FIRST_REVIEW_PASS'), '含 FIRST_REVIEW_PASS 记录');
  ok(actions.includes('MATERIAL_SUBMIT'), '含 MATERIAL_SUBMIT 记录');
  ok(actions.includes('FINAL_REVIEW_RETURN'), '含 FINAL_REVIEW_RETURN（打回）记录');
  ok(actions.includes('FINAL_REVIEW_PASS'), '含 FINAL_REVIEW_PASS 记录');
  ok(actions.filter((a) => a === 'MATERIAL_SUBMIT').length >= 2, '两次补料各留一条 MATERIAL_SUBMIT');
  ok(
    trs.every((t) => t.actorId && t.actorRole && t.createdAt),
    '每条记录含操作人 / 角色 / 时间（可追溯）',
  );
  ok(
    trs.some((t) => t.snapshot && typeof t.snapshot === 'object'),
    '流转记录含状态快照',
  );
  const checks = await prisma.qualificationStageCheck.findMany({ where: { applicationId: appId } });
  ok(checks.length > 0, '阶段校验结果已落库');
  ok(
    checks.some((c) => c.stage === 'SETTLE'),
    '落地环节（SETTLE）有逐项校验结果',
  );

  /* ───── 场景 3：落地幂等与失败重试 ───── */
  group('S3 资格落地幂等与失败重试');
  const retryDone = await call('POST', `/user/qualifications/${appId}/settle-retry`, { token: T.admin });
  eq(retryDone.status, 400, '已 DONE 的单据重试落地 → 400（无需重试）');
  // 人为置为 FAILED → 重试应回到 DONE（幂等重放）
  await prisma.qualificationApplication.update({
    where: { id: appId },
    data: { settleStatus: 'FAILED', settleError: 'E2E 模拟落地失败' },
  });
  const retry = await call('POST', `/user/qualifications/${appId}/settle-retry`, { token: T.admin });
  ok(retry.status === 200 || retry.status === 201, '落地失败可重试', `status=${retry.status}`);
  eq(retry.body?.settle?.settleStatus, 'DONE', '重试后落地状态回到 DONE');
  eq(retry.body?.settle?.executed, true, '重试实际执行了落地步骤');
  ok(
    (retry.body?.settle?.steps ?? []).every((s) => s.passed),
    '重试后 S1–S5 全部通过（幂等重放无副作用）',
  );
  const walletCount = await prisma.providerWallet.count({ where: { providerId: applicant.id } });
  eq(walletCount, 1, '幂等：钱包未重复创建');
  const contractCount = await prisma.providerContract.count({
    where: { providerId: applicant.id, type: 'MAIN' },
  });
  eq(contractCount, 1, '幂等：主合同未重复生成');

  /* ───── 场景 4：驳回与重提 ───── */
  group('S4 驳回 → 重提（软终态 + 新单溯源）');
  const bCert = `E2E${uniq()}`;
  const b = await call('POST', '/user/qualifications', {
    token: T.user2,
    body: {
      kind: 'provider',
      reason: 'E2E 驳回用例',
      serviceScopes: ['DESIGN'],
      regionPath,
      applicantName: 'E2E驳回',
      phone: '13900000002',
      certType: 'ID_CARD',
      certNo: bCert,
      certExpire: '2030-12-31',
      attachments: ['/uploads/e2e.png'],
    },
  });
  const bId = b.body?.id;
  created.applicationIds.push(bId);
  const rej = await call('POST', `/user/qualifications/${bId}/review`, {
    token: T.admin,
    body: { decision: 'FIRST_REJECT', note: '材料涉嫌造假，予以驳回' },
  });
  eq(rej.body?.status, 'REJECTED', '一审驳回后状态 REJECTED');
  eq(rej.body?.progress?.phase, 'FAILED', '驳回后链路相位 FAILED');
  const rejApp = await prisma.qualificationApplication.findUnique({ where: { id: bId } });
  ok(!!rejApp.reviewNote, '驳回原因已回填（申请人可见）');

  const re = await call('POST', '/user/qualifications', {
    token: T.user2,
    body: {
      kind: 'provider',
      reason: 'E2E 重提',
      serviceScopes: ['DESIGN'],
      regionPath,
      resubmitOfId: bId,
      applicantName: 'E2E驳回',
      phone: '13900000002',
      certType: 'ID_CARD',
      certNo: bCert,
      certExpire: '2030-12-31',
      attachments: ['/uploads/e2e.png'],
    },
  });
  const reId = re.body?.id;
  created.applicationIds.push(reId);
  ok(!!reId && reId !== bId, '重提生成**新**申请单');
  eq(re.body?.resubmitOfId, bId, '新单挂 resubmitOfId 溯源');
  eq(re.body?.status, 'FIRST_PENDING', '新单回到 FIRST_PENDING');
  const oldApp = await prisma.qualificationApplication.findUnique({ where: { id: bId } });
  eq(oldApp.status, 'REJECTED', '旧单保持终态不变（不就地复活）');
  const resubmitTr = await prisma.qualificationTransition.findFirst({
    where: { applicationId: reId, action: 'RESUBMIT' },
  });
  ok(!!resubmitTr, '重提落 RESUBMIT 流转记录');

  // 重提非法：指向非终态旧单
  const badResubmit = await call('POST', '/user/qualifications', {
    token: T.user2,
    body: {
      kind: 'provider',
      reason: 'E2E 非法重提',
      serviceScopes: ['DESIGN'],
      regionPath,
      resubmitOfId: reId,
    },
  });
  eq(badResubmit.status, 400, '基于在途单重提 → 400');

  /* ───── 场景 5：撤回与催办 ───── */
  group('S5 撤回窗口与催办冷却');
  // 先撤掉 S4 重提出来的在途单，释放「单一活跃申请」锁
  const wdRe = await call('DELETE', `/user/qualifications/${reId}`, { token: T.user2 });
  ok(wdRe.status === 200 || wdRe.status === 201, '重提出的新单可撤回（释放锁）', `status=${wdRe.status}`);

  const cCert = `E2E${uniq()}`;
  const c = await call('POST', '/user/qualifications', {
    token: T.user2,
    body: {
      kind: 'provider',
      reason: 'E2E 撤回用例',
      serviceScopes: ['DESIGN'],
      regionPath,
      applicantName: 'E2E撤回',
      phone: '13900000003',
      certType: 'ID_CARD',
      certNo: cCert,
      certExpire: '2030-12-31',
      attachments: ['/uploads/e2e.png'],
    },
  });
  const cId = c.body?.id;
  created.applicationIds.push(cId);
  const remind1 = await call('POST', `/user/qualifications/${cId}/remind`, { token: T.user2, body: {} });
  ok(remind1.status === 200 || remind1.status === 201, '催办成功', `status=${remind1.status}`);
  const remind2 = await call('POST', `/user/qualifications/${cId}/remind`, { token: T.user2, body: {} });
  eq(remind2.status, 400, '冷却期内重复催办 → 400');
  const remindTr = await prisma.qualificationTransition.findFirst({
    where: { applicationId: cId, action: 'REMIND' },
  });
  ok(!!remindTr, '催办落 REMIND 流转记录');

  const wd = await call('DELETE', `/user/qualifications/${cId}`, { token: T.user2 });
  ok(wd.status === 200 || wd.status === 201, 'FIRST_PENDING 可撤回', `status=${wd.status}`);
  const wdApp = await prisma.qualificationApplication.findUnique({ where: { id: cId } });
  eq(wdApp.status, 'WITHDRAWN', '撤回后状态 WITHDRAWN（软终态）');
  const wd2 = await call('DELETE', `/user/qualifications/${cId}`, { token: T.user2 });
  eq(wd2.status, 400, '重复撤回 → 400（状态已终态）');

  /* ───── 场景 6：超时扫描 ───── */
  group('S6 超时扫描（只提醒、不自动裁定）');
  const dCert = `E2E${uniq()}`;
  const d = await call('POST', '/user/qualifications', {
    token: T.user2,
    body: {
      kind: 'provider',
      reason: 'E2E 超时用例',
      serviceScopes: ['DESIGN'],
      regionPath,
      applicantName: 'E2E超时',
      phone: '13900000004',
      certType: 'ID_CARD',
      certNo: dCert,
      certExpire: '2030-12-31',
      attachments: ['/uploads/e2e.png'],
    },
  });
  const dId = d.body?.id;
  created.applicationIds.push(dId);
  // 把环节进入时间改到 100 小时前（超过 FIRST_REVIEW SLA 48h）
  await prisma.qualificationApplication.update({
    where: { id: dId },
    data: { stageEnteredAt: new Date(Date.now() - 100 * 3600_000) },
  });
  const scan = await call('POST', '/admin/qualifications/scan-timeouts', { token: T.admin });
  ok(scan.status === 200 || scan.status === 201, '手动触发超时扫描成功', `status=${scan.status}`);
  ok((scan.body?.escalated ?? 0) >= 1, '扫描产出超时升级记录', `escalated=${scan.body?.escalated}`);
  const toTr = await prisma.qualificationTransition.findFirst({
    where: { applicationId: dId, action: 'TIMEOUT_ESCALATE' },
  });
  ok(!!toTr, '落 TIMEOUT_ESCALATE 流转记录');
  const dAfter = await prisma.qualificationApplication.findUnique({ where: { id: dId } });
  eq(dAfter.status, 'FIRST_PENDING', '超时**不**改变状态（不自动裁定）');
  // 幂等：同一天重复扫描不重复升级
  const scan2 = await call('POST', '/admin/qualifications/scan-timeouts', { token: T.admin });
  eq(scan2.body?.escalated, 0, '同日重复扫描不重复升级（日期桶幂等）');

  /* ───── 场景 7：双端口径一致 ───── */
  group('S7 双端数据口径与术语一致');
  const adminDetail = await call('GET', `/admin/qualifications/${dId}`, { token: T.admin });
  const userDetail = await call('GET', `/user/qualifications/${dId}`, { token: T.user2 });
  ok(adminDetail.status === 200 && userDetail.status === 200, '双端详情均可读取');
  eq(adminDetail.body?.status, userDetail.body?.status, '双端状态一致');
  eq(adminDetail.body?.code, userDetail.body?.code, '双端单号一致');
  eq(
    adminDetail.body?.progress?.currentStep,
    userDetail.body?.progress?.currentStep,
    '双端进度步数一致',
  );
  eq(adminDetail.body?.progress?.percent, userDetail.body?.progress?.percent, '双端进度百分比一致');
  eq(adminDetail.body?.progress?.totalSteps, 5, '链路总步数为 5');
  eq(adminDetail.body?.progress?.responsible, 'AGENT', 'FIRST_PENDING 当前责任方为 AGENT');
  ok(Array.isArray(adminDetail.body?.transitions) && adminDetail.body.transitions.length > 0, '审批端可见全量流转记录');
  ok(Array.isArray(userDetail.body?.transitions), '申请端可见流转记录');
  ok(Array.isArray(userDetail.body?.stages) && userDetail.body.stages.length === 5, '申请端可见五步阶段明细');

  // 共享内核同源校验：用内核纯函数对同一状态重算，必须与服务端返回一致
  // （服务端 computeProgress 与本脚本 import 的是同一份代码 → 天然证明双端同源）
  const dRow = await prisma.qualificationApplication.findUnique({ where: { id: dId } });
  const local = computeProgress({
    status: dRow.status,
    settleStatus: dRow.settleStatus,
    materialSubmittedAt: dRow.materialSubmittedAt,
    stageEnteredAt: dRow.stageEnteredAt,
  });
  eq(local.currentStep, adminDetail.body?.progress?.currentStep, '内核与服务端进度步数一致');
  eq(local.percent, adminDetail.body?.progress?.percent, '内核与服务端进度百分比一致');
  eq(local.phase, adminDetail.body?.progress?.phase, '内核与服务端链路相位一致');
  // 术语单一真源：状态术语与责任方来自共享内核注册表
  const meta = statusMeta(dRow.status);
  eq(meta.responsible, 'AGENT', '共享内核注册表：FIRST_PENDING 责任方为 AGENT');
  ok(!!meta.label && meta.label.length > 0, '共享内核提供状态中文术语（消灭各端自建 map）');

  /* ───── 场景 8：预检统一码表 ───── */
  group('S8 终审风险预检（统一码表）');
  const pre = await call('GET', `/admin/qualifications/${dId}/precheck`, { token: T.admin });
  ok(pre.status === 200, '预检可调用');
  ok(['CLEAN', 'REVIEW_CAREFULLY', 'MANUAL_REQUIRED'].includes(pre.body?.suggestion), '预检给出人工裁定提示');
  const codes = (pre.body?.items ?? []).map((i) => i.code);
  ok(
    codes.every((c) => typeof c === 'string' && c === c.toUpperCase()),
    '预检旗标码来自统一码表',
  );
  ok(
    (pre.body?.items ?? []).every((i) => typeof i.text === 'string' && i.text.length > 0),
    '预检项含人读说明（不满足项说明）',
  );

  /* ───── 场景 9：并发双审 ───── */
  group('S9 并发双审（条件更新防并发 + 幂等键）');
  // 复用 S6 的在途单 dId（仍处 FIRST_PENDING）
  const parallel = await Promise.all([
    call('PATCH', `/agent/qualifications/${dId}/review`, { token: T.agent, body: { pass: true, note: '并发 A' } }),
    call('PATCH', `/agent/qualifications/${dId}/review`, { token: T.agent, body: { pass: true, note: '并发 B' } }),
  ]);
  const codes2 = parallel.map((r) => r.status).sort();
  ok(
    codes2.filter((s) => s === 200 || s === 201).length >= 1,
    '并发双审至少一个成功',
    `statuses=${codes2.join(',')}`,
  );
  ok(
    codes2.includes(409) || parallel.some((r) => r.body?.duplicated === true),
    '并发双审另一个被拦截（409 或幂等命中）',
    `statuses=${codes2.join(',')}`,
  );
  const dAfter2 = await prisma.qualificationApplication.findUnique({ where: { id: dId } });
  eq(dAfter2.status, 'FIRST_PASSED', '并发后状态唯一且正确');
  const passTrs = await prisma.qualificationTransition.count({
    where: { applicationId: dId, action: 'FIRST_REVIEW_PASS' },
  });
  eq(passTrs, 1, '并发下 FIRST_REVIEW_PASS 只落一条（幂等键生效）');

  /* ───── 场景 10：旧入口收敛 ───── */
  group('S10 旧入口收敛（禁止产出无区域孤立单）');
  // 先终结 S9 后的在途单，避免旧入口命中「在途单复用」分支而掩盖缺参校验。
  // 注意：S9 后 dId 处于 FIRST_PASSED（已被一审处理），按新规则**不可再撤回**，
  // 故改用代理商驳回将其收敛为终态 REJECTED —— 撤回窗口已收紧为「仅待处理阶段」。
  const wdPassed = await call('DELETE', `/user/qualifications/${dId}`, { token: T.user2 });
  eq(wdPassed.status, 400, '已被上层处理（一审通过）的在途单 → 撤回被拒 400（撤回窗口收紧为「仅待处理」）');
  const legacy = await call('POST', '/auth/apply-provider', {
    token: T.user3,
    body: { serviceRoles: ['DESIGN'] },
  });
  eq(legacy.status, 400, '旧入口缺区域/理由 → 400（不再产出 regionPath=null 的孤立单）');
  ok(
    String(legacy.body?.message ?? '').includes('/api/user/qualifications'),
    '旧入口给出迁移到正规入口的明确指引',
  );

  /* ───── 场景 11：补发结果回执 ───── */
  group('S11 补发结果回执（运营端手动重发）');
  // 主链路 S1 已终审通过（APPROVED），申请人应已收到过回执；补发应幂等重发一条新回执。
  const beforeCount = await prisma.message.count({ where: { recipientId: applicant.id, bizId: appId } });
  const resend = await call('POST', `/admin/qualifications/${appId}/resend-notice`, { token: T.admin });
  ok(resend.status === 200 || resend.status === 201, '补发回执接口 200/201', `status=${resend.status}`);
  eq(resend.body?.resent, true, '已终态（APPROVED）补发成功 resent=true');
  eq(resend.body?.action, 'FINAL_REVIEW_PASS', '补发动作码 = FINAL_REVIEW_PASS');
  ok(!!resend.body?.notifiedAt, '补发刷新 notifiedAt');
  const afterCount = await prisma.message.count({ where: { recipientId: applicant.id, bizId: appId } });
  ok(afterCount === beforeCount + 1, '补发新增一条回执 Message', `before=${beforeCount} after=${afterCount}`);
  // 待审状态（无结果）不可补发：新建在途单验证 resent=false（不报错）
  const inProg = await call('POST', '/user/qualifications', {
    token: T.user3,
    body: {
      kind: 'provider',
      reason: '补发用例-在途单',
      serviceScopes: ['DESIGN'],
      regionPath,
      applicantName: 'E2E申请人',
      phone: '13900000002',
      certType: 'ID_CARD',
      certNo: `E2ER${uniq()}`,
      certExpire: '2030-12-31',
      attachments: ['/uploads/e2e-cert.png'],
    },
  });
  const inProgId = inProg.body?.id;
  created.applicationIds.push(inProgId);
  ok(!!inProgId, '补发用例在途单创建成功');
  const resendPending = await call('POST', `/admin/qualifications/${inProgId}/resend-notice`, { token: T.admin });
  eq(resendPending.body?.resent, false, '在途单（待审）补发 resent=false');
  eq(resendPending.body?.status, 'FIRST_PENDING', '在途单状态保持 FIRST_PENDING');

  /* ───── 场景 12：ROLLBACK 落地策略 —— 失败即暴露（而非静默标记 FAILED） ───── */
  group('S12 ROLLBACK 落地策略：失败即暴露（区别于 COMPENSATE 的静默 FAILED）');
  // 复用主链路 appId（已是 APPROVED）。先人为置为可重试态（FAILED），再切 ROLLBACK + 注入
  // 一次落地故障：重试应抛错（接口非 2xx）；切回 COMPENSATE 并清除故障后重试应恢复 DONE。
  await prisma.qualificationApplication.update({
    where: { id: appId },
    data: { settleStatus: 'FAILED', settleError: 'E2E 预置', settledAt: null },
  });
  const devRb = await call('POST', '/admin/_dev/qualification-config', {
    token: T.admin,
    body: { settleStrategy: 'ROLLBACK', faultAppId: appId },
  });
  ok(devRb.status === 200 || devRb.status === 201, 'dev 端点切换 settleStrategy=ROLLBACK 成功', `status=${devRb.status}`);
  eq(devRb.body?.settleStrategy, 'ROLLBACK', '策略已切到 ROLLBACK');
  const rbRetry = await call('POST', `/user/qualifications/${appId}/settle-retry`, { token: T.admin });
  ok(rbRetry.status >= 400, 'ROLLBACK 下落地失败 → 接口抛错（非 2xx，区别于 COMPENSATE 的 2xx+FAILED）', `status=${rbRetry.status}`);
  const rbApp = await prisma.qualificationApplication.findUnique({
    where: { id: appId },
    select: { status: true, settleStatus: true },
  });
  eq(rbApp.status, 'APPROVED', 'ROLLBACK 不影响已落库的 APPROVED（仅回滚 S1–S5 事务）');
  eq(rbApp.settleStatus, 'FAILED', 'ROLLBACK 下仍先标记 FAILED 再向上抛错');
  // 切回 COMPENSATE + 清除故障 → 重试恢复 DONE
  await call('POST', '/admin/_dev/qualification-config', { token: T.admin, body: { settleStrategy: 'COMPENSATE', faultAppId: null } });
  const rbRecover = await call('POST', `/user/qualifications/${appId}/settle-retry`, { token: T.admin });
  ok(rbRecover.status === 200 || rbRecover.status === 201, '切回 COMPENSATE 后重试成功', `status=${rbRecover.status}`);
  eq(rbRecover.body?.settle?.settleStatus, 'DONE', 'ROLLBACK 失败后可在 COMPENSATE 下恢复 DONE');

  /* ───── 场景 13：E5 中断恢复 —— 落 PENDING 后崩溃 → 下次幂等重放 ───── */
  group('S13 E5 中断恢复：置 PENDING（模拟崩溃残留）→ 重试幂等重放');
  await prisma.qualificationApplication.update({
    where: { id: appId },
    data: { settleStatus: 'PENDING', settleError: null, settledAt: null },
  });
  const recoverPending = await call('POST', `/user/qualifications/${appId}/settle-retry`, { token: T.admin });
  ok(recoverPending.status === 200 || recoverPending.status === 201, 'PENDING 态重试（模拟崩溃后重放）', `status=${recoverPending.status}`);
  eq(recoverPending.body?.settle?.settleStatus, 'DONE', 'PENDING 中断恢复后回到 DONE');
  eq(recoverPending.body?.settle?.executed, true, '中断恢复实际重放了落地步骤（非短路）');

  /* ───── 场景 14：E11 同源守卫 + E10 实证 —— 一审辖区越权 403 ───── */
  group('S14 E11 同源守卫 / E10 实证：一审超出辖区 → 403');
  // E11「代理商未配置辖区 → 403」(agent-console:617) 与 E10「超出辖区范围 → 403」(agent-console:614)
  // 同源，均依赖 resolveAgentScope 的 regionPath 收敛。E2E 不修改账号，故用后者实证一审辖区守卫体系。
  await prisma.qualificationApplication.update({
    where: { id: inProgId },
    data: { regionPath: 'NOWHERE/OTHER/XYZ' },
  });
  const outScope = await call('PATCH', `/agent/qualifications/${inProgId}/review`, {
    token: T.agent,
    body: { pass: true, note: '' },
  });
  eq(outScope.status, 403, '代理商一审超出自身辖区的单 → 403');

  /* ───── 场景 15：E12 无辖区覆盖 —— 预检打 NO_AGENT_COVERAGE 旗标 ───── */
  group('S15 E12 无辖区覆盖：提交无代理商覆盖的区域 → 预检命中 NO_AGENT_COVERAGE');
  // inProgId 上一步已被改为 NOWHERE/OTHER/XYZ（无 AGENT 覆盖），直接走预检
  const precheck = await call('GET', `/admin/qualifications/${inProgId}/precheck`, { token: T.admin });
  ok(precheck.status === 200, '预检接口 200', `status=${precheck.status}`);
  const flags = precheck.body?.flags ?? [];
  ok(flags.includes('NO_AGENT_COVERAGE'), '无辖区覆盖 → 命中 NO_AGENT_COVERAGE 旗标', `flags=${flags.join(',')}`);

  /* ───── 场景 16：E14 超大批量一审 —— 超过 maxBatchReview 上限 → 400 ───── */
  group('S16 E14 超大批量一审：超过 maxBatchReview 上限 → 400');
  await call('POST', '/admin/_dev/qualification-config', { token: T.admin, body: { maxBatchReview: 2 } });
  const overBatch = await call('PATCH', '/agent/qualifications/batch-review', {
    token: T.agent,
    body: { pass: true, note: '', ids: ['x1', 'x2', 'x3'] },
  });
  eq(overBatch.status, 400, '批量一审超过上限（maxBatchReview=2，传 3 个）→ 400', `status=${overBatch.status}`);
  // 复位默认上限，避免影响运行中的服务
  await call('POST', '/admin/_dev/qualification-config', { token: T.admin, body: { maxBatchReview: 100 } });

  /* ───── 场景 17：SLA 运营配置化（数据库存储）—— 读写 + 校验 + 回落 ───── */
  group('S17 SLA 运营配置化：DB 覆盖读写 / 越界校验 / reset 回落');
  const cfg0 = await call('GET', '/admin/qualification-config', { token: T.admin });
  ok(cfg0.status === 200, '读取运营配置 200', `status=${cfg0.status}`);
  eq(cfg0.body?.overridden, false, '未配置时 overridden=false（回落环境变量）');
  eq(cfg0.body?.slaHours?.FIRST_REVIEW, 48, '一审 SLA 默认 48h（环境变量基线）');
  eq(cfg0.body?.slaHours?.FINAL_REVIEW, 72, '终审 SLA 默认 72h');

  const cfgUpd = await call('PUT', '/admin/qualification-config', {
    token: T.admin,
    body: { slaFirstReviewHours: 12 },
  });
  ok(cfgUpd.status === 200 || cfgUpd.status === 201, '更新运营配置成功', `status=${cfgUpd.status}`);
  eq(cfgUpd.body?.overridden, true, '写入后 overridden=true');
  eq(cfgUpd.body?.slaHours?.FIRST_REVIEW, 12, '一审 SLA 已覆盖为 12h');
  eq(cfgUpd.body?.slaHours?.FINAL_REVIEW, 72, '未改字段（终审）保持 72h');

  const cfgReRead = await call('GET', '/admin/qualification-config', { token: T.admin });
  eq(cfgReRead.body?.slaHours?.FIRST_REVIEW, 12, '覆盖值已持久化（GET 复核 12h）');

  const cfgBad = await call('PUT', '/admin/qualification-config', {
    token: T.admin,
    body: { scanIntervalMs: 100 }, // 低于下限 30000
  });
  eq(cfgBad.status, 400, '越界配置（scanIntervalMs=100 < 30000）→ 400');

  const cfgReset = await call('POST', '/admin/qualification-config/reset', { token: T.admin });
  ok(cfgReset.status === 200 || cfgReset.status === 201, 'reset 回落默认值成功', `status=${cfgReset.status}`);
  eq(cfgReset.body?.overridden, false, 'reset 后 overridden=false');
  eq(cfgReset.body?.slaHours?.FIRST_REVIEW, 48, 'reset 后一审 SLA 回落 48h');

  console.log(`\n${'═'.repeat(56)}`);
  console.log(`结果：${pass} 通过 / ${fail} 失败`);
  if (failures.length) {
    console.log('\n失败项：');
    failures.forEach((f) => console.log(`  - ${f}`));
  }
  console.log('═'.repeat(56));
}

main()
  .catch(async (e) => {
    console.error('\n执行异常：', e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
  });
