#!/usr/bin/env node
/**
 * 「资格申请」详情页页头昵称标签移除验收（2026-11-13 第七轮）
 *
 * 需求：web 与运营端用户视角「资格申请」详情页顶部，去掉「新建业务申请」旁边
 *       重复的昵称标签（Kadinas01）；姓名仍由「我的身份」身份卡承载。
 *
 * 校验分两层，互不依赖、各自可独立复跑：
 *  S 静态：两份详情页 PageHead 不再传 chip；共享 PageHead 组件仍保留 chip 能力
 *          （其他页面不受影响）；身份卡仍渲染姓名 / 手机号。
 *  W / A 真实 UI：页头容器（h2 的祖父节点）内不含昵称、无 999px 胶囊；
 *          身份卡仍显示昵称；「新建业务申请」按钮仍在；生成两端截图。
 *
 * 只读验收（不提交申请、不改 DB）；真实登录态；每相位独立 browser context；try/finally 清理。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));
const puppeteer = require('puppeteer-core');

const WEB = 'http://localhost:5173';
const ADMIN = 'http://localhost:5174';
const API = 'http://localhost:3000/api';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PHONE = '13900009988';
const NICK = 'Kadinas01';
const PWD = 'dev123456';
const ADMIN_PHONE = '13800000002';
const SHOTS = path.join(ROOT, 'shots');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const results = [];
const check = (name, ok, detail = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  :: ' + detail : ''}`);
};

let browser = null;
let cleaned = false;
async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try { if (browser) await browser.close(); } catch { /* ignore */ }
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { cleanup().finally(() => { process.exitCode = 130; }); });
}
async function newPage(width = 1360, height = 900) {
  const ctx = typeof browser.createBrowserContext === 'function'
    ? await browser.createBrowserContext()
    : await browser.createIncognitoBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width, height });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 240)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 240));
  });
  return { ctx, page, errors };
}
async function realLogin(account, password = PWD) {
  const r = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account, password }),
  });
  const b = await r.json();
  if (r.status !== 200 || !b.accessToken) throw new Error(`真实登录失败 ${account}: ${r.status} ${JSON.stringify(b).slice(0, 160)}`);
  return b;
}

/**
 * 页头 / 身份卡快照：两端用同一套「按语义向上收敛」的读取逻辑。
 * - 页头容器 = h2（资格申请）的祖父 div（PageHead 根，web/admin 同构）
 * - 身份卡 = 「我的身份」标题所在的最近 <section>（两端 Panel 均为 section）
 * 不依赖 testid，避免为一次 UI 删减往共享组件里塞测试标记。
 */
const readHead = (page, nick) => page.evaluate((nick) => {
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const h2 = [...document.querySelectorAll('h2')].find((h) => clean(h.innerText) === '资格申请')
    ?? document.querySelector('h2');
  const head = h2?.parentElement?.parentElement ?? null;
  const headText = clean(head?.innerText);
  const pillCount = head
    ? [...head.querySelectorAll('*')].filter((el) => {
      const cs = getComputedStyle(el);
      const radius = cs.borderTopLeftRadius || '';
      return /^(999px|9999px|1000px|50%)$/.test(radius) || /rounded-full/.test(String(el.className || ''));
    }).length
    : -1;
  const idTitle = [...document.querySelectorAll('*')].find((el) =>
    clean(el.childNodes.length === 1 ? el.textContent : '') === '我的身份'
    || clean(el.textContent) === '我的身份');
  const card = idTitle?.closest('section') ?? null;
  const cardText = clean(card?.innerText);
  const buttons = [...document.querySelectorAll('button')].map((b) => clean(b.innerText));
  return {
    path: location.pathname,
    headFound: !!head,
    headTitleOk: headText.includes('资格申请'),
    headText,
    headHasNick: headText.includes(nick),
    headPillCount: pillCount,
    cardFound: !!card,
    cardHasNick: cardText.includes(nick),
    cardText: cardText.slice(0, 160),
    newApplyBtn: buttons.includes('新建业务申请'),
  };
}, nick);

/** 运营端用户视角入口：真实 UI 登录 → 切视角 → 按手机号选对象 → 打开「资格申请」 */
async function enterAdminApply(page) {
  await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle2', timeout: 60000 });
  await wait(800);
  await page.evaluate((acc, pwd) => {
    const ins = [...document.querySelectorAll('form input')];
    const phone = ins.find((i) => /管理员手机号|手机号/.test(i.placeholder || '')) ?? ins.find((i) => i.type === 'text');
    const secret = ins.find((i) => i.type === 'password');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    for (const [el, v] of [[phone, acc], [secret, pwd]]) {
      if (!el) continue;
      setter.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, ADMIN_PHONE, PWD);
  await page.evaluate(() => document.querySelector('button[type="submit"]')?.click());
  await wait(3300);
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('header button')].find((x) => x.innerText.trim() === '用户视角');
    b?.click();
  });
  await wait(2200);
  await page.evaluate((kw) => {
    const all = [...document.querySelectorAll('.ant-select input')];
    const i = all[all.length - 1];
    if (!i) return;
    i.focus();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(i, kw);
    i.dispatchEvent(new Event('input', { bubbles: true }));
  }, PHONE);
  await wait(400);
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => /检\s*索/.test((x.innerText || '').trim()));
    b?.click();
  });
  await page.waitForSelector('.ant-select-item-option', { timeout: 15000 });
  let picked = false;
  for (const o of await page.$$('.ant-select-item-option')) {
    const tx = (await o.evaluate((n) => n.innerText.trim())) || '';
    if (tx.includes(PHONE)) { await o.evaluate((n) => { n.scrollIntoView({ block: 'center' }); n.click(); }); picked = true; break; }
  }
  await wait(1800);
  await page.evaluate(() => document.querySelector('[data-menu="user/apply"]')?.click());
  await page.waitForFunction(() => (document.body.innerText || '').includes('我的申请'), { timeout: 20000 });
  await wait(1200);
  return { picked };
}

try {
  fs.mkdirSync(SHOTS, { recursive: true });

  /* ─────────────── S 静态结构 ─────────────── */
  const web = read('apps/web/src/user/Apply.tsx');
  const admin = read('apps/admin/src/pages/user/UserApply.tsx');
  const webHeadComp = read('apps/web/src/user/shared.tsx');
  const adminHeadComp = read('apps/admin/src/components/ui/PageHead.tsx');
  const webPageHead = (web.match(/<PageHead[\s\S]*?\/>/) ?? [''])[0];
  const adminPageHead = (admin.match(/<PageHead[\s\S]*?\/>/) ?? [''])[0];

  check('S1 Web 详情页 PageHead 不再传 chip', !!webPageHead && !/chip\s*=/.test(webPageHead)
    && webPageHead.includes('common:userCenter.menu.apply'));
  check('S2 运营端详情页 PageHead 不再传 chip', !!adminPageHead && !/chip\s*=/.test(adminPageHead)
    && adminPageHead.includes('common:userCenter.menu.apply'));
  check('S3 两端共享 PageHead 组件仍保留 chip 能力（其他页面零影响）',
    /chip\?:\s*ReactNode/.test(adminHeadComp) && /chip\s*!=\s*null/.test(adminHeadComp)
    && /chip\?:\s*ReactNode/.test(webHeadComp) && /chip\s*!=\s*null/.test(webHeadComp));
  check('S4 Web 身份卡仍渲染昵称 / 掩码手机号（姓名未从页面消失）',
    /user\?\.nickname/.test(web) && /maskPhone\(\(user as any\)\?\.phone\)/.test(web));
  check('S5 运营端身份卡仍渲染 displayName / 掩码手机号（姓名未从页面消失）',
    /\{displayName\}/.test(admin) && /maskPhone\(profile\?\.phone\)/.test(admin));
  check('S6 两端「新建业务申请」入口未受影响',
    /userCenter\.apply\.newApply/.test(web) && /navigate\('\/user\/apply-form'/.test(web)
    && /A\('newApply', '新建业务申请'\)/.test(admin) && /navigate\('\/user\/apply-form'\)/.test(admin));

  /* ─────────────── 真实登录态 ─────────────── */
  const login = await realLogin(PHONE);
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none'],
  });

  /* ─────────────── W Web ─────────────── */
  {
    const { ctx, page, errors } = await newPage();
    try {
      await page.goto(WEB, { waitUntil: 'networkidle2', timeout: 60000 });
      await page.evaluate((t, u) => {
        localStorage.setItem('access_token', t);
        localStorage.setItem('refresh_token', t);
        localStorage.setItem('user_info', JSON.stringify(u));
      }, login.accessToken, login.user);
      await page.goto(`${WEB}/user/apply`, { waitUntil: 'networkidle2', timeout: 60000 });
      await page.waitForFunction(() => (document.body.innerText || '').includes('我的申请'), { timeout: 20000 });
      await wait(900);
      const s = await readHead(page, NICK);
      check('W1 Web 落在「资格申请」详情页', s.path === '/user/apply' && s.headFound && s.headTitleOk, s.headText.slice(0, 90));
      check('W2 Web 页头不含昵称标签', !s.headHasNick && s.headPillCount === 0,
        `pill=${s.headPillCount} head="${s.headText.slice(0, 90)}"`);
      check('W3 Web「我的身份」卡仍展示昵称', s.cardFound && s.cardHasNick, s.cardText);
      check('W4 Web「新建业务申请」按钮仍在', s.newApplyBtn);
      check('W5 Web 页面无运行时异常', errors.length === 0, errors.slice(0, 2).join(' | '));
      const shot = path.join(SHOTS, 'apply-head-web.png');
      await page.screenshot({ path: shot });
      check('W6 Web 页头截图已生成', fs.existsSync(shot));
    } finally { await ctx.close(); }
  }

  /* ─────────────── A 运营端用户视角 ─────────────── */
  {
    const { ctx, page, errors } = await newPage();
    try {
      const entered = await enterAdminApply(page);
      const s = await readHead(page, NICK);
      check('A1 运营端已选中监督对象并落在「资格申请」详情页',
        entered.picked && s.path === '/user/apply' && s.headFound && s.headTitleOk, s.headText.slice(0, 90));
      check('A2 运营端页头不含昵称标签', !s.headHasNick && s.headPillCount === 0,
        `pill=${s.headPillCount} head="${s.headText.slice(0, 90)}"`);
      check('A3 运营端「我的身份」卡仍展示昵称', s.cardFound && s.cardHasNick, s.cardText);
      check('A4 运营端「新建业务申请」按钮仍在', s.newApplyBtn);
      check('A5 运营端页面无运行时异常', errors.length === 0, errors.slice(0, 2).join(' | '));
      const shot = path.join(SHOTS, 'apply-head-admin.png');
      await page.screenshot({ path: shot });
      check('A6 运营端页头截图已生成', fs.existsSync(shot));
    } finally { await ctx.close(); }
  }

  const codes = [];
  for (const p of [3000, 5173, 5174]) {
    try { codes.push((await fetch(`http://localhost:${p}/health`)).status); } catch { codes.push(0); }
  }
  check('S7 服务健康（3000 / 5173 / 5174 均 200）', codes.every((c) => c === 200), codes.join(','));
} catch (e) {
  console.error('\nVERIFY EXCEPTION:', e?.stack || String(e));
  results.push(false);
} finally {
  await cleanup();
}

const pass = results.filter(Boolean).length;
console.log(`\n==== ${pass}/${results.length} PASS ====`);
process.exitCode = pass === results.length ? 0 : 1;
