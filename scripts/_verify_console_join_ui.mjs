#!/usr/bin/env node
/**
 * 「加入管理总台团队」Web 端真实浏览器冒烟（2026-11-17）
 *
 * 验证需求1 的交互闭环（静态脚本只证源码，本脚本证运行时 DOM）：
 *  - 登录 → /user/apply-form，申请类型=加入时申请层次出现第三张「管理总台」卡
 *  - 操作提示加入说明含「管理总台」
 *  - 点击管理总台卡：选中态生效、归属团队字段隐藏、无团队检索请求异常
 *  - 切到「入驻」：管理总台卡消失、层次回落服务商（入驻管线零改动）
 * 只读，不提交；try/finally + 独立 browser context；每步截图。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));
const puppeteer = require('puppeteer-core');

const WEB = 'http://localhost:5173';
const API = 'http://localhost:3000/api';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PHONE = '13900009988';
const PWD = 'dev123456';
const SHOTS = path.join(ROOT, 'shots');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const ok = (name, cond, detail = '') => {
  results.push(!!cond);
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  :: ' + detail : ''}`);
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

async function realLogin(account, password) {
  const r = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account, password }),
  });
  const b = await r.json();
  if (r.status !== 200 || !b.accessToken) throw new Error(`登录失败 ${account}: ${r.status} ${JSON.stringify(b).slice(0, 160)}`);
  return b;
}

/** 读取表单 DOM 快照 */
const snap = (page) => page.evaluate(() => {
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const radios = {};
  document.querySelectorAll('[role="radio"]').forEach((el) => {
    const id = el.getAttribute('data-testid');
    if (!id) return;
    radios[id] = { checked: el.getAttribute('aria-checked') === 'true', text: clean(el.innerText) };
  });
  const tip = clean(document.querySelector('[data-testid="apply-operation-tip"]')?.innerText);
  const has = (t) => (document.body.innerText || '').includes(t);
  return {
    radios,
    radioCount: Object.keys(radios).length,
    tip,
    hasRegionLabel: has('所属区域'),
    hasTargetLabel: has('归属团队'),
    hasSubmit: has('提交申请'),
  };
});

try {
  fs.mkdirSync(SHOTS, { recursive: true });
  const login = await realLogin(PHONE, PWD);
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none'],
  });
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 1360, height: 1000 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 240)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 240));
  });

  try {
    await page.goto(WEB, { waitUntil: 'networkidle2', timeout: 60000 });
    await page.evaluate((t, u) => {
      localStorage.setItem('access_token', t);
      localStorage.setItem('refresh_token', t);
      localStorage.setItem('user_info', JSON.stringify(u));
    }, login.accessToken, login.user);
    await page.goto(`${WEB}/user/apply`, { waitUntil: 'networkidle2', timeout: 60000 });
    await page.waitForFunction(() => (document.body.innerText || '').includes('我的申请'), { timeout: 20000 });
    await wait(700);
    const entered = await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === '新建业务申请');
      if (!b) return false;
      b.click();
      return true;
    });
    await page.waitForFunction(() => location.pathname === '/user/apply-form', { timeout: 15000 });
    await page.waitForSelector('[data-testid="panel-identity-material"]', { timeout: 20000 });
    await wait(900);
    ok('W-UI1 由「新建业务申请」进入表单页', entered);

    let s = await snap(page);
    ok('W-UI2 加入隧道出现第三张「管理总台」层次卡（radio 总数=5）',
      s.radioCount === 5 && !!s.radios['apply-radio-CONSOLE'],
      `count=${s.radioCount} keys=${Object.keys(s.radios).join(',')}`);
    ok('W-UI3 操作提示含「服务商 / 代理商 / 管理总台团队」',
      s.tip.includes('服务商 / 代理商 / 管理总台团队'), `tip=${s.tip.slice(0, 90)}`);
    ok('W-UI4 管理总台卡默认未选中', s.radios['apply-radio-CONSOLE']?.checked === false);

    await page.screenshot({ path: path.join(SHOTS, 'console-join-web-default.png'), fullPage: true });
    ok('W-UI5 默认态截图已生成', fs.existsSync(path.join(SHOTS, 'console-join-web-default.png')));

    // 点击管理总台卡
    await page.evaluate(() => document.querySelector('[data-testid="apply-radio-CONSOLE"]')?.click());
    await wait(600);
    s = await snap(page);
    ok('W-UI6 点击后管理总台卡选中', s.radios['apply-radio-CONSOLE']?.checked === true);
    ok('W-UI7 选中管理总台后「归属团队」字段隐藏', !s.hasTargetLabel, `hasTarget=${s.hasTargetLabel}`);
    await page.screenshot({ path: path.join(SHOTS, 'console-join-web-selected.png'), fullPage: true });
    ok('W-UI8 选中态截图已生成', fs.existsSync(path.join(SHOTS, 'console-join-web-selected.png')));

    // 切到入驻：管理总台卡应消失，层次回落服务商
    await page.evaluate(() => document.querySelector('[data-testid="apply-radio-SETTLE"]')?.click());
    await wait(600);
    s = await snap(page);
    ok('W-UI9 切「入驻」后管理总台卡消失（入驻管线零改动，radio 总数=4）',
      !s.radios['apply-radio-CONSOLE'] && s.radioCount === 4,
      `count=${s.radioCount} hasConsole=${!!s.radios['apply-radio-CONSOLE']}`);
    ok('W-UI10 入驻态层次回落服务商', s.radios['apply-radio-PROVIDER']?.checked === true);
    ok('W-UI11 全程无运行时异常', errors.length === 0, errors.slice(0, 2).join(' | '));
  } finally { await ctx.close(); }
} catch (e) {
  console.error('\nVERIFY EXCEPTION:', e?.stack || String(e));
  results.push(false);
} finally {
  await cleanup();
}

const pass = results.filter(Boolean).length;
console.log(`\n==== ${pass}/${results.length} PASS ====`);
process.exitCode = pass === results.length ? 0 : 1;
