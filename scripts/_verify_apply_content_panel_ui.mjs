#!/usr/bin/env node
/**
 * 「申请内容」板块 UI 验收 —— web 用户视角 + 运营端用户视角。
 *
 * 断言：① 板块位于「状态」上方；② 字段按业务申请表单动态生成且值来自申请单；
 * ③ 两列网格行数正确（奇数补空位）；④ 流转记录不再出现「申请内容：」芯片；
 * ⑤ 表单「归所团队」已更名为「归属团队」。
 * 运营端服务商视角 / web 服务商视角复用同一 RowDetail / Apply.tsx，代码链路天然一致。
 */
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
const ADMIN = 'http://localhost:5174';
const CODE = 'JA-20261105-9DM7';
const OUT_WEB = path.join(ROOT, 'shots', 'apply-web-content-panel.png');
const OUT_ADMIN = path.join(ROOT, 'shots', 'apply-admin-user-content-panel.png');

const envData = fs.readFileSync(path.join(ROOT, 'apps/server/.env'), 'utf8');
const SECRET = /JWT_SECRET\s*=\s*(.+)/.exec(envData)?.[1]?.trim().replace(/^["']|["']$/g, '') || 'h5design_jwt_secret_dev';
const prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL || 'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform' } } });

let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 展开详情的 DOM 快照（在页面内执行，不引用外部变量） */
function collectDom() {
  const leaves = Array.from(document.querySelectorAll('*')).filter((e) => e.children.length === 0);
  const findLeaf = (txt) => leaves.find((e) => (e.textContent || '').trim() === txt) || null;
  const contentH = findLeaf('申请内容');
  const statusH = findLeaf('状态');
  const section = contentH ? contentH.parentElement : null;
  const sectionText = section ? section.innerText || '' : '';
  const order =
    contentH && statusH
      ? contentH.compareDocumentPosition(statusH) & Node.DOCUMENT_POSITION_FOLLOWING
        ? 'content-before-status'
        : 'status-before-content'
      : 'missing-header';
  const body = document.body.innerText || '';
  return {
    hasContentTitle: !!contentH,
    hasStatusTitle: !!statusH,
    order,
    sectionText,
    bodyChip: body.includes('申请内容：'),
    bodyOldLabel: body.includes('归所团队'),
    bodyNewLabel: body.includes('归属团队'),
    gridRows: section ? section.querySelectorAll('div[style*="grid-template-columns"]').length : 0,
  };
}

/** 从「申请内容」标题向上找到包含四块板块的展开容器 */
async function expandedContainer(page) {
  return page.evaluateHandle(() => {
    const leaves = Array.from(document.querySelectorAll('*')).filter((e) => e.children.length === 0);
    const h = leaves.find((e) => (e.textContent || '').trim() === '申请内容');
    if (!h) return null;
    let p = h.parentElement;
    while (p) {
      const txt = p.innerText || '';
      if (txt.includes('流转记录') && txt.includes('状态')) return p;
      p = p.parentElement;
    }
    return null;
  });
}

async function assertCommon(page, tag, expected) {
  const d = await page.evaluate(collectDom);
  console.log(`[${tag}] DOM:`, JSON.stringify({ ...d, sectionText: d.sectionText.replace(/\s+/g, ' ').slice(0, 220) }));
  check(`${tag} 存在「申请内容」标题`, d.hasContentTitle);
  check(`${tag} 存在「状态」标题`, d.hasStatusTitle);
  check(`${tag} 申请内容板块位于状态板块上方`, d.order === 'content-before-status', d.order);
  for (const label of ['申请类型', '申请层次', '归属团队', '所属区域', '申请说明']) {
    check(`${tag} 含字段「${label}」`, d.sectionText.includes(`${label}:`));
  }
  check(`${tag} 申请类型值=加入`, d.sectionText.includes('申请类型: 加入'));
  check(`${tag} 申请层次值=服务商`, d.sectionText.includes('申请层次: 服务商'));
  check(`${tag} 归属团队值非空`, /归属团队:\s*\S/.test(d.sectionText) && !d.sectionText.includes('归属团队: —'));
  check(`${tag} 所属区域为完整行政链`, d.sectionText.includes('新疆维吾尔自治区'));
  check(`${tag} 申请说明取申请单落库值`, expected.reason ? d.sectionText.includes(expected.reason) : /申请说明:\s*\S/.test(d.sectionText), expected.reason || '(fallback)');
  check(`${tag} 两列网格补齐为 3 行`, d.gridRows === 3, `rows=${d.gridRows}`);
  check(`${tag} 流转记录无「申请内容：」芯片`, !d.bodyChip);
  check(`${tag} 页面无旧文案「归所团队」`, !d.bodyOldLabel);
  return d;
}

async function screenshotExpanded(page, out, tag) {
  const handle = await expandedContainer(page);
  const el = handle.asElement();
  if (!el) {
    check(`${tag} 截图容器可定位`, false);
    return false;
  }
  try {
    await el.screenshot({ path: out });
    check(`${tag} 截图保存`, true, out);
    return true;
  } catch (e) {
    check(`${tag} 截图保存`, false, e.message);
    return false;
  }
}

/* ───────────────────────── web 端 Matao ───────────────────────── */
async function runWeb(browser, expected) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 1000, deviceScaleFactor: 2 });
  const matao = await prisma.user.findFirst({ where: { phone: '13900009988' } });
  const tok = jwt.sign({ sub: matao.id, phone: matao.phone ?? '', role: matao.role }, SECRET, { expiresIn: '2h' });
  const meRes = await fetch(`${WEB}/api/user/me`, { headers: { Authorization: `Bearer ${tok}` } });
  const me = await meRes.json();

  await page.goto(WEB, { waitUntil: 'networkidle2', timeout: 60000 });
  await page.evaluate((at, user) => {
    localStorage.setItem('access_token', at);
    localStorage.setItem('refresh_token', at);
    localStorage.setItem('user_info', JSON.stringify(user));
  }, tok, me);
  await page.goto(`${WEB}/user/apply`, { waitUntil: 'networkidle2', timeout: 60000 });
  await sleep(1200);

  const clicked = await page.evaluate((code) => {
    const rows = Array.from(document.querySelectorAll('li, tr, div'));
    for (const el of rows) {
      if (!el.children.length || !(el.textContent || '').includes(code)) continue;
      const b = Array.from(el.querySelectorAll('button')).find((x) => (x.textContent || '').includes('查看进度'))
        || Array.from(el.parentElement?.querySelectorAll('button') ?? []).find((x) => (x.textContent || '').includes('查看进度'));
      if (b) { b.click(); return true; }
    }
    return false;
  }, CODE);
  check('web 点击「查看进度」', clicked);
  await page.waitForFunction(() => (document.body.innerText || '').includes('申请内容'), { timeout: 15000 }).catch(() => {});
  await sleep(600);

  await assertCommon(page, 'web', expected);
  await page.evaluate(() => {
    const dlg = document.querySelector('[role="alertdialog"]');
    const mask = dlg?.parentElement;
    if (mask && String(mask.className || '').includes('fixed')) mask.style.display = 'none';
  });
  await screenshotExpanded(page, OUT_WEB, 'web');

  // 表单页「归属团队」更名
  await page.goto(`${WEB}/user/apply-form`, { waitUntil: 'networkidle2', timeout: 60000 });
  await sleep(900);
  const form = await page.evaluate(() => {
    const body = document.body.innerText || '';
    return { hasNew: body.includes('归属团队'), hasOld: body.includes('归所团队') };
  });
  check('web 业务申请表单显示「归属团队」', form.hasNew);
  check('web 业务申请表单无「归所团队」', !form.hasOld);
  await page.close();
}

/* ─────────────────────── 运营端 用户视角 Matao ─────────────────────── */
async function runAdmin(browser, expected) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 1000, deviceScaleFactor: 2 });

  await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle2', timeout: 60000 });
  await sleep(800);
  await page.evaluate(() => document.querySelector('button[type="submit"]')?.click());
  await sleep(3500);
  check('运营端登录成功', !/\/login/.test(page.url()));

  await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('header button')).find((b) => b.innerText.trim() === '用户视角');
    if (btn) btn.click();
  });
  await sleep(2200);
  await page.evaluateHandle(() => {
    const set = Array.from(document.querySelectorAll('.ant-select'));
    for (const s of set) {
      const ph = s.querySelector('input[placeholder]');
      if (ph && /检索|对象|用户/.test(ph.placeholder)) return ph;
    }
    return Array.from(document.querySelectorAll('.ant-select input')).pop() || null;
  }).then(async (h) => {
    const el = h.asElement();
    if (!el) return;
    await el.evaluate((node) => {
      node.focus();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(node, 'Matao');
      node.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await sleep(300);
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) => b.innerText.trim() === '检索');
      btn?.click();
    });
    try {
      await page.waitForSelector('.ant-select-item-option', { timeout: 15000 });
      const opts = await page.$$('.ant-select-item-option');
      for (const o of opts) {
        if ((await o.evaluate((n) => n.innerText.trim()))?.includes('Matao')) {
          await o.evaluate((n) => { n.scrollIntoView({ block: 'center' }); n.click(); });
          await sleep(2500);
          break;
        }
      }
    } catch { /* no options */ }
  });
  await page.evaluate(() => document.querySelector('[data-menu="user/apply"]')?.click());
  await sleep(3000);

  const clicked = await page.evaluate((code) => {
    const rows = Array.from(document.querySelectorAll('li, tr, div'));
    for (const el of rows) {
      if (!el.children.length || !(el.textContent || '').includes(code)) continue;
      const b = Array.from(el.querySelectorAll('button')).find((x) => (x.textContent || '').includes('查看进度'))
        || Array.from(el.parentElement?.querySelectorAll('button') ?? []).find((x) => (x.textContent || '').includes('查看进度'));
      if (b) { b.click(); return true; }
    }
    return false;
  }, CODE);
  check('运营端点击「查看进度」', clicked);
  await page.waitForFunction(() => (document.body.innerText || '').includes('申请内容'), { timeout: 15000 }).catch(() => {});
  await sleep(700);

  await assertCommon(page, '运营端用户视角', expected);
  await screenshotExpanded(page, OUT_ADMIN, '运营端用户视角');
  await page.close();
}

/* ─────────────────────────── main ─────────────────────────── */
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  const matao = await prisma.user.findFirst({ where: { phone: '13900009988' } });
  const join = await prisma.teamJoinApplication.findFirst({
    where: { userId: matao.id, id: { endsWith: '9dm7' } },
    select: { id: true, reason: true, regionLabel: true },
  });
  const expected = { reason: (join?.reason || '').trim() };
  console.log('目标申请单:', JSON.stringify({ ...join, reason: expected.reason }));
  await runWeb(browser, expected);
  await runAdmin(browser, expected);
} finally {
  await browser.close();
  await prisma.$disconnect();
}
console.log(`\nRESULT ${pass}/${pass + fail}`);
process.exitCode = fail ? 1 : 0;
