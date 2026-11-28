/**
 * 「身份认证资料」共享标准模块 · 运行时验收（2026-11-14）
 *
 * 覆盖需求：
 *  1. 「身份证号」与「出生日期」位置互换（web + 运营端四视角共用同一字段顺序真源）；
 *  2. 身份证号 → 出生日期自动解析回填；手动改出生日期必须与证件记载完全一致，
 *     不一致时**先出明确错误提示**，随后按证件号解析结果回填；
 *  3. 按周岁年龄档位计算有效期：未满 16 周岁 5 年、16～25 周岁 10 年、26～45 周岁 20 年、
 *     46 周岁及以上长期有效（清空日期 + 自动勾选「长期有效」）；
 *  4. 五视角（web + 运营端用户 / 服务商 / 代理商 / 管理总台）字段顺序与提示文案完全一致。
 *
 * 前置：:3000（最新 dist）、web :5173、admin :5174 已启动。
 * 用法：node scripts/_verify_identity_cert_linkage.mjs
 * 产出：shots/_identity_cert_*.png
 *
 * 防泄漏：所有改动仅在编辑态内存中发生，结尾一律「取消」；另在 finally 校验 DB 未被改动。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const localRequire = createRequire(import.meta.url);
process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const { PrismaClient } = localRequire('../apps/server/prisma/prisma-client/index.js');
const prisma = new PrismaClient();

const API = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const WEB = process.env.WEB_BASE || 'http://localhost:5173';
const ADMIN_WEB = process.env.ADMIN_BASE || 'http://localhost:5174';
const SHOT = path.join(__dirname, '../shots');
if (!fs.existsSync(SHOT)) fs.mkdirSync(SHOT, { recursive: true });

const SUPER = { type: 'phone', account: '13800000002', password: 'dev123456' };
const USER = { type: 'phone', account: '13900001001', password: 'Test123456' };
const T = {
  user: { id: 'test_user_alice', phone: '13900001001' },
  provider: { id: 'test_provider_design', phone: '13900002001' },
  agent: { id: 'test_agent_x', phone: '13900003001' },
};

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

async function api(method, p, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API + p, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty */
  }
  return { status: res.status, data };
}

/** 身份证校验位（与前后端同算法） */
function makeIdCard(base17) {
  const w = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const c = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'];
  let s = 0;
  for (let i = 0; i < 17; i += 1) s += Number(base17[i]) * w[i];
  return base17 + c[s % 11];
}

const pad2 = (n) => String(n).padStart(2, '0');
const addYears = (ymd, years) => {
  const [y, m, d] = ymd.split('-').map(Number);
  const ny = y + years;
  const maxDay = new Date(ny, m, 0).getDate();
  return `${ny}-${pad2(m)}-${pad2(Math.min(d, maxDay))}`;
};
const todayStr = () => {
  const t = new Date();
  return `${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(t.getDate())}`;
};

/** 受测证件号：出生日期各不相同，覆盖三个有期限档 + 长期有效档 */
const ID_36Y = makeIdCard('11010119900101123'); // 1990-01-01 → 26～45 周岁 · 20 年
const ID_46Y = makeIdCard('11010119801114123'); // 1980-11-14 → 46 周岁及以上 · 长期有效
const ID_TEEN = makeIdCard('11010120121115123'); // 2012-11-15 → 未满 16 周岁 · 5 年
const ID_25Y = makeIdCard('11010120010101123'); // 2001-01-01 → 16～25 周岁 · 10 年
const ID_BAD = `${ID_36Y.slice(0, 17)}${ID_36Y[17] === '0' ? '1' : '0'}`; // 校验位错误

const ORDER = [
  'idCardFront', 'idCardBack',
  'realName', 'gender',
  'nation', 'idCard',
  'idCardBirthDate', 'idCardAddress',
  'idCardExpire', 'idCardLongTerm',
];

let browser = null;
let stopped = false;

async function cleanup() {
  if (browser) {
    try {
      await browser.close();
    } catch {
      /* ignore */
    }
    browser = null;
  }
  try {
    await prisma.$disconnect();
  } catch {
    /* ignore */
  }
}
function onStop() {
  if (stopped) return;
  stopped = true;
  cleanup().finally(() => process.exit(130));
}
process.on('SIGINT', onStop);
process.on('SIGTERM', onStop);

const noticeText = async (page) =>
  (await page.locator('[data-testid="identity-cert-notice-text"]').first().innerText().catch(() => '')).trim();
const noticeKind = async (page) =>
  (await page
    .locator('[data-testid="identity-cert-notice"]')
    .first()
    .getAttribute('data-kind')
    .catch(() => null)) ?? 'none';

/* ───────────────────────── web 端 ───────────────────────── */

async function webFlow(page) {
  console.log('\n=== A. web 端「账户详情 · 身份认证资料」 ===');
  await page.goto(`${WEB}/user/account`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="panel-identity"]', { timeout: 30000 });
  await sleep(700);

  const viewOrder = await page.$$eval('[data-testid="panel-identity"] [data-field-key]', (els) =>
    els.map((e) => e.getAttribute('data-field-key')),
  );
  ok('A1 字段顺序与共享真源一致（身份证号在出生日期之前）', JSON.stringify(viewOrder) === JSON.stringify(ORDER), viewOrder.join('|'));

  // 2026-11-26：各板块独立编辑，证件字段在「身份认证资料」板块
  await page.locator('[data-testid="section-edit-identity"]').first().click();
  await sleep(600);

  const idInput = page.locator('[data-testid="account-idCard"]').first();
  const birthInput = page.locator('[data-testid="birthdate-input"]').first();
  const expireInput = page.locator('[data-testid="account-cert-expire"]').first();
  const longTerm = page.locator('[data-testid="account-cert-longterm"]').first();

  // A2：输入 36 周岁证件号 → 出生日期解析 + 20 年有效期回填
  await idInput.fill(ID_36Y);
  await sleep(500);
  const a2Birth = await birthInput.inputValue();
  const a2Expire = await expireInput.inputValue();
  const a2Kind = await noticeKind(page);
  const a2Text = await noticeText(page);
  ok('A2 输入身份证号自动回填出生日期', a2Birth === '1990-01-01', a2Birth);
  ok('A3 26～45 周岁 → 回填「有效期至」今天 + 20 年', a2Expire === addYears(todayStr(), 20), a2Expire);
  ok('A4 有期限档不勾选「长期有效」', (await longTerm.isChecked()) === false);
  ok('A5 回填后给出信息提示', a2Kind === 'info' && a2Text.includes('已按身份证号回填出生日期'), `${a2Kind} ${a2Text}`);

  // A6：46 周岁及以上 → 清空日期 + 自动勾选长期有效
  await idInput.fill(ID_46Y);
  await sleep(500);
  ok('A6 46 周岁及以上：清空「有效期至」', (await expireInput.inputValue()) === '', await expireInput.inputValue());
  ok('A7 46 周岁及以上：自动勾选「长期有效」', (await longTerm.isChecked()) === true);
  ok('A8 长期有效时日期控件禁用', await expireInput.isDisabled());
  ok('A9 长期有效提示文案', (await noticeText(page)).includes('长期有效'), await noticeText(page));
  await page.screenshot({ path: path.join(SHOT, '_identity_cert_web_longterm.png') });

  // A10：手动改出生日期不一致 → 先报错，再按证件号回填
  await birthInput.fill('1992-03-03');
  await sleep(120);
  const a10Kind = await noticeKind(page);
  const a10Text = await noticeText(page);
  const a10BirthNow = await birthInput.inputValue();
  ok('A10 不一致：立即展示错误提示', a10Kind === 'error' && a10Text.includes('出生日期与身份证号不一致'), `${a10Kind} ${a10Text}`);
  ok('A11 不一致：错误提示含手填值与证件记载值', a10Text.includes('1992-03-03') && a10Text.includes('1980-11-14'), a10Text);
  ok('A12 不一致：错误提示为行内提示条（role=alert）', (await page.locator('[role="alert"][data-testid="identity-cert-notice"]').count()) > 0);
  ok('A13 报错瞬间先保留用户手填值', a10BirthNow === '1992-03-03', a10BirthNow);
  await sleep(700);
  const a14Birth = await birthInput.inputValue();
  ok('A14 随后按身份证号解析结果回填', a14Birth === '1980-11-14', a14Birth);
  ok('A15 回填后提示转为信息（回填完成）', (await noticeKind(page)) === 'info' && (await noticeText(page)).includes('已按身份证号回填'), await noticeText(page));
  ok('A16 回填后「长期有效」仍保持勾选', (await longTerm.isChecked()) === true);

  // A17：完全一致 → 通过，不报错
  await birthInput.fill('1980-11-14');
  await sleep(500);
  ok('A17 出生日期与证件号完全一致时通过（无错误提示）', (await noticeKind(page)) !== 'error', await noticeKind(page));

  // A18：校验位错误 → 行内错误（仅本次真的改号）
  await idInput.fill(ID_BAD);
  await sleep(400);
  const inlineErr = await page
    .locator('[data-testid="panel-identity"]')
    .getByText('身份证号校验失败', { exact: false })
    .count();
  ok('A18 校验位不正确 → 证件号行内报错', inlineErr > 0);

  // A19：未满 16 周岁 → 5 年
  await idInput.fill(ID_TEEN);
  await sleep(500);
  ok('A19 未满 16 周岁 → 5 年', (await expireInput.inputValue()) === addYears(todayStr(), 5), await expireInput.inputValue());
  // A20：16～25 周岁 → 10 年
  await idInput.fill(ID_25Y);
  await sleep(500);
  ok('A20 16～25 周岁 → 10 年', (await expireInput.inputValue()) === addYears(todayStr(), 10), await expireInput.inputValue());

  await page.locator('button:has-text("取消")').first().click();
  await sleep(400);
  return { errorText: a10Text };
}

/* ───────────────────────── 运营端四视角 ───────────────────────── */

async function openView(page, view) {
  await page.goto(`${ADMIN_WEB}/account/profile`, { waitUntil: 'domcontentloaded' });
  await page.evaluate((v) => localStorage.setItem('layer.view', v), view);
  await page.goto(`${ADMIN_WEB}/account/profile`, { waitUntil: 'domcontentloaded' });
  if (view === 'console') {
    await page.waitForSelector('.profile-hero', { timeout: 30000 });
  } else {
    await page.waitForSelector('[data-testid="objscope-search"]', { timeout: 30000 });
  }
  await sleep(900);
}

async function pickObject(page, keyword) {
  const box = page.locator('[data-testid="objscope-search"] input, input[data-testid="objscope-search"]').first();
  await box.click();
  await box.fill(keyword);
  await page.waitForSelector('.ant-select-item-option', { timeout: 20000 });
  await page.locator('.ant-select-item-option').first().click();
  await sleep(1200);
  await page.waitForSelector('.profile-hero', { timeout: 25000 });
}

/** 单个视角：字段顺序 + 证件号联动 + 出生日期不一致两阶段 + 提示文案 */
async function adminView(page, view, phone) {
  const label = { console: '管理总台', user: '用户视角', provider: '服务商视角', agent: '代理商视角' }[view];
  await openView(page, view);
  if (view !== 'console') await pickObject(page, phone);

  // 2026-11-26：各板块独立编辑，精确点「身份认证资料」板块右上角的编辑入口
  await page.locator('[data-testid="section-action-identity"] button').first().click();
  await sleep(800);

  const order = await page.$$eval('[data-testid="panel-identity-material"] > .pfield', (els) =>
    els.map((e) => e.getAttribute('data-field-key')),
  );
  ok(`${label}：字段顺序与 web 一致（身份证号在出生日期之前）`, JSON.stringify(order) === JSON.stringify(ORDER), order.join('|'));

  const idInput = page.locator('[data-testid="account-idCard"] input').first();
  const birthInput = page.locator('[data-testid="birthdate-input"] input').first();
  const expireInput = page.locator('[data-testid="account-cert-expire"] input').first();
  const longTerm = page.locator('[data-testid="account-cert-longterm"] input[type="checkbox"]').first();

  // 36 周岁档：解析出生日期 + 20 年有效期
  await idInput.fill(ID_36Y);
  await sleep(600);
  const birth = await birthInput.inputValue();
  const expire = await expireInput.inputValue();
  ok(`${label}：输入身份证号自动回填出生日期`, birth === '1990-01-01', birth);
  ok(`${label}：26～45 周岁 → 20 年有效期`, expire === addYears(todayStr(), 20), expire);

  // 46 周岁及以上：长期有效
  await idInput.fill(ID_46Y);
  await sleep(600);
  ok(`${label}：46 周岁及以上清空日期并勾选长期有效`,
    (await expireInput.inputValue()) === '' && (await longTerm.isChecked()) === true,
    `${await expireInput.inputValue()}|${await longTerm.isChecked()}`);

  // 手动出生日期不一致：先报错，再回填
  await birthInput.fill('1992-03-03');
  await birthInput.press('Enter');
  await sleep(200);
  const kind = await noticeKind(page);
  const text = await noticeText(page);
  ok(`${label}：出生日期不一致立即报错`, kind === 'error' && text.includes('出生日期与身份证号不一致'), `${kind} ${text}`);
  await sleep(800);
  const back = await birthInput.inputValue();
  ok(`${label}：随后按身份证号回填出生日期`, back === '1980-11-14', back);
  return { errorText: text, label };
}

async function main() {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const jsErrors = [];

  const adminLogin = await api('POST', '/auth/login', { body: SUPER });
  if (!adminLogin.data?.accessToken) throw new Error('超管登录失败：' + JSON.stringify(adminLogin.data));

  // 受测用户原值（web 端全程只「取消」，结尾断言 DB 未被改动）
  const u0 = await prisma.user.findUnique({
    where: { id: T.user.id },
    select: { idCard: true, idCardBirthDate: true, idCardExpire: true, idCardLongTerm: true },
  });

  /* —— web 端 —— */
  const ul = await api('POST', '/auth/login', { body: USER });
  if (!ul.data?.accessToken) throw new Error('web 测试账号登录失败：' + JSON.stringify(ul.data));
  const webCtx = await browser.newContext({ viewport: { width: 1400, height: 1100 } });
  await webCtx.addInitScript(
    ([t, r, u]) => {
      localStorage.setItem('access_token', t);
      if (r) localStorage.setItem('refresh_token', r);
      if (u) localStorage.setItem('user_info', u);
    },
    [ul.data.accessToken, ul.data.refreshToken ?? '', JSON.stringify(ul.data.user ?? {})],
  );
  const wp = await webCtx.newPage();
  wp.on('pageerror', (e) => jsErrors.push('web:' + e.message));
  const webRes = await webFlow(wp);
  await wp.screenshot({ path: path.join(SHOT, '_identity_cert_web_order.png') });

  /* —— 运营端四视角 —— */
  console.log('\n=== B. 运营端四视角 ===');
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 1100 } });
  await ctx.addInitScript(
    ([t, u]) => {
      localStorage.setItem('h5_admin_token', t);
      if (u) localStorage.setItem('h5_admin_user', u);
    },
    [adminLogin.data.accessToken, JSON.stringify(adminLogin.data.user ?? {})],
  );
  const ap = await ctx.newPage();
  ap.on('pageerror', (e) => jsErrors.push('admin:' + e.message));

  const results = [];
  results.push(await adminView(ap, 'console', null));
  await ap.screenshot({ path: path.join(SHOT, '_identity_cert_admin_console.png') });
  await ap.locator('button:has-text("取消")').first().click();
  await sleep(400);

  results.push(await adminView(ap, 'user', T.user.phone));
  await ap.screenshot({ path: path.join(SHOT, '_identity_cert_admin_user.png') });
  await ap.locator('button:has-text("取消")').first().click();
  await sleep(400);

  results.push(await adminView(ap, 'provider', T.provider.phone));
  await ap.locator('button:has-text("取消")').first().click();
  await sleep(400);

  results.push(await adminView(ap, 'agent', T.agent.phone));
  await ap.locator('button:has-text("取消")').first().click();
  await sleep(400);

  console.log('\n=== C. 五视角一致性 ===');
  const texts = [webRes.errorText, ...results.map((r) => r.errorText)];
  ok('C1 五视角「出生日期不一致」提示文案完全一致', new Set(texts).size === 1, texts.map((t) => t.slice(0, 24)).join(' || '));
  ok('C2 五视角提示均为同一共享提示条（含手填值与证件记载值）',
    texts.every((t) => t.includes('1992-03-03') && t.includes('1980-11-14')));
  ok('C3 两端操作全程无 JS 异常', jsErrors.length === 0, jsErrors.slice(0, 2).join(' | '));

  const u1 = await prisma.user.findUnique({
    where: { id: T.user.id },
    select: { idCard: true, idCardBirthDate: true, idCardExpire: true, idCardLongTerm: true },
  });
  ok('C4 全程未保存 → 受测用户身份资料未被改动（DB 与开始时一致）',
    JSON.stringify(u0) === JSON.stringify(u1), `${JSON.stringify(u0)} vs ${JSON.stringify(u1)}`);

  console.log(`\n${pass}/${pass + fails.length} 通过`);
  if (fails.length) console.log('失败项：\n - ' + fails.join('\n - '));
}

try {
  await main();
} finally {
  await cleanup();
}
process.exit(fails.length ? 1 : 0);
