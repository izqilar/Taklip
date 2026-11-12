#!/usr/bin/env node
/** 截取 web 端 Matao「我的申请」JA-20261105-9DM7 展开后的「流转记录」面板，
 *  确认新增的「申请内容：擅长主持人，婚礼策划」内联展示。 */
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));
const puppeteer = require('puppeteer-core');
const { PrismaClient } = require(path.join(ROOT, 'apps/server/prisma/prisma-client/index.js'));
const jwt = require(path.join(ROOT, 'node_modules/.pnpm/jsonwebtoken@9.0.3/node_modules/jsonwebtoken'));
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const WEB = 'http://localhost:5173';
const OUT = path.join(ROOT, 'shots', 'apply-web-applycontent.png');
const prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL || 'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform' } } });

const envData = fs.readFileSync(path.join(ROOT, 'apps/server/.env'), 'utf8');
const SECRET = /JWT_SECRET\s*=\s*(.+)/.exec(envData)?.[1]?.trim().replace(/^["']|["']$/g, '') || 'h5design_jwt_secret_dev';

// 1) 直接为 Matao 签发 JWT，并通过 /user/me 取规范 user 对象
const matao = await prisma.user.findFirst({ where: { phone: '13900009988' } });
const tok = jwt.sign({ sub: matao.id, phone: matao.phone ?? '', role: matao.role }, SECRET, { expiresIn: '2h' });
const meRes = await fetch(`${WEB}/api/user/me`, { headers: { Authorization: `Bearer ${tok}` } });
const me = await meRes.json();
await prisma.$disconnect();

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1100, height: 900, deviceScaleFactor: 2 });

// 2) 注入登录态到 localStorage（与 web 会话层键名一致）
await page.goto(WEB, { waitUntil: 'networkidle2', timeout: 60000 });
await page.evaluate(
  (at, me) => {
    localStorage.setItem('access_token', at);
    localStorage.setItem('refresh_token', at);
    localStorage.setItem('user_info', JSON.stringify(me));
  },
  tok,
  me,
);
console.log('injected token for:', me?.nickname ?? me?.phone ?? matao.phone);

// 2) 进入「我的申请」并展开目标单
await page.goto(`${WEB}/user/apply`, { waitUntil: 'networkidle2', timeout: 60000 });
await new Promise((r) => setTimeout(r, 1200));

// 找到含 JA-20261105-9DM7 的行，点击其「查看进度」
const clicked = await page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('div, tr, li'));
  for (const el of rows) {
    if (el.children.length === 0) continue;
    if (el.textContent && el.textContent.includes('JA-20261105-9DM7')) {
      // 向上找最近的「查看进度」按钮
      const btns = Array.from(el.querySelectorAll('button'));
      const b = btns.find((x) => x.textContent && x.textContent.includes('查看进度'));
      if (b) { b.click(); return true; }
      // 否则在父容器内查找
      const pb = Array.from(el.parentElement?.querySelectorAll('button') ?? []).find((x) => x.textContent?.includes('查看进度'));
      if (pb) { pb.click(); return true; }
    }
  }
  return false;
});
console.log('clicked 查看进度:', clicked);
await new Promise((r) => setTimeout(r, 1500));

// 3) 定位「流转记录」面板并截图
const panel = await page.evaluateHandle(() => {
  const headers = Array.from(document.querySelectorAll('*'));
  for (const h of headers) {
    if (h.children.length === 0 && h.textContent && h.textContent.trim() === '流转记录') {
      // 回到其所在的 Panel 容器（通常是带 overflow-hidden 的 section）
      let p = h;
      for (let i = 0; i < 6; i++) { p = p.parentElement; if (!p) break; if (p.className && /overflow-hidden|rounded|panel/i.test(p.className)) return p; }
      return h;
    }
  }
  return null;
});
let shot = false;
if (panel) {
  await panel.screenshot({ path: OUT }).then(() => { shot = true; }).catch((e) => console.log('screenshot err', e.message));
}
console.log('screenshot saved:', shot, OUT);
await browser.close();
process.exit(shot ? 0 : 2);
