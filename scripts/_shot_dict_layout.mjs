#!/usr/bin/env node
/** 字典管理布局取证：登录运营端后按多宽度截图，仅读取，不改动业务数据。 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));
const puppeteer = require('puppeteer-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ADMIN = 'http://localhost:5174';
const API = 'http://localhost:3000/api';
const OUT = path.join(ROOT, 'shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function login(account, password) {
  for (let i = 0; i < 8; i++) {
    const r = await fetch(API + '/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'phone', account, password }),
    });
    const j = await r.json().catch(() => ({}));
    if (j.accessToken) return j;
    if (r.status === 429) { await sleep(15000); continue; }
    throw new Error(`login failed: ${JSON.stringify(j).slice(0, 160)}`);
  }
  throw new Error('rate limit exhausted');
}

const auth = await login('13800000002', 'dev123456');
const browser = await puppeteer.launch({ headless: true, executablePath: CHROME, args: ['--no-sandbox'] });
try {
  for (const [w, h] of [[1600, 1000], [1280, 900], [1024, 768], [768, 1024]]) {
    const page = await browser.newPage();
    await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
    await page.goto(ADMIN, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.evaluate((t, u) => {
      localStorage.setItem('access_token', t);
      localStorage.setItem('h5_admin_token', t);
      localStorage.setItem('user_info', JSON.stringify(u));
      localStorage.setItem('h5_admin_user', JSON.stringify(u));
      localStorage.setItem('layer.view', 'admin');
    }, auth.accessToken, auth.user);
    await page.goto(`${ADMIN}/admin/platform-dicts`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('.ant-tabs', { timeout: 30000 });
    await sleep(1200);
    const file = path.join(OUT, `_layout_dict_${w}x${h}.png`);
    await page.screenshot({ path: file, fullPage: true });
    console.log(file);
    await page.close();
  }
} finally {
  await browser.close();
}
