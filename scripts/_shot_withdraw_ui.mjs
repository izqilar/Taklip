#!/usr/bin/env node
/** web 端真实 UI 验收：Matao 在「资格申请 / 我的申请」点击 JA-20261105-9DM7「撤回」
 *  → 原生 confirm 点「确定」→ 列表状态由「已提交/待接收」变为「已撤回」。
 *  截图保存并打印前后状态文本；finally 幂等还原 DB 现场（状态 / 新增流转留痕 / 镜像单）。 */
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const requireServer = createRequire(path.join(ROOT, 'apps/server/package.json'));
const puppeteer = requireServer('puppeteer-core');
const localRequire = createRequire(import.meta.url);
const { PrismaClient } = localRequire(path.join(ROOT, 'apps/server/prisma/prisma-client/index.js'));
const jwt = localRequire(path.join(ROOT, 'node_modules/.pnpm/jsonwebtoken@9.0.3/node_modules/jsonwebtoken'));
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const WEB = 'http://localhost:5173';
const CODE = 'JA-20261105-9DM7';
const APP_ID = 'cmw30oxvt002gv3dxgj1c9dm7';
const OUT = path.join(ROOT, 'shots', 'apply-web-withdrawn.png');
const prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL || 'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform' } } });

const envData = fs.readFileSync(path.join(ROOT, 'apps/server/.env'), 'utf8');
const SECRET = /JWT_SECRET\s*=\s*(.+)/.exec(envData)?.[1]?.trim().replace(/^["']|["']$/g, '') || 'h5design_jwt_secret_dev';

/* ── 现场快照 ── */
const app0 = await prisma.teamJoinApplication.findUnique({ where: { id: APP_ID } });
const tr0 = await prisma.teamJoinTransition.findMany({ where: { applicationId: APP_ID }, select: { id: true } });
const tr0Ids = new Set(tr0.map((t) => t.id));
const ticket0 = app0?.flowTicketId
  ? await prisma.flowTicket.findUnique({ where: { id: app0.flowTicketId }, select: { id: true, status: true } }).catch(() => null)
  : null;
const ftr0 = ticket0 ? await prisma.flowTransition.findMany({ where: { ticketId: ticket0.id }, select: { id: true } }).catch(() => []) : [];
const ftr0Ids = new Set(ftr0.map((t) => t.id));

let browser;
try {
  const matao = await prisma.user.findFirst({ where: { phone: '13900009988' } });
  const tok = jwt.sign({ sub: matao.id, phone: matao.phone ?? '', role: matao.role }, SECRET, { expiresIn: '2h' });
  const meRes = await fetch(`${WEB}/api/user/me`, { headers: { Authorization: `Bearer ${tok}` } });
  const me = await meRes.json();
  console.log('登录态注入:', me?.nickname ?? matao.phone);

  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 2 });

  let dialogSeen = false;
  let dialogText = '';
  page.on('dialog', async (d) => {
    dialogSeen = true;
    dialogText = d.message();
    await d.accept(); // 点击「确定」
  });

  await page.goto(WEB, { waitUntil: 'networkidle2', timeout: 60000 });
  await page.evaluate((at, user) => {
    localStorage.setItem('access_token', at);
    localStorage.setItem('refresh_token', at);
    localStorage.setItem('user_info', JSON.stringify(user));
  }, tok, me);

  await page.goto(`${WEB}/user/apply`, { waitUntil: 'networkidle2', timeout: 60000 });
  await page.waitForFunction((c) => document.body.innerText.includes(c), { timeout: 20000 }, CODE);

  // 表格是 <ul><li> 结构：每个 li 为一条申请记录（含单号 + 状态 + 操作按钮）
  const rowText = (c) => {
    const hit = Array.from(document.querySelectorAll('li')).find((li) => li.innerText?.includes(c));
    return hit?.innerText?.replace(/\s+/g, ' ').slice(0, 300) ?? '';
  };
  const beforeText = await page.evaluate(rowText, CODE);
  console.log('撤回前行文本:', beforeText);

  const clicked = await page.evaluate((c) => {
    const hit = Array.from(document.querySelectorAll('li')).find((li) => li.innerText?.includes(c));
    if (!hit) return false;
    const btn = Array.from(hit.querySelectorAll('button')).find((b) => b.textContent?.trim().includes('撤回'));
    if (btn && !btn.disabled) { btn.click(); return true; }
    return false;
  }, CODE);
  console.log('点击「撤回」:', clicked, '| confirm 弹窗:', dialogSeen, JSON.stringify(dialogText.slice(0, 80)));

  // 必须等「行内状态徽章」变成已撤回；只等全页文本会命中顶部 toast，列表尚未刷新完
  await page.waitForFunction((c) => {
    const li = Array.from(document.querySelectorAll('li')).find((x) => x.innerText?.includes(c));
    return !!li && li.innerText.includes('已撤回');
  }, { timeout: 20000 }, CODE);
  const afterText = await page.evaluate(rowText, CODE);
  console.log('撤回后行文本:', afterText);

  const dbStatus = (await prisma.teamJoinApplication.findUnique({ where: { id: APP_ID } }))?.status;
  console.log('UI 确认弹窗:', dialogSeen ? '已弹出并点确定' : '未弹出', '| DB status =', dbStatus);

  // 测试用 JWT 注入登录态会让 MemberStateWatch 误判「身份漂移」并弹遮罩（与撤回链路无关），
  // 截图前隐藏遮罩以便清晰呈现列表状态；不修改任何产品代码。
  await page.evaluate(() => {
    const dlg = document.querySelector('[role="alertdialog"]');
    const mask = dlg?.parentElement;
    if (mask && String(mask.className || '').includes('fixed')) mask.style.display = 'none';
  });
  await page.screenshot({ path: OUT });
  console.log('截图保存:', OUT);

  const ok = clicked && dialogSeen && dbStatus === 'WITHDRAWN' && afterText.includes('已撤回');
  console.log(ok ? '\nUI 验收：PASS' : '\nUI 验收：FAIL');
  process.exitCode = ok ? 0 : 2;
} catch (e) {
  console.log('UI 验收异常:', e?.message ?? String(e));
  process.exitCode = 2;
} finally {
  if (browser) await browser.close().catch(() => undefined);
  try {
    const cur = await prisma.teamJoinTransition.findMany({ where: { applicationId: APP_ID }, select: { id: true } });
    const extra = cur.map((t) => t.id).filter((id) => !tr0Ids.has(id));
    if (extra.length) await prisma.teamJoinTransition.deleteMany({ where: { id: { in: extra } } });
    if (ticket0) {
      const curF = await prisma.flowTransition.findMany({ where: { ticketId: ticket0.id }, select: { id: true } }).catch(() => []);
      const extraF = curF.map((t) => t.id).filter((id) => !ftr0Ids.has(id));
      if (extraF.length) await prisma.flowTransition.deleteMany({ where: { id: { in: extraF } } }).catch(() => undefined);
      await prisma.flowTicket.update({ where: { id: ticket0.id }, data: { status: ticket0.status } }).catch(() => undefined);
    }
    if (app0?.status) await prisma.teamJoinApplication.update({ where: { id: APP_ID }, data: { status: app0.status } });
    console.log(`清理：还原 ${APP_ID} → ${app0?.status}（删除 ${extraCount(extra)} 条新增留痕）`);
  } catch (e) {
    console.log('清理失败:', e?.message);
  }
  await prisma.$disconnect();
}
function extraCount(x) { return Array.isArray(x) ? x.length : 0; }
