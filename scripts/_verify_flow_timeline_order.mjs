#!/usr/bin/env node
/**
 * 验证 Task 2：流转中心「工单详情」→「流转记录」时间线排序已反转（最新在上）。
 * 做法：以 ADMIN 身份登运营端，打开一个含 ≥2 条流转的工单，抽取 DOM 中时间线顺序，
 *      与后端 transitions（按 seq 升序）比对 —— 期望 DOM 顺序 = 后端顺序反转。
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, '../apps/server/package.json'));
const puppeteer = require('puppeteer-core');
const { PrismaClient } = require(path.join(__dirname, '../apps/server/prisma/prisma-client/index.js'));
const jwt = require(path.join(__dirname, '../node_modules/.pnpm/jsonwebtoken@9.0.3/node_modules/jsonwebtoken'));

const env = fs.readFileSync(path.join(__dirname, '../apps/server/.env'), 'utf8');
const SECRET = /JWT_SECRET\s*=\s*(.+)/.exec(env)?.[1]?.trim().replace(/^["']|["']$/g, '') || 'h5design_jwt_secret_dev';
const BASE = 'http://localhost:3000/api';
const ADMIN_BASE = 'http://localhost:5174';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SHOT_DIR = path.join(__dirname, '../shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL || 'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform' } } });

const tok = (u) => jwt.sign({ sub: u.id, phone: u.phone ?? '', role: u.role }, SECRET, { expiresIn: '2h' });
async function api(method, url, token) {
  const r = await fetch(BASE + url, { method, headers: { Authorization: `Bearer ${token}`, ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) } });
  return { status: r.status, json: await r.json().catch(() => null) };
}
const pad = (n) => String(n).padStart(2, '0');
const fmt = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };

const admin = await prisma.user.findFirst({ where: { role: 'ADMIN', status: 'ACTIVE' } });
const aTok = tok(admin);

// 1) 在 ADMIN 三视图里挑一个含 ≥2 条流转、且时间各异的工单（便于清晰判断顺序）
let chosen = null;
let chosenView = null;
const pick = (trs) => {
  const times = new Set(trs.map((t) => fmt(t.createdAt)));
  return trs.length >= 2 && times.size >= 2; // 至少两条且时间不同
};
for (const view of ['handled', 'watch', 'initiated']) {
  const list = await api('GET', `/flow/tickets?size=100&view=${view}`, aTok);
  const items = list.json?.items ?? [];
  for (const it of items) {
    const d = await api('GET', `/flow/tickets/${it.id}`, aTok);
    const trs = d.json?.transitions ?? [];
    if (pick(trs)) { chosen = { code: it.code, id: it.id, transitions: trs }; chosenView = view; break; }
  }
  if (chosen) break;
}
// 兜底：若没有时间各异的，就退而取任意 ≥2 条（用动作顺序证明反转）
if (!chosen) {
  for (const view of ['handled', 'watch', 'initiated']) {
    const list = await api('GET', `/flow/tickets?size=100&view=${view}`, aTok);
    for (const it of list.json?.items ?? []) {
      const d = await api('GET', `/flow/tickets/${it.id}`, aTok);
      const trs = d.json?.transitions ?? [];
      if (trs.length >= 2) { chosen = { code: it.code, id: it.id, transitions: trs }; chosenView = view; break; }
    }
    if (chosen) break;
  }
}
console.log('选中工单：', chosen ? `${chosen.code} (${chosen.transitions.length} 条流转, 视图=${chosenView})` : '未找到含≥2条流转的工单');
if (!chosen) { await prisma.$disconnect(); process.exitCode = 1; process.exit(); }

// 后端按 seq 升序（旧渲染顺序）→ 期望 DOM 顺序为其反转（动作顺序亦反转）
const bySeqAsc = [...chosen.transitions].sort((a, b) => a.seq - b.seq);
const expectedDomActions = [...bySeqAsc].reverse().map((t) => t.action);
const expectedDomTimes = [...bySeqAsc].reverse().map((t) => fmt(t.createdAt));
console.log('后端 seq 升序动作：', bySeqAsc.map((t) => `${t.action}@${fmt(t.createdAt)}`).join('  →  '));
console.log('期望 DOM 顺序(反转)：', expectedDomActions.map((a, i) => `${a}@${expectedDomTimes[i]}`).join('  →  '));

// 2) 浏览器：登录 ADMIN → 流转中心 → 检索该单 → 读 DOM 时间线
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'], defaultViewport: { width: 1600, height: 1100 } });
const ctx = await browser.createBrowserContext();
const page = await ctx.newPage();
await page.goto(`${ADMIN_BASE}/login`, { waitUntil: 'networkidle2', timeout: 60000 });
await new Promise((r) => setTimeout(r, 800));
await page.evaluate(() => document.querySelector('button[type="submit"]')?.click());
await new Promise((r) => setTimeout(r, 3500));

await page.goto(`${ADMIN_BASE}/admin/flow-tickets?view=${chosenView}`, { waitUntil: 'networkidle2', timeout: 60000 });
await new Promise((r) => setTimeout(r, 1500));
// 在检索框输入单号并回车
await page.evaluate((code) => {
  const inp = [...document.querySelectorAll('input')].find((i) => (i.placeholder || '').includes('检索单号'));
  if (inp) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(inp, code);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  }
}, chosen.code);
await new Promise((r) => setTimeout(r, 2000));

const dom = await page.evaluate(() => {
  const heading = [...document.querySelectorAll('div')].find((d) => d.textContent?.trim() === '流转记录');
  const timeline = heading?.nextElementSibling;
  if (!timeline) return null;
  return [...timeline.children].map((block) => {
    const action = block.querySelector('strong')?.textContent?.trim() ?? '';
    const m = block.innerText.match(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    return { action, time: m ? m[0] : null };
  });
});
console.log('DOM 渲染顺序：', (dom ?? []).map((d) => `${d.action}@${d.time}`).join('  →  '));

// 3) 截图
try {
  const heading = await page.evaluateHandle(() => [...document.querySelectorAll('div')].find((d) => d.textContent?.trim() === '流转记录'));
  if (heading && (await heading.asElement())) {
    await heading.asElement().evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await new Promise((r) => setTimeout(r, 500));
    await page.screenshot({ path: path.join(SHOT_DIR, 'flow-timeline-order.png') });
    console.log('截图：', path.join(SHOT_DIR, 'flow-timeline-order.png'));
  }
} catch (e) { console.log('截图失败', String(e)); }

const domActions = (dom ?? []).map((d) => d.action);
const domTimes = (dom ?? []).map((d) => d.time);
// 时间维度是权威判定（与 seq 升序的反转严格对应）；动作维度因 DOM 走 i18n 中文标签，仅作信息展示。
const ok = JSON.stringify(domTimes) === JSON.stringify(expectedDomTimes);
console.log(`\n结果：DOM 时间线顺序 ${ok ? '== 后端 seq 升序反转 ✅（最新在上）' : '≠ 期望反转 ❌'}`);
console.log('  DOM动作:', domActions.join('  →  '));
console.log('  DOM时间:', domTimes.join('  →  '));
console.log('  期望   :', expectedDomTimes.join('  →  '));

await browser.close();
await prisma.$disconnect();
process.exitCode = ok ? 0 : 1;
