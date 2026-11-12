/**
 * JOIN（加入团队）隧道 —— 「撤回 / 驳回后编辑原申请并重新提交」端到端验证脚本。
 *
 * 背景（本次修复的缺陷）：
 *   列表页「编辑」按钮外层曾有 `m.kind === 'SETTLE'` 门禁，JOIN 隧道的「已撤回」记录
 *   连置灰按钮都不渲染 → 用户看到的是「无编辑入口」，业务卡死。
 *
 * 本脚本钉死三处口径完全一致（按钮显隐 / 后端守卫 / 状态流转）：
 *  ① 可编辑状态集合 = { REJECTED, WITHDRAWN }（JOIN 与 SETTLE 同口径）
 *  ② 重提沿用原单据：同一 id、同一单号、团队关系不变，status 回 PENDING 重新进队列
 *  ③ 其余状态（PENDING 待接收 / APPROVED 已接收）重提 → 400；他人单 → 404
 *
 * 覆盖场景：
 *  S1 提交加入申请 → PENDING + 单号生成
 *  S2 撤回 → WITHDRAWN（软终态，单据保留）
 *  S3 撤回态单条详情可拉取（表单回填依赖此接口）
 *  S4 撤回态编辑内容后重提 → 同一 id / 同一单号 / status=PENDING / 内容已更新
 *  S5 状态守卫：PENDING（审核中）重提 → 400
 *  S6 状态守卫：APPROVED（已完结）重提 → 400
 *  S7 驳回态重提 → PENDING 且旧审批意见清空
 *  S8 归属守卫：他人重提 → 404
 *  S9 入参校验：空申请说明 → 400；目标团队不存在 → 404
 *  S10 跨隧道同口径：SETTLE 隧道 PENDING 重提同样 400（与 JOIN 一致）
 *
 * 防泄漏三件套：① try/finally 清理；② SIGINT/SIGTERM 兜底；③ 清理幂等。
 * 🔴 process.exit() 不执行 finally —— exit 必须移出 try/finally。
 *
 * 用法：node scripts/_join_resubmit_e2e.mjs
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

/* ══════════ 夹具与清理（幂等） ══════════ */
const created = { joinIds: [], qualIds: [], userIds: [] };
let cleaned = false;

async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try {
    for (const id of created.joinIds) {
      if (!id) continue;
      // U5 后 JOIN 每次流转同事务投影 FlowTicket（mirrorOnly）。删领域申请前先记住 ticketId，
      // 否则会留下「无领域真相」的孤儿镜像单，污染流转中心与后续 E2E 基线。
      const joinApp = await prisma.teamJoinApplication
        .findUnique({ where: { id }, select: { flowTicketId: true } })
        .catch(() => null);
      // 先删流转留痕（FK 为 ON DELETE RESTRICT，否则删主表会因外键约束失败）
      await prisma.teamJoinTransition.deleteMany({ where: { applicationId: id } }).catch(() => undefined);
      await prisma.teamJoinApplication.delete({ where: { id } }).catch(() => undefined);
      if (joinApp?.flowTicketId) {
        await prisma.flowTicket.deleteMany({ where: { id: joinApp.flowTicketId } }).catch(() => undefined);
      }
    }
    for (const id of created.qualIds) {
      if (!id) continue;
      const qualApp = await prisma.qualificationApplication
        .findUnique({ where: { id }, select: { flowTicketId: true } })
        .catch(() => null);
      await prisma.qualificationTransition.deleteMany({ where: { applicationId: id } });
      await prisma.qualificationStageCheck.deleteMany({ where: { applicationId: id } });
      const msgs = await prisma.message.findMany({ where: { bizId: id }, select: { id: true } });
      if (msgs.length) {
        await prisma.messageRead.deleteMany({ where: { messageId: { in: msgs.map((m) => m.id) } } });
      }
      await prisma.message.deleteMany({ where: { bizId: id } });
      await prisma.qualificationApplication.delete({ where: { id } }).catch(() => undefined);
      if (qualApp?.flowTicketId) {
        await prisma.flowTicket.deleteMany({ where: { id: qualApp.flowTicketId } }).catch(() => undefined);
      }
    }
    for (const uid of created.userIds) {
      await prisma.orgStaff.deleteMany({ where: { userId: uid } });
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

let seq = 0;
async function newUser(role = 'USER') {
  seq += 1;
  const phone = `139${String(Date.now()).slice(-6)}${String(seq).padStart(2, '0')}`;
  const u = await prisma.user.create({ data: { phone, role, status: 'ACTIVE' } });
  created.userIds.push(u.id);
  return { id: u.id, phone, token: sign(u) };
}

/** 流转记录是否按时间正序（TransitionTimeline 依赖正序，组件内部再倒序） */
function momentOrderOk(rows) {
  const ts = rows.map((r) => new Date(r.createdAt).getTime());
  return ts.every((v, i) => i === 0 || v >= ts[i - 1]);
}

/** 提交一份加入团队申请（字段与新建表单校验口径一致） */
async function submitJoin(token, { orgId, reason, regionPath = null, regionLabel = null }) {
  return call('POST', '/user/join-applications', {
    token,
    body: { orgType: 'PROVIDER', orgId, regionPath, regionLabel, reason },
  });
}

/* ══════════ 主体 ══════════ */
async function main() {
  // 目标团队：取一个 ACTIVE 的服务商（与 createJoinApplication 的层次校验同口径）
  const org = await prisma.user.findFirst({ where: { role: 'SERVICE_PROVIDER', status: 'ACTIVE' } });
  if (!org) throw new Error('测试账号不足（需要一个 ACTIVE 的 SERVICE_PROVIDER 作为目标团队）');
  const agent = await prisma.user.findFirst({
    where: { role: 'AGENT', status: 'ACTIVE', regionPath: { not: null } },
  });

  const owner = await newUser('USER');
  const other = await newUser('USER');
  console.log(`  账号：owner=${owner.phone} other=${other.phone} org=${org.id}`);

  /* ───── S1 提交 ───── */
  group('S1 用户提交加入团队申请 → PENDING + 单号生成');
  const s1 = await submitJoin(owner.token, { orgId: org.id, reason: 'E2E 初始申请说明：希望加入团队承接婚礼视觉设计' });
  ok(s1.status === 200 || s1.status === 201, '提交成功', `status=${s1.status}`);
  const appId = s1.body?.id;
  const appCode = s1.body?.code ?? null;
  created.joinIds.push(appId);
  eq(s1.body?.status, 'PENDING', '提交后状态 PENDING（待上层接收）');
  ok(!!appCode, '业务单号已生成', String(appCode));

  /* ───── S2 撤回 ───── */
  group('S2 发起人在上层未处理时撤回 → WITHDRAWN（软终态）');
  const wd = await call('DELETE', `/user/join-applications/${appId}`, { token: owner.token });
  ok(wd.status === 200 || wd.status === 201, '撤回成功', `status=${wd.status}`);
  const row2 = await prisma.teamJoinApplication.findUnique({ where: { id: appId } });
  eq(row2.status, 'WITHDRAWN', 'DB 状态 WITHDRAWN（未被物理删除）');

  /* ───── S3 撤回态详情（表单回填依赖） ───── */
  group('S3 撤回态可拉取单条详情（表单页据此预填原内容）');
  const d3 = await call('GET', `/user/join-applications/${appId}`, { token: owner.token });
  eq(d3.status, 200, '详情接口 200');
  eq(d3.body?.status, 'WITHDRAWN', '详情返回状态 WITHDRAWN');
  eq(d3.body?.code, appCode, '详情单号与列表一致（重提沿用原单号）');
  eq(d3.body?.orgId, org.id, '详情带回原目标团队（表单回填用）');

  /* ───── S4 撤回态编辑内容后重提 ───── */
  group('S4 撤回态编辑原申请内容后重新提交 → 沿用原单，状态回 PENDING');
  const newReason = 'E2E 修改后的申请说明：补充服务内容描述，主营婚礼请柬与活动视觉设计，可承接周边区县现场拍摄。';
  const rs = await call('POST', `/user/join-applications/${appId}/resubmit`, {
    token: owner.token,
    body: {
      orgType: 'PROVIDER',
      orgId: org.id,
      regionPath: agent?.regionPath ?? null,
      regionLabel: 'E2E 新辖区',
      reason: newReason,
    },
  });
  ok(rs.status === 200 || rs.status === 201, '重提成功', `status=${rs.status}`);
  eq(rs.body?.id, appId, '仍是同一申请单（未新建）');
  eq(rs.body?.code, appCode, '单号沿用原单');
  eq(rs.body?.status, 'PENDING', '重提后状态 PENDING（重新进入上层队列）');
  eq(rs.body?.duplicated, false, '非重复单');
  const row4 = await prisma.teamJoinApplication.findUnique({ where: { id: appId } });
  eq(row4.reason, newReason, '申请说明已按修改内容更新');
  eq(row4.regionLabel, 'E2E 新辖区', '所属区域已按修改内容更新');
  const count4 = await prisma.teamJoinApplication.count({ where: { userId: owner.id } });
  eq(count4, 1, '未产生重复申请单（单据数仍为 1）');

  /* ───── S5 状态守卫：PENDING（审核中）不可重提 ───── */
  group('S5 状态守卫：PENDING（上层待接收）不可重提 → 400');
  const rs5 = await call('POST', `/user/join-applications/${appId}/resubmit`, {
    token: owner.token,
    body: { reason: 'E2E 审核中尝试重提' },
  });
  eq(rs5.status, 400, '审核中重提 → 400（与前端按钮置灰一致）');

  /* ───── S6 状态守卫：APPROVED（已完结）不可重提 ───── */
  group('S6 状态守卫：APPROVED（已完结）不可重提 → 400');
  await prisma.teamJoinApplication.update({ where: { id: appId }, data: { status: 'APPROVED' } });
  const rs6 = await call('POST', `/user/join-applications/${appId}/resubmit`, {
    token: owner.token,
    body: { reason: 'E2E 已完结尝试重提' },
  });
  eq(rs6.status, 400, '已完结重提 → 400');

  /* ───── S7 驳回态重提 + 旧意见清空 ───── */
  group('S7 驳回态（REJECTED）重提 → PENDING 且旧审批意见清空');
  await prisma.teamJoinApplication.update({
    where: { id: appId },
    data: { status: 'REJECTED', reviewNote: '服务内容描述更详细一点', reviewedAt: new Date() },
  });
  const rs7 = await call('POST', `/user/join-applications/${appId}/resubmit`, {
    token: owner.token,
    body: { reason: 'E2E 已按意见补充服务内容描述：主营婚礼请柬、活动视觉与现场摄影，覆盖本市及周边区县。' },
  });
  ok(rs7.status === 200 || rs7.status === 201, '驳回态重提成功', `status=${rs7.status}`);
  eq(rs7.body?.status, 'PENDING', '重提后状态 PENDING');
  const row7 = await prisma.teamJoinApplication.findUnique({ where: { id: appId } });
  eq(row7.reviewNote, null, '旧审批意见已清空（避免在新一轮误导上层与申请人）');
  eq(row7.reviewedAt, null, '审批时间戳已重置');

  /* ───── S8 归属守卫 ───── */
  group('S8 归属守卫：他人重提 → 404');
  await prisma.teamJoinApplication.update({ where: { id: appId }, data: { status: 'WITHDRAWN' } });
  const rs8 = await call('POST', `/user/join-applications/${appId}/resubmit`, {
    token: other.token,
    body: { reason: 'E2E 他人越权重提' },
  });
  eq(rs8.status, 404, '他人重提 → 404（申请不存在或无权操作）');
  const d8 = await call('GET', `/user/join-applications/${appId}`, { token: other.token });
  eq(d8.status, 404, '他人查看详情 → 404');

  /* ───── S9 入参校验 ───── */
  group('S9 入参校验：空说明 → 400；目标团队不存在 → 404');
  const rs9a = await call('POST', `/user/join-applications/${appId}/resubmit`, {
    token: owner.token,
    body: { reason: '   ' },
  });
  eq(rs9a.status, 400, '空申请说明 → 400');
  const rs9b = await call('POST', `/user/join-applications/${appId}/resubmit`, {
    token: owner.token,
    body: { orgId: 'not-exist-org-id', reason: 'E2E 目标团队不存在' },
  });
  eq(rs9b.status, 404, '目标团队不存在 → 404');

  /* ───── S10 跨隧道同口径 ───── */
  group('S10 跨隧道同口径：SETTLE 隧道审核中重提同样 400');
  if (agent) {
    const u10 = await newUser('USER');
    const q10 = await call('POST', '/user/qualifications', {
      token: u10.token,
      body: {
        kind: 'provider',
        reason: 'E2E 跨隧道同口径校验',
        serviceScopes: ['DESIGN'],
        regionPath: agent.regionPath,
        regionLabel: 'E2E 辖区',
        applicantName: 'E2E申请人',
        phone: u10.phone,
        certType: 'ID_CARD',
        certNo: `E2EJ${Date.now().toString(36).toUpperCase()}`,
        certExpire: '2030-12-31',
        certLongTerm: false,
        issuer: 'E2E 发证机关',
        attachments: ['/uploads/e2e-cert.png'],
      },
    });
    const qid = q10.body?.id;
    created.qualIds.push(qid);
    eq(q10.body?.status, 'FIRST_PENDING', 'SETTLE 提交后 FIRST_PENDING');
    const rq = await call('POST', `/user/qualifications/${qid}/resubmit`, {
      token: u10.token,
      body: { reason: 'E2E 审核中尝试重提' },
    });
    eq(rq.status, 400, 'SETTLE 审核中（FIRST_PENDING）重提 → 400（与 JOIN 同口径）');
  } else {
    console.log('  · 跳过（无可用 AGENT 辖区账号）');
  }

  /* ───── S11 列表「查看进度」所需的状态机三件套 ───── */
  group('S11 详情接口返回与 SETTLE 同构的状态机数据（progress / stageChecks / transitions）');
  const d11 = await call('GET', `/user/join-applications/${appId}`, { token: owner.token });
  eq(d11.status, 200, '详情接口 200');
  ok('progress' in (d11.body ?? {}), '响应含 progress 字段（与 SETTLE 同构）');
  ok(Array.isArray(d11.body?.stageChecks), '响应含 stageChecks 数组');
  ok(Array.isArray(d11.body?.transitions), '响应含 transitions 数组');
  const acts11 = (d11.body?.transitions ?? []).map((x) => x.action);
  ok(acts11.includes('JOIN_SUBMIT'), '撤回单流转含 JOIN_SUBMIT（提交）', JSON.stringify(acts11));
  ok(acts11.includes('JOIN_WITHDRAW'), '撤回单流转含 JOIN_WITHDRAW（撤回）', JSON.stringify(acts11));
  const wd11 = (d11.body?.transitions ?? []).find((x) => x.action === 'JOIN_WITHDRAW');
  eq(wd11?.actorRole, 'USER', '撤回操作人角色 = USER（申请人本人）');

  // U5 后：流转记录来自 teamJoinTransition 真实留痕（不再由审计字段装配）。
  // 此处直接写入一条与管线同构的 JOIN_REJECT 流转记录，验证「详情接口读取真实留痕」这一读路径；
  // 驱动真实拒绝端点需 OrgAccess 守卫（E2E 不便构造），写一条同构记录即可钉死读路径口径。
  await prisma.teamJoinTransition.create({
    data: {
      applicationId: appId,
      fromStatus: 'PENDING',
      toStatus: 'REJECTED',
      action: 'JOIN_REJECT',
      actorId: org.id,
      actorRole: 'SERVICE_PROVIDER',
      actorName: 'E2E 团队',
      reason: '服务内容描述更详细一点',
      idempotencyKey: `JOIN_REJECT:e2e:${appId}`,
    },
  });
  const d11b = await call('GET', `/user/join-applications/${appId}`, { token: owner.token });
  const rev11 = (d11b.body?.transitions ?? []).find((x) => x.action === 'JOIN_REJECT');
  ok(!!rev11, '被拒绝后流转含 JOIN_REJECT', JSON.stringify((d11b.body?.transitions ?? []).map((x) => x.action)));
  eq(rev11?.reason, '服务内容描述更详细一点', '流转记录带回审批意见（供列表展示）');
  ok(!!rev11?.actorName, '流转记录带回操作人展示名', String(rev11?.actorName));
  eq(rev11?.actorRole, 'SERVICE_PROVIDER', '受理方角色 = SERVICE_PROVIDER（目标服务商团队）');
  ok(momentOrderOk(d11b.body?.transitions ?? []), '流转记录按时间正序（可直接交时间轴组件渲染）');

  /* ───── 汇总 ───── */
  console.log(`\n════ 结果：${pass} 通过 / ${fail} 失败 ════`);
  if (fail) {
    console.log('失败项：');
    for (const f of failures) console.log(`  · ${f}`);
  }
}

let exitCode = 0;
try {
  await main();
  exitCode = fail ? 1 : 0;
} catch (e) {
  console.error('\n[FATAL]', e?.message ?? e);
  exitCode = 1;
} finally {
  await cleanup();
  await prisma.$disconnect();
}
process.exit(exitCode);
