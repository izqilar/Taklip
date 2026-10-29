/**
 * SETTLE 入驻管线 —— 「撤回后上层不可见 + 撤回后编辑再提交」端到端验证脚本。
 *
 * 业务规则（本脚本逐条钉死）：
 *  ① 撤回窗口：仅「待上层处理」(FIRST_PENDING) 且本轮未被上层审理过，才可撤回。
 *  ② 撤回目标状态：WITHDRAWN（软终态，单据与全部留痕保留，不物理删除）。
 *  ③ 上层可见性：从未被上层审理过就被撤回的单 → 不再出现在代理商 / 总台的列表；
 *     上层曾作出裁定（通过 / 驳回 / 打回）的单，即便最终撤回仍保留可见（审批留痕不丢）。
 *  ④ 撤回后编辑再提交：沿用原单据（同一 id / 同一单号 / 审批流与操作日志连续），
 *     走 RESUBMIT 流转回 FIRST_PENDING，字段与校验规则与新建提交完全一致。
 *
 * 覆盖场景：
 *  S1 提交 → 上层（代理商 / 总台）列表可见
 *  S2 撤回 → WITHDRAWN + hiddenFromUpper=true + 上层两个列表均不可见 + 一审待办已消解
 *  S3 撤回态编辑内容后重提 → 同一 id / 同一单号 / 状态回 FIRST_PENDING / 流转留痕连续 / 上层重新可见
 *  S4 重复撤回 → 400
 *  S5 已处理不可撤：代理商一审通过 → FIRST_PASSED → 撤回 400（状态守卫）→ 上层仍可见
 *  S6 本轮已审理不可撤：人工注入一条上层审理 transition → 撤回 400（二级守卫）
 *  S7 历史已处理的单撤回后仍对上层可见：驳回 → 重提（新轮次）→ 撤回 → 上层列表仍可见
 *  S8 归属守卫：非本人撤回 → 404
 *
 * 防泄漏三件套：① try/finally 清理；② SIGINT/SIGTERM 兜底；③ 清理幂等。
 * 🔴 process.exit() 不执行 finally —— exit 必须移出 try/finally。
 *
 * 用法：node scripts/_qualification_withdraw_e2e.mjs
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const { PrismaClient } = require(path.resolve(ROOT, 'apps/server/prisma/prisma-client/index.js'));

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

/** 上层列表是否包含指定申请（代理商一审队列 / 总台审批台） */
async function visibleTo(kind, token, appId) {
  const url = kind === 'agent' ? '/agent/qualifications?kind=provider&pageSize=100' : '/admin/qualifications';
  const r = await call('GET', url, { token });
  const items = r.body?.items ?? [];
  return { status: r.status, found: items.some((i) => i.id === appId), total: items.length };
}

/* ══════════ 夹具与清理（幂等） ══════════ */
const created = { applicationIds: [], userIds: [], injectedTransitionIds: [] };
let cleaned = false;

async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try {
    for (const tid of created.injectedTransitionIds) {
      await prisma.qualificationTransition.deleteMany({ where: { id: tid } });
    }
    for (const id of created.applicationIds) {
      if (!id) continue;
      await prisma.qualificationTransition.deleteMany({ where: { applicationId: id } });
      await prisma.qualificationStageCheck.deleteMany({ where: { applicationId: id } });
      const msgs = await prisma.message.findMany({ where: { bizId: id }, select: { id: true } });
      if (msgs.length) {
        await prisma.messageRead.deleteMany({ where: { messageId: { in: msgs.map((m) => m.id) } } });
      }
      await prisma.message.deleteMany({ where: { bizId: id } });
      await prisma.qualificationApplication.delete({ where: { id } }).catch(() => undefined);
    }
    for (const uid of created.userIds) {
      await prisma.user.delete({ where: { id: uid } }).catch(() => undefined);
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

/**
 * 新建一个独立测试用户。
 * 必要性：`POST /user/qualifications` 对「已有在途申请」的用户做单一活跃申请去重
 * （返回既有单而不新建），故每个场景必须用独立用户，否则后续场景会打在同一张单上。
 */
let userSeq = 0;
async function newUser() {
  userSeq += 1;
  const phone = `139${String(Date.now()).slice(-6)}${String(userSeq).padStart(2, '0')}`;
  const u = await prisma.user.create({ data: { phone, role: 'USER', status: 'ACTIVE' } });
  created.userIds.push(u.id);
  return { id: u.id, phone, token: sign(u) };
}

/** 提交一份服务商入驻申请（字段与新建表单校验口径一致） */
async function submit(token, { regionPath, phone, certNo, reason, scopes = ['DESIGN'] }) {
  return call('POST', '/user/qualifications', {
    token,
    body: {
      kind: 'provider',
      reason,
      serviceScopes: scopes,
      regionPath,
      regionLabel: 'E2E 辖区',
      applicantName: 'E2E申请人',
      phone,
      certType: 'ID_CARD',
      certNo,
      certExpire: '2030-12-31',
      certLongTerm: false,
      issuer: 'E2E 发证机关',
      attachments: ['/uploads/e2e-cert.png'],
    },
  });
}

/* ══════════ 主体 ══════════ */
async function main() {
  const admin = await prisma.user.findFirst({ where: { role: 'ADMIN', status: 'ACTIVE' } });
  const agent = await prisma.user.findFirst({
    where: { role: 'AGENT', status: 'ACTIVE', regionPath: { not: null } },
  });
  if (!admin || !agent) throw new Error('测试账号不足（需要 ACTIVE 的 ADMIN / AGENT(有辖区)）');

  const ownerPhone = `139${String(Date.now()).slice(-8)}`;
  const owner = await prisma.user.create({ data: { phone: ownerPhone, role: 'USER', status: 'ACTIVE' } });
  created.userIds.push(owner.id);
  const otherPhone = `138${String(Date.now()).slice(-8)}`;
  const other = await prisma.user.create({ data: { phone: otherPhone, role: 'USER', status: 'ACTIVE' } });
  created.userIds.push(other.id);

  const T = { admin: sign(admin), agent: sign(agent), owner: sign(owner), other: sign(other) };
  const regionPath = agent.regionPath;
  const stamp = Date.now().toString(36).toUpperCase();

  console.log(`  账号：owner=${ownerPhone} agent(辖区)=${regionPath}`);

  /* ───── S1 提交 → 上层列表可见 ───── */
  group('S1 用户提交入驻申请 → 上层（代理商 / 总台）列表可见');
  const s1 = await submit(T.owner, {
    regionPath,
    phone: ownerPhone,
    certNo: `E2EW${stamp}A`,
    reason: '申请入驻提供婚礼视觉设计服务',
  });
  ok(s1.status === 200 || s1.status === 201, '提交成功', `status=${s1.status}`);
  const appId = s1.body?.id;
  const appCode = s1.body?.code ?? null;
  created.applicationIds.push(appId);
  eq(s1.body?.status, 'FIRST_PENDING', '提交后状态 FIRST_PENDING（待上层处理）');
  ok(!!appCode, '申请单号已生成', String(appCode));
  const vAgent1 = await visibleTo('agent', T.agent, appId);
  ok(vAgent1.found, '代理商一审队列可见该申请');
  const vAdmin1 = await visibleTo('admin', T.admin, appId);
  ok(vAdmin1.found, '总台审批台可见该申请');

  /* ───── S2 撤回 → WITHDRAWN + 上层不可见 ───── */
  group('S2 发起人在「待处理」阶段撤回 → WITHDRAWN 且上层列表不再展示');
  const wd = await call('DELETE', `/user/qualifications/${appId}`, { token: T.owner });
  ok(wd.status === 200 || wd.status === 201, '撤回成功', `status=${wd.status}`);
  eq(wd.body?.status, 'WITHDRAWN', '撤回目标状态 = WITHDRAWN（软终态）');
  eq(wd.body?.hiddenFromUpper, true, '回执标注 hiddenFromUpper=true（上层不可见）');
  const row2 = await prisma.qualificationApplication.findUnique({ where: { id: appId } });
  eq(row2.status, 'WITHDRAWN', 'DB 状态已落 WITHDRAWN（未被物理删除）');
  const wdTr = await prisma.qualificationTransition.findFirst({
    where: { applicationId: appId, action: 'WITHDRAW' },
  });
  ok(!!wdTr, '撤回落 WITHDRAW 流转记录（留痕完整）');
  eq(wdTr?.fromStatus, 'FIRST_PENDING', 'WITHDRAW 起始状态为 FIRST_PENDING');
  const vAgent2 = await visibleTo('agent', T.agent, appId);
  ok(!vAgent2.found, '代理商列表不再展示该申请（撤回后上层不可见）');
  const vAdmin2 = await visibleTo('admin', T.admin, appId);
  ok(!vAdmin2.found, '总台列表不再展示该申请（撤回后上层不可见）');
  const todo = await prisma.message.count({ where: { bizType: 'QUALIFICATION_FIRST', bizId: appId } });
  eq(todo, 0, '撤回后一审待办已消解（不残留在代理商收件箱）');
  // 撤回单在本人列表仍可见（申请人自己的历史不能丢）
  const mine = await call('GET', '/user/qualifications', { token: T.owner });
  ok((mine.body ?? []).some((i) => i.id === appId), '本人「我的申请」仍可见该撤回单');

  /* ───── S3 撤回态编辑内容后重新提交（沿用原单） ───── */
  group('S3 撤回态「编辑」→ 修改内容 → 重新提交（沿用原单号 / 审批流 / 操作日志）');
  const newReason = '补充：主营婚礼请柬与活动视觉设计，覆盖本市及周边区县，附作品集与资质证明，请审核。';
  const rs = await call('POST', `/user/qualifications/${appId}/resubmit`, {
    token: T.owner,
    body: {
      reason: newReason,
      serviceScopes: ['DESIGN', 'PHOTO'],
      regionPath,
      regionLabel: 'E2E 辖区',
      applicantName: 'E2E申请人',
      phone: ownerPhone,
      certType: 'ID_CARD',
      certNo: `E2EW${stamp}A`,
      certExpire: '2030-12-31',
      certLongTerm: false,
      issuer: 'E2E 发证机关',
      attachments: ['/uploads/e2e-cert.png', '/uploads/e2e-supplement.pdf'],
    },
  });
  ok(rs.status === 200 || rs.status === 201, '撤回态重新提交成功', `status=${rs.status}`);
  eq(rs.body?.id, appId, '仍是同一申请单 id（不新建）');
  eq(rs.body?.code, appCode, '沿用原申请单号');
  eq(rs.body?.status, 'FIRST_PENDING', '重新提交后按新状态流转：回到 FIRST_PENDING');
  eq(rs.body?.reason, newReason, '申请说明已按修改内容更新');
  ok((rs.body?.attachments ?? []).includes('/uploads/e2e-supplement.pdf'), '编辑时补充的资料已并入 attachments');
  const trs = await prisma.qualificationTransition.findMany({
    where: { applicationId: appId },
    orderBy: { createdAt: 'asc' },
    select: { action: true },
  });
  const acts = trs.map((t) => t.action);
  ok(acts.includes('SUBMIT') && acts.includes('WITHDRAW') && acts.includes('RESUBMIT'),
    '操作日志连续：SUBMIT → WITHDRAW → RESUBMIT 均在同一单上留痕', JSON.stringify(acts));
  eq(acts[acts.length - 1], 'RESUBMIT', '最新一条流转为 RESUBMIT');
  const vAgent3 = await visibleTo('agent', T.agent, appId);
  ok(vAgent3.found, '重新提交后代理商列表重新可见（跨层流转恢复）');

  /* ───── S4 重复撤回 ───── */
  group('S4 幂等 / 重复撤回：已处于 WITHDRAWN 的单再次撤回 → 400');
  const wd3 = await call('DELETE', `/user/qualifications/${appId}`, { token: T.owner });
  ok(wd3.status === 200 || wd3.status === 201, '再次撤回成功（使单回到 WITHDRAWN）', `status=${wd3.status}`);
  const wd4 = await call('DELETE', `/user/qualifications/${appId}`, { token: T.owner });
  eq(wd4.status, 400, '已撤回的单重复撤回 → 400');

  /* ───── S5 已被上层处理 → 不可撤回 ───── */
  group('S5 已被上层处理（一审通过 → FIRST_PASSED）→ 撤回被拒，且上层仍可见');
  const u5 = await newUser();
  const s5 = await submit(u5.token, {
    regionPath,
    phone: u5.phone,
    certNo: `E2EW${stamp}B`,
    reason: 'E2E 一审通过用例',
  });
  ok(s5.status === 200 || s5.status === 201, 'S5 提交成功', `status=${s5.status}`);
  const app5 = s5.body?.id;
  created.applicationIds.push(app5);
  eq(s5.body?.status, 'FIRST_PENDING', 'S5 提交后为 FIRST_PENDING（确认用的是新单而非复用单）');
  const pass5 = await call('PATCH', `/agent/qualifications/${app5}/review`, {
    token: T.agent,
    body: { pass: true, note: 'E2E 一审通过' },
  });
  ok(pass5.status === 200 || pass5.status === 201, '代理商一审通过', `status=${pass5.status}`);
  eq(pass5.body?.status, 'FIRST_PASSED', '一审通过后状态 FIRST_PASSED（已被上层处理）');
  const wd5 = await call('DELETE', `/user/qualifications/${app5}`, { token: u5.token });
  eq(wd5.status, 400, 'FIRST_PASSED 撤回 → 400（已被审批人处理，不可撤回）');
  const vAgent5 = await visibleTo('agent', T.agent, app5);
  ok(vAgent5.found, '已被上层处理过的单仍按原逻辑对上层可见');

  /* ───── S6 二级守卫：本轮已存在上层审理动作 ───── */
  group('S6 二级守卫：本轮已存在上层审理动作（FIRST_PENDING）→ 撤回被拒');
  const u6 = await newUser();
  const s6 = await submit(u6.token, {
    regionPath,
    phone: u6.phone,
    certNo: `E2EW${stamp}C`,
    reason: 'E2E 二级守卫用例',
  });
  ok(s6.status === 200 || s6.status === 201, 'S6 提交成功', `status=${s6.status}`);
  const app6 = s6.body?.id;
  created.applicationIds.push(app6);
  eq(s6.body?.status, 'FIRST_PENDING', 'S6 提交后为 FIRST_PENDING（确认用的是新单）');
  // 人为注入一条上层审理留痕（模拟「上层已审理但状态仍在待处理」的异常态）
  const injected = await prisma.qualificationTransition.create({
    data: {
      applicationId: app6,
      fromStatus: 'FIRST_PENDING',
      toStatus: 'FIRST_PENDING',
      action: 'FIRST_REVIEW_PASS',
      actorId: agent.id,
      actorRole: 'AGENT',
      actorName: 'E2E 注入',
      reason: 'E2E 注入的上层审理留痕',
    },
  });
  created.injectedTransitionIds.push(injected.id);
  const wd6 = await call('DELETE', `/user/qualifications/${app6}`, { token: u6.token });
  eq(wd6.status, 400, '本轮已被上层审理 → 撤回被拒 400');
  // 反向对照：移除注入的审理留痕后，同一张单恢复可撤回（证明拦截确实由二级守卫生效，而非状态守卫）
  await prisma.qualificationTransition.delete({ where: { id: injected.id } });
  const wd6b = await call('DELETE', `/user/qualifications/${app6}`, { token: u6.token });
  ok(wd6b.status === 200 || wd6b.status === 201, '移除注入留痕后同一张单可撤回（对照组成立）', `status=${wd6b.status}`);

  /* ───── S7 历史曾被上层处理 → 撤回后仍对上层可见 ───── */
  group('S7 历史曾被上层驳回 → 重提（新轮次）→ 撤回 → 上层历史列表仍可见（留存审批留痕）');
  const u7 = await newUser();
  const s7 = await submit(u7.token, {
    regionPath,
    phone: u7.phone,
    certNo: `E2EW${stamp}D`,
    reason: 'E2E 历史留痕用例',
  });
  ok(s7.status === 200 || s7.status === 201, 'S7 提交成功', `status=${s7.status}`);
  const app7 = s7.body?.id;
  created.applicationIds.push(app7);
  eq(s7.body?.status, 'FIRST_PENDING', 'S7 提交后为 FIRST_PENDING（确认用的是新单）');
  const rej7 = await call('PATCH', `/agent/qualifications/${app7}/review`, {
    token: T.agent,
    body: { pass: false, note: '服务内容描述更详细一点' },
  });
  ok(rej7.status === 200 || rej7.status === 201, '代理商驳回成功（留下上层审批痕迹）', `status=${rej7.status}`);
  const rs7 = await call('POST', `/user/qualifications/${app7}/resubmit`, {
    token: u7.token,
    body: {
      reason: '已按意见补充服务内容描述：主营婚礼请柬、活动视觉与现场摄影，覆盖本市及周边区县。',
      serviceScopes: ['DESIGN', 'PHOTO'],
      regionPath,
      regionLabel: 'E2E 辖区',
      applicantName: 'E2E申请人',
      phone: u7.phone,
      certType: 'ID_CARD',
      certNo: `E2EW${stamp}D`,
      certExpire: '2030-12-31',
      attachments: ['/uploads/e2e-cert.png'],
    },
  });
  ok(rs7.status === 200 || rs7.status === 201, '驳回后重提成功（进入新轮次）', `status=${rs7.status}`);
  eq(rs7.body?.status, 'FIRST_PENDING', '重提后回到 FIRST_PENDING（新轮次尚未被审理）');
  const wd7 = await call('DELETE', `/user/qualifications/${app7}`, { token: u7.token });
  ok(wd7.status === 200 || wd7.status === 201, '新轮次未被审理 → 可撤回（轮次级判定，不因上一轮驳回而丧失撤回权）', `status=${wd7.status}`);
  const vAgent7 = await visibleTo('agent', T.agent, app7);
  ok(vAgent7.found, '历史曾被上层驳回 → 即便撤回，仍保留在上层列表（审批留痕不丢）');

  /* ───── S8 归属守卫 ───── */
  group('S8 归属守卫：非本人不可撤回他人申请');
  const u8 = await newUser();
  const s8 = await submit(u8.token, {
    regionPath,
    phone: u8.phone,
    certNo: `E2EW${stamp}E`,
    reason: 'E2E 归属守卫用例',
  });
  ok(s8.status === 200 || s8.status === 201, 'S8 提交成功', `status=${s8.status}`);
  const app8 = s8.body?.id;
  created.applicationIds.push(app8);
  const wd8 = await call('DELETE', `/user/qualifications/${app8}`, { token: T.other });
  eq(wd8.status, 404, '他人撤回 → 404（申请不存在或无权操作）');

  /* ───── 收尾 ───── */
  console.log(`\n════ 汇总：${pass} 通过 / ${fail} 失败 ════`);
  if (fail > 0) {
    console.log('失败项：');
    for (const f of failures) console.log(`  - ${f}`);
  }
}

try {
  await main();
} catch (e) {
  console.error('\n[FATAL]', e);
  fail += 1;
} finally {
  await cleanup();
  await prisma.$disconnect();
}
process.exit(fail > 0 ? 1 : 0);
