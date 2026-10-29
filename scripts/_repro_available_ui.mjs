/**
 * 复现脚本：运营端用户视角（ADMIN + subject=13909999999）「可加入」区域实际渲染取证
 * 1) API 令牌注入（h5_admin_token）→ 用户视角 → 对象检索选中 13909999999
 * 2) 进入 /user/social-circles，读取「可加入」区标题计数与表格行
 * 3) 与直连 API 响应比对，判定重复来自前端渲染还是接口返回
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const API = 'http://localhost:3000/api';
const ADMIN_WEB = 'http://localhost:5174';
const OUT = path.resolve('shots');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };
const SUBJECT_PHONE = '13909999999';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, p, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty */
  }
  return { status: res.status, data };
}

const adminLogin = await api('POST', '/auth/login', { body: ADMIN });
if (!adminLogin.data?.accessToken) throw new Error('admin login failed');
const adminToken = adminLogin.data.accessToken;

// 目标用户 id（按手机号查库）
const target = await api('GET', `/admin/users?phone=${SUBJECT_PHONE}`, { token: adminToken });
let subjectId = target.data?.id;
if (!subjectId) {
  // 回退：从已知复现脚本结果硬编码（cmuyzp8ib000288l58diz5i0k）
  subjectId = 'cmuyzp8ib000288l58diz5i0k';
}
console.log('subjectId =', subjectId);

// 直连 API（subject 通道）——接口口径
const direct = await api('GET', `/social-circles?subject=${subjectId}`, { token: adminToken });
const availApi = direct.data?.available ?? [];
console.log('== API available ==', availApi.length);
for (const c of availApi) console.log('   ', c.id, '|', c.name);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
const page = await ctx.newPage();
const jsErrors = [];
page.on('pageerror', (e) => jsErrors.push(e.message));
await ctx.addInitScript(
  ([t, u]) => {
    localStorage.setItem('h5_admin_token', t);
    if (u) localStorage.setItem('h5_admin_user', u);
  },
  [adminToken, JSON.stringify(adminLogin.data.user ?? {})],
);

await page.goto(`${ADMIN_WEB}/admin/dashboard`, { waitUntil: 'domcontentloaded' });
await sleep(3000);
const userViewBtn = page.getByRole('button', { name: '用户视角' });
if ((await userViewBtn.count()) >= 1) {
  await userViewBtn.click();
  await sleep(2500);
}

await page.goto(`${ADMIN_WEB}/user/social-circles`, { waitUntil: 'domcontentloaded' });
await sleep(3500);
const search = page.locator('[data-testid="objscope-search"] input');
await search.fill(SUBJECT_PHONE);
await page.getByRole('button', { name: /检\s*索/ }).click();
await sleep(2500);
const opt = page.locator('.ant-select-item').first();
if ((await opt.count()) >= 1) await opt.click();
await sleep(4500);

// 抓「可加入」区：标题（含计数）与表格行
const bodyText = await page.innerText('body');
const m = bodyText.match(/可加入（(\d+)）/);
console.log('== UI 可加入标题 ==', m ? m[0] : '未找到');

// 分区定位：找到「可加入」标题所在 section，取其后的表格行
const sections = await page.locator('section').all();
let availRows = [];
for (const sec of sections) {
  const txt = await sec.innerText();
  if (txt.includes('可加入（')) {
    const rows = await sec.locator('tbody tr').all();
    for (const r of rows) {
      const t = (await r.innerText()).replace(/\s+/g, ' ').trim();
      if (t && !t.includes('暂无可加入')) availRows.push(t);
    }
    break;
  }
}
console.log('== UI 可加入行数 ==', availRows.length);
for (const r of availRows) console.log('   ', r);

// 判定：UI 行名去重 vs API 名单
const apiNames = availApi.map((c) => c.name);
const uiNames = availRows.map((r) => r.split(' ')[0]);
console.log('\n== 比对 ==');
console.log('API 条数:', apiNames.length, ' UI 行数:', uiNames.length);
const dupUi = uiNames.filter((v, i) => uiNames.indexOf(v) !== i);
console.log('UI 内重名:', JSON.stringify(dupUi));
const notInApi = uiNames.filter((n) => !apiNames.includes(n));
console.log('UI 有而 API 无:', JSON.stringify(notInApi));

await page.screenshot({ path: path.join(OUT, '_repro_available_zone.png'), fullPage: true });
console.log('截图: shots/_repro_available_zone.png');
console.log('JS 错误:', jsErrors.length ? jsErrors.join(' | ') : '无');

await browser.close();
