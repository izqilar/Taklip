/**
 * 角色降级管线 · 复核探针（边界/并发/越权/跨管线实证，用后完整还原）
 *
 * 覆盖：
 *  A 非法 targetRole（同级 / 更高层）→ 期望 400
 *  B 接管人不存在 → 期望 400
 *  C DISCIPLINE 缺接管人 → 期望 400
 *  D 并发双提交 → 期望仅 1 笔在途单，且落败方应为 4xx 而非 500
 *  E 并发双审核 → 期望仅执行一次，且落败方应为 4xx 而非 500
 *  F 区域 AGENT 审核辖区外降级单 → 期望 403（DataScope 生效）
 *  G 区域 AGENT 发起辖区外账户降级 → 期望 403
 *  H 交叉管线：冻结期被升级后，降级审核不应静默撤销新角色
 *
 * 防泄漏：try/finally + SIGINT/SIGTERM + 清理幂等；process.exit 移出 try/finally。
 * 清理按【变更前的原始快照】还原 role / regionPath / region 关联 / 冻结字段。
 *
 * 用法：DATABASE_URL=... node scripts/_downgrade_review_probe.mjs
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

const results = [];
function rec(id, label, okFlag, detail) {
  results.push({ id, label, ok: okFlag, detail });
  console.log(`  ${okFlag ? '✓' : '✗'} [${id}] ${label}${detail ? ` — ${detail}` : ''}`);
}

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

/** 原始快照（变更【前】采集，清理时据此还原，绝不被后续变更覆盖） */
const snapshot = [];
const appIds = [];
let cleaned = false;

async function remember(userId) {
  if (snapshot.some((s) => s.id === userId)) return;
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, regionPath: true, regionId: true },
  });
  if (u) snapshot.push(u);
}

async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  for (const id of appIds) {
    await prisma.roleDowngradeStageCheck.deleteMany({ where: { applicationId: id } }).catch(() => {});
    await prisma.roleDowngradeTransition.deleteMany({ where: { applicationId: id } }).catch(() => {});
    await prisma.roleDowngradeApplication.deleteMany({ where: { id } }).catch(() => {});
  }
  for (const s of snapshot) {
    // 兜底：清掉该用户所有残留降级单（含阶段校验，避免留下孤儿记录）
    const apps = await prisma.roleDowngradeApplication
      .findMany({ where: { userId: s.id }, select: { id: true } })
      .catch(() => []);
    for (const a of apps) {
      await prisma.roleDowngradeStageCheck.deleteMany({ where: { applicationId: a.id } }).catch(() => {});
      await prisma.roleDowngradeTransition.deleteMany({ where: { applicationId: a.id } }).catch(() => {});
      await prisma.roleDowngradeApplication.deleteMany({ where: { id: a.id } }).catch(() => {});
    }
    await prisma.user
      .update({
        where: { id: s.id },
        data: {
          role: s.role,
          regionPath: s.regionPath,
          region: s.regionId ? { connect: { id: s.regionId } } : { disconnect: true },
          suspendedAt: null,
          suspendedReason: null,
          pendingRoleChangeId: null,
        },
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
  const agentBazhou = await prisma.user.findFirst({ where: { role: 'AGENT', regionPath: '65/6528', status: 'ACTIVE' } });
  const userKashi = await prisma.user.findFirst({ where: { id: 'e2e_user_kashi_1' } });
  const freeUsers = await prisma.user.findMany({
    where: { role: 'USER', status: 'ACTIVE', suspendedAt: null, regionPath: null, NOT: { id: 'dev_user_001' } },
    select: { id: true, phone: true, role: true, regionPath: true },
    take: 3,
    orderBy: { id: 'asc' },
  });

  if (!admin) throw new Error('缺少 ADMIN');
  if (!agentBazhou) throw new Error('缺少辖区 65/6528 的 AGENT');
  if (!userKashi) throw new Error('缺少 e2e_user_kashi_1');
  if (freeUsers.length < 3) throw new Error(`并发用例需 3 个空闲 USER（无辖区），实得 ${freeUsers.length}`);

  for (const u of [...freeUsers, userKashi]) await remember(u.id);
  const T = { admin: sign(admin), agentBazhou: sign(agentBazhou) };

  /* ═══ A 非法 targetRole ═══ */
  console.log('\n── A 非法 targetRole（须严格低于 fromRole）──');
  {
    const u = freeUsers[0];
    await prisma.user.update({ where: { id: u.id }, data: { role: 'SERVICE_PROVIDER' } });
    const tu = sign(u);
    const same = await call('POST', '/user/downgrades', { token: tu, body: { targetRole: 'SERVICE_PROVIDER', reason: 'VOLUNTARY', toAdmin: true } });
    rec('A1', 'SP→SP（同级）应 400', same.status === 400, `status=${same.status}`);
    const higher = await call('POST', '/user/downgrades', { token: tu, body: { targetRole: 'AGENT', reason: 'VOLUNTARY', toAdmin: true } });
    rec('A2', 'SP→AGENT（更高层）应 400', higher.status === 400, `status=${higher.status}`);
  }

  /* ═══ B 接管人不存在 ═══ */
  console.log('\n── B 接管人不存在 ──');
  {
    const r = await call('POST', '/user/downgrades', {
      token: sign(freeUsers[0]),
      body: { targetRole: 'USER', reason: 'VOLUNTARY', successorId: 'not_exist_user_id' },
    });
    rec('B1', '接管人不存在应 400', r.status === 400, `status=${r.status}`);
  }

  /* ═══ C DISCIPLINE 缺接管人 ═══ */
  console.log('\n── C 违纪类缺接管人 ──');
  {
    const u = freeUsers[1];
    await prisma.user.update({ where: { id: u.id }, data: { role: 'SERVICE_PROVIDER' } });
    const r = await call('POST', '/admin/downgrades', {
      token: T.admin,
      body: { userId: u.id, targetRole: 'USER', reason: 'DISCIPLINE' }, // 不传 successorId / toAdmin
    });
    rec('C1', 'DISCIPLINE 缺接管人应 400', r.status === 400, `status=${r.status}`);
  }

  /* ═══ D 并发双提交 ═══ */
  console.log('\n── D 并发双提交（幂等 / 并发守卫）──');
  let concurAppId = null;
  {
    const u = freeUsers[2];
    await prisma.user.update({ where: { id: u.id }, data: { role: 'AGENT' } });
    const tu = sign(u);
    const [r1, r2] = await Promise.all([
      call('POST', '/user/downgrades', { token: tu, body: { targetRole: 'USER', reason: 'VOLUNTARY', toAdmin: true } }),
      call('POST', '/user/downgrades', { token: tu, body: { targetRole: 'USER', reason: 'VOLUNTARY', toAdmin: true } }),
    ]);
    const active = await prisma.roleDowngradeApplication.findMany({
      where: { userId: u.id, status: 'DOWNGRADE_PENDING' },
      select: { id: true },
    });
    const loser = [r1, r2].find((r) => r.status >= 500);
    rec(
      'D1',
      '并发双提交后仅 1 笔在途单',
      active.length === 1,
      `在途=${active.length} (r1=${r1.status}, r2=${r2.status})` + (loser ? ' | 落败方为 500（应为 4xx）' : ''),
    );
    if (active.length === 1) concurAppId = active[0].id;
    for (const a of active) appIds.push(a.id);
  }

  /* ═══ E 并发双审核 ═══ */
  console.log('\n── E 并发双审核（重复执行 / 500）──');
  if (concurAppId) {
    const [e1, e2] = await Promise.all([
      call('POST', `/admin/downgrades/${concurAppId}/review`, { token: T.admin, body: { decision: 'PASS' } }),
      call('POST', `/admin/downgrades/${concurAppId}/review`, { token: T.admin, body: { decision: 'PASS' } }),
    ]);
    const app = await prisma.roleDowngradeApplication.findUnique({ where: { id: concurAppId } });
    const trans = await prisma.roleDowngradeTransition.count({ where: { applicationId: concurAppId } });
    const no500 = e1.status < 500 && e2.status < 500;
    rec('E1', '并发双审核不产生 500（应为 4xx 幂等拒绝）', no500, `e1=${e1.status}, e2=${e2.status}`);
    rec('E2', '并发双审核后状态唯一为 APPROVED', app?.status === 'APPROVED', `status=${app?.status}`);
    rec('E3', '审核流转记录仅 1 条（无重复执行）', trans === 2, `transitions=${trans}（提交1 + 审核1 = 2 为期望）`);
  } else {
    rec('E1', '并发双审核（跳过：无可用在途单）', false, 'skip');
  }

  /* ═══ F 区域 AGENT 审核辖区外降级单 ═══ */
  console.log('\n── F 区域 AGENT 审核辖区外（DataScope 应拦截）──');
  {
    await prisma.user.update({ where: { id: userKashi.id }, data: { role: 'SERVICE_PROVIDER' } });
    const created = await call('POST', '/admin/downgrades', {
      token: T.admin,
      body: { userId: userKashi.id, targetRole: 'USER', reason: 'TRANSFER', toAdmin: true },
    });
    if (created.body?.id) {
      appIds.push(created.body.id);
      const rv = await call('POST', `/admin/downgrades/${created.body.id}/review`, {
        token: T.agentBazhou, // 巴州 AGENT（65/6528），目标在喀什（65/6531）→ 辖区外
        body: { decision: 'PASS' },
      });
      rec('F1', '辖区外 AGENT 审核应 403', rv.status === 403, `status=${rv.status}（201 表示越权放行）`);
    } else {
      rec('F1', '辖区外 AGENT 审核（跳过：建单失败）', false, `status=${created.status}`);
    }
  }

  /* ═══ G 区域 AGENT 发起辖区外账户降级 ═══ */
  console.log('\n── G 区域 AGENT 发起辖区外降级（DataScope 应拦截）──');
  {
    const u = freeUsers[1]; // 已是 SP，regionPath 为 null → 不在巴州辖区
    const r = await call('POST', '/admin/downgrades', {
      token: T.agentBazhou,
      body: { userId: u.id, targetRole: 'USER', reason: 'TRANSFER', toAdmin: true },
    });
    rec('G1', '辖区外 AGENT 发起降级应 403', r.status === 403, `status=${r.status}（201 表示越权放行）`);
    if (r.body?.id) appIds.push(r.body.id);
  }

  /* ═══ H 交叉管线：冻结期被升级 ═══ */
  console.log('\n── H 交叉管线（冻结期 SETTLE 落地升级 vs 降级审核）──');
  {
    const u = freeUsers[0]; // 当前 SP，且无在途降级单（A/B 用例均被 400 拒绝）
    const created = await call('POST', '/admin/downgrades', {
      token: T.admin,
      body: { userId: u.id, targetRole: 'USER', reason: 'TRANSFER', toAdmin: true },
    });
    if (created.body?.id) {
      appIds.push(created.body.id);
      // 模拟：冻结期间该账户的在途 SETTLE 审批通过 → role 被升级为 AGENT
      await prisma.user.update({ where: { id: u.id }, data: { role: 'AGENT' } });
      const rv = await call('POST', `/admin/downgrades/${created.body.id}/review`, {
        token: T.admin,
        body: { decision: 'PASS' },
      });
      const after = await prisma.user.findUnique({ where: { id: u.id }, select: { role: true } });
      rec(
        'H1',
        '冻结期被升级后，降级审核不应静默撤销新角色',
        after?.role === 'AGENT',
        `审核=${rv.status}, 最终 role=${after?.role}（=USER 表示静默撤销了刚落地的升级）`,
      );
    } else {
      rec('H1', '交叉管线用例（跳过：建单失败）', false, `status=${created.status}`);
    }
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n════ 探针汇总：${results.length - failed.length} 通过 / ${failed.length} 异常 ════`);
  if (failed.length) {
    console.log('异常项（即潜在缺陷，逐项对应复核报告）：');
    for (const f of failed) console.log(`  - [${f.id}] ${f.label} — ${f.detail}`);
  }
}

try {
  await main();
} catch (e) {
  console.error('探针运行异常：', e?.message ?? e);
} finally {
  await cleanup();
  await prisma.$disconnect();
}
process.exit(0);
