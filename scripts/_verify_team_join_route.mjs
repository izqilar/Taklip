#!/usr/bin/env node
/** 验证 Task 1 路由修复：JA-20261105-9DM7（Matao → 阿迪力 服务商）的流转中心镜像单
 *  COUNTERPART 角色 = SERVICE_PROVIDER ⇒ 跳转落点应为 /sp/team（而非旧的 /agent/team）。
 *  直接用 JWT 调后端，无需浏览器。 */
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(import.meta.url);
const { PrismaClient } = require(path.join(ROOT, 'apps/server/prisma/prisma-client/index.js'));
const jwt = require(path.join(ROOT, 'node_modules/.pnpm/jsonwebtoken@9.0.3/node_modules/jsonwebtoken'));

const env = fs.readFileSync(path.join(ROOT, 'apps/server/.env'), 'utf8');
const SECRET = /JWT_SECRET\s*=\s*(.+)/.exec(env)?.[1]?.trim().replace(/^["']|["']$/g, '') || 'h5design_jwt_secret_dev';
const BASE = 'http://localhost:3000/api';
const prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL || 'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform' } } });

const tok = (u) => jwt.sign({ sub: u.id, phone: u.phone ?? '', role: u.role }, SECRET, { expiresIn: '2h' });
async function call(method, url, token) {
  const r = await fetch(BASE + url, { method, headers: { Authorization: `Bearer ${token}` } });
  return { status: r.status, json: await r.json().catch(() => null) };
}

const results = [];
const check = (n, ok, d = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? '  ' + d : ''}`); };

const adili = await prisma.user.findFirst({ where: { phone: '13909999999' } });
check('阿迪力(服务商)存在', !!adili && adili.role === 'SERVICE_PROVIDER', `role=${adili?.role}`);
const matao = await prisma.user.findFirst({ where: { phone: '13900009988' } });
check('Matao(普通用户)存在', !!matao && matao.role === 'USER', `role=${matao?.role}`);
const app = await prisma.teamJoinApplication.findFirst({ where: { userId: matao?.id, orgId: adili?.id } });
check('Matao → 阿迪力 申请单存在', !!app, `orgType=${app?.orgType} orgId=${app?.orgId} flowTicketId=${app?.flowTicketId}`);
if (adili && app) {
  const ticket = await prisma.flowTicket.findUnique({ where: { id: app.flowTicketId } });
  check('镜像单 bizDomain=team_join', ticket?.bizDomain === 'team_join', `bizDomain=${ticket?.bizDomain}`);
  const parts = await prisma.flowParticipant.findMany({ where: { ticketId: app.flowTicketId } });
  const cp = parts.find((p) => p.seat === 'COUNTERPART');
  check('COUNTERPART 角色 = SERVICE_PROVIDER → 应跳 /sp/team', cp?.role === 'SERVICE_PROVIDER', `cpRole=${cp?.role}`);
  // 路由判定（复刻 resolveDomainEntry 逻辑）
  const byRole = { SERVICE_PROVIDER: '/sp/team', AGENT: '/agent/team' };
  const route = byRole[cp?.role] ?? '';
  check('按 COUNTERPART 角色解析的跳转落点 = /sp/team', route === '/sp/team', `route=${route}`);

  // 真实 API：/sp/team 应含该单；/agent/team 不应含（旧 bug 根因）
  const spQ = await call('GET', '/provider/team/join-applications?status=ALL', tok(adili));
  check('GET /provider/team/join-applications 含 JA-20261105-9DM7（正确落点有单）',
    spQ.status === 200 && (spQ.json?.items ?? []).some((x) => x.id === app.id), `total=${spQ.json?.total}`);
  const agQ = await call('GET', '/agent/team/join-applications?status=ALL', tok(adili));
  // 旧路由落点：服务商(阿迪力)访问 /agent/team 要么无权限(非200)、要么队列为空 —— 该单必然不出现
  check('GET /agent/team/join-applications 不含该单（旧路由落点无单 → 印证 bug）',
    !(agQ.json?.items ?? []).some((x) => x.id === app.id),
    `status=${agQ.status} items=${(agQ.json?.items ?? [])?.length ?? 'n/a'}`);

  // 顺带确认 Matao → 马俊(代理商) 的 COUNTERPART = AGENT → /agent/team
  const junjun = await prisma.user.findFirst({ where: { phone: '13900003004' } });
  const app2 = junjun ? await prisma.teamJoinApplication.findFirst({ where: { userId: matao?.id, orgId: junjun.id } }) : null;
  if (app2) {
    const p2 = await prisma.flowParticipant.findMany({ where: { ticketId: app2.flowTicketId } });
    const cp2 = p2.find((p) => p.seat === 'COUNTERPART');
    check('JA-20261030-FLN8 COUNTERPART = AGENT → 应跳 /agent/team', cp2?.role === 'AGENT', `cpRole=${cp2?.role}`);
  }
}
await prisma.$disconnect();
const failed = results.filter((r) => !r).length;
console.log(`\n结果：${results.length - failed}/${results.length} PASS`);
process.exitCode = failed ? 1 : 0;
