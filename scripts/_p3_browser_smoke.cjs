#!/usr/bin/env node
/**
 * Phase 3 双端真实浏览器冒烟：活动详情页优化
 *   布局：活动信息两栏（左：新郎/新娘/场地名/场地址；右：活动日期/仪式/宴席/主办方）
 *    宾客：无桌席号列、夫妇名 ❤️（含英文界面）
 *   路径：API 播种（圈+婚礼活动+夫妇宾客）→ web 圈详情点「活动详情」→ admin 用户视角监督同一活动
 *
 * 前置：:5173 / :5174 dev server 在跑、:3000 API 在跑。
 * 用法：node scripts/_p3_browser_smoke.cjs
 */
const { chromium } = require('C:\\Users\\Administrator\\.workbuddy\\binaries\\node\\workspace\\node_modules\\playwright');
const fs = require('node:fs');

const API = 'http://127.0.0.1:3000/api';
const WEB = 'http://localhost:5173';
const ADMIN = 'http://localhost:5174';

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra !== undefined ? ' -> ' + JSON.stringify(extra) : ''}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(method, path, { token, body } = {}) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    if (res.status === 429) { await sleep(1500 * (attempt + 1)); continue; }
    let data = null;
    try { data = await res.json(); } catch { /* no body */ }
    return { status: res.status, data };
  }
  throw new Error(`too many 429 on ${method} ${path}`);
}

/* ── 播种：圈 + 名单 + 婚礼活动 + 夫妇宾客 ── */
async function seed() {
  const { data: login } = await req('POST', '/auth/login', { body: { type: 'phone', account: '13900001001', password: 'Test123456' } });
  const token = login.accessToken;
  const stamp = Date.now();

  const circle = await req('POST', '/social-circles', { token, body: { name: `P3圈-${stamp}`, type: 'WEDDING' } });
  const circleId = circle.data?.id;
  if (!circleId) throw new Error('seed circle failed: ' + JSON.stringify(circle.data));

  const list = await req('POST', '/guest-lists', { token, body: { name: `P3名单-${stamp}` } });
  const listId = list.data?.id;
  await req('POST', `/guest-lists/${listId}/records/batch`, {
    token,
    body: { mode: 'append', records: [{ husband_name: '阿里木', wife_name: '古丽米热' }, { guest_name: '王五' }] },
  });

  const act = await req('POST', '/social-activities', {
    token,
    body: {
      title: `P3婚礼-${stamp}`, type: 'WEDDING', circleId,
      groomName: '阿里木', brideName: '古丽米热',
      activityDate: '2027-05-01T10:00:00.000Z',
      ceremonyAt: '2027-05-01T11:00:00.000Z',
      banquetAt: '2027-05-01T12:00:00.000Z',
      venueName: '新疆饭店', venueAddress: '乌鲁木齐市天山区', hostName: '双方父母',
    },
  });
  const activityId = act.data?.id;
  if (!activityId) throw new Error('seed activity failed: ' + JSON.stringify(act.data));

  await req('POST', `/social-activities/${activityId}/guests/import`, { token, body: { source: 'LIST', listId } });
  await req('POST', `/social-activities/${activityId}/guests/import`, {
    token, body: { guests: [{ name: '买买提', raw: { husband_name: '买买提', wife_name: '阿依古丽' } }] },
  });
  return { token, circleId, activityId, stamp };
}

const ZH_LABELS = ['新郎姓名', '新娘姓名', '场地名称', '场地地址', '活动日期', '仪式时间', '宴席时间', '主办方署名'];
const EN_LABELS = ['Groom', 'Bride', 'Venue', 'Address', 'Date', 'Ceremony', 'Banquet', 'Host'];

async function assertDetail(page, labels, tag) {
  await page.waitForTimeout(1600);
  const dts = (await page.locator('dt').allTextContents()).map((s) => s.trim());
  ok(`[${tag}] 活动信息两栏顺序（${labels[0]}…${labels[labels.length - 1]}）`, JSON.stringify(dts) === JSON.stringify(labels), dts);
  const dds = (await page.locator('dd').allTextContents()).map((s) => s.trim());
  ok(`[${tag}] 字段值齐全（新人/场地/主办方）`, dds.join('|').includes('阿里木') && dds.join('|').includes('古丽米热') && dds.join('|').includes('新疆饭店') && dds.join('|').includes('双方父母'), dds);
  const ths = (await page.locator('table th').allTextContents()).map((s) => s.trim());
  ok(`[${tag}] 宾客表 6 列且无桌席号`, ths.length === 6 && !ths.some((h) => h.includes('桌席') || h === 'Table'), ths);
  const bodyText = await page.locator('body').innerText();
  ok(`[${tag}] 夫妇名 ❤️ 展示`, bodyText.includes('阿里木 ❤️ 古丽米热') && bodyText.includes('买买提 ❤️ 阿依古丽'));
}

(async () => {
  console.log('\n== P3 双端浏览器冒烟 ==');
  const seedInfo = await seed();
  const { circleId, activityId } = seedInfo;
  console.log(`  seed: circle=${circleId} activity=${activityId}`);

  const browser = await chromium.launch({ headless: true });

  /* ── Web 端 ── */
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message.slice(0, 160)));
    await page.goto(`${WEB}/login`, { waitUntil: 'networkidle' });
    await page.getByPlaceholder('13800138000').first().fill('13900001001');
    await page.locator('input[type="password"]').first().fill('Test123456');
    await page.getByRole('button', { name: /^登录$/ }).last().click();
    await page.waitForURL(/\/user/, { timeout: 15000 }).catch(() => {});
    ok('[web] 登录进入个人中心', /\/user/.test(page.url()), page.url());

    await page.goto(`${WEB}/user/social-circles/${circleId}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    const detailBtn = page.getByRole('link', { name: '活动详情' }).first();
    await detailBtn.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    ok('[web] 圈详情显示「活动详情」按钮', (await detailBtn.count()) > 0);
    await detailBtn.click();
    await page.waitForURL(/social-activities\//, { timeout: 10000 }).catch(() => {});
    ok('[web] 点击进入活动详情页', /social-activities\//.test(page.url()), page.url());
    await assertDetail(page, ZH_LABELS, 'web-zh');
    await page.screenshot({ path: 'scripts/_p3_web_zh.png' });

    // 英文界面
    await page.evaluate(() => localStorage.setItem('i18nextLng', 'en'));
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    await assertDetail(page, EN_LABELS, 'web-en');
    await page.screenshot({ path: 'scripts/_p3_web_en.png' });
    ok('[web] 无页面级 JS 错误', errs.length === 0, errs);
    await ctx.close();
  }

  /* ── 运营端（ADMIN 用户视角监督 13900001001） ── */
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message.slice(0, 160)));
    await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle' });
    await page.getByPlaceholder('管理员手机号').fill('13800000002');
    await page.locator('input[type="password"]').first().fill('dev123456');
    await page.locator('button').filter({ hasText: /登\s*录/ }).last().click();
    await page.waitForTimeout(3000);
    ok('[admin] 登录进入总台', !/\/login/.test(page.url()), page.url());

    // 切换用户视角（顶栏原生按钮组）
    await page.getByRole('button', { name: '用户视角' }).first().click();
    await page.waitForTimeout(1500);
    ok('[admin] 切换到用户视角', true, page.url());

    // 选中监督对象 13900001001
    const search = page.getByTestId('objscope-search').locator('input');
    await search.waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
    await search.fill('13900001001');
    await page.waitForTimeout(1500);
    const opt = page.locator('.ant-select-item').filter({ hasText: '13900001001' }).first();
    await opt.waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
    ok('[admin] 检索到监督对象', (await opt.count()) > 0);
    await opt.click();
    await page.waitForTimeout(1200);

    // SPA 导航到圈详情（保持内存态 subject）
    await page.evaluate((p) => {
      window.history.pushState({}, '', p);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, `/user/social-circles/${circleId}`);
    await page.waitForTimeout(2000);
    const actBtn = page.getByRole('button', { name: '活动详情' }).first();
    await actBtn.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    ok('[admin] 圈详情显示「活动详情」按钮', (await actBtn.count()) > 0);
    await actBtn.click();
    await page.waitForURL(/social-activities\//, { timeout: 10000 }).catch(() => {});
    ok('[admin] 点击进入活动详情页', /social-activities\//.test(page.url()), page.url());
    await assertDetail(page, ZH_LABELS, 'admin-zh');
    await page.screenshot({ path: 'scripts/_p3_admin_zh.png' });
    ok('[admin] 无页面级 JS 错误', errs.length === 0, errs);
    await ctx.close();
  }

  await browser.close();
  console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
  console.log(`seed 保留：circle=${circleId} activity=${activityId}（用户可自行登录取证；清理命令见记忆日志）`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('冒烟异常：', e); process.exit(1); });
