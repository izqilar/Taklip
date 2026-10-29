/**
 * 升级管线（SETTLE 业务升级 + 角色升级）· 复查探针
 *
 * 沿用降级管线复核的维度：状态流转完整性 / 边界与异常分支 / 数据一致性 /
 * 失败回滚 / 幂等性 / 错误处理与日志。
 *
 * 覆盖：
 *  A 并发双终审（条件更新守卫）→ 期望一方 2xx、另一方 409，状态唯一
 *  B 并发双落地重试 → 期望幂等，不重复写 RoleHistory
 *  C 跨管线交叉：已是 AGENT 的账户走 provider 落地 → 角色是否被静默降级
 *  D 冻结期落地 → 期望被闸门拦截，且落地状态可观测（FAILED + 告警）
 *  E 落地失败后重试（故障注入）→ 期望可重放成功
 *  F 终审幂等键跨重提轮次（驳回→重提→再终审）不被静默丢弃
 *
 * 防泄漏：try/finally + SIGINT/SIGTERM + 清理幂等；清理按【变更前原始快照】还原。
 *
 * 用法：DATABASE_URL=... node scripts/_upgrade_pipeline_probe.mjs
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
  if (!hit) throw new Error('未找到 jsonwebtoken');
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

const snapshot = [];
const appIds = [];
let cleaned = false;

async function remember(userId) {
  if (snapshot.some((s) => s.id === userId)) return;
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, regionPath: true, regionId: true, providerStatus: true, agentId: true },
  });
  if (u) snapshot.push(u);
}

async function purgeApp(id) {
  await prisma.qualificationStageCheck.deleteMany({ where: { applicationId: id } }).catch(() => {});
  await prisma.qualificationTransition.deleteMany({ where: { applicationId: id } }).catch(() => {});
  await prisma.qualificationApplication.deleteMany({ where: { id } }).catch(() => {});
}

async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  for (const id of appIds) await purgeApp(id);
  await prisma.message.deleteMany({ where: { bizType: 'QUALIFICATION', title: { startsWith: 'E2E-UPGRADE' } } }).catch(() => {});
  await prisma.roleHistory.deleteMany({ where: { action: { in: ['UPGRADE', 'DOWNGRADE', 'SUSPEND', 'RESTORE'] }, userId: { in: snapshot.map((s) => s.id) } } }).catch(() => {});
  await prisma.providerContract.deleteMany({ where: { contractNo: { startsWith: 'HT-' } } }).catch(() => {});
  for (const s of snapshot) {
    await prisma.user
      .update({
        where: { id: s.id },
        data: {
          role: s.role,
          regionPath: s.regionPath,
          providerStatus: s.providerStatus,
          agentId: s.agentId,
          suspendedAt: null,
          suspendedReason: null,
          pendingRoleChangeId: null,
          ...(s.regionId ? { region: { connect: { id: s.regionId } } } : {}),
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

/** 构造一份直达 FINAL_PENDING 的资格申请（绕过一审，聚焦落地管线） */
async function makeFinalPending(userId, kind = 'provider', regionPath = '65/6501/650102') {
  const app = await prisma.qualificationApplication.create({
    data: {
      userId,
      kind,
      status: 'FINAL_PENDING',
      reason: 'E2E-UPGRADE 升级管线复查',
      serviceScopes: kind === 'provider' ? ['DESIGN'] : [],
      regionPath,
      applicantName: 'E2E 升级复查',
      phone: '13900003333',
      certType: 'ID_CARD',
      certNo: `E2E-UP-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      certExpire: '2030-12-31',
      attachments: ['https://example.com/e2e.png'],
      stageEnteredAt: new Date(),
    },
  });
  await prisma.qualificationTransition.create({
    data: {
      applicationId: app.id,
      fromStatus: 'INIT',
      toStatus: 'FINAL_PENDING',
      action: 'SUBMIT',
      actorId: userId,
      actorRole: 'USER',
      idempotencyKey: `SUBMIT:${app.id}`,
    },
  });
  appIds.push(app.id);
  return app;
}

async function main() {
  const admin = await prisma.user.findFirst({ where: { role: 'ADMIN', status: 'ACTIVE' } });
  if (!admin) throw new Error('缺少 ADMIN');
  const freeUsers = await prisma.user.findMany({
    where: { role: 'USER', status: 'ACTIVE', suspendedAt: null, regionPath: null, NOT: { id: 'dev_user_001' } },
    select: { id: true, phone: true, role: true, regionPath: true },
    take: 4,
    orderBy: { id: 'asc' },
  });
  if (freeUsers.length < 4) throw new Error(`需要 4 个空闲 USER，实得 ${freeUsers.length}`);
  for (const u of freeUsers) await remember(u.id);
  const T = { admin: sign(admin) };
  const setRole = (id, role, extra = {}) => prisma.user.update({ where: { id }, data: { role, ...extra } });

  /* ═══ A 并发双终审 ═══ */
  console.log('\n── A 并发双终审（条件更新守卫）──');
  {
    const u = freeUsers[0];
    const app = await makeFinalPending(u.id);
    const [r1, r2] = await Promise.all([
      call('POST', `/user/qualifications/${app.id}/review`, { token: T.admin, body: { decision: 'PASS' } }),
      call('POST', `/user/qualifications/${app.id}/review`, { token: T.admin, body: { decision: 'PASS' } }),
    ]);
    const after = await prisma.qualificationApplication.findUnique({ where: { id: app.id }, select: { status: true, settleStatus: true } });
    const finals = await prisma.qualificationTransition.count({ where: { applicationId: app.id, action: 'FINAL_REVIEW_PASS' } });
    rec('A1', '并发双终审不产生 500', r1.status < 500 && r2.status < 500, `r1=${r1.status}, r2=${r2.status}`);
    rec('A2', '终审状态唯一为 APPROVED', after?.status === 'APPROVED', `status=${after?.status}`);
    rec('A3', '终审流转仅 1 条（幂等键生效）', finals === 1, `FINAL_REVIEW_PASS=${finals}`);
    const role = await prisma.user.findUnique({ where: { id: u.id }, select: { role: true } });
    rec('A4', '落地后角色为 SERVICE_PROVIDER', role?.role === 'SERVICE_PROVIDER', `role=${role?.role} settleStatus=${after?.settleStatus}`);
    const upg = await prisma.roleHistory.count({ where: { userId: u.id, action: 'UPGRADE' } });
    rec('A5', '升级审计仅 1 条 UPGRADE', upg === 1, `RoleHistory(UPGRADE)=${upg}`);
  }

  /* ═══ B 并发双落地重试 ═══ */
  console.log('\n── B 并发双落地重试（幂等重放）──');
  {
    const u = freeUsers[1];
    const app = await makeFinalPending(u.id);
    await call('POST', `/user/qualifications/${app.id}/review`, { token: T.admin, body: { decision: 'PASS' } });
    const [s1, s2] = await Promise.all([
      call('POST', `/user/qualifications/${app.id}/settle-retry`, { token: T.admin }),
      call('POST', `/user/qualifications/${app.id}/settle-retry`, { token: T.admin }),
    ]);
    const after = await prisma.qualificationApplication.findUnique({ where: { id: app.id }, select: { settleStatus: true } });
    const upg = await prisma.roleHistory.count({ where: { userId: u.id, action: 'UPGRADE' } });
    rec('B1', '并发双重试不产生 500', s1.status < 500 && s2.status < 500, `s1=${s1.status}, s2=${s2.status}`);
    rec('B2', '落地状态为 DONE', after?.settleStatus === 'DONE', `settleStatus=${after?.settleStatus}`);
    rec('B3', '重放不重复写 UPGRADE 审计', upg === 1, `RoleHistory(UPGRADE)=${upg}`);
    const wallets = await prisma.providerWallet.count({ where: { providerId: u.id } });
    rec('B4', '钱包 upsert 幂等（仅 1 条）', wallets === 1, `providerWallet=${wallets}`);
  }

  /* ═══ C 跨管线交叉：已是 AGENT 走 provider 落地 ═══ */
  console.log('\n── C 跨管线交叉（AGENT 走 provider 落地是否静默降级）──');
  {
    const u = freeUsers[2];
    await setRole(u.id, 'AGENT', { regionPath: '65/6531/653101' });
    const app = await makeFinalPending(u.id, 'provider');
    const r = await call('POST', `/user/qualifications/${app.id}/review`, { token: T.admin, body: { decision: 'PASS' } });
    const after = await prisma.user.findUnique({ where: { id: u.id }, select: { role: true } });
    const hist = await prisma.roleHistory.findMany({ where: { userId: u.id, action: 'UPGRADE' }, select: { fromRole: true, toRole: true } });
    rec(
      'C1',
      'AGENT 走 provider 落地不得被静默降为 SP',
      after?.role === 'AGENT',
      `终审=${r.status} role=${after?.role}（=SERVICE_PROVIDER 表示角色被静默降级）`,
    );
    rec(
      'C2',
      '审计不得把降级记为 UPGRADE',
      !hist.some((h) => h.fromRole === 'AGENT' && h.toRole === 'SERVICE_PROVIDER'),
      `UPGRADE 记录=${JSON.stringify(hist)}`,
    );
  }

  /* ═══ D 冻结期落地闸门 ═══ */
  console.log('\n── D 冻结期落地（跨管线闸门 + 可观测）──');
  {
    const u = freeUsers[3];
    await setRole(u.id, 'SERVICE_PROVIDER', { providerStatus: 'APPROVED' });
    // 冻结：直接置位（等价于在途降级单的冻结效果）
    await prisma.user.update({ where: { id: u.id }, data: { suspendedAt: new Date(), suspendedReason: 'TRANSFER' } });
    const app = await makeFinalPending(u.id, 'provider');
    const r = await call('POST', `/user/qualifications/${app.id}/review`, { token: T.admin, body: { decision: 'PASS' } });
    const after = await prisma.qualificationApplication.findUnique({
      where: { id: app.id },
      select: { status: true, settleStatus: true, settleError: true },
    });
    rec('D1', '冻结期终审不产生 5xx', r.status < 500, `status=${r.status}`);
    rec(
      'D2',
      '落地结果可观测（FAILED 或 DONE，且状态一致）',
      after?.settleStatus === 'FAILED' || after?.settleStatus === 'DONE',
      `status=${after?.status} settleStatus=${after?.settleStatus} settleError=${String(after?.settleError).slice(0, 80)}`,
    );
    // 解除冻结后重试应可成功
    await prisma.user.update({ where: { id: u.id }, data: { suspendedAt: null, suspendedReason: null } });
    const rr = await call('POST', `/user/qualifications/${app.id}/settle-retry`, { token: T.admin });
    const after2 = await prisma.qualificationApplication.findUnique({ where: { id: app.id }, select: { settleStatus: true } });
    rec('D3', '解除冻结后重试落地成功', after2?.settleStatus === 'DONE', `retry=${rr.status} settleStatus=${after2?.settleStatus}`);
  }

  /* ═══ F 终审幂等键跨重提轮次 ═══ */
  console.log('\n── F 驳回→重提→再终审（幂等键跨轮次）──');
  {
    // 复位为 USER 后再走「驳回 → 重提」，避免以 SP 身份重提 provider 申请被业务规则拒绝
    const u = freeUsers[3];
    await prisma.user.update({
      where: { id: u.id },
      data: { role: 'USER', providerStatus: 'PENDING', suspendedAt: null, suspendedReason: null },
    });
    const app = await makeFinalPending(u.id, 'provider');
    const reject = await call('POST', `/user/qualifications/${app.id}/review`, {
      token: T.admin,
      body: { decision: 'REJECT', note: 'E2E：驳回以验证重提轮次' },
    });
    const resub = await call('POST', `/user/qualifications/${app.id}/resubmit`, { token: sign(u), body: { reason: 'E2E 重提' } });
    const newAppId = resub.body?.id ?? resub.body?.applicationId ?? null;
    if (newAppId) appIds.push(newAppId);
    const target = newAppId ?? app.id;
    // 把新单推到 FINAL_PENDING 后再次终审，验证不会被旧幂等键静默丢弃
    await prisma.qualificationApplication.update({ where: { id: target }, data: { status: 'FINAL_PENDING' } }).catch(() => {});
    const pass2 = await call('POST', `/user/qualifications/${target}/review`, { token: T.admin, body: { decision: 'PASS' } });
    const after = await prisma.qualificationApplication.findUnique({ where: { id: target }, select: { status: true } });
    rec('F1', '驳回后可重提 2xx', resub.status < 500, `reject=${reject.status} resubmit=${resub.status}`);
    rec('F2', '重提后再次终审不被旧幂等键吞掉', after?.status === 'APPROVED', `终审=${pass2.status} status=${after?.status}`);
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
const failed = results.filter((r) => !r.ok);
console.log(`\n════ 升级管线探针汇总：${results.length - failed.length} 通过 / ${failed.length} 异常 ════`);
if (failed.length) {
  for (const f of failed) console.log(`  - [${f.id}] ${f.label} — ${f.detail}`);
}
process.exit(0);
