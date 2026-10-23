/**
 * 请柬事务中心菜单顺序 · 真机 UI 验证（2026-10-23）
 *
 * 需求：「我的社交圈」在 web 端与运营端用户视角中，由分组末项上移至
 * 「名单模板」与「宾客名单」之间。
 *
 * 断言：
 *  W1 web 端侧栏「请柬事务中心」组顺序 = 我的图库 / 我的请柬 / 名单模板 / 我的社交圈 / 宾客名单 / 批量生成 / 回收站
 *  W2 web 端点击「我的社交圈」可正常跳转
 *  A1 运营端用户视角侧栏同组顺序与 web 一致
 *  A2 运营端点击「我的社交圈」可正常跳转
 *  A3 服务商视角侧栏顺序不受影响（五项 + 营销分组）
 *
 * 用法：node scripts/_menu_order_verify.mjs （web :5173 / admin :5174 / api :3000 需已启动）
 * 产出：shots/_menu_order_{web,admin}.png
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const API = 'http://127.0.0.1:3000';
const WEB = 'http://127.0.0.1:5173';
const ADMIN_WEB = 'http://localhost:5174';
const OUT = path.resolve('shots');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };
const USER = { type: 'phone', account: '13900001001', password: 'Test123456' };

const EXPECT_TEXT = ['我的图库', '我的请柬', '名单模板', '我的社交圈', '宾客名单', '批量生成', '回收站'];
const EXPECT_PATH = ['/user/gallery', '/user/works', '/user/invitations/fields', '/user/social-circles', '/user/invitations/lists', '/user/invitations/jobs', '/user/recycle'];

let pass = 0;
const fails = [];
const ok = (name, cond, extra) => {
  if (cond) {
    pass += 1;
    console.log(`  ✅ ${name}`);
  } else {
    fails.push(name);
    console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + extra : ''}`);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const api = async (method, p, { token, body } = {}) => {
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
};

const userLogin = await api('POST', '/api/auth/login', { body: USER });
const userToken = userLogin.data?.accessToken;
if (!userToken) throw new Error('user login failed');
const userInfo = userLogin.data?.user ?? userLogin.data?.userInfo ?? null;

/* ── W1/W2：web 端 ── */
{
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));

  await page.addInitScript(
    ([t, u]) => {
      localStorage.setItem('access_token', t);
      if (u) localStorage.setItem('user_info', u);
    },
    [userToken, userInfo ? JSON.stringify(userInfo) : ''],
  );
  await page.goto(`${WEB}/user/gallery`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);

  const links = await page.evaluate(() =>
    [...document.querySelectorAll('nav a')].map((a) => ({ text: (a.textContent || '').trim(), href: a.getAttribute('href') })),
  );
  const firstIdx = links.findIndex((l) => l.href === EXPECT_PATH[0]);
  const slice = links.slice(firstIdx, firstIdx + EXPECT_PATH.length);
  ok('W1 web 端「请柬事务中心」分组存在', firstIdx >= 0 && slice.length === EXPECT_PATH.length, `firstIdx=${firstIdx}`);
  const texts = slice.map((l) => l.text);
  const hrefs = slice.map((l) => l.href);
  ok('W1b web 端菜单文案顺序 = 名单模板 → 我的社交圈 → 宾客名单', JSON.stringify(texts) === JSON.stringify(EXPECT_TEXT), JSON.stringify(texts));
  ok('W1c web 端菜单路由顺序一致', JSON.stringify(hrefs) === JSON.stringify(EXPECT_PATH), JSON.stringify(hrefs));
  const circleIdx = texts.indexOf('我的社交圈');
  ok('W1d 我的社交圈位于第 4 位（名单模板之后、宾客名单之前）', circleIdx === 3, `idx=${circleIdx}`);

  await page.screenshot({ path: path.join(OUT, '_menu_order_web.png'), fullPage: false });

  await page.click('a[href="/user/social-circles"]');
  await sleep(2200);
  ok('W2 web 端点击「我的社交圈」跳转正常', page.url().includes('/user/social-circles'), page.url());
  ok('W3 web 端无页面运行时错误', errors.length === 0, errors.slice(0, 2).join(' | '));
  await browser.close();
}

/* ── A1/A2/A3：运营端用户视角 ── */
{
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));

  await page.goto(`${ADMIN_WEB}/login`, { waitUntil: 'domcontentloaded' });
  await sleep(1200);
  await page.locator('#account').fill(ADMIN.account);
  await page.locator('#password').fill(ADMIN.password);
  await page.getByRole('button', { name: /登\s*录/ }).click();
  await sleep(3500);
  await page.getByRole('button', { name: '用户视角' }).click();
  await sleep(2000);

  await page.goto(`${ADMIN_WEB}/user/gallery`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);

  // 对象检索条选被视察用户
  const search = page.locator('[data-testid="objscope-search"] input');
  await search.fill(USER.account);
  await page.getByRole('button', { name: /检\s*索/ }).click();
  await sleep(2500);
  const opt = page.locator('.ant-select-item').first();
  ok('A0 检索返回被视察用户选项', (await opt.count()) >= 1, `options x${await opt.count()}`);
  await opt.click();
  await sleep(3500);

  const items = await page.evaluate(() =>
    [...document.querySelectorAll('[data-menu^="user/"]')].map((n) => ({ menu: n.getAttribute('data-menu'), text: (n.textContent || '').trim() })),
  );
  const paths = items.map((i) => i.menu);
  const firstIdx = paths.indexOf('user/gallery');
  const slice = items.slice(firstIdx, firstIdx + EXPECT_PATH.length);
  ok('A1 运营端用户视角菜单顺序与 web 一致', JSON.stringify(slice.map((i) => i.menu)) === JSON.stringify(EXPECT_PATH.map((p) => p.slice(1))), JSON.stringify(paths));
  ok('A1b 运营端文案顺序 = 名单模板 → 我的社交圈 → 宾客名单', JSON.stringify(slice.map((i) => i.text)) === JSON.stringify(EXPECT_TEXT), JSON.stringify(items.map((i) => i.text)));
  const circleIdx = slice.map((i) => i.text).indexOf('我的社交圈');
  ok('A1c 我的社交圈位于第 4 位（名单模板之后、宾客名单之前）', circleIdx === 3, `idx=${circleIdx}`);

  await page.screenshot({ path: path.join(OUT, '_menu_order_admin.png'), fullPage: false });

  await page.click('[data-menu="user/social-circles"]');
  await sleep(2500);
  ok('A2 运营端点击「我的社交圈」跳转正常', page.url().includes('/user/social-circles'), page.url());

  // 服务商视角不受影响（localStorage 切视角键 layer.view → provider）
  await page.evaluate(() => {
    localStorage.setItem('layer.view', 'provider');
    localStorage.removeItem('admin_subject');
  });
  await page.goto(`${ADMIN_WEB}/sp/gallery`, { waitUntil: 'domcontentloaded' });
  await sleep(3000);
  const spTexts = await page.evaluate(() =>
    [...document.querySelectorAll('[data-menu^="sp/"]')].map((n) => (n.textContent || '').trim()),
  );
  // 服务商视角五项需按序出现（前面可能有工作台/订单/客户等组）
  const want = ['我的图库', '我的请柬', '名单模板', '宾客名单', '批量生成'];
  let prev = -1;
  let monotonic = true;
  for (const w of want) {
    const i = spTexts.indexOf(w);
    if (i <= prev) monotonic = false;
    prev = i;
  }
  ok('A3 服务商视角五项顺序不变（我的图库/我的请柬/名单模板/宾客名单/批量生成）', monotonic, JSON.stringify(spTexts));
  ok('A4 运营端无页面运行时错误', errors.length === 0, errors.slice(0, 2).join(' | '));
  await browser.close();
}

console.log(`\n结果：${pass} 通过 / ${fails.length} 失败`);
if (fails.length) {
  console.log('失败项：\n - ' + fails.join('\n - '));
  process.exit(1);
}
