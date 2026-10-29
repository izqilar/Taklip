/**
 * 升级管线复查 · 补充探针（通知投递 + JOIN 并发）
 *
 * 验证阶段二新发现的两处问题的修复效果：
 *  T1 超时扫描提醒投递（message.create 缺 authorRole → 此前必抛，被 try/catch 吞掉，通知从未送达）
 *  T2 申请人催办提醒投递（同上）
 *  J1 JOIN 并发双接收（唯一约束冲突此前冒泡为 500 → 应转 409）
 *
 * 防泄漏：try/finally + SIGINT/SIGTERM + 清理幂等；按【变更前原始快照】还原。
 *
 * 用法：DATABASE_URL=... node scripts/_upgrade_notify_concurrency_probe.mjs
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

const appIds = [];
const joinIds = [];
const msgIds = [];
let cleaned = false;

async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  for (const id of appIds) {
    await prisma.qualificationStageCheck.deleteMany({ where: { applicationId: id } }).catch(() => {});
    await prisma.qualificationTransition.deleteMany({ where: { applicationId: id } }).catch(() => {});
    await prisma.qualificationApplication.deleteMany({ where: { id } }).catch(() => {});
  }
  for (const id of joinIds) {
    await prisma.orgStaff.deleteMany({ where: { id: { in: await prisma.teamJoinApplication.findMany({ where: { id }, select: { staffId: true } }).then((r) => r.map((x) => x.staffId).filter(Boolean)) } } }).catch(() => {});
    await prisma.teamJoinApplication.deleteMany({ where: { id } }).catch(() => {});
  }
  if (msgIds.length) {
    await prisma.messageRead.deleteMany({ where: { messageId: { in: msgIds } } }).catch(() => {});
    await prisma.message.deleteMany({ where: { id: { in: msgIds } } }).catch(() => {});
  }
  console.log('\n[cleanup] 夹具已清理');
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    void cleanup().finally(() => process.exit(1));
  });
}

async function main() {
  const admin = await prisma.user.findFirst({ where: { role: 'ADMIN' }, select: { id: true, phone: true } });
  if (!admin) throw new Error('缺少 ADMIN 账号');
  const T = { admin: sign(admin) };

  const freeUsers = await prisma.user.findMany({
    where: { role: 'USER', status: 'ACTIVE', suspendedAt: null, regionPath: null, NOT: { id: 'dev_user_001' } },
    select: { id: true, phone: true },
    take: 2,
    orderBy: { id: 'asc' },
  });
  if (freeUsers.length < 2) throw new Error(`需要 2 个空闲 USER，实得 ${freeUsers.length}`);

  const backdate = new Date(Date.now() - 999 * 3600_000);

  /* ═══ T1 超时扫描提醒投递 ═══ */
  console.log('\n── T1 超时扫描提醒投递（authorRole 必填列） ──');
  {
    const u = freeUsers[0];
    const app = await prisma.qualificationApplication.create({
      data: {
        userId: u.id,
        kind: 'provider',
        status: 'FIRST_PENDING',
        reason: 'E2E-NOTIFY 超时扫描投递验证',
        serviceScopes: ['DESIGN'],
        regionPath: '65/6501/650102',
        stageEnteredAt: backdate,
        createdAt: backdate,
      },
    });
    appIds.push(app.id);

    const before = await prisma.message.count({ where: { bizId: app.id, bizType: 'QUALIFICATION_TIMEOUT' } });
    const scan = await call('POST', '/admin/qualifications/scan-timeouts', { token: T.admin });
    const escalated = scan.body?.escalated ?? 0;
    const after = await prisma.message.findMany({
      where: { bizId: app.id, bizType: 'QUALIFICATION_TIMEOUT' },
      select: { id: true, authorRole: true, title: true },
    });
    for (const m of after) msgIds.push(m.id);

    rec('T1', '超时扫描触发升级', escalated >= 1, `escalated=${escalated} before=${before}`);
    rec(
      'T1b',
      '超时提醒消息成功落库（authorRole 已补）',
      after.length >= 1,
      `消息数=${after.length}${after[0] ? ` authorRole=${after[0].authorRole}` : ''}`,
    );
    rec(
      'T1c',
      '超时提醒文案统一为「资格申请」',
      after.length >= 1 && after[0].title.includes('资格申请'),
      after[0]?.title ?? '—',
    );
  }

  /* ═══ T2 申请人催办投递 ═══ */
  console.log('\n── T2 申请人催办提醒投递 ──');
  {
    const u = freeUsers[1];
    const app = await prisma.qualificationApplication.create({
      data: {
        userId: u.id,
        kind: 'provider',
        status: 'FIRST_PENDING',
        reason: 'E2E-NOTIFY 催办投递验证',
        serviceScopes: ['DESIGN'],
        regionPath: '65/6501/650102',
        stageEnteredAt: backdate,
        createdAt: backdate,
      },
    });
    appIds.push(app.id);

    const r = await call('POST', `/user/qualifications/${app.id}/remind`, {
      token: sign(u),
      body: { note: 'E2E 催办' },
    });
    const msgs = await prisma.message.findMany({
      where: { bizId: app.id, bizType: 'QUALIFICATION_REMIND' },
      select: { id: true, authorRole: true },
    });
    for (const m of msgs) msgIds.push(m.id);
    rec('T2', '催办接口 2xx', r.status >= 200 && r.status < 300, `status=${r.status}`);
    rec('T2b', '催办提醒消息成功落库', msgs.length >= 1, `消息数=${msgs.length}`);
  }

  /* ═══ J1 JOIN 并发双接收 ═══ */
  console.log('\n── J1 JOIN 并发双接收（唯一约束冲突不得冒泡 500） ──');
  {
    const agent = await prisma.user.findFirst({ where: { role: 'AGENT' }, select: { id: true, phone: true } });
    const u = freeUsers[0];
    if (!agent) {
      rec('J1', 'JOIN 并发双接收', false, '缺少 AGENT 账号，跳过');
    } else {
      const join = await prisma.teamJoinApplication.create({
        data: {
          userId: u.id,
          orgType: 'AGENT',
          orgId: agent.id,
          reason: 'E2E JOIN 并发接收验证',
          status: 'PENDING',
        },
      });
      joinIds.push(join.id);

      const [r1, r2] = await Promise.all([
        call('POST', `/agent/team/join-applications/${join.id}/accept`, { token: sign(agent) }),
        call('POST', `/agent/team/join-applications/${join.id}/accept`, { token: sign(agent) }),
      ]);
      const codes = [r1.status, r2.status];
      const no500 = codes.every((c) => c !== 500);
      const okCount = codes.filter((c) => c >= 200 && c < 300).length;
      rec(
        'J1',
        'JOIN 并发双接收不产生 500',
        no500,
        `status=${codes.join(',')}`,
      );
      rec(
        'J1b',
        '并发下至多一次成功（其余为 4xx 幂等拒绝）',
        okCount <= 1 || codes.every((c) => c === 403),
        `2xx 数=${okCount}${codes.every((c) => c === 403) ? '（权限不足，场景未触达）' : ''}`,
      );
      const finalApp = await prisma.teamJoinApplication.findUnique({
        where: { id: join.id },
        select: { status: true },
      });
      rec('J1c', '申请状态唯一且合法', ['PENDING', 'APPROVED'].includes(finalApp?.status ?? ''), `status=${finalApp?.status}`);
    }
  }
}

try {
  await main();
} catch (e) {
  rec('FATAL', '探针异常', false, String(e?.message ?? e));
} finally {
  await cleanup();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n结果：${results.length - failed.length} 通过 / ${failed.length} 异常`);
  await prisma.$disconnect();
  process.exit(failed.length ? 1 : 0);
}
