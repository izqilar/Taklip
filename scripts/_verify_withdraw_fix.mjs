#!/usr/bin/env node
/**
 * 资格申请「撤回」链路修复验收（web 端 / 运营端四视角共用同一 DELETE 端点）。
 *
 * 回归核心：JOIN 隧道撤回原用固定幂等键 `JOIN_WITHDRAW:${id}`，
 * 「撤回 → 编辑并重新提交(沿用原单号) → 再次撤回」时命中上一轮留痕，
 * transition() 幂等短路直接返回、跳过条件更新 ⇒ 返回 ok:true 但状态仍 PENDING。
 * 修复：幂等键随 JOIN_RESUBMIT 轮次自增 + 撤回后核实落库状态。
 *
 * 场景：A 存量重提单二次撤回 / B 多轮连续撤回 / C 运营端 ADMIN 代操作 /
 *       D 另一张 JOIN 单 / E SETTLE 隧道撤回。
 * 所有被改动的申请单在 finally 中幂等还原（状态 / 新增流转留痕 / 镜像单）。
 */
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

async function call(method, url, token, body) {
  const r = await fetch(BASE + url, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-json */ }
  return { status: r.status, json, text: text.slice(0, 400) };
}

const results = [];
const check = (name, ok, detail = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
};

/* ───────── 快照与幂等还原 ───────── */
const touched = [];

async function snap(type, id) {
  if (touched.some((s) => s.id === id)) return;
  if (type === 'JOIN') {
    const a = await prisma.teamJoinApplication.findUnique({ where: { id } });
    const trs = await prisma.teamJoinTransition.findMany({ where: { applicationId: id }, select: { id: true } });
    const ticket = a?.flowTicketId
      ? await prisma.flowTicket.findUnique({ where: { id: a.flowTicketId }, select: { id: true, status: true } }).catch(() => null)
      : null;
    const ftrs = ticket
      ? await prisma.flowTransition.findMany({ where: { ticketId: ticket.id }, select: { id: true } }).catch(() => [])
      : [];
    touched.push({ type, id, origStatus: a?.status, trIds: new Set(trs.map((t) => t.id)), ticket, ftrIds: new Set(ftrs.map((t) => t.id)) });
  } else {
    const a = await prisma.qualificationApplication.findUnique({ where: { id } });
    const trs = await prisma.qualificationTransition.findMany({ where: { applicationId: id }, select: { id: true } });
    touched.push({ type, id, origStatus: a?.status, trIds: new Set(trs.map((t) => t.id)), ticket: null, ftrIds: new Set() });
  }
}

async function restoreAll() {
  for (const s of touched) {
    try {
      const trModel = s.type === 'JOIN' ? prisma.teamJoinTransition : prisma.qualificationTransition;
      const cur = await trModel.findMany({ where: { applicationId: s.id }, select: { id: true } });
      const extra = cur.map((t) => t.id).filter((id) => !s.trIds.has(id));
      if (extra.length) await trModel.deleteMany({ where: { id: { in: extra } } });
      if (s.ticket) {
        const curF = await prisma.flowTransition.findMany({ where: { ticketId: s.ticket.id }, select: { id: true } }).catch(() => []);
        const extraF = curF.map((t) => t.id).filter((id) => !s.ftrIds.has(id));
        if (extraF.length) await prisma.flowTransition.deleteMany({ where: { id: { in: extraF } } }).catch(() => undefined);
        await prisma.flowTicket.update({ where: { id: s.ticket.id }, data: { status: s.ticket.status } }).catch(() => undefined);
      }
      const model = s.type === 'JOIN' ? prisma.teamJoinApplication : prisma.qualificationApplication;
      if (s.origStatus) await model.update({ where: { id: s.id }, data: { status: s.origStatus } });
    } catch (e) {
      console.log(`  ! 还原 ${s.id} 失败: ${e?.message}`);
    }
  }
  console.log(`\n清理：${touched.length} 张申请单已还原至初始状态（含新增流转留痕 / 镜像单）`);
}

const joinStatus = async (id) => (await prisma.teamJoinApplication.findUnique({ where: { id } }))?.status;
const qualStatus = async (id) => (await prisma.qualificationApplication.findUnique({ where: { id } }))?.status;

try {
  const matao = await prisma.user.findFirst({ where: { phone: '13900009988' } });
  const admin = await prisma.user.findFirst({ where: { phone: '13800000002' } });
  check('Matao 普通用户存在', !!matao && matao.role === 'USER', `id=${matao?.id}`);
  check('ADMIN 存在（运营端代操作用）', !!admin && admin.role === 'ADMIN', `id=${admin?.id}`);

  const joinApps = await prisma.teamJoinApplication.findMany({ where: { userId: matao.id }, orderBy: { createdAt: 'asc' } });
  const A = joinApps.find((a) => a.id === 'cmw30oxvt002gv3dxgj1c9dm7') ?? joinApps[0];
  const D = joinApps.find((a) => a.id !== A.id);
  check('JOIN 目标单 JA-20261105-9DM7 存在', !!A, `id=${A?.id} status=${A?.status}`);
  check('第二张 JOIN 单存在', !!D, `id=${D?.id} status=${D?.status}`);

  if (!matao || !admin || !A) throw new Error('基础数据缺失，终止');

  await snap('JOIN', A.id);
  if (D) await snap('JOIN', D.id);

  // 回归前置：确认 A 是「已重提过、带历史固定撤回键」的问题单
  const hist = await prisma.teamJoinTransition.findMany({ where: { applicationId: A.id }, select: { action: true, idempotencyKey: true } });
  check('A 单含历史 JOIN_WITHDRAW 固定键（复现前提）', hist.some((t) => t.idempotencyKey === `JOIN_WITHDRAW:${A.id}`), `keys=${hist.map((t) => t.idempotencyKey).join('|')}`);
  const cyclesBefore = hist.filter((t) => t.action === 'JOIN_RESUBMIT').length;
  check('A 单已重提过多轮', cyclesBefore >= 1, `resubmitCount=${cyclesBefore}`);

  /* ── 场景 A：存量重提单二次撤回（修复前必然静默失败） ── */
  const rA = await call('DELETE', `/user/join-applications/${A.id}`, tok(matao));
  check('A 撤回 HTTP 200', rA.status === 200, `status=${rA.status} body=${rA.text.slice(0, 160)}`);
  check('A 响应声明 status=WITHDRAWN', rA.json?.status === 'WITHDRAWN', `body.status=${rA.json?.status}`);
  const sA = await joinStatus(A.id);
  check('A DB 状态 PENDING→WITHDRAWN（核心回归）', sA === 'WITHDRAWN', `dbStatus=${sA}`);
  const trA = await prisma.teamJoinTransition.findMany({ where: { applicationId: A.id, action: 'JOIN_WITHDRAW' }, select: { idempotencyKey: true } });
  check('A 新留痕使用轮次键（非旧固定键）', trA.some((t) => t.idempotencyKey === `JOIN_WITHDRAW:${A.id}:c${cyclesBefore}`), `keys=${trA.map((t) => t.idempotencyKey).join('|')}`);

  /* ── 场景 B：重提后第三轮撤回仍生效（多轮不撞键） ── */
  const rResub = await call('POST', `/user/join-applications/${A.id}/resubmit`, tok(matao), { reason: A.reason ?? '申请说明' });
  // @Post 端点 NestJS 默认返回 201 Created，200/201 均视为成功
  check('B 编辑并重新提交 HTTP 2xx', rResub.status === 200 || rResub.status === 201, `status=${rResub.status} body=${rResub.text.slice(0, 160)}`);
  check('B 重提后状态回 PENDING', (await joinStatus(A.id)) === 'PENDING');
  const rB = await call('DELETE', `/user/join-applications/${A.id}`, tok(matao));
  check('B 再次撤回 HTTP 200', rB.status === 200, `body=${rB.text.slice(0, 160)}`);
  check('B DB 状态再次变更 WITHDRAWN', (await joinStatus(A.id)) === 'WITHDRAWN', `dbStatus=${await joinStatus(A.id)}`);

  /* ── 场景 C：运营端 ADMIN 代操作（?userId，覆盖运营端四视角） ── */
  await call('POST', `/user/join-applications/${A.id}/resubmit`, tok(matao), { reason: A.reason ?? '申请说明' });
  const rC = await call('DELETE', `/user/join-applications/${A.id}?userId=${matao.id}`, tok(admin));
  check('C 运营端代操作撤回 HTTP 200', rC.status === 200, `status=${rC.status} body=${rC.text.slice(0, 160)}`);
  check('C 运营端代操作后 DB=WITHDRAWN', (await joinStatus(A.id)) === 'WITHDRAWN', `dbStatus=${await joinStatus(A.id)}`);

  /* ── 场景 D：另一张 JOIN 单（同样带历史固定撤回键） ── */
  if (D) {
    const rD = await call('DELETE', `/user/join-applications/${D.id}`, tok(matao));
    check('D 另一张 JOIN 单撤回 HTTP 200', rD.status === 200, `body=${rD.text.slice(0, 160)}`);
    check('D 另一张 JOIN 单 DB=WITHDRAWN', (await joinStatus(D.id)) === 'WITHDRAWN', `dbStatus=${await joinStatus(D.id)}`);
  }

  /* ── 场景 E：SETTLE 隧道撤回（各类资格申请记录） ── */
  const candidates = await prisma.qualificationApplication.findMany({ where: { status: 'FIRST_PENDING' }, take: 8 });
  let settleOk = false;
  for (const q of candidates) {
    const owner = await prisma.user.findUnique({ where: { id: q.userId } });
    if (!owner) continue;
    await snap('SETTLE', q.id); // 必须先快照：清理时才能识别并删除本轮新增的流转留痕
    const r = await call('DELETE', `/user/qualifications/${q.id}`, tok(owner));
    if (r.status === 200) {
      check('E SETTLE 撤回 HTTP 200', true, `app=${q.id} code=${q.code}`);
      check('E SETTLE 响应 status=WITHDRAWN', r.json?.status === 'WITHDRAWN', `body.status=${r.json?.status}`);
      check('E SETTLE DB 状态 FIRST_PENDING→WITHDRAWN', (await qualStatus(q.id)) === 'WITHDRAWN', `dbStatus=${await qualStatus(q.id)}`);
      settleOk = true;
      break;
    }
  }
  if (!settleOk) check('E SETTLE 找到可撤回单并成功', false, `candidates=${candidates.length}`);

  /* ── 场景 F：重复撤回应显式报错，而非静默 ok ── */
  const rF = await call('DELETE', `/user/join-applications/${A.id}`, tok(matao));
  check('F 对已撤回单重复撤回返回 4xx（不静默成功）', rF.status >= 400 && rF.status < 500, `status=${rF.status} body=${rF.text.slice(0, 160)}`);
} catch (e) {
  check('脚本执行异常', false, e?.message ?? String(e));
} finally {
  await restoreAll();
  await prisma.$disconnect();
}

const failed = results.filter((r) => !r).length;
console.log(`\n结果：${results.length - failed}/${results.length} PASS`);
process.exitCode = failed ? 1 : 0;
