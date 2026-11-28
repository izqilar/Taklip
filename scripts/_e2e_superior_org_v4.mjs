#!/usr/bin/env node
/**
 * 账户详情「所属主管部门」v4 E2E（2026-11-26）
 * ① 运营端代理商视角查看 AGENT → 所属主管部门 = 庆柬云文化传媒有限公司（不再「管理总台」）
 * ② web 端 AGENT 查看自身账户详情 → 同上
 * ③ 运营端用户视角查看 T1 → 主管部门 = 阿乐腾请柬设计坊（服务商）回归
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));
const puppeteer = require('puppeteer-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ADMIN = 'http://localhost:5174';
const WEB = 'http://localhost:5173';
const API = 'http://localhost:3000/api';
const SHOTS = path.join(ROOT, 'shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EXPECT_PLATFORM = '庆柬云文化传媒有限公司';
const AGENT_PHONE = '13900009850';

let pass = 0, fail = 0;
const check = (n, ok, d = '') => { if (ok) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, d); } };
const cache = new Map();
async function login(account, password) {
  if (cache.has(account)) return cache.get(account);
  for (let i = 0; i < 8; i++) {
    const r = await fetch(API + '/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'phone', account, password }),
    });
    const j = await r.json().catch(() => ({}));
    if (j.accessToken) { cache.set(account, { token: j.accessToken, user: j.user }); return cache.get(account); }
    if (r.status === 429) { await sleep(15000); continue; }
    throw new Error(`login ${account} failed: ${JSON.stringify(j).slice(0, 160)}`);
  }
  throw new Error('rate limit exhausted ' + account);
}

/** 运营端「账户详情」：登录 → 视角 → 按手机号检索目标 → 读取「归属与作用域」板块文本 */
async function adminProfileText(browser, adminLogin, layerView, phone) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1800, deviceScaleFactor: 1 });
  await page.goto(ADMIN, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.evaluate((t, u, view) => {
    localStorage.setItem('h5_admin_token', t);
    localStorage.setItem('h5_admin_user', JSON.stringify(u));
    localStorage.setItem('layer.view', view);
  }, adminLogin.token, adminLogin.user, layerView);
  await page.goto(`${ADMIN}/account/profile`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('[data-testid="objscope-search"]', { timeout: 25000 });
  await sleep(1200);
  const sel = '[data-testid="objscope-search"] input, input[data-testid="objscope-search"]';
  await page.waitForSelector(sel, { visible: true, timeout: 15000 });
  await page.$eval(sel, (el) => el.focus());
  await page.keyboard.type(phone, { delay: 60 });
  await page.waitForSelector('.ant-select-item-option', { timeout: 15000 });
  await page.click('.ant-select-item-option');
  await page.waitForSelector('.profile-hero', { timeout: 20000 });
  await sleep(1000);
  const text = await page.evaluate(() => {
    const panels = [...document.querySelectorAll('.profile-panel')];
    const scope = panels.find((p) => (p.textContent || '').includes('归属与作用域'));
    return (scope?.innerText || document.body.innerText).slice(0, 900);
  });
  return { page, text };
}

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  const adminLogin = await login('13800000002', 'dev123456');

  // ① 运营端代理商视角
  const a1 = await adminProfileText(browser, adminLogin, 'agent', AGENT_PHONE);
  console.log('=== ① 运营端代理商视角「归属与作用域」===\n' + a1.text);
  check('① 代理商主管部门=庆柬云文化传媒有限公司', a1.text.includes(EXPECT_PLATFORM), a1.text.slice(0, 300));
  check('① 代理商视角不再显示「管理总台」', !a1.text.includes('管理总台'), a1.text.slice(0, 300));
  await a1.page.screenshot({ path: path.join(SHOTS, 'account-v4-agent-console.png'), fullPage: true });
  await a1.page.close();

  // ③ 运营端用户视角 T1 回归
  const a3 = await adminProfileText(browser, adminLogin, 'user', '18963818841');
  console.log('=== ③ 运营端用户视角 T1「归属与作用域」===\n' + a3.text);
  check('③ T1 主管部门=阿乐腾请柬设计坊（服务商）', a3.text.includes('阿乐腾请柬设计坊') && a3.text.includes('服务商'), a3.text.slice(0, 300));
  await a3.page.screenshot({ path: path.join(SHOTS, 'account-v4-user-console.png'), fullPage: true });
  await a3.page.close();

  // ② web 端普通用户账户详情（🔴 web 端角色门禁：AGENT/SP/ADMIN 属 console 角色，不落库 web 会话；
  //     web「账户详情」只面向 USER，故需求1在 web 侧以普通用户回归，代理商文案仅在运营端代理商视角验证）
  const userLogin = await login('13900001001', 'Test123456');
  const p2 = await browser.newPage();
  await p2.setViewport({ width: 1440, height: 1800, deviceScaleFactor: 1 });
  await p2.goto(WEB, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await p2.evaluate((t, u) => {
    localStorage.setItem('access_token', t);
    localStorage.setItem('user_info', JSON.stringify(u));
  }, userLogin.token, userLogin.user);
  await p2.goto(`${WEB}/user/account`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(2200);
  const webField = await p2.evaluate(() => {
    const text = document.body.innerText;
    // 精确定位「所属主管部门」标签后紧邻的值行，避免全页「关注服务商」计数造成假阳性
    const m = text.match(/所属主管部门\s*\n\s*([^\n]+)/);
    return { value: m ? m[1].trim() : null, full: text.slice(0, 1600) };
  });
  console.log('=== ② web 端普通用户「所属主管部门」值 ===', webField.value);
  check('② web 用户主管部门=服务商昵称（服务商）', !!webField.value && webField.value !== '—' && webField.value.includes('服务商'), webField.value ?? 'label not found');
  check('② web 用户视角无「管理总台」误显示', !webField.full.includes('管理总台'), webField.value ?? '');
  await p2.screenshot({ path: path.join(SHOTS, 'account-v4-user-web.png'), fullPage: true });
  await p2.close();
} finally {
  await browser.close();
}
console.log(`\n=== ${pass} PASS / ${fail} FAIL ===`);
process.exitCode = fail ? 1 : 0;
