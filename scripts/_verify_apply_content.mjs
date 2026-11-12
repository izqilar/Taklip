#!/usr/bin/env node
/** 验证「流转记录」新增申请说明：Matao 的 JA-20261105-9DM7（加入阿迪力）详情接口
 *  返回的 transitions 中，JOIN_SUBMIT 条目的 applyContent 应为「擅长主持人，婚礼策划」。 */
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

const EXPECT = '擅长主持人，婚礼策划';
const matao = await prisma.user.findFirst({ where: { phone: '13900009988' } });
check('Matao(普通用户)存在', !!matao && matao.role === 'USER', `role=${matao?.role}`);

const adili = await prisma.user.findFirst({ where: { phone: '13909999999' } });
check('阿迪力(服务商)存在', !!adili && adili.role === 'SERVICE_PROVIDER', `role=${adili?.role}`);
const app = await prisma.teamJoinApplication.findFirst({
  where: { userId: matao?.id, orgId: adili?.id },
  include: { user: true },
});
check('JA-20261105-9DM7 申请单存在（Matao→阿迪力）', !!app, `userId=${app?.userId} orgId=${app?.orgId} reason=${JSON.stringify(app?.reason)}`);
check('DB 层 reason 字段值 = 期望', app?.reason === EXPECT, `reason=${JSON.stringify(app?.reason)}`);

if (matao && app) {
  const res = await call('GET', `/user/join-applications/${app.id}`, tok(matao));
  check('GET 详情 200', res.status === 200, `status=${res.status}`);
  const trs = res.json?.transitions ?? [];
  check('transitions 非空', trs.length > 0, `count=${trs.length}`);
  const submit = trs.find((t) => t.action === 'JOIN_SUBMIT' || t.action === 'JOIN_RESUBMIT');
  check('存在 JOIN_SUBMIT 流转', !!submit, `actions=${trs.map((t) => t.action).join(',')}`);
  check('提交流转 applyContent = 申请说明', submit?.applyContent === EXPECT, `applyContent=${JSON.stringify(submit?.applyContent)}`);
  // 仅展示字段存在，不影响既有 reason（意见）字段
  check('提交流转 reason 字段仍保留', 'reason' in (submit ?? {}), `reason=${JSON.stringify(submit?.reason)}`);
  console.log('\n详情 transitions 概览：');
  for (const t of trs) {
    console.log(`  · action=${t.action} actor=${t.actorName ?? ''} applyContent=${JSON.stringify(t.applyContent)} reason=${JSON.stringify(t.reason)}`);
  }
}

await prisma.$disconnect();
const failed = results.filter((r) => !r).length;
console.log(`\n结果：${results.length - failed}/${results.length} PASS`);
process.exitCode = failed ? 1 : 0;
