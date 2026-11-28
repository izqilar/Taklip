/**
 * 「所在省/市/区域」三级层级选择专项验收（浏览器真实交互 + DB 终态）。
 *
 * 运行：node scripts/_region_cascade_ui_check.mjs
 * 前置：:3000 已启动（最新 dist）、web :5173 vite dev 已启动。
 *
 * 覆盖（2026-11-10 二次收口）：
 *  1. 一级列表 = 全部省级行政区，每项右侧带向右三角形；逐级展开市 / 区域；
 *  2. 点击区域名称完成选择，按「新疆维吾尔自治区 / 乌鲁木齐市 / 沙依巴克区」回填；
 *  3. 下拉宽度按所在容器宽度自适应（1440 → 980 视口缩放时同步变化，且不被 Panel 裁剪）；
 *  4. 选择结果仍是原「所在城市」资料项 regionId，参与转正缺项计算并落库 regionPath；
 *  5. 注册 / 登录 / 资料提交 / 会员状态流转（PRE_ACTIVE → ACTIVE）回归。
 *
 * E2E 防泄漏：try/finally + SIGINT/SIGTERM + 清理幂等；process.exit 移出 try/finally。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, '../apps/server/package.json'));
const puppeteer = require('puppeteer-core');
const localRequire = createRequire(import.meta.url);
process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const { PrismaClient } = localRequire('../apps/server/prisma/prisma-client/index.js');
const prisma = new PrismaClient();

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const WEB = process.env.WEB_BASE || 'http://localhost:5173';
const BASE = process.env.API_BASE || 'http://127.0.0.1:3000';
const SHOT_DIR = path.join(__dirname, '../shots');
const NEW_NOTICE =
  '你当前处于预备会员状态，无权使用部分功能和服务，请尽快完善个人资料，成为正式会员。转正还需补齐：电子邮箱、身份认证资料、归属与作用域（所在城市、经营 / 通讯地址）等内容';
const FULL_PATH = '新疆维吾尔自治区 / 乌鲁木齐市 / 沙依巴克区';
const EXPECTED_REGION_PATH = '65/6501/650103';

const suffix = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
const EMAIL = `cascade${suffix}@example.com`;
let pass = 0;
let fail = 0;
let stopped = false;
let browser = null;
let createdUserId = null;
let createdPhone = null;

function check(name, ok, detail = '') {
  if (ok) pass += 1;
  else fail += 1;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cleanup() {
  if (browser) {
    try { await browser.close(); } catch { /* ignore */ }
    browser = null;
  }
  const ids = createdUserId ? [createdUserId] : [];
  if (createdPhone && !createdUserId) {
    try {
      const u = await prisma.user.findUnique({ where: { phone: createdPhone }, select: { id: true } });
      if (u) ids.push(u.id);
    } catch { /* ignore */ }
  }
  for (const id of new Set(ids)) {
    try {
      await prisma.project.deleteMany({ where: { userId: id } });
      await prisma.identityMaterialCheck.deleteMany({ where: { userId: id } });
      await prisma.user.deleteMany({ where: { id } });
      console.log(`\n🧹 清理完成：测试账号 ${id}`);
    } catch (e) {
      console.log(`\n⚠️ 清理异常（可重跑，幂等）：${e.message}`);
    }
  }
  try { await prisma.$disconnect(); } catch { /* ignore */ }
}
function onStop() {
  if (stopped) return;
  stopped = true;
  cleanup().finally(() => process.exit(130));
}
process.on('SIGINT', onStop);
process.on('SIGTERM', onStop);

async function call(pathname, { method = 'GET', token, body } = {}) {
  const res = await fetch(BASE + pathname, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text.slice(0, 160) }; }
  return { status: res.status, json };
}

/** 注册预备会员（USER）；注册限流 5 次/分钟/IP，撞 429 等待重试 */
async function registerProbe() {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const phone = `139${String(Number(suffix.slice(-6)) + attempt).padStart(8, '0')}`.slice(0, 11);
    const r = await call('/api/auth/register', {
      method: 'POST',
      body: { phone, password: 'Test123456', role: 'USER', nickname: `级联验收${suffix}` },
    });
    if (r.status === 429) { await sleep(15000); continue; }
    if (r.status === 200 && r.json?.user?.id) {
      createdUserId = r.json.user.id;
      createdPhone = phone;
      return { phone, accessToken: r.json.accessToken, user: r.json.user, status: r.status };
    }
    throw new Error(`注册失败 status=${r.status} body=${JSON.stringify(r.json).slice(0, 200)}`);
  }
  throw new Error('注册限流重试次数耗尽');
}

async function waitForSelector(page, selector, timeout = 12000) {
  try { await page.waitForSelector(selector, { timeout }); return true; } catch { return false; }
}
async function waitForLevel(page, level, timeout = 8000) {
  try {
    await page.waitForFunction((lv) =>
      document.querySelector('[data-testid="region-level-list"]')?.getAttribute('data-level') === lv,
    { timeout }, level);
    return true;
  } catch { return false; }
}
/** 读取「当前展开的最后一列」的选项（多列并排，old 单列下钻已被替换） */
async function regionLevel(page) {
  return page.evaluate(() => {
    const cols = Array.from(document.querySelectorAll('[data-testid="region-column"]'));
    const last = cols[cols.length - 1];
    const opts = last ? Array.from(last.querySelectorAll('[data-testid="region-option"]')) : [];
    return {
      level: last?.getAttribute('data-level') ?? null,
      columns: cols.length,
      names: opts.map((o) => o.getAttribute('data-name')),
      arrows: last ? last.querySelectorAll('[data-testid="region-arrow"]').length : 0,
    };
  });
}
/** 在指定列（1=省 / 2=市 / 3=区）内按名称点击一项 */
async function clickRegion(page, name, level) {
  return page.evaluate(({ n, lv }) => {
    const root = lv
      ? document.querySelector(`[data-testid="region-column"][data-level="${lv}"]`)
      : document.querySelector('[data-testid="region-dropdown"]');
    const opt = Array.from(root?.querySelectorAll('[data-testid="region-option"]') ?? [])
      .find((o) => o.getAttribute('data-name') === n);
    if (!opt) return null;
    const id = opt.getAttribute('data-value');
    opt.click();
    return id;
  }, { n: name, lv: level });
}
/** 悬停某一项以展开下一列（= 运营端 Cascader 的 expandTrigger="hover"） */
async function hoverRegion(page, name, level) {
  return page.evaluate(({ n, lv }) => {
    const root = lv
      ? document.querySelector(`[data-testid="region-column"][data-level="${lv}"]`)
      : document.querySelector('[data-testid="region-dropdown"]');
    const opt = Array.from(root?.querySelectorAll('[data-testid="region-option"]') ?? [])
      .find((o) => o.getAttribute('data-name') === n);
    if (!opt) return false;
    opt.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    opt.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    return true;
  }, { n: name, lv: level });
}
async function setByTestId(page, testId, value) {
  return page.evaluate(({ testId, value }) => {
    const el = document.querySelector(`[data-testid="${testId}"]`);
    if (!el) return false;
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }, { testId, value });
}
/** 下拉面板与容器的实际渲染宽度（portal 到 body 后按容器实时测量） */
async function widths(page) {
  return page.evaluate(() => {
    const wrap = document.querySelector('[data-testid="region-wrap"]');
    const panel = document.querySelector('[data-testid="region-dropdown"]');
    if (!wrap || !panel) return null;
    const wr = wrap.getBoundingClientRect();
    const pr = panel.getBoundingClientRect();
    return {
      wrap: Math.round(wr.width), panel: Math.round(pr.width),
      cols: Number(panel.getAttribute('data-columns') ?? 1),
      viewport: window.innerWidth,
      inBody: panel.parentElement === document.body,
      fixed: getComputedStyle(panel).position,
      visible: pr.height > 0 && pr.width > 0,
    };
  });
}
/** 面板期望宽度：至少容纳 n 列（132/列），且不超出视口 */
function expectedPanelWidth(w) {
  return Math.min(Math.max(w.wrap, w.cols * 132 + 8), w.viewport - 16);
}

async function main() {
  console.log('=== 所在省/市/区域 · 三级层级选择专项验收 ===\n');
  const target = await prisma.region.findFirst({
    where: { name: '沙依巴克区', regionPath: EXPECTED_REGION_PATH },
    select: { id: true, name: true, regionPath: true },
  });
  if (!target) throw new Error('缺少验收行政区「沙依巴克区」，请先初始化区域数据');

  // ——— 1. 注册 / 登录 / 转正缺项基线 ———
  console.log('【1】注册 → 预备会员 → 所在地仍属转正必填项');
  const account = await registerProbe();
  check('注册成功（PRE_ACTIVE）', account.status === 200 && account.user.memberState === 0,
    `memberState=${account.user?.memberState}`);
  const login = await call('/api/auth/login', {
    method: 'POST', body: { account: account.phone, password: 'Test123456', type: 'phone' },
  });
  check('注册账号可正常登录（登录链路未受影响）',
    login.status === 200 && !!login.json?.accessToken, `status=${login.status}`);
  const before = await call('/api/user/member-state', { token: account.accessToken });
  const missingFields = (before.json?.missing ?? []).map((m) => m.field);
  const regionMissing = before.json?.missing?.find((m) => m.field === 'regionId');
  check('所在地 regionId 参与「个人资料完整性 / 转正条件」计算',
    !!regionMissing && regionMissing.sectionLabel === '归属（所在地）与作用域',
    `regionMissing=${!!regionMissing} sectionLabel=${regionMissing?.sectionLabel} missing=${JSON.stringify(missingFields)}`);

  browser = await puppeteer.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  });
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 1440, height: 960 });
  page.on('pageerror', (e) => console.log(`  ⚠️ pageerror: ${e.message}`));
  await page.evaluateOnNewDocument(({ token, user }) => {
    localStorage.setItem('access_token', token);
    localStorage.setItem('refresh_token', token);
    localStorage.setItem('user_info', JSON.stringify(user));
  }, { token: account.accessToken, user: account.user });

  await page.goto(`${WEB}/user/account`, { waitUntil: 'domcontentloaded' });
  await waitForSelector(page, '[data-testid="panel-basis"]', 20000);
  await sleep(400);
  const notice = await page.evaluate(() =>
    document.querySelector('[data-testid="preactive-notice"]')?.innerText?.trim() ?? '');
  check('账户详情提示卡为 2026-11-10 新文案', notice === NEW_NOTICE, notice.slice(0, 50));
  const scopeLabels = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="panel-scope"]');
    return root ? Array.from(root.children).map((c) => (c.querySelector(':scope > span')?.textContent || '').trim()) : [];
  });
  check('归属与作用域字段标签为「所在省/市/区域」',
    scopeLabels[1] === '所在省/市/区域', scopeLabels.join('|'));

  // ——— 2. 三级层级展开 / 三角形 / 宽度自适应 ———
  // 2026-11-26：板块独立编辑；email 在基础数据板块，region 在归属与作用域板块。
  console.log('\n【2】三级层级展开与宽度自适应');
  await page.click('[data-testid="section-edit-basis"]');
  await waitForSelector(page, '[data-testid="account-email"]');
  await setByTestId(page, 'account-email', EMAIL);
  await page.click('[data-testid="section-save-basis"]');
  await sleep(500);
  await page.click('[data-testid="section-edit-scope"]');
  await waitForSelector(page, '[data-testid="region-select"]');
  await page.click('[data-testid="region-select"]');
  await waitForSelector(page, '[data-testid="region-dropdown"]');
  await waitForLevel(page, '1');
  const w1440 = await widths(page);
  check('下拉 portal 到 body 且固定定位（不被 Panel overflow-hidden 裁剪）',
    !!w1440 && w1440.inBody && w1440.fixed === 'fixed' && w1440.visible, JSON.stringify(w1440));
  check('下拉宽度至少容纳当前列数且不超视口（1440 视口）',
    !!w1440 && w1440.panel === expectedPanelWidth(w1440), JSON.stringify({ ...w1440, expected: w1440 && expectedPanelWidth(w1440) }));
  check('一级：只有省列（单列宽度 = 容器宽度）',
    !!w1440 && w1440.cols === 1 && w1440.panel === w1440.wrap, JSON.stringify(w1440));
  const lvl1 = await regionLevel(page);
  check('一级列表展示全部省级行政区，每项右侧带 ▸',
    lvl1.level === '1' && lvl1.names.length >= 31 && lvl1.arrows === lvl1.names.length &&
    lvl1.names.includes('新疆维吾尔自治区'),
    `count=${lvl1.names.length} arrows=${lvl1.arrows}`);
  await page.screenshot({ path: path.join(SHOT_DIR, 'region-cascade-level1.png') });

  // 视口变窄 → 容器变窄 → 下拉宽度实时同步
  await page.setViewport({ width: 980, height: 960 });
  await sleep(350);
  const w980 = await widths(page);
  check('视口缩放后下拉宽度随容器同步收缩',
    !!w980 && w980.panel === expectedPanelWidth(w980) && w980.wrap <= w1440.wrap,
    `1440:${JSON.stringify(w1440)} 980:${JSON.stringify(w980)}`);
  await page.setViewport({ width: 1440, height: 960 });
  await sleep(300);

  // 直接改变所在容器宽度：证明宽度取自容器而非固定像素
  await page.evaluate(() => {
    const scope = document.querySelector('[data-testid="panel-scope"]');
    if (scope) scope.style.width = '420px';
    window.dispatchEvent(new Event('resize'));
  });
  await sleep(350);
  const wNarrow = await widths(page);
  check('容器宽度改为 420px 后下拉宽度同步收缩（自适应）',
    !!wNarrow && wNarrow.panel === expectedPanelWidth(wNarrow) && wNarrow.wrap < 420,
    JSON.stringify(wNarrow));
  await page.evaluate(() => {
    const scope = document.querySelector('[data-testid="panel-scope"]');
    if (scope) scope.style.width = '';
    window.dispatchEvent(new Event('resize'));
  });
  await sleep(250);

  // 悬停省级 → 右侧直接出现市列（多列并排，面板不关闭）
  await hoverRegion(page, '新疆维吾尔自治区', 1);
  await waitForLevel(page, '2');
  const lvl2 = await regionLevel(page);
  check('悬停省级 → 展开该省市级列表，每项右侧带 ▸',
    lvl2.level === '2' && lvl2.names.includes('乌鲁木齐市') && lvl2.arrows === lvl2.names.length,
    `count=${lvl2.names.length} arrows=${lvl2.arrows}`);
  const multiCol = await widths(page);
  check('展开后为多列并排（省市两列同时可见，面板未关闭）',
    !!multiCol && multiCol.cols === 2 && multiCol.panel === expectedPanelWidth(multiCol),
    JSON.stringify(multiCol));
  await page.screenshot({ path: path.join(SHOT_DIR, 'region-cascade-level2.png') });

  await hoverRegion(page, '乌鲁木齐市', 2);
  await waitForLevel(page, '3');
  const lvl3 = await regionLevel(page);
  check('悬停市级 → 展开该市区域列表（叶子项无 ▸）',
    lvl3.level === '3' && lvl3.names.includes('沙依巴克区') && lvl3.arrows === 0,
    `count=${lvl3.names.length} arrows=${lvl3.arrows}`);
  const threeCol = await widths(page);
  check('三级齐全为三列并排', !!threeCol && threeCol.cols === 3, JSON.stringify(threeCol));
  await page.screenshot({ path: path.join(SHOT_DIR, 'region-cascade-level3.png') });

  // 换成另一个省：市级列应替换（不再有「返回上级 / 全部省级」导航）
  await hoverRegion(page, '北京市', 1);
  const swapped = await page.evaluate(() => {
    const col = document.querySelector('[data-testid="region-column"][data-level="2"]');
    return Array.from(col?.querySelectorAll('[data-testid="region-option"]') ?? [])
      .map((o) => o.getAttribute('data-name'));
  });
  check('悬停另一个省 → 市列内容随之替换',
    swapped.length > 0 && !swapped.includes('乌鲁木齐市'), `names=${swapped.slice(0, 4).join(',')}`);
  await hoverRegion(page, '新疆维吾尔自治区', 1);
  await waitForLevel(page, '2');
  await hoverRegion(page, '乌鲁木齐市', 2);
  await waitForLevel(page, '3');

  // 任意层级可点选（= 运营端 changeOnSelect）：先验证仅选到市级也能生效
  const cityOnly = await clickRegion(page, '乌鲁木齐市', 2);
  const cityLabel = await page.evaluate(() =>
    document.querySelector('[data-testid="region-select"]')?.getAttribute('data-label') ?? '');
  check('点击市级即完成选择（任意层级可点选，不强制到区）',
    !!cityOnly && cityLabel === '新疆维吾尔自治区 / 乌鲁木齐市', `id=${cityOnly} label=${cityLabel}`);
  check('点选后下拉已关闭', !(await page.$('[data-testid="region-dropdown"]')));

  // 再按「省 → 市 → 区」完整三级选中目标区域
  await page.click('[data-testid="region-select"]');
  await waitForLevel(page, '1');
  await hoverRegion(page, '新疆维吾尔自治区', 1);
  await waitForLevel(page, '2');
  await hoverRegion(page, '乌鲁木齐市', 2);
  await waitForLevel(page, '3');

  // ——— 3. 点区域名称完成选择 + 完整路径回填 ———
  console.log('\n【3】点击区域名称完成选择 → 完整路径回填与保存');
  const picked = await clickRegion(page, '沙依巴克区', 3);
  check('点击区域名称即完成选择且关闭下拉',
    !!picked && !(await page.$('[data-testid="region-dropdown"]')), `regionId=${picked}`);
  check('选中的 regionId 对应后台「沙依巴克区」', picked === target.id, `picked=${picked} target=${target.id}`);
  const label = await page.evaluate(() =>
    document.querySelector('[data-testid="region-select"]')?.getAttribute('data-label') ?? '');
  check('按「新疆维吾尔自治区 / 乌鲁木齐市 / 沙依巴克区」格式回填', label === FULL_PATH, label);

  await page.click('[data-testid="section-save-scope"]');
  await page.waitForFunction(() => document.body.innerText.includes('已转为正式会员'), { timeout: 20000 })
    .catch(() => null);
  await sleep(600);
  const db = await prisma.user.findUnique({
    where: { id: account.user.id },
    select: { memberState: true, memberLevel: true, regionId: true, regionPath: true, email: true },
  });
  check('保存后 regionId 落库（与原「所在城市」同一资料项）',
    db?.regionId === target.id, `regionId=${db?.regionId}`);
  check('服务端派生 regionPath = 65/6501/650103',
    db?.regionPath === EXPECTED_REGION_PATH, `regionPath=${db?.regionPath}`);
  check('电子邮箱同时落库', db?.email === EMAIL, `email=${db?.email}`);
  check('会员状态流转 PRE_ACTIVE → ACTIVE（FORMAL）',
    db?.memberState === 1 && db?.memberLevel === 'FORMAL',
    `state=${db?.memberState} level=${db?.memberLevel}`);
  const after = await call('/api/user/member-state', { token: account.accessToken });
  check('转正后缺项不再包含 regionId',
    after.status === 200 && !(after.json?.missing ?? []).some((m) => m.field === 'regionId'),
    JSON.stringify(after.json?.missing?.map((m) => m.field)));
  const dash = await call('/api/user/dashboard', { token: account.accessToken });
  check('dashboard 回显同一 regionId',
    dash.status === 200 && dash.json?.profile?.regionId === target.id,
    `profile.regionId=${dash.json?.profile?.regionId}`);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForSelector(page, '[data-testid="panel-basis"]', 20000);
  await sleep(400);
  const scopeAfter = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="panel-scope"]');
    return root ? Array.from(root.children).map((c) => {
      const spans = c.querySelectorAll(':scope > span');
      return (spans[spans.length - 1]?.textContent || '').trim();
    }) : [];
  });
  check('刷新后查看态仍显示完整三级路径', scopeAfter[1] === FULL_PATH, scopeAfter[1]);
  check('正式会员不再渲染预备会员提示卡',
    !(await page.$('[data-testid="preactive-notice"]')));
  await page.screenshot({ path: path.join(SHOT_DIR, 'region-cascade-final.png') });
}

try {
  await main();
} catch (e) {
  fail += 1;
  console.log(`\n❌ 验收异常：${e.stack || e.message}`);
} finally {
  await cleanup();
  console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`);
}
if (fail > 0) process.exitCode = 1;
