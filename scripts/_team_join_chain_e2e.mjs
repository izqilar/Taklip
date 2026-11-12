#!/usr/bin/env node
/**
 * 团队加入申请链路回归（申请生成 → 记录保存 → 队列查询 → 流转中心 → 受理）
 * ─────────────────────────────────────────────────────────────
 * 覆盖用户报障场景：Matao(13900009988) 加入 马俊(13900003004, AGENT) 团队，
 * 申请单必须在「团队管理 · 申请员工消息队列」与「流转中心」同时可见。
 *
 * 断言分组：
 *   A 视察视角 / 本人视角队列、角标、流转中心（含 ADMIN+subject 不再 500）
 *   B 镜像单标题 / 参与方 / 详情可见性
 *   C 服务商侧既有申请不受影响
 *   D 新申请实时生成镜像单（不再依赖批量补扫），并经 ADMIN+subject 拒绝闭环
 *   E 清理后 Matao 原单仍 PENDING、其它记录计数回基线
 *
 * 用法（仓库根目录）：
 *   node scripts/_team_join_chain_e2e.mjs
 *   DATABASE_URL=... node scripts/_team_join_chain_e2e.mjs
 *
 * 数据卫生：try/finally + SIGINT/SIGTERM 兜底 + 清理幂等；测试单在 finally 中删除，
 * 绝不改 Matao 原单状态。退出码置于 try/finally 之外（process.exit 不执行 finally）。
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(import.meta.url);
const { PrismaClient } = require(path.join(ROOT, 'apps/server/prisma/prisma-client/index.js'));
const jwt = require(path.join(ROOT, 'node_modules/.pnpm/jsonwebtoken@9.0.3/node_modules/jsonwebtoken'));

const env = fs.readFileSync(path.join(ROOT, 'apps/server/.env'), 'utf8');
const SECRET =
  /JWT_SECRET\s*=\s*(.+)/.exec(env)?.[1]?.trim().replace(/^["']|["']$/g, '') ||
  'h5design_jwt_secret_dev';
const BASE = 'http://localhost:3000/api';
const prisma = new PrismaClient({
  datasources: {
    db: {
      url:
        process.env.DATABASE_URL ||
        'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform',
    },
  },
});

const tok = (u) => jwt.sign({ sub: u.id, phone: u.phone ?? '', role: u.role }, SECRET, { expiresIn: '2h' });
async function call(method, url, token, body) {
  const r = await fetch(BASE + url, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
}

/** 本轮产生的所有可清理对象；cleanup 幂等，可重复调用 */
const fixture = { appId: null, ticketId: null, userId: null, startedAt: new Date() };
let cleaning = false;
async function cleanup() {
  if (cleaning) return;
  cleaning = true;
  const { appId, ticketId, userId, startedAt } = fixture;
  try {
    if (ticketId) await prisma.flowTicket.deleteMany({ where: { id: ticketId } }); // 子表 onDelete: Cascade
    if (appId) {
      await prisma.teamJoinTransition.deleteMany({ where: { applicationId: appId } });
      await prisma.teamJoinApplication.deleteMany({ where: { id: appId } });
      await prisma.auditLog.deleteMany({ where: { targetId: appId } }).catch(() => undefined);
    }
    if (userId) {
      const msgs = await prisma.message.findMany({
        where: { recipientId: userId, createdAt: { gte: startedAt } },
        select: { id: true },
      });
      const ids = msgs.map((m) => m.id);
      if (ids.length) {
        await prisma.messageRead.deleteMany({ where: { messageId: { in: ids } } });
        await prisma.message.deleteMany({ where: { id: { in: ids } } });
      }
    }
  } finally {
    cleaning = false;
  }
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    await cleanup().catch(() => undefined);
    await prisma.$disconnect().catch(() => undefined);
    process.exit(130);
  });
}

async function main() {
  const admin = await prisma.user.findFirst({ where: { role: 'ADMIN', status: 'ACTIVE' } });
  const matao = await prisma.user.findFirst({ where: { phone: '13900009988' } });
  const agent = await prisma.user.findFirst({ where: { phone: '13900003004' } });
  check('夹具完整 admin/matao/马俊', !!admin && !!matao && !!agent, `agent=${agent?.id}`);
  if (!admin || !matao || !agent) return;

  const aTok = tok(admin);
  const gTok = tok(agent);
  const mTok = tok(matao);
  const subject = `subject=${encodeURIComponent(agent.id)}`;
  const app = await prisma.teamJoinApplication.findFirst({
    where: { userId: matao.id, orgId: agent.id },
  });
  check('Matao → 马俊 申请单存在且 PENDING', !!app && app.status === 'PENDING', `app=${app?.id}`);
  if (!app) return;
  const ticketId = app.flowTicketId;

  const appBaseline = await prisma.teamJoinApplication.count();
  const ticketBaseline = await prisma.flowTicket.count();

  /* ── A 队列 / 角标 / 流转中心 ── */
  const q1 = await call('GET', `/agent/team/join-applications?status=ALL&${subject}`, aTok);
  check(
    'ADMIN+subject 队列可见 Matao',
    q1.status === 200 && (q1.json?.items ?? []).some((x) => x.id === app.id),
    `status=${q1.status} total=${q1.json?.total}`,
  );
  const q2 = await call('GET', '/agent/team/join-applications?status=ALL', gTok);
  check(
    '马俊本人队列可见 Matao',
    q2.status === 200 && (q2.json?.items ?? []).some((x) => x.id === app.id),
    `status=${q2.status} total=${q2.json?.total}`,
  );
  const one = await call('GET', `/agent/team/join-applications/${app.id}?${subject}`, aTok);
  check('ADMIN+subject 单条详情 200', one.status === 200 && one.json?.id === app.id, `status=${one.status}`);
  const badges = await call('GET', `/console/badges?${subject}`, aTok);
  check('ADMIN+subject 角标 joinPending>=1', badges.status === 200 && badges.json?.joinPending >= 1,
    `joinPending=${badges.json?.joinPending}`);

  const f1 = await call('GET', `/flow/tickets?size=100&view=handled&${subject}`, aTok);
  check(
    'ADMIN+subject 流转中心 200 且含 Matao 单',
    f1.status === 200 && (f1.json?.items ?? []).some((x) => x.id === ticketId),
    `status=${f1.status} total=${f1.json?.items?.length}`,
  );
  const f2 = await call('GET', '/flow/tickets?size=100&view=handled', gTok);
  check(
    '马俊本人流转中心含 Matao 单',
    f2.status === 200 && (f2.json?.items ?? []).some((x) => x.id === ticketId),
    `status=${f2.status} total=${f2.json?.items?.length}`,
  );
  const f3 = await call('GET', '/flow/tickets?size=100&view=initiated', mTok);
  check('Matao「我发起的」含该单', f3.status === 200 && (f3.json?.items ?? []).some((x) => x.id === ticketId));

  /* ── B 镜像单结构 ── */
  const ticket = ticketId
    ? await prisma.flowTicket.findUnique({ where: { id: ticketId } })
    : null;
  check('镜像单标题为 JA-* 业务编号', !!ticket && /^团队加入申请 JA-/.test(ticket.title), ticket?.title);
  const parts = ticketId
    ? await prisma.flowParticipant.findMany({ where: { ticketId }, select: { userId: true, seat: true } })
    : [];
  check(
    '镜像单含申请人 + 受理方席位',
    parts.some((p) => p.userId === matao.id && p.seat === 'INITIATOR') &&
      parts.some((p) => p.userId === agent.id && p.seat === 'COUNTERPART'),
    JSON.stringify(parts),
  );
  const detail = await call('GET', `/flow/tickets/${ticketId}?${subject}`, aTok);
  check('ADMIN+subject 工单详情可见', detail.status === 200 && detail.json?.id === ticketId,
    `status=${detail.status}`);

  /* ── C 服务商侧既有链路回归 ── */
  const providerApp = await prisma.teamJoinApplication.findFirst({
    where: { orgType: 'PROVIDER' },
    select: { orgId: true },
  });
  const provider = providerApp
    ? await prisma.user.findUnique({ where: { id: providerApp.orgId }, select: { id: true, role: true, status: true, phone: true } })
    : null;
  if (provider && provider.role === 'SERVICE_PROVIDER' && provider.status === 'ACTIVE') {
    const pq = await call('GET', '/provider/team/join-applications?status=ALL', tok(provider));
    check('服务商既有加入申请队列正常', pq.status === 200 && (pq.json?.items ?? []).length > 0,
      `status=${pq.status} total=${pq.json?.total}`);
    const pq2 = await call(
      'GET',
      `/provider/team/join-applications?status=ALL&subject=${encodeURIComponent(provider.id)}`,
      aTok,
    );
    check('ADMIN+subject 服务商队列正常', pq2.status === 200 && (pq2.json?.items ?? []).length > 0,
      `status=${pq2.status} total=${pq2.json?.total}`);
  } else {
    check('服务商既有加入申请夹具可用', false, JSON.stringify(provider));
  }

  /* ── D 新申请实时镜像 + 视察视角拒绝闭环 ── */
  const pendingJoin = await prisma.teamJoinApplication.findMany({
    where: { orgType: 'AGENT', orgId: agent.id, status: 'PENDING' },
    select: { userId: true },
  });
  const members = await prisma.orgStaff.findMany({
    where: { orgType: 'AGENT', orgId: agent.id },
    select: { userId: true },
  });
  const excluded = new Set([
    matao.id,
    ...pendingJoin.map((x) => x.userId),
    ...members.map((x) => x.userId),
  ]);
  const scratch = await prisma.user.findFirst({
    where: {
      role: 'USER',
      status: 'ACTIVE',
      id: { notIn: [...excluded] },
    },
    select: { id: true, role: true, phone: true },
    orderBy: { createdAt: 'asc' },
  });
  check('可找到干净的测试申请人', !!scratch, `user=${scratch?.id}`);
  if (scratch) {
    fixture.userId = scratch.id;
    const created = await call('POST', '/user/join-applications', tok(scratch), {
      orgType: 'AGENT',
      orgId: agent.id,
      regionPath: agent.regionPath ?? null,
      regionLabel: '回归验证辖区',
      reason: '链路回归验证申请（脚本自动清理）',
    });
    const newId = created.json?.id;
    check('新建加入申请 200/201', (created.status === 200 || created.status === 201) && !!newId,
      `status=${created.status} body=${JSON.stringify(created.json)?.slice(0, 180)}`);
    if (newId) {
      fixture.appId = newId;
      const row = await prisma.teamJoinApplication.findUnique({ where: { id: newId } });
      fixture.ticketId = row?.flowTicketId ?? null;
      check('新申请实时生成镜像单（无需批量补扫）', !!fixture.ticketId, `ticket=${fixture.ticketId}`);
      check('新申请落 JOIN_SUBMIT 留痕',
        (await prisma.teamJoinTransition.count({ where: { applicationId: newId, action: 'JOIN_SUBMIT' } })) === 1);
      if (fixture.ticketId) {
        const nt = await prisma.flowTicket.findUnique({ where: { id: fixture.ticketId } });
        const np = await prisma.flowParticipant.findMany({ where: { ticketId: fixture.ticketId } });
        check('新镜像单标题 JA-* + 双方席位',
          /^团队加入申请 JA-/.test(nt?.title ?? '') && np.length === 2,
          `title=${nt?.title} seats=${np.length}`);
      }
      const qn = await call('GET', `/agent/team/join-applications?status=ALL&${subject}`, aTok);
      check('新申请出现在 ADMIN+subject 队列',
        qn.status === 200 && (qn.json?.items ?? []).some((x) => x.id === newId),
        `total=${qn.json?.total}`);
      const fn = await call('GET', `/flow/tickets?size=100&view=handled&${subject}`, aTok);
      check('新申请出现在 ADMIN+subject 流转中心',
        fn.status === 200 && (fn.json?.items ?? []).some((x) => x.id === fixture.ticketId));

      const rej = await call(
        'POST',
        `/agent/team/join-applications/${newId}/reject?${subject}`,
        aTok,
        { reviewNote: '链路回归验证：拒绝并清理' },
      );
      check('ADMIN+subject 拒绝端点可用（写侧 subject 生效）', rej.status === 200 || rej.status === 201,
        `status=${rej.status} body=${JSON.stringify(rej.json)?.slice(0, 180)}`);
      const after = await prisma.teamJoinApplication.findUnique({ where: { id: newId } });
      check('拒绝后领域状态 REJECTED', after?.status === 'REJECTED', `status=${after?.status}`);
      if (fixture.ticketId) {
        const nt2 = await prisma.flowTicket.findUnique({ where: { id: fixture.ticketId } });
        check('拒绝后镜像状态同步 REJECTED', nt2?.status === 'REJECTED', `status=${nt2?.status}`);
      }
    }
  }

  const mataoAfter = await prisma.teamJoinApplication.findUnique({ where: { id: app.id } });
  check('Matao 原单未被回归流程改动（仍 PENDING）', mataoAfter?.status === 'PENDING');
  return { appBaseline, ticketBaseline };
}

let baselines = null;
let failed = 0;
try {
  baselines = await main();
} catch (e) {
  console.error('E2E 执行异常:', e);
  results.push({ name: 'E2E 执行无异常', ok: false, detail: String(e?.message ?? e) });
} finally {
  await cleanup().catch((e) => console.error('清理异常:', e));
  if (baselines) {
    const ac = await prisma.teamJoinApplication.count();
    const tc = await prisma.flowTicket.count();
    check('清理后申请单计数回基线', ac === baselines.appBaseline, `${ac} vs ${baselines.appBaseline}`);
    check('清理后工单计数回基线', tc === baselines.ticketBaseline, `${tc} vs ${baselines.ticketBaseline}`);
  }
  await prisma.$disconnect();
}
failed = results.filter((r) => !r.ok).length;
console.log(`\n结果：${results.length - failed}/${results.length} PASS`);
// exit 必须在 try/finally 之外：process.exit() 不执行 finally
process.exitCode = failed ? 1 : 0;
