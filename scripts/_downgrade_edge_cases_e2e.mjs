/**
 * 角色降级管线 · 边界与回归补齐 E2E（复核报告 P12 缺失用例）
 *
 * 覆盖现有 `_qualification_downgrade_e2e.mjs` 未触及的场景：
 *  S8  非法 / 空 reason → 400
 *  S9  逐级降级 AGENT → SERVICE_PROVIDER → USER（两笔连续）
 *  S10 降级后可再次发起资格申请（§4.2.7 可逆性）与 RoleHistory 留痕
 *  S11 资产再分配完整性：钱包（含冻结额）+ 流水 / 下级 agentId / JOIN 受理人 / 待办 Message
 *  S12 驳回后重新发起（冻结解除 → 可再次提交）
 *  S13 接管人非活跃 → 400
 *  S14 受保护角色（ADMIN）不可被降级 → 403
 *
 * 防泄漏三件套：try/finally + SIGINT/SIGTERM 兜底 + 清理幂等；
 * 清理按【变更前采集的原始快照】还原，且清路由产生的阶段校验/流转/钱包/消息夹具。
 *
 * 用法：DATABASE_URL=... node scripts/_downgrade_edge_cases_e2e.mjs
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
const group = (name) => console.log(`\n── ${name} ──`);

async function call(method, url, { token, body } = {}) {
  const res = await fetch(`${BASE}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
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
const sign = (u) => jwtLib.sign({ sub: u.id, phone: u.phone ?? '' }, JWT_SECRET, { expiresIn: '2h' });

/* ───────── 夹具与清理 ───────── */
const userSnapshot = [];
const downgradeIds = [];
const fixture = { walletUserIds: [], messageIds: [], joinIds: [], subordinateIds: [] };
let cleaned = false;

async function remember(userId) {
  if (userSnapshot.some((s) => s.id === userId)) return;
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, regionPath: true, regionId: true, agentId: true },
  });
  if (u) userSnapshot.push(u);
}

async function purgeDowngrade(id) {
  await prisma.roleDowngradeStageCheck.deleteMany({ where: { applicationId: id } }).catch(() => {});
  await prisma.roleDowngradeTransition.deleteMany({ where: { applicationId: id } }).catch(() => {});
  await prisma.roleDowngradeApplication.deleteMany({ where: { id } }).catch(() => {});
}

async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  for (const id of downgradeIds) await purgeDowngrade(id);
  // 兜底：清掉被改动用户身上的残留降级单
  for (const s of userSnapshot) {
    const apps = await prisma.roleDowngradeApplication
      .findMany({ where: { userId: s.id }, select: { id: true } })
      .catch(() => []);
    for (const a of apps) await purgeDowngrade(a.id);
  }
  // 夹具清理（顺序：先删依赖）
  await prisma.agentWalletLog.deleteMany({ where: { refType: 'DOWNGRADE' } }).catch(() => {});
  for (const id of fixture.messageIds) await prisma.message.deleteMany({ where: { id } }).catch(() => {});
  for (const id of fixture.joinIds) await prisma.teamJoinApplication.deleteMany({ where: { id } }).catch(() => {});
  for (const id of fixture.walletUserIds) {
    await prisma.agentWallet.deleteMany({ where: { agentId: id } }).catch(() => {});
    await prisma.providerWallet.deleteMany({ where: { providerId: id } }).catch(() => {});
  }
  // 清除本轮测试产生的角色审计（DOWNGRADE / SUSPEND / RESTORE），避免跨轮累积干扰断言
  await prisma.roleHistory
    .deleteMany({
      where: {
        userId: { in: userSnapshot.map((s) => s.id) },
        action: { in: ['DOWNGRADE', 'SUSPEND', 'RESTORE'] },
      },
    })
    .catch(() => {});
  // 用户复位（含 agentId 上下级关系）
  for (const s of userSnapshot) {
    await prisma.user
      .update({
        where: { id: s.id },
        data: {
          role: s.role,
          regionPath: s.regionPath,
          agentId: s.agentId,
          // 仅在原本有辖区时回连；未关联的 disconnect 会抛 Record not found 导致复位静默失败
          ...(s.regionId ? { region: { connect: { id: s.regionId } } } : {}),
          suspendedAt: null,
          suspendedReason: null,
          pendingRoleChangeId: null,
        },
      })
      .catch((e) => console.warn(`[cleanup] 用户 ${s.id} 复位失败：${e?.meta?.cause ?? e?.message}`));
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
  if (!admin) throw new Error('缺少 ADMIN 夹具');

  const freeUsers = await prisma.user.findMany({
    where: { role: 'USER', status: 'ACTIVE', suspendedAt: null, regionPath: null, NOT: { id: 'dev_user_001' } },
    select: { id: true, phone: true, role: true, regionPath: true },
    take: 4,
    orderBy: { id: 'asc' },
  });
  if (freeUsers.length < 4) throw new Error(`需要 4 个空闲 USER，实得 ${freeUsers.length}`);

  for (const u of freeUsers) await remember(u.id);
  const T = { admin: sign(admin) };
  const setRole = (id, role) => prisma.user.update({ where: { id }, data: { role } });

  /* ═══ S8 非法 / 空 reason ═══ */
  group('S8 非法 / 空 reason → 400');
  {
    const u = freeUsers[0];
    await setRole(u.id, 'SERVICE_PROVIDER');
    const tu = sign(u);
    const empty = await call('POST', '/user/downgrades', {
      token: tu,
      body: { targetRole: 'USER', reason: '', toAdmin: true },
    });
    eq(empty.status, 400, '空 reason 被拒（400）');
    const bad = await call('POST', '/user/downgrades', {
      token: tu,
      body: { targetRole: 'USER', reason: 'NOT_A_REASON', toAdmin: true },
    });
    eq(bad.status, 400, '非法 reason 枚举被拒（400）');
    const missing = await call('POST', '/user/downgrades', {
      token: tu,
      body: { targetRole: 'USER', toAdmin: true },
    });
    eq(missing.status, 400, '缺失 reason 被拒（400）');
  }

  /* ═══ S9 逐级降级 AGENT → SP → USER ═══ */
  group('S9 逐级降级 AGENT → SERVICE_PROVIDER → USER');
  {
    const u = freeUsers[1];
    await setRole(u.id, 'AGENT');
    // 第一级：AGENT → SERVICE_PROVIDER
    const r1 = await call('POST', '/admin/downgrades', {
      token: T.admin,
      body: { userId: u.id, targetRole: 'SERVICE_PROVIDER', reason: 'TRANSFER', toAdmin: true },
    });
    ok(r1.status >= 200 && r1.status < 300, '第一级发起 2xx', `status=${r1.status}`);
    if (r1.body?.id) {
      downgradeIds.push(r1.body.id);
      const rv1 = await call('POST', `/admin/downgrades/${r1.body.id}/review`, {
        token: T.admin,
        body: { decision: 'PASS' },
      });
      ok(rv1.status >= 200 && rv1.status < 300, '第一级审核通过 2xx', `status=${rv1.status}`);
      eq((await prisma.user.findUnique({ where: { id: u.id }, select: { role: true } }))?.role, 'SERVICE_PROVIDER', '第一级落地为 SERVICE_PROVIDER');
    }
    // 第二级：SERVICE_PROVIDER → USER
    const r2 = await call('POST', '/admin/downgrades', {
      token: T.admin,
      body: { userId: u.id, targetRole: 'USER', reason: 'CLOSURE', toAdmin: true },
    });
    ok(r2.status >= 200 && r2.status < 300, '第二级发起 2xx', `status=${r2.status}`);
    if (r2.body?.id) {
      downgradeIds.push(r2.body.id);
      const rv2 = await call('POST', `/admin/downgrades/${r2.body.id}/review`, {
        token: T.admin,
        body: { decision: 'PASS' },
      });
      ok(rv2.status >= 200 && rv2.status < 300, '第二级审核通过 2xx', `status=${rv2.status}`);
      eq((await prisma.user.findUnique({ where: { id: u.id }, select: { role: true } }))?.role, 'USER', '第二级落地为 USER');
      const hist = await prisma.roleHistory.findMany({
        where: { userId: u.id, action: 'DOWNGRADE' },
        orderBy: { createdAt: 'asc' },
        select: { fromRole: true, toRole: true },
      });
      eq(hist.length, 2, '逐级降级落 2 条 DOWNGRADE 审计');
      eq(`${hist[0]?.fromRole}→${hist[0]?.toRole}`, 'AGENT→SERVICE_PROVIDER', '第一级审计路径正确');
      eq(`${hist[1]?.fromRole}→${hist[1]?.toRole}`, 'SERVICE_PROVIDER→USER', '第二级审计路径正确');
    }
  }

  /* ═══ S10 降级后可再次发起资格申请（§4.2.7 可逆性）═══ */
  group('S10 降级后可再次发起资格申请（可逆性）');
  {
    const u = freeUsers[1]; // S9 结束为 USER
    const q = await call('POST', '/user/qualifications', {
      token: sign(u),
      body: {
        kind: 'provider',
        reason: 'E2E：降级后重新申请资格',
        regionPath: '65/6501/650102',
        serviceScopes: ['DESIGN'],
        applicantName: 'E2E 降级复申',
        phone: '13900002222',
        certType: 'ID_CARD',
        certNo: 'E2E-DOWNGRADE-REAPPLY',
        certExpire: '2030-12-31',
        attachments: ['https://example.com/e2e-cert.png'],
      },
    });
    ok(q.status >= 200 && q.status < 300, '降级后可再次发起资格申请 2xx', `status=${q.status} body=${String(JSON.stringify(q.body)).slice(0, 220)}`);
    if (q.body?.id) await prisma.qualificationApplication.deleteMany({ where: { id: q.body.id } }).catch(() => {});
  }

  /* ═══ S11 资产再分配完整性 ═══ */
  group('S11 资产再分配：钱包（含冻结额）/ 下级 / JOIN 受理人 / 待办 Message');
  {
    const target = freeUsers[2];
    const succ = freeUsers[3];
    await setRole(target.id, 'AGENT');
    await setRole(succ.id, 'AGENT');
    // 夹具：代理商钱包（余额 + 冻结额）、下级成员、JOIN 待审、一审待办
    await prisma.agentWallet.upsert({
      where: { agentId: target.id },
      create: { agentId: target.id, balance: 1000, frozen: 500, totalIncome: 1000 },
      update: { balance: 1000, frozen: 500 },
    });
    fixture.walletUserIds.push(target.id, succ.id);
    const sub = freeUsers[1]; // S9 结束后已降为 USER，复用为下级成员
    await remember(sub.id);
    await prisma.user.update({ where: { id: sub.id }, data: { agentId: target.id } });
    fixture.subordinateIds.push(sub.id);
    const join = await prisma.teamJoinApplication.create({
      data: { userId: sub.id, orgType: 'AGENT', orgId: target.id, reason: 'E2E 夹具', status: 'PENDING' },
    });
    await prisma.teamJoinApplication.update({ where: { id: join.id }, data: { reviewerId: target.id } });
    fixture.joinIds.push(join.id);
    const msg = await prisma.message.create({
      data: {
        type: 'NOTICE',
        scope: 'USER',
        recipientId: target.id,
        title: 'E2E 夹具待办',
        content: '降级再分配验证',
        status: 'PUBLISHED',
        authorRole: 'ADMIN',
        bizType: 'QUALIFICATION_FIRST',
        bizId: join.id,
      },
    });
    fixture.messageIds.push(msg.id);

    const r = await call('POST', '/admin/downgrades', {
      token: T.admin,
      body: { userId: target.id, targetRole: 'USER', reason: 'CLOSURE', successorId: succ.id },
    });
    ok(r.status >= 200 && r.status < 300, '发起降级（指定接管人）2xx', `status=${r.status}`);
    if (r.body?.id) {
      downgradeIds.push(r.body.id);
      const rv = await call('POST', `/admin/downgrades/${r.body.id}/review`, {
        token: T.admin,
        body: { decision: 'PASS' },
      });
      ok(rv.status >= 200 && rv.status < 300, '审核通过 2xx', `status=${rv.status}`);

      const srcWallet = await prisma.agentWallet.findUnique({ where: { agentId: target.id } });
      const dstWallet = await prisma.agentWallet.findUnique({ where: { agentId: succ.id } });
      ok((srcWallet?.balance ?? 0) === 0 && (srcWallet?.frozen ?? 0) === 0, '原账户钱包余额与冻结额已清零', `balance=${srcWallet?.balance} frozen=${srcWallet?.frozen}`);
      ok((dstWallet?.balance ?? 0) === 1000 && (dstWallet?.frozen ?? 0) === 500, '接管人承接余额与冻结额（复核 P5）', `balance=${dstWallet?.balance} frozen=${dstWallet?.frozen}`);
      const logs = await prisma.agentWalletLog.findMany({ where: { refType: 'DOWNGRADE', refId: r.body.id } });
      eq(logs.length, 2, '资金迁移落 2 条流水（转出/承接）');
      ok(logs.some((l) => l.amount < 0) && logs.some((l) => l.amount > 0), '流水含转出与承接双向金额');

      const afterSub = await prisma.user.findUnique({ where: { id: sub.id }, select: { agentId: true } });
      eq(afterSub?.agentId, succ.id, '下级成员 agentId 已转移给接管人');
      const afterJoin = await prisma.teamJoinApplication.findUnique({ where: { id: join.id }, select: { reviewerId: true } });
      eq(afterJoin?.reviewerId, succ.id, 'JOIN 受理人已转移给接管人');
      const afterMsg = await prisma.message.findUnique({ where: { id: msg.id }, select: { recipientId: true } });
      eq(afterMsg?.recipientId, succ.id, '在途待办 Message 已转移给接管人（复核 P7）');

      const detail = await call('GET', `/admin/downgrades/${r.body.id}`, { token: T.admin });
      ok(Array.isArray(detail.body?.stageChecks) && detail.body.stageChecks.length > 0, '详情下发阶段校验（复核 P8）', `stageChecks=${detail.body?.stageChecks?.length}`);
    }
  }

  /* ═══ S12 驳回后重新发起 ═══ */
  group('S12 驳回后重新发起（冻结解除后可再提交）');
  {
    const u = freeUsers[0];
    await prisma.user.update({ where: { id: u.id }, data: { agentId: null } });
    await setRole(u.id, 'SERVICE_PROVIDER');
    const r1 = await call('POST', '/admin/downgrades', {
      token: T.admin,
      body: { userId: u.id, targetRole: 'USER', reason: 'VOLUNTARY', toAdmin: true },
    });
    if (r1.body?.id) {
      downgradeIds.push(r1.body.id);
      const rej = await call('POST', `/admin/downgrades/${r1.body.id}/review`, {
        token: T.admin,
        body: { decision: 'REJECT', note: 'E2E：暂不同意，材料待补' },
      });
      ok(rej.status >= 200 && rej.status < 300, '驳回 2xx', `status=${rej.status}`);
      const after = await prisma.user.findUnique({ where: { id: u.id }, select: { suspendedAt: true } });
      ok(!after?.suspendedAt, '驳回后冻结解除');
      const r2 = await call('POST', '/admin/downgrades', {
        token: T.admin,
        body: { userId: u.id, targetRole: 'USER', reason: 'VOLUNTARY', toAdmin: true },
      });
      ok(r2.status >= 200 && r2.status < 300, '驳回后可重新发起 2xx', `status=${r2.status}`);
      if (r2.body?.id) {
        downgradeIds.push(r2.body.id);
        // 释放该账户（供后续 S13 复用），同时验证第二笔可正常驳回
        await call('POST', `/admin/downgrades/${r2.body.id}/review`, {
          token: T.admin,
          body: { decision: 'REJECT', note: 'E2E：释放夹具' },
        });
      }
    } else {
      ok(false, '驳回场景建单失败', `status=${r1.status}`);
    }
  }

  /* ═══ S13 接管人非活跃 ═══ */
  group('S13 接管人非活跃 → 400');
  {
    const u = freeUsers[0]; // 当前 SERVICE_PROVIDER
    const inactive = freeUsers[3]; // 曾为 AGENT
    await prisma.user.update({ where: { id: inactive.id }, data: { status: 'DISABLED' } });
    await remember(inactive.id);
    const r = await call('POST', '/admin/downgrades', {
      token: T.admin,
      body: { userId: u.id, targetRole: 'USER', reason: 'TRANSFER', successorId: inactive.id },
    });
    eq(r.status, 400, '接管人非活跃被拒（400）');
    await prisma.user.update({ where: { id: inactive.id }, data: { status: 'ACTIVE' } }).catch(() => {});
  }

  /* ═══ S14 受保护角色不可降级 ═══ */
  group('S14 受保护角色（ADMIN）不可被降级 → 403');
  {
    const r = await call('POST', '/admin/downgrades', {
      token: T.admin,
      body: { userId: admin.id, targetRole: 'USER', reason: 'TRANSFER', toAdmin: true },
    });
    eq(r.status, 403, 'ADMIN 账户发起降级被拒（403，复核 P2）');
    const still = await prisma.user.findUnique({ where: { id: admin.id }, select: { role: true } });
    eq(still?.role, 'ADMIN', 'ADMIN 角色未被撤销');
  }
}

try {
  await main();
} catch (e) {
  console.error('E2E 运行异常：', e?.message ?? e);
  fail += 1;
  failures.push(`运行异常：${e?.message ?? e}`);
} finally {
  await cleanup();
  await prisma.$disconnect();
}

console.log(`\n════════════════════════════════════════════`);
console.log(`结果：${pass} 通过 / ${fail} 失败`);
if (failures.length) {
  console.log('失败项：');
  for (const f of failures) console.log(`  - ${f}`);
}
console.log(`════════════════════════════════════════════`);
process.exit(fail ? 1 : 0);
