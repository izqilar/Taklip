/**
 * 角色降级管线（DOWNGRADE）端到端验证脚本。
 *
 * 覆盖：
 *  - 账户聚合（升级后原申请仍按 userId 可见）
 *  - 降级发起冻结（suspendedAt 置位、status=DOWNGRADE_PENDING）
 *  - 冻结闸门（冻结期禁止发起新资格申请 → 400）
 *  - 幂等（仅允许一笔在途降级单 → 重复发起 400）
 *  - 审核驳回（解除冻结、角色维持、status=REJECTED）
 *  - 资产再分配（模板 authorId 转移到接管人）
 *  - 违纪直执（reason=DISCIPLINE 由总台代位发起、跳过用户确认）
 *
 * 防泄漏三件套：try/finally + SIGINT/SIGTERM 兜底 + 清理幂等。
 *
 * 用法：node scripts/_qualification_downgrade_e2e.mjs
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

const created = { downgradeIds: [], templateIds: [], appIds: [], users: [] };
let cleaned = false;
async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  for (const id of created.appIds) {
    await prisma.qualificationApplication.deleteMany({ where: { id } }).catch(() => {});
  }
  for (const id of created.templateIds) {
    await prisma.template.deleteMany({ where: { id } }).catch(() => {});
  }
  for (const id of created.downgradeIds) {
    await prisma.roleDowngradeTransition.deleteMany({ where: { applicationId: id } }).catch(() => {});
    await prisma.roleDowngradeApplication.deleteMany({ where: { id } }).catch(() => {});
  }
  for (const u of created.users) {
    await prisma.user
      .update({
        where: { id: u.id },
        data: { role: u.role, suspendedAt: null, suspendedReason: null, pendingRoleChangeId: null },
      })
      .catch(() => {});
  }
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    await cleanup();
    await prisma.$disconnect();
    process.exit(130);
  });
}

async function main() {
  const admin = await prisma.user.findFirst({ where: { role: 'ADMIN', status: 'ACTIVE' } });
  const agent = await prisma.user.findFirst({
    where: { role: 'AGENT', status: 'ACTIVE', regionPath: { not: null } },
  });
  const frees = await prisma.user.findMany({
    where: { role: 'USER', status: 'ACTIVE', phone: { not: null } },
    select: { id: true, phone: true, role: true, suspendedAt: true },
    take: 5,
  });
  if (!admin) throw new Error('缺少 ACTIVE 的 ADMIN');
  if (frees.length < 2) throw new Error(`需要至少 2 个空闲 USER，当前 ${frees.length} 个`);
  const [u1, u2] = frees;
  const regionPath = agent?.regionPath ?? '650000';
  const T = { admin: sign(admin), u1: sign(u1), u2: sign(u2) };
  created.users.push({ id: u1.id, role: 'USER' }, { id: u2.id, role: 'USER' });

  /* ───── 账户聚合：升级后原申请仍可见 ───── */
  group('S1 账户聚合（升级后原申请按 userId 仍可见）');
  const app = await prisma.qualificationApplication.create({
    data: { userId: u1.id, kind: 'provider', status: 'FIRST_PENDING', regionPath, code: `E2E${Date.now()}`, reason: 'E2E 聚合验证' },
  });
  created.appIds.push(app.id);
  // 模拟「升级」：将 u1 提升为服务商（绕过完整 SETTLE 管线，聚焦点为降级 + 归属可见性）
  await prisma.user.update({ where: { id: u1.id }, data: { role: 'SERVICE_PROVIDER' } });
  created.users[0].role = 'SERVICE_PROVIDER';
  const mine = await call('GET', '/user/qualifications', { token: T.u1 });
  ok(mine.status === 200, 'GET /user/qualifications 200', `status=${mine.status}`);
  const ids = (mine.body ?? []).map((x) => x.id);
  ok(ids.includes(app.id), '升级为 SP 后，原以 USER 提交的申请仍可见（账户聚合）');

  /* ───── 降级发起 + 冻结 ───── */
  group('S2 降级发起冻结');
  const submit = await call('POST', '/user/downgrades', {
    token: T.u1,
    body: { targetRole: 'USER', reason: 'VOLUNTARY', toAdmin: true },
  });
  ok(submit.status === 201 || submit.status === 200, '发起自愿降级 2xx', `status=${submit.status}`);
  const dgId = submit.body?.id;
  created.downgradeIds.push(dgId);
  eq(submit.body?.status, 'DOWNGRADE_PENDING', '降级单状态=DOWNGRADE_PENDING');
  const u1after = await prisma.user.findUnique({ where: { id: u1.id }, select: { suspendedAt: true } });
  ok(!!u1after.suspendedAt, '账户已被冻结（suspendedAt 置位）');

  /* ───── 冻结闸门 ───── */
  group('S3 冻结闸门（禁止发起新资格申请）');
  const blocked = await call('POST', '/user/qualifications', {
    token: T.u1,
    body: { kind: 'provider', reason: 'E2E', serviceScopes: ['DESIGN'], regionPath },
  });
  eq(blocked.status, 400, '冻结期发起新资格申请被拒（400）');

  /* ───── 幂等 ───── */
  group('S4 幂等（仅一笔在途降级单）');
  const dup = await call('POST', '/user/downgrades', {
    token: T.u1,
    body: { targetRole: 'USER', reason: 'VOLUNTARY', toAdmin: true },
  });
  eq(dup.status, 400, '重复发起降级被拒（400）');

  /* ───── 审核驳回（解除冻结） ───── */
  group('S5 审核驳回');
  const reject = await call('POST', `/admin/downgrades/${dgId}/review`, {
    token: T.admin,
    // 驳回须写明原因（对齐 DOWNGRADE_REVIEW_REJECT.reasonRequired=true）
    body: { decision: 'REJECT', note: 'E2E：材料不足，暂不同意降级' },
  });
  ok(reject.status === 200 || reject.status === 201, '驳回审核 2xx', `status=${reject.status}`);
  const u1rej = await prisma.user.findUnique({
    where: { id: u1.id },
    select: { role: true, suspendedAt: true },
  });
  eq(u1rej.role, 'SERVICE_PROVIDER', '驳回后角色维持原值（仍为 SP）');
  ok(!u1rej.suspendedAt, '驳回后冻结解除（suspendedAt 清空）');
  eq(reject.body?.status, 'REJECTED', '降级单状态=REJECTED');

  /* ───── 资产再分配（接管人转移） ───── */
  group('S6 资产再分配（模板归属转移给接管人）');
  await prisma.user.update({ where: { id: u2.id }, data: { role: 'AGENT' } });
  created.users[1].role = 'AGENT';
  const tpl = await prisma.template.create({
    data: {
      name: 'E2E 再分配模板',
      category: 'DESIGN',
      tags: ['e2e'],
      schema: { pages: [] },
      authorId: u2.id,
      status: 'APPROVED',
    },
  });
  created.templateIds.push(tpl.id);
  const reAssign = await call('POST', '/user/downgrades', {
    token: T.u2,
    body: { targetRole: 'USER', reason: 'TRANSFER', successorId: u1.id },
  });
  ok(reAssign.status === 201 || reAssign.status === 200, 'AGENT 发起降级并指定接管人 2xx', `status=${reAssign.status}`);
  const dgId2 = reAssign.body?.id;
  created.downgradeIds.push(dgId2);
  const passReview = await call('POST', `/admin/downgrades/${dgId2}/review`, {
    token: T.admin,
    body: { decision: 'PASS' },
  });
  ok(passReview.status === 200 || passReview.status === 201, '审核通过 2xx', `status=${passReview.status}`);
  const u2after = await prisma.user.findUnique({ where: { id: u2.id }, select: { role: true, suspendedAt: true } });
  eq(u2after.role, 'USER', '降级通过后角色撤销为 USER');
  ok(!u2after.suspendedAt, '降级通过后冻结解除');
  const tplAfter = await prisma.template.findUnique({ where: { id: tpl.id }, select: { authorId: true } });
  eq(tplAfter.authorId, u1.id, '模板归属已转移到接管人 u1');

  /* ───── 违纪直执（总台代位，跳过用户确认） ───── */
  group('S7 违纪直执（总台代位发起 + 通过即撤销）');
  const disc = await call('POST', '/admin/downgrades', {
    token: T.admin,
    body: { userId: u1.id, targetRole: 'USER', reason: 'DISCIPLINE', toAdmin: true },
  });
  ok(disc.status === 201 || disc.status === 200, '总台代位发起违纪降级 2xx', `status=${disc.status}`);
  const dgId3 = disc.body?.id;
  created.downgradeIds.push(dgId3);
  ok(!!disc.body?.frozenAt, '违纪降级发起即冻结');
  const discReview = await call('POST', `/admin/downgrades/${dgId3}/review`, {
    token: T.admin,
    body: { decision: 'PASS' },
  });
  ok(discReview.status === 200 || discReview.status === 201, '违纪降级审核通过 2xx', `status=${discReview.status}`);
  const u1final = await prisma.user.findUnique({ where: { id: u1.id }, select: { role: true } });
  eq(u1final.role, 'USER', '违纪降级通过后 u1 角色撤销为 USER');

  console.log(`\n结果：通过 ${pass} · 失败 ${fail}`);
  if (failures.length) {
    console.log('失败项：');
    for (const f of failures) console.log(`  - ${f}`);
  }
}

try {
  await main();
} catch (e) {
  console.error('E2E 运行异常：', e?.message ?? e);
  fail += 1;
} finally {
  await cleanup();
  await prisma.$disconnect();
}
process.exit(fail === 0 ? 0 : 1);
