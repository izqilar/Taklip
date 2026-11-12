/**
 * 「账户详情」四项调整专项验收（浏览器真实交互 + DB 终态）。
 *
 * 运行：node scripts/_account_level_nation_birthdate_check.mjs
 * 前置：:3000 已启动、web :5173 vite dev 已启动。
 *
 * 覆盖（2026-11-10 二期微调）：
 *  1. 用户等级严格按 TIERS（普通/银卡/金卡/黑金 = vipLevel 0..3）渲染，星标数 == vipLevel；
 *  2. 认证状态仅展示「预备会员 / 正式会员」两种会员态（不再展示 realNameStatus 四态）；
 *  3. 民族 = 可输入可下拉组合框，选项为 56 民族，支持列表选择 + 人工输入（OCR 回填经 matchNation 归一）；
 *  4. 出生日期 = 输入框 + 日历组件，支持日历快选 + 人工输入，结果以 YYYY-MM-DD 落库。
 *
 * E2E 防泄漏：try/finally + SIGINT/SIGTERM + 清理幂等；process.exit 移出 try/finally。
 * 本脚本只读/临时改 seed 测试账号（13900001001），finally 内全部还原。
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

const TEST_PHONE = '13900001001';
const TEST_PWD = 'Test123456';
const TIERS = [
  { v: 0, key: '普通用户', stars: 0 },
  { v: 1, key: '银卡会员', stars: 1 },
  { v: 2, key: '金卡会员', stars: 2 },
  { v: 3, key: '黑金会员', stars: 3 },
];

let pass = 0;
let fail = 0;
let stopped = false;
let browser = null;
const orig = {}; // 还原用：vipLevel / memberState / nation / idCardBirthDate / nickname

function check(name, ok, detail = '') {
  if (ok) pass += 1; else fail += 1;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function onStop() {
  if (stopped) return;
  stopped = true;
  cleanup().finally(() => process.exit(130));
}
process.on('SIGINT', onStop);
process.on('SIGTERM', onStop);

async function cleanup() {
  if (browser) { try { await browser.close(); } catch { /* ignore */ } browser = null; }
  try {
    if (orig.id) {
      await prisma.user.update({
        where: { id: orig.id },
        data: {
          vipLevel: orig.vipLevel, memberState: orig.memberState,
          nation: orig.nation, idCardBirthDate: orig.idCardBirthDate,
          nickname: orig.nickname,
        },
      });
      console.log('\n🧹 已还原测试账号原始字段');
    }
  } catch (e) {
    console.log(`\n⚠️ 还原异常：${e.message}`);
  }
  try { await prisma.$disconnect(); } catch { /* ignore */ }
}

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
async function waitForSelector(page, selector, timeout = 15000) {
  try { await page.waitForSelector(selector, { timeout }); return true; } catch { return false; }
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
/** 读取基础数据面板某字段单元格：返回 {tier, starCount, text} */
async function readBasisCell(page, label) {
  return page.evaluate((label) => {
    const root = document.querySelector('[data-testid="panel-basis"]');
    if (!root) return null;
    const cells = Array.from(root.children);
    const cell = cells.find((c) => (c.querySelector('span')?.textContent || '').trim() === label);
    if (!cell) return null;
    const txt = cell.textContent || '';
    const tier = ['普通用户', '银卡会员', '金卡会员', '黑金会员'].find((t) => txt.includes(t));
    const starEl = cell.querySelector('[aria-label$="星"]');
    const starCount = starEl ? parseInt(starEl.getAttribute('aria-label') || '0', 10) : 0;
    return { tier, starCount, text: txt.trim() };
  }, label);
}
async function readCertStatus(page) {
  const c = await readBasisCell(page, '认证状态');
  const txt = c?.text || '';
  // 单元格文本为「认证状态」标签 + 值拼接（如「认证状态预备会员」），剥离标签仅留状态值
  return txt.startsWith('认证状态') ? txt.slice('认证状态'.length) : txt;
}
/** 等待基础数据面板「用户等级」星标数 == 期望值（绕开首屏异步拉取竞态） */
async function waitForTierStars(page, expStars, timeout = 9000) {
  try {
    await page.waitForFunction((exp) => {
      const root = document.querySelector('[data-testid="panel-basis"]');
      if (!root) return false;
      const cells = Array.from(root.children);
      const cell = cells.find((c) => (c.querySelector('span')?.textContent || '').trim() === '用户等级');
      if (!cell) return false;
      const starEl = cell.querySelector('[aria-label$="星"]');
      const stars = starEl ? parseInt(starEl.getAttribute('aria-label') || '0', 10) : -1;
      return stars === exp;
    }, { timeout }, expStars);
    return true;
  } catch { return false; }
}
/** 等待基础数据面板「认证状态」文案包含期望值（绕开 member-state 异步竞态） */
async function waitForCertStatus(page, expected, timeout = 9000) {
  try {
    await page.waitForFunction((exp) => {
      const root = document.querySelector('[data-testid="panel-basis"]');
      if (!root) return false;
      const cells = Array.from(root.children);
      const cell = cells.find((c) => (c.querySelector('span')?.textContent || '').trim() === '认证状态');
      if (!cell) return false;
      return (cell.textContent || '').includes(exp);
    }, { timeout }, expected);
    return true;
  } catch { return false; }
}
/** 设定受控组合框 / 日历输入值，并轮询确认 React state（data-value）已接收，避免原生 setter 竞态 */
async function setComboValue(page, testId, value, timeout = 5000) {
  await setByTestId(page, testId, value);
  try {
    await page.waitForFunction(({ tid, val }) => {
      const el = document.querySelector(`[data-testid="${tid}"]`);
      return (el?.getAttribute('data-value') || '') === val;
    }, { timeout }, { tid: testId, val: value });
    return true;
  } catch { return false; }
}

async function main() {
  console.log('=== 账户详情 · 四项调整专项验收 ===\n');
  const user = await prisma.user.findUnique({
    where: { phone: TEST_PHONE },
    select: { id: true, vipLevel: true, memberState: true, nation: true, idCardBirthDate: true, nickname: true },
  });
  if (!user) throw new Error('缺少 seed 测试账号 13900001001');
  Object.assign(orig, {
    id: user.id, vipLevel: user.vipLevel, memberState: user.memberState,
    nation: user.nation, idCardBirthDate: user.idCardBirthDate, nickname: user.nickname,
  });

  const login = await call('/api/auth/login', {
    method: 'POST', body: { account: TEST_PHONE, password: TEST_PWD, type: 'phone' },
  });
  if (login.status !== 200 || !login.json?.accessToken) throw new Error(`登录失败 status=${login.status}`);
  const token = login.json.accessToken;
  let meUser = login.json.user;
  if (!meUser) {
    const me = await call('/api/auth/me', { token });
    meUser = me.json?.user ?? me.json ?? null;
  }

  browser = await puppeteer.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  });
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 1440, height: 960 });
  page.on('pageerror', (e) => console.log(`  ⚠️ pageerror: ${e.message}`));
  await page.evaluateOnNewDocument(({ t, u }) => {
    localStorage.setItem('access_token', t);
    localStorage.setItem('refresh_token', t);
    localStorage.setItem('user_info', JSON.stringify(u));
  }, { t: token, u: meUser });

  // ——— 1. 用户等级：星标数严格 == vipLevel ———
  console.log('【1】用户等级严格按 TIERS 渲染（星标数 == vipLevel）');
  await page.goto(`${WEB}/user/account`, { waitUntil: 'domcontentloaded' });
  const loaded = await waitForSelector(page, '[data-testid="panel-basis"]', 20000);
  if (!loaded) {
    const url = page.url();
    const body = await page.evaluate(() => document.body?.innerText?.slice(0, 200) || '');
    throw new Error(`账户详情页未渲染（panel-basis 缺失）。url=${url} body="${body}"`);
  }
  await sleep(400);
  for (const t of TIERS) {
    await prisma.user.update({ where: { id: user.id }, data: { vipLevel: t.v } });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForSelector(page, '[data-testid="panel-basis"]', 20000);
    const okStars = await waitForTierStars(page, t.stars);
    const c = await readBasisCell(page, '用户等级');
    check(`vipLevel=${t.v} → 等级标签「${t.key}」且 ${t.stars} 星`,
      okStars && !!c && c.tier === t.key && c.starCount === t.stars,
      c ? `tier=${c.tier} stars=${c.starCount}` : 'cell not found');
  }
  await prisma.user.update({ where: { id: user.id }, data: { vipLevel: orig.vipLevel } });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForSelector(page, '[data-testid="panel-basis"]', 20000);
  await sleep(300);

  // ——— 2. 认证状态：仅预备会员 / 正式会员 ———
  console.log('\n【2】认证状态展示为会员态（预备会员 / 正式会员）');
  await prisma.user.update({ where: { id: user.id }, data: { memberState: 0 } });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForSelector(page, '[data-testid="panel-basis"]', 20000);
  const okPre = await waitForCertStatus(page, '预备会员');
  const pre = await readCertStatus(page);
  check('memberState=0 → 认证状态显示「预备会员」', okPre && pre === '预备会员', pre);
  await prisma.user.update({ where: { id: user.id }, data: { memberState: 1 } });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForSelector(page, '[data-testid="panel-basis"]', 20000);
  const okAct = await waitForCertStatus(page, '正式会员');
  const act = await readCertStatus(page);
  check('memberState=1 → 认证状态显示「正式会员」', okAct && act === '正式会员', act);
  const notRealName = !['待完善', '待审核', '已认证', '已驳回'].some((s) => pre.includes(s) || act.includes(s));
  check('认证状态不再展示 realNameStatus 四态', notRealName, `pre=${pre} act=${act}`);
  await prisma.user.update({ where: { id: user.id }, data: { memberState: orig.memberState } });

  // ——— 3. 民族：可输入可下拉组合框（56 民族）———
  console.log('\n【3】民族组合框（列表选择 + 人工输入）');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForSelector(page, '[data-testid="panel-basis"]', 20000);
  await sleep(300);
  await page.click('[data-testid="account-edit"]');
  await waitForSelector(page, '[data-testid="nation-input"]', 15000);
  await page.click('[data-testid="nation-input"]');
  const dropOk = await waitForSelector(page, '[data-testid="nation-dropdown"]', 10000);
  check('聚焦民族输入框展开下拉', dropOk);
  const total = await page.evaluate(() => document.querySelectorAll('[data-testid="nation-option"]').length);
  check('下拉含 56 个民族选项', total === 56, `count=${total}`);
  const inBody = await page.evaluate(() => document.querySelector('[data-testid="nation-dropdown"]')?.parentElement === document.body);
  check('民族下拉 portal 到 body（不被 Panel 裁剪）', !!inBody);
  // 过滤
  await page.type('[data-testid="nation-input"]', '维');
  await sleep(200);
  const filtered = await page.evaluate(() => {
    const opts = Array.from(document.querySelectorAll('[data-testid="nation-option"]'));
    return { count: opts.length, names: opts.map((o) => o.getAttribute('data-value')) };
  });
  check('输入「维」过滤出维吾尔族且数量 < 56',
    filtered.count > 0 && filtered.count < 56 && filtered.names.includes('维吾尔族'),
    `count=${filtered.count} has维吾尔族=${filtered.names.includes('维吾尔族')}`);
  // 列表选择：清空过滤后点选 维吾尔族
  await setByTestId(page, 'nation-input', '');
  await sleep(150);
  await page.click('[data-testid="nation-option"][data-value="维吾尔族"]');
  await sleep(150);
  const nationVal = await page.evaluate(() => document.querySelector('[data-testid="nation-input"]')?.getAttribute('data-value') || '');
  check('列表选择「维吾尔族」回填到输入框', nationVal === '维吾尔族', nationVal);
  // 人工输入（自由文本仍允许）
  await page.click('[data-testid="nation-input"]');
  await sleep(100);
  await setByTestId(page, 'nation-input', '测试民族');
  await sleep(150);
  const manualVal = await page.evaluate(() => document.querySelector('[data-testid="nation-input"]')?.getAttribute('data-value') || '');
  check('人工输入自由文本被接受（测试民族）', manualVal === '测试民族', manualVal);
  // 复位为合法民族供保存落库（状态校验：data-value 必须回写为 维吾尔族）
  const nationReset = await setComboValue(page, 'nation-input', '维吾尔族');
  check('民族最终值稳定落入表单（维吾尔族）', nationReset);
  await sleep(100);

  // ——— 4. 出生日期：输入框 + 日历 ———
  console.log('\n【4】出生日期日历组件（日历快选 + 人工输入）');
  await page.click('[data-testid="birthdate-input"]');
  const calOk = await waitForSelector(page, '[data-testid="birthdate-calendar"]', 10000);
  check('聚焦出生日期展开日历面板', calOk);
  const calInBody = await page.evaluate(() => document.querySelector('[data-testid="birthdate-calendar"]')?.parentElement === document.body);
  check('日历 panel 同样 portal 到 body', !!calInBody);
  // 月份导航 + 选日
  const titleBefore = await page.evaluate(() => document.querySelector('[data-testid="birthdate-title"]')?.textContent || '');
  await page.click('[data-testid="bd-month-next"]');
  await sleep(120);
  const titleAfter = await page.evaluate(() => document.querySelector('[data-testid="birthdate-title"]')?.textContent || '');
  check('月份导航可用', titleBefore !== titleAfter, `${titleBefore} → ${titleAfter}`);
  await page.click('[data-testid="birthdate-day"][data-day="15"]');
  await sleep(150);
  const bdayVal = await page.evaluate(() => document.querySelector('[data-testid="birthdate-input"]')?.getAttribute('data-value') || '');
  check('点击日网格回填 YYYY-MM-DD', /^\d{4}-\d{2}-\d{2}$/.test(bdayVal) && bdayVal.endsWith('-15'), bdayVal);
  // 人工输入
  await page.click('[data-testid="birthdate-input"]');
  await sleep(100);
  const bdaySet = await setComboValue(page, 'birthdate-input', '1992-08-09');
  check('人工输入 YYYY-MM-DD 被接受（状态校验）', bdaySet);
  const bdayManual = await page.evaluate(() => document.querySelector('[data-testid="birthdate-input"]')?.getAttribute('data-value') || '');
  check('人工输入 YYYY-MM-DD 被接受', bdayManual === '1992-08-09', bdayManual);

  // ——— 5. 保存落库（民族 + 出生日期）———
  console.log('\n【5】编辑保存后民族 / 出生日期落库');
  // 关闭可能残留的弹出层（日历 / 民族下拉），避免遮挡保存按钮或误触
  await page.keyboard.press('Escape');
  await sleep(250);
  if (!orig.nickname) {
    const nickSet = await setComboValue(page, 'account-nickname', '验收账号');
    check('昵称「验收账号」落入表单', nickSet);
    await sleep(100);
  }
  // 保存前确认民族 / 出生日期已落入表单（React state 终态）
  const nv = await page.evaluate(() => document.querySelector('[data-testid="nation-input"]')?.getAttribute('data-value') || '');
  const bv = await page.evaluate(() => document.querySelector('[data-testid="birthdate-input"]')?.getAttribute('data-value') || '');
  check('保存前·民族已落入表单', nv === '维吾尔族', nv);
  check('保存前·出生日期已落入表单', bv === '1992-08-09', bv);
  await page.click('[data-testid="account-save"]');
  // 轮询 DB 终态（落库为异步写 + 本地回显刷新，给足时间）
  let db = null;
  for (let i = 0; i < 12; i++) {
    await sleep(400);
    db = await prisma.user.findUnique({
      where: { id: user.id }, select: { nation: true, idCardBirthDate: true },
    });
    if (db?.nation === '维吾尔族' && db?.idCardBirthDate === '1992-08-09') break;
  }
  check('民族「维吾尔族」落库', db?.nation === '维吾尔族', `nation=${db?.nation}`);
  check('出生日期「1992-08-09」落库', db?.idCardBirthDate === '1992-08-09', `birth=${db?.idCardBirthDate}`);
  await page.screenshot({ path: path.join(SHOT_DIR, 'account-level-nation-birthdate.png') });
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
