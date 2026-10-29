/**
 * SETTLE 入驻管线 —— 「编辑原申请内容并重新提交」（就地复活）端到端验证脚本。
 *
 * 业务痛点：用户申请「服务商入驻」被区域代理商驳回后，仅能查看驳回意见、无法编辑原内容、
 * 状态机无修改入口，导致业务卡死无法流转。本端点 `POST /api/user/qualifications/:id/resubmit`
 * 在**原单**上合并更新可编辑字段并走 RESUBMIT 流转回 FIRST_PENDING（不新建申请）。
 *
 * 覆盖：
 *  - 主链路：提交 → 代理商驳回（意见「服务内容描述更详细一点」）→ 原单编辑内容 + 补充附件 → 重提 →
 *    状态回 FIRST_PENDING、内容已更新、仍为同一申请单、RESUBMIT 流转留痕、补充资料落 attachments。
 *  - 局部更新：仅补充附件（不传 reason），reason 保持上次编辑值。
 *  - 状态守卫：审核中（FIRST_PENDING）不可再次重提 → 400。
 *  - 归属守卫：非本人申请重提 → 404（申请不存在）。
 *  - 双向闭环：上层角色（ADMIN 代位）可驱动下层被驳回事务的重提，验证 allowedRoles 含 ADMIN/AGENT。
 *
 * 防泄漏三件套：① try/finally 清理；② SIGINT/SIGTERM 兜底；③ 清理幂等。
 *
 * 用法：node scripts/_qualification_resubmit_e2e.mjs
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
const created = { applicationIds: [], userIds: [] };
let cleaned = false;

async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try {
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

/* ══════════ 主体 ══════════ */
async function main() {
  // —— 准备账号 ——
  const admin = await prisma.user.findFirst({ where: { role: 'ADMIN', status: 'ACTIVE' } });
  const agent = await prisma.user.findFirst({
    where: { role: 'AGENT', status: 'ACTIVE', regionPath: { not: null } },
  });
  if (!admin || !agent) throw new Error('测试账号不足（需要 ACTIVE 的 ADMIN / AGENT(有辖区)）');

  // 新建一个独立测试用户（避免污染既有账号 / 与运行中的大 E2E 互相干扰）
  const ownerPhone = `139${String(Date.now()).slice(-8)}`; // 11 位、跨运行唯一
  const owner = await prisma.user.create({
    data: { phone: ownerPhone, role: 'USER', status: 'ACTIVE' },
  });
  created.userIds.push(owner.id);
  // 第二个普通用户，用于验证归属守卫（非本人）
  const otherPhone = `138${String(Date.now()).slice(-8)}`;
  const other = await prisma.user.create({
    data: { phone: otherPhone, role: 'USER', status: 'ACTIVE' },
  });
  created.userIds.push(other.id);

  const T = {
    admin: sign(admin),
    agent: sign(agent),
    owner: sign(owner),
    other: sign(other),
  };
  const regionPath = agent.regionPath;
  const certNo = `E2ER${Date.now().toString(36).toUpperCase()}`;
  const baseAttach = ['/uploads/e2e-cert.png'];
  const supplement1 = '/uploads/e2e-supplement-1.pdf';
  const supplement2 = '/uploads/e2e-supplement-2.docx';

  console.log(`  账号：owner=${ownerPhone} agent(辖区)=${regionPath}  certNo=${certNo}`);

  /* ───── 场景 1：提交 → 代理商驳回（复现业务卡死场景） ───── */
  group('S1 用户提交服务商入驻 → 区域代理商驳回（意见「服务内容描述更详细一点」）');
  const sub = await call('POST', '/user/qualifications', {
    token: T.owner,
    body: {
      kind: 'provider',
      reason: '我想入驻做设计服务',
      serviceScopes: ['DESIGN'],
      regionPath,
      regionLabel: 'E2E 辖区',
      applicantName: 'E2E申请人',
      phone: ownerPhone,
      certType: 'ID_CARD',
      certNo,
      certExpire: '2030-12-31',
      certLongTerm: false,
      issuer: 'E2E 发证机关',
      attachments: baseAttach,
    },
  });
  ok(sub.status === 201 || sub.status === 200, '提交申请成功', `status=${sub.status}`);
  const appId = sub.body?.id;
  created.applicationIds.push(appId);
  eq(sub.body?.status, 'FIRST_PENDING', '提交后状态为 FIRST_PENDING');

  // 区域代理商一审驳回（复现用户场景：意见「服务内容描述更详细一点」）
  const rejNote = '服务内容描述更详细一点';
  const rej = await call('PATCH', `/agent/qualifications/${appId}/review`, {
    token: T.agent,
    body: { pass: false, note: rejNote },
  });
  ok(rej.status === 200 || rej.status === 201, '代理商驳回成功', `status=${rej.status}`);
  eq(rej.body?.status, 'REJECTED', '驳回后状态 REJECTED（业务卡死点）');
  const rejRow = await prisma.qualificationApplication.findUnique({ where: { id: appId } });
  eq(rejRow.reviewNote, rejNote, '驳回意见已回填（用户可见，作为修改依据）');

  /* ───── 场景 2：原单编辑内容 + 补充附件 → 重提（就地复活，不新建）───── */
  group('S2 编辑原申请内容并补充附件 → 原单就地重提回 FIRST_PENDING');
  const detailBefore = await call('GET', `/user/qualifications/${appId}`, { token: T.owner });
  ok(detailBefore.status === 200, '重提前可读取原单详情', `status=${detailBefore.status}`);
  const detailedReason = '我司主营婚礼请柬 / 活动视觉设计，服务覆盖本区及邻近区县，附最新作品集与资质证明，请审核。';

  const rs2 = await call('POST', `/user/qualifications/${appId}/resubmit`, {
    token: T.owner,
    body: {
      reason: detailedReason,
      serviceScopes: ['DESIGN', 'PHOTO'],
      regionPath,
      regionLabel: 'E2E 辖区',
      applicantName: 'E2E申请人',
      phone: ownerPhone,
      certType: 'ID_CARD',
      certNo,
      certExpire: '2030-12-31',
      certLongTerm: false,
      issuer: 'E2E 发证机关',
      attachments: [...baseAttach, supplement1], // 合并：原资质 + 补充资料
    },
  });
  ok(rs2.status === 200 || rs2.status === 201, '原单编辑重提成功', `status=${rs2.status}`);
  eq(rs2.body?.id, appId, '仍为同一申请单（不新建）');
  eq(rs2.body?.status, 'FIRST_PENDING', '重提后状态回 FIRST_PENDING');
  eq(rs2.body?.reason, detailedReason, '申请说明已更新为更详细描述');
  const att2 = rs2.body?.attachments ?? [];
  ok(att2.includes(baseAttach[0]) && att2.includes(supplement1), '补充资料已并入 attachments', JSON.stringify(att2));

  // 流转留痕
  const tr2 = await prisma.qualificationTransition.findFirst({
    where: { applicationId: appId, action: 'RESUBMIT' },
  });
  ok(!!tr2, '重提落 RESUBMIT 流转记录');
  ok(!!tr2?.actorId && !!tr2?.actorRole, 'RESUBMIT 记录含操作人 / 角色（可追溯）');
  eq(tr2?.actorRole, 'USER', 'RESUBMIT 操作人角色为 USER（本人重提）');

  // DB 落地校验：原单记录确实被就地更新（非新行）
  const row2 = await prisma.qualificationApplication.findUnique({ where: { id: appId } });
  eq(row2.reason, detailedReason, 'DB 原单 reason 字段已就地更新');
  ok((row2.attachments ?? []).includes(supplement1), 'DB 原单 attachments 含补充资料');

  /* ───── 场景 3：状态守卫 —— 审核中不可重提 ───── */
  group('S3 状态守卫：审核中（FIRST_PENDING）再次重提 → 400');
  const guard1 = await call('POST', `/user/qualifications/${appId}/resubmit`, {
    token: T.owner,
    body: { reason: detailedReason, serviceScopes: ['DESIGN'], regionPath, attachments: [...baseAttach, supplement1] },
  });
  eq(guard1.status, 400, 'FIRST_PENDING 下重提被拒 400（仅 REJECTED/WITHDRAWN 可）');
  ok(
    String(guard1.body?.message ?? '').includes('仅被驳回') || String(guard1.body?.message ?? '').includes('驳回'),
    '400 文案明确提示需被驳回/已撤回',
  );

  /* ───── 场景 4：归属守卫 —— 非本人申请不可编辑重提 ───── */
  group('S4 归属守卫：非本人申请重提 → 404（申请不存在）');
  const guard2 = await call('POST', `/user/qualifications/${appId}/resubmit`, {
    token: T.other,
    body: { reason: detailedReason, serviceScopes: ['DESIGN'], regionPath, attachments: [...baseAttach, supplement1] },
  });
  eq(guard2.status, 404, '他人申请重提被拒 404（归属校验）');

  /* ───── 场景 5：再次驳回 → 仅补充附件（局部更新）───── */
  group('S5 再次驳回 → 仅补充附件（不传 reason，验证局部更新 + 补充入口）');
  await call('PATCH', `/agent/qualifications/${appId}/review`, { token: T.agent, body: { pass: false, note: '作品集请补充案例' } });
  const rejRow2 = await prisma.qualificationApplication.findUnique({ where: { id: appId } });
  eq(rejRow2.status, 'REJECTED', '二次驳回后状态 REJECTED');

  // 仅传 attachments（不传 reason/serviceScopes/...）→ 应沿用库内既有值
  const rs5 = await call('POST', `/user/qualifications/${appId}/resubmit`, {
    token: T.owner,
    body: { attachments: [...baseAttach, supplement1, supplement2] },
  });
  ok(rs5.status === 200 || rs5.status === 201, '仅补充附件重提成功', `status=${rs5.status}`);
  eq(rs5.body?.status, 'FIRST_PENDING', '补充资料后回到 FIRST_PENDING');
  eq(rs5.body?.reason, detailedReason, '未传 reason → 沿用上次编辑值（局部更新）');
  const att5 = rs5.body?.attachments ?? [];
  ok(
    att5.includes(baseAttach[0]) && att5.includes(supplement1) && att5.includes(supplement2),
    '附件含原有 + 两次补充（补充资料入口生效）',
    JSON.stringify(att5),
  );

  /* ───── 场景 6：状态守卫（再次）───── */
  group('S6 状态守卫复验：FIRST_PENDING 下重提 → 400');
  const guard3 = await call('POST', `/user/qualifications/${appId}/resubmit`, {
    token: T.owner,
    body: { reason: detailedReason, serviceScopes: ['DESIGN'], regionPath, attachments: att5 },
  });
  eq(guard3.status, 400, 'FIRST_PENDING 下重提再被拒 400');

  /* ───── 场景 7：双向闭环 —— 上层角色（ADMIN 代位）驱动下层被驳回事务重提 ───── */
  group('S7 双向闭环：ADMIN 代位重提下层被驳回事务（验证 allowedRoles 含上层角色）');
  await call('PATCH', `/agent/qualifications/${appId}/review`, { token: T.agent, body: { pass: false, note: '最终核实未通过' } });
  const rejRow3 = await prisma.qualificationApplication.findUnique({ where: { id: appId } });
  eq(rejRow3.status, 'REJECTED', '三次驳回后状态 REJECTED');

  const adminReason = '由管理总台代位补充资质后重提';
  const rs7 = await call('POST', `/user/qualifications/${appId}/resubmit`, {
    token: T.admin,
    body: {
      userId: owner.id, // ADMIN 代位：指定目标用户
      reason: adminReason,
      serviceScopes: ['DESIGN', 'PHOTO'],
      regionPath,
      regionLabel: 'E2E 辖区',
      applicantName: 'E2E申请人',
      phone: ownerPhone,
      certType: 'ID_CARD',
      certNo,
      certExpire: '2030-12-31',
      attachments: [...baseAttach, supplement1, supplement2],
    },
  });
  ok(rs7.status === 200 || rs7.status === 201, 'ADMIN 代位重提成功（上层角色具备相同编辑/重提能力）', `status=${rs7.status}`);
  eq(rs7.body?.status, 'FIRST_PENDING', '代位重提后状态回 FIRST_PENDING');
  eq(rs7.body?.reason, adminReason, '代位重提更新了申请说明');
  const tr7 = await prisma.qualificationTransition.findFirst({
    where: { applicationId: appId, action: 'RESUBMIT' },
    orderBy: { createdAt: 'desc' },
  });
  eq(tr7?.actorRole, 'ADMIN', 'RESUBMIT 记录操作人角色为 ADMIN（代位留痕）');

  // 收尾：把应用撤回到终态，释放「单一活跃申请」锁，便于环境回归
  await call('DELETE', `/user/qualifications/${appId}`, { token: T.owner }).catch(() => undefined);
  const finalRow = await prisma.qualificationApplication.findUnique({ where: { id: appId } });
  ok(finalRow.status === 'WITHDRAWN' || finalRow.status === 'REJECTED', '收尾：应用回到软终态（不残留 in-flight）', finalRow.status);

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
