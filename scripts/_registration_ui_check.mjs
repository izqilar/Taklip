/**
 * 账户详情统一承载完善资料 —— web 端 UI 验收（浏览器真实交互）。
 *
 * 前置：:3000 已启动（最新 dist）、web :5173 vite dev 已启动。
 *   node scripts/_registration_ui_check.mjs
 *
 * 覆盖（2026-11-10 口径，与 verify_registration_pipeline.mjs 的 API 验收互补）：
 *  1. 三角色之一注册 → 落 /user/account；无独立「完善个人资料」页、无浮动提示条；
 *  2. 附件 1：预备会员页内提示卡（2026-11-10 新单段原文），附件 2：正式会员无该卡；
 *  3. 附件 3—6：基础数据 / 身份认证资料 / 账号安全 / 归属与作用域的字段顺序与 hint
 *     （归属与作用域字段标签为「所在省/市/区域」）；
 *  4. 403 统一弹窗：服务端原文 + 「前往账户详情」+ 转正后回跳原目标；
 *  5. Hero「编辑」承接原完善资料转正管线：补邮箱 / 省→市→区三级层级选择 → 暂存 → 转正；
 *  6. 刷新回显；头像点击上传；证件两面上传 → 识别并填充六字段 → 保存 → 查看态回显；
 *  7. 转正 + 材料校验通过后高风险功能不再被策略层拦截。
 *
 * E2E 防泄漏：try/finally + SIGINT/SIGTERM + 清理幂等；process.exit 移出 try/finally。
 */
import path from 'node:path';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, '../apps/server/package.json'));
const puppeteer = require('puppeteer-core');
process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const localRequire = createRequire(import.meta.url);
const { PrismaClient } = localRequire('../apps/server/prisma/prisma-client/index.js');
const prisma = new PrismaClient();

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const WEB = process.env.WEB_BASE || 'http://localhost:5173';
const SHOT_DIR = path.join(__dirname, '../shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

/** 服务端 403 统一提示语（独立资料页下线后改指账户详情编辑态） */
const PRE_ACTIVE_MESSAGE =
  '你当前处于预备会员状态，无权使用此服务，请前往「账户详情」点击「编辑」完善资料，成为正式会员并申请相关权限后再试。';
/** 2026-11-10 二次收口：账户详情页内提示卡新原文（单段，不再有独立标题行） */
const NOTICE_BODY =
  '你当前处于预备会员状态，无权使用部分功能和服务，请尽快完善个人资料，成为正式会员。转正还需补齐：电子邮箱、身份认证资料、归属与作用域（所在城市、经营 / 通讯地址）等内容';
const OLD_NOTICE_BODY =
  '你当前处于预备会员状态，无权使用此服务，请先去完善个人资料，成为正式会员并申请相关权限后再试。';
const REGION_FULL_PATH = '新疆维吾尔自治区 / 乌鲁木齐市 / 沙依巴克区';

const suffix = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
const phone = `139${suffix}`.slice(0, 11);
const email = `ui${suffix}@example.com`;

let pass = 0;
let fail = 0;
let stopped = false;
let browser = null;
let createdUserId = null;

function check(name, ok, detail = '') {
  if (ok) pass += 1;
  else fail += 1;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
}

/* ───────── 生成一张真实 PNG（避免依赖外部测试素材） ───────── */
function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    let c = (crc ^ buf[i]) & 0xff;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = c ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function makePng(w = 64, h = 64) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y += 1) {
    const row = y * (w * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x += 1) {
      const o = row + 1 + x * 3;
      raw[o] = 210; raw[o + 1] = 72; raw[o + 2] = 48;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8bit / truecolor
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function cleanup() {
  if (browser) {
    try { await browser.close(); } catch { /* ignore */ }
    browser = null;
  }
  if (createdUserId) {
    try {
      await prisma.project.deleteMany({ where: { userId: createdUserId } });
      await prisma.identityMaterialCheck.deleteMany({ where: { userId: createdUserId } });
      await prisma.user.deleteMany({ where: { id: createdUserId } });
      console.log(`\n🧹 清理完成：测试账号 ${createdUserId}`);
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForText(page, text, timeout = 15000) {
  try {
    await page.waitForFunction(
      (s) => document.body && document.body.innerText.includes(s),
      { timeout },
      text,
    );
    return true;
  } catch { return false; }
}

async function waitForSelector(page, selector, timeout = 12000) {
  try { await page.waitForSelector(selector, { timeout }); return true; } catch { return false; }
}

/** React 受控输入：必须用原型上的原生 setter 再派发事件 */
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

async function valueByTestId(page, testId) {
  return page.evaluate((id) => document.querySelector(`[data-testid="${id}"]`)?.value ?? null, testId);
}

/** 读取 2 列网格每个单元格的标签（附件 3—6 的字段顺序） */
async function panelLabels(page, testId) {
  return page.evaluate((id) => {
    const root = document.querySelector(`[data-testid="${id}"]`);
    if (!root) return [];
    return Array.from(root.children).map((c) => (c.querySelector(':scope > span')?.textContent || '').trim());
  }, testId);
}

async function panelValues(page, testId) {
  return page.evaluate((id) => {
    const root = document.querySelector(`[data-testid="${id}"]`);
    if (!root) return [];
    return Array.from(root.children).map((c) => {
      const spans = c.querySelectorAll(':scope > span');
      return (spans[spans.length - 1]?.textContent || '').trim();
    });
  }, testId);
}

/** 三级层级选择：读取「当前展开的最后一列」的选项、层级号与右三角数量 */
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
      hasChildren: opts.map((o) => o.getAttribute('data-has-children')),
    };
  });
}

/** 在指定列内点击某一项（任意层级点选即完成选择，= 运营端 changeOnSelect） */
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

/** 悬停某一项展开下一列（= 运营端 Cascader 的 expandTrigger="hover"） */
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

async function waitForLevel(page, level, timeout = 8000) {
  try {
    await page.waitForFunction((lv) =>
      document.querySelector('[data-testid="region-level-list"]')?.getAttribute('data-level') === lv,
    { timeout }, level);
    return true;
  } catch { return false; }
}

async function main() {
  console.log('=== 账户详情统一完善资料 · web UI 验收 ===\n');
  const testPng = path.join(SHOT_DIR, 'qa-account-upload.png');
  fs.writeFileSync(testPng, makePng());

  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  });
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1440, height: 960 });
  page.on('pageerror', (e) => console.log(`  ⚠️ pageerror: ${e.message}`));

  // ——— 1. 注册 → 唯一落点 /user/account ———
  console.log('【1】注册后统一落账户详情');
  await page.goto(`${WEB}/register`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('input[type="tel"]', { timeout: 15000 });
  await page.type('input[type="tel"]', phone);
  const nicknameInput = await page.$('form input[type="text"]');
  if (nicknameInput) await nicknameInput.type(`UI验收${suffix}`);
  const pwInputs = await page.$$('input[type="password"]');
  check('注册表单含「密码 / 确认密码」两个输入框', pwInputs.length === 2, `count=${pwInputs.length}`);
  for (const el of pwInputs) await el.type('dev123456');
  await page.click('button[type="submit"]');
  let landed = false;
  try {
    await page.waitForFunction(() => location.pathname === '/user/account', { timeout: 25000 });
    landed = true;
  } catch { /* 落点断言在下方 */ }
  check('注册成功统一跳转 /user/account', landed, `path=${new URL(page.url()).pathname}`);
  check('独立「完善个人资料」页不再可达', new URL(page.url()).pathname !== '/user/profile');
  createdUserId = await page.evaluate(() => {
    try { return JSON.parse(localStorage.getItem('user_info') || '{}').id ?? null; }
    catch { return null; }
  });
  check('登录态已落地（可清理）', !!createdUserId, `id=${createdUserId}`);

  // ——— 2. 附件 1：页内预备会员提示卡 + 浮动条移除 ———
  console.log('\n【2】预备会员页内提示（附件 1）与浮动条移除');
  // dashboard / member-state 均为异步请求，注册跳转完成 ≠ 页面已渲染；
  // 必须等六板块与补齐清单都出现，否则下面的 DOM 断言会落在 LoadingDots 上。
  await waitForSelector(page, '[data-testid="panel-basis"]', 20000);
  await waitForText(page, '转正还需补齐', 10000);
  await sleep(300);
  check('页内提示卡渲染', !!(await page.$('[data-testid="preactive-notice"]')));
  const noticeText = await page.evaluate(() =>
    document.querySelector('[data-testid="preactive-notice"]')?.innerText ?? '');
  check('提示卡严格使用新文案（一字不差，无独立标题行 / 动态补齐行）',
    noticeText.trim() === NOTICE_BODY, noticeText.slice(0, 80));
  check('旧「无权使用此服务…」文案已下线', !noticeText.includes(OLD_NOTICE_BODY));
  check('旧标题「当前为预备会员」已下线', !noticeText.includes('当前为预备会员'));
  check('新文案含转正补齐项（电子邮箱 / 身份认证资料 / 归属与作用域）',
    noticeText.includes('转正还需补齐：电子邮箱、身份认证资料、归属与作用域（所在城市、经营 / 通讯地址）等内容'));
  check('页面底部浮动提示条已移除', !(await page.$('[data-testid="member-status-bar"]')));
  check('Hero 不再有「去完善个人资料」按钮',
    !(await page.evaluate(() => Array.from(document.querySelectorAll('button'))
      .some((b) => (b.textContent || '').includes('去完善个人资料')))));
  check('头像为可点击上传入口', !!(await page.$('[data-testid="avatar-upload"]')));
  check('身份认证资料锚点 #identity-material 存在', !!(await page.$('#identity-material')));
  await page.screenshot({ path: path.join(SHOT_DIR, 'registration-account-pre.png') });

  // ——— 3. 附件 3—6：查看态字段顺序与 hint ———
  console.log('\n【3】六板块查看态字段顺序（附件 3—6）');
  const basis = await panelLabels(page, 'panel-basis');
  const identity = await panelLabels(page, 'panel-identity');
  const security = await panelLabels(page, 'panel-security');
  const scope = await panelLabels(page, 'panel-scope');
  // 2026-11-26：账户状态合并进基础数据（8 格 4 行）；用户等级 / 认证状态已移到 Hero 账号板块
  check('基础数据顺序 = ID / 昵称 / 手机号 / 注册时间 / 电子邮箱 / 最后登录 / 个人简介 / 写操作权限',
    JSON.stringify(basis.slice(0, 8)) === JSON.stringify(
      ['用户 ID', '昵称', '手机号', '注册时间', '电子邮箱', '最后登录', '个人简介', '写操作权限']),
    basis.join('|'));
  check('身份认证资料顺序 = 人像面 / 国徽面 / 姓名 / 性别 / 民族 / 身份证号 / 出生日期 / 住址 / 有效期至 / 长期有效',
    JSON.stringify(identity) === JSON.stringify(
      ['身份证 · 人像面', '身份证 · 国徽面', '姓名', '性别', '民族', '身份证号', '出生日期',
        '住址', '有效期至', '长期有效']),
    identity.join('|'));
  check('账号安全顺序 = 登录密码 / 微信 / 支付宝 / QQ',
    JSON.stringify(security) === JSON.stringify(['登录密码', '微信', '支付宝', 'QQ']), security.join('|'));
  // 2026-11-11 起「经营 / 通讯地址」在查看态与编辑态均常显（取消原查看态隐藏逻辑），故为第 5 项。
  check('归属与作用域顺序 = 系统角色 / 所在省/市/区域 / 数据作用域 / 登录层级 / 经营·通讯地址',
    JSON.stringify(scope) === JSON.stringify(['系统角色', '所在省/市/区域', '数据作用域', '登录层级', '经营 / 通讯地址']), scope.join('|'));
  const bodyText = await page.evaluate(() => document.body.innerText);
  check('四处 hint 文案与附件一致',
    ['账号与身份标识信息', '实名认证与证件影像', '登录密码 / 第三方账号', '角色层级与数据可见范围']
      .every((s) => bodyText.includes(s)));
  const scopeValues = await panelValues(page, 'panel-scope');
  check('系统角色 / 所在地 / 作用域 / 登录层级显示值',
    scopeValues[0] === '客户' && scopeValues[1] === '未设置' &&
    scopeValues[2] === '自身' && scopeValues[3] === '用户视角', scopeValues.join('|'));
  // 2026-11-26：账户状态已合并进基础数据（写操作权限格含状态标签），会员与资产仍独立
  check('账户状态已并入基础数据、会员与资产板块存在',
    bodyText.includes('写操作权限') && bodyText.includes('会员与资产') &&
    !/账户状态\s*状态与时间信息/.test(bodyText));

  // ——— 4. 全站不再有浮动条 / 页内提示只在账户详情 ———
  console.log('\n【4】全站引导收敛');
  await page.goto(`${WEB}/user/works`, { waitUntil: 'domcontentloaded' });
  await sleep(700);
  check('其它页面无预备会员浮动条', !(await page.$('[data-testid="member-status-bar"]')));
  check('其它页面不渲染账户详情专属提示卡', !(await page.$('[data-testid="preactive-notice"]')));

  // ——— 5. 403 统一弹窗 → 引导到账户详情 ———
  console.log('\n【5】有偿功能 403 → 全站唯一拒绝提示');
  const callErr = await page.evaluate(async () => {
    const mod = await import('/src/api/client.ts');
    try { await mod.api.createProject('UI验收建稿'); return 'NO_ERROR'; }
    catch (e) { return String(e?.message ?? e); }
  });
  check('建稿接口确实抛错（未静默放行）', callErr !== 'NO_ERROR', callErr.slice(0, 60));
  const notice = await page.waitForSelector('[data-testid="policy-denied-notice"]', { timeout: 8000 }).catch(() => null);
  check('App 根统一弹窗出现', !!notice);
  if (notice) {
    const deniedText = await page.evaluate((el) => el.innerText, notice);
    check('弹窗展示服务端原文（一字不差）', deniedText.includes(PRE_ACTIVE_MESSAGE), deniedText.slice(0, 50));
    check('弹窗引导按钮为「前往账户详情」', deniedText.includes('前往账户详情'));
    await page.screenshot({ path: path.join(SHOT_DIR, 'registration-policy-denied.png') });
  }
  const nextPath = await page.evaluate(() => sessionStorage.getItem('policy:next'));
  check('记住被拦下的目标功能', nextPath === '/user/works', `policy:next=${nextPath}`);
  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('[data-testid="policy-denied-notice"] button'));
    btns[btns.length - 1]?.click();
  });
  await page.waitForFunction(() => location.pathname === '/user/account', { timeout: 10000 }).catch(() => null);
  check('引导按钮跳 /user/account', new URL(page.url()).pathname === '/user/account');
  check('弹窗跳转后已关闭', !(await page.$('[data-testid="policy-denied-notice"]')));

  // ——— 6. 账户详情分板块编辑 → 补齐必填 → 转正 + 回跳 ———
  // 2026-11-26：板块独立编辑；email 在基础数据、识别填充在身份认证、region 在归属与作用域。
  console.log('\n【6】账户详情编辑态 → 补齐必填 → 转正 + 回跳');
  await waitForSelector(page, '[data-testid="section-edit-basis"]');
  await page.click('[data-testid="section-edit-basis"]');
  await waitForSelector(page, '[data-testid="account-email"]');
  check('编辑态含电子邮箱输入', !!(await page.$('[data-testid="account-email"]')));
  check('编辑态不出现「设置新密码」输入',
    !(await page.evaluate(() => document.body.innerText.includes('设置新密码'))));
  await setByTestId(page, 'account-email', email);
  await page.click('[data-testid="section-save-basis"]');
  await sleep(500);
  // 身份认证板块：识别并填充入口（只读存在性验证，随即切换到归属板块）
  await page.click('[data-testid="section-edit-identity"]');
  await waitForSelector(page, '[data-testid="account-recognize"]');
  check('编辑态含「识别并填充」', !!(await page.$('[data-testid="account-recognize"]')));
  // 归属与作用域板块：省 / 市 / 区域三级层级下拉
  await page.click('[data-testid="section-edit-scope"]');
  await waitForSelector(page, '[data-testid="region-select"]');
  check('编辑态含省 / 市 / 区域三级层级下拉', !!(await page.$('[data-testid="region-select"]')));
  await page.click('[data-testid="region-select"]');
  await waitForSelector(page, '[data-testid="region-dropdown"]');
  await waitForLevel(page, '1');
  const lvl1 = await regionLevel(page);
  check('一级列表 = 全部省级行政区，且每项右侧带向右三角形',
    lvl1.level === '1' && lvl1.names.length >= 31 && lvl1.arrows === lvl1.names.length &&
    lvl1.names.includes('新疆维吾尔自治区'),
    `count=${lvl1.names.length} arrows=${lvl1.arrows}`);
  await hoverRegion(page, '新疆维吾尔自治区', 1);
  await waitForLevel(page, '2');
  const lvl2 = await regionLevel(page);
  check('悬停省级展开市级列表且每项带向右三角形',
    lvl2.level === '2' && lvl2.names.includes('乌鲁木齐市') && lvl2.arrows === lvl2.names.length,
    `count=${lvl2.names.length} arrows=${lvl2.arrows}`);
  await hoverRegion(page, '乌鲁木齐市', 2);
  await waitForLevel(page, '3');
  const lvl3 = await regionLevel(page);
  check('悬停市级展开区域列表（叶子项无右三角）',
    lvl3.level === '3' && lvl3.names.includes('沙依巴克区') && lvl3.arrows === 0,
    `count=${lvl3.names.length} arrows=${lvl3.arrows}`);
  const regionPicked = await clickRegion(page, '沙依巴克区', 3);
  check('点击区域名称即完成选择（regionId 为真值）', !!regionPicked, `regionId=${regionPicked}`);
  await waitForSelector(page, '[data-testid="region-select"][data-label*="沙依巴克区"]');
  const regionLabel = await page.evaluate(() =>
    document.querySelector('[data-testid="region-select"]')?.getAttribute('data-label') ?? '');
  check('按「省 / 市 / 区」完整路径回填', regionLabel === REGION_FULL_PATH, regionLabel);
  await page.click('[data-testid="section-save-scope"]');
  let jumped = false;
  try {
    await page.waitForFunction(
      () => location.pathname === '/user/works' || document.body.innerText.includes('已转为正式会员'),
      { timeout: 20000 },
    );
    jumped = new URL(page.url()).pathname === '/user/works';
  } catch { /* 下方断言 */ }
  check('保存后自动转为正式会员', await waitForText(page, '已转为正式会员', 3000) || jumped);
  check('转正后回跳被拦下的原目标功能', jumped, `path=${new URL(page.url()).pathname}`);
  await page.goto(`${WEB}/user/account`, { waitUntil: 'domcontentloaded' });
  await waitForSelector(page, '[data-testid="panel-basis"]');
  check('正式会员不再渲染预备会员提示卡（附件 2）',
    !(await page.$('[data-testid="preactive-notice"]')));
  check('Hero 显示「正式会员」', await waitForText(page, '正式会员', 5000));
  await page.screenshot({ path: path.join(SHOT_DIR, 'registration-account-active.png') });

  // ——— 7. 刷新回显 ———
  console.log('\n【7】查看态刷新回显');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForSelector(page, '[data-testid="panel-basis"]');
  await sleep(500);
  const reloaded = await page.evaluate(() => document.body.innerText);
  check('电子邮箱回显', reloaded.includes(email));
  const scopeAfter = await panelValues(page, 'panel-scope');
  check('所在省/市/区域查看态显示完整「省 / 市 / 区」路径',
    scopeAfter[1] === REGION_FULL_PATH, scopeAfter[1]);

  // ——— 8. 头像点击上传 ———
  console.log('\n【8】头像点击上传');
  const avatarInput = await page.$('input[type="file"][accept="image/*"]');
  check('存在头像文件选择器', !!avatarInput);
  if (avatarInput) {
    await avatarInput.uploadFile(testPng);
    // 2026-11-11 起：选图后先进入「裁剪头像」弹窗，确认裁剪才上传（与运营端一致）
    const cropOpen = await waitForSelector(page, '[data-testid="avatar-crop-image"]', 12000);
    check('选图后弹出「裁剪头像」弹窗', cropOpen);
    if (cropOpen) {
      const cropReady = await waitForSelector(page, '[data-testid="avatar-crop-confirm"]:not([disabled])', 12000);
      check('弹窗内图片加载完成（确认裁剪可用）', cropReady);
      await sleep(400);
      await page.click('[data-testid="avatar-crop-confirm"]');
    }
    const ok = await waitForText(page, '头像已更新', 20000);
    check('头像上传成功并给出反馈', ok);
    const db = await prisma.user.findUnique({
      where: { id: createdUserId }, select: { avatar: true },
    });
    check('DB avatar 已写入', !!db?.avatar, `avatar=${db?.avatar}`);
    const shown = await page.evaluate(() =>
      !!document.querySelector('[data-testid="avatar-upload"] img'));
    check('Hero 头像即时显示新图', shown);
  }

  // ——— 9. 证件两面上传 → 识别并填充 → 保存 → 查看态回显 ———
  console.log('\n【9】证件上传 / 六字段识别填充 / 二次编辑回显');
  await page.click('[data-testid="section-edit-identity"]');
  await waitForSelector(page, '[data-testid="cert-area-front"]');
  for (const side of ['front', 'back']) {
    const input = await page.$(`[data-testid="cert-area-${side}"] input[type="file"]`);
    check(`身份证${side === 'front' ? '人像面' : '国徽面'}可选图上传`, !!input);
    if (input) {
      await input.uploadFile(testPng);
      await page.waitForFunction(
        (s) => !!document.querySelector(`[data-testid="cert-area-${s}"] img`),
        { timeout: 20000 }, side,
      ).catch(() => null);
    }
  }
  check('两面影像均已在区域预览',
    (await page.$$('[data-testid="cert-area-front"] img, [data-testid="cert-area-back"] img')).length >= 2);
  await page.click('[data-testid="account-recognize"]');
  const recognized = await waitForText(page, '识别成功', 20000);
  check('识别并填充 → VERIFIED 并提示成功', recognized);
  const filled = {
    realName: await valueByTestId(page, 'account-realName'),
    gender: await valueByTestId(page, 'gender-select'),
    // 2026-11-10 起民族 = NationCombobox（nation-input）、出生日期 = BirthDatePicker（birthdate-input）；
    // 旧钩子 account-nation / account-birthDate 已随控件重写移除，此处同步到现行真源。
    nation: await valueByTestId(page, 'nation-input'),
    birthDate: await valueByTestId(page, 'birthdate-input'),
    idCard: await valueByTestId(page, 'account-idCard'),
    address: await valueByTestId(page, 'account-address'),
  };
  check('六字段已自动填入表单',
    !!filled.realName && ['M', 'F', 'U'].includes(filled.gender) && !!filled.nation &&
    /^\d{4}-\d{2}-\d{2}$/.test(filled.birthDate) && /^\d{17}[\dX]$/.test(filled.idCard) &&
    !!filled.address, JSON.stringify(filled));
  await page.click('[data-testid="section-save-identity"]');
  await waitForText(page, '资料已保存', 15000);
  await page.goto(`${WEB}/user/account`, { waitUntil: 'domcontentloaded' });
  await waitForSelector(page, '[data-testid="panel-identity"]');
  await sleep(500);
  const idValues = await panelValues(page, 'panel-identity');
  check('查看态回显姓名 / 性别 / 民族 / 身份证号 / 出生日期 / 住址',
    idValues[2].includes(filled.realName) && idValues[4].includes(filled.nation) &&
    idValues[5].includes('*'.repeat(3)) && idValues[6].includes(filled.birthDate) &&
    idValues[7].includes(filled.address), idValues.join('|'));
  await page.screenshot({ path: path.join(SHOT_DIR, 'registration-account-final.png') });

  // ——— 10. 高风险功能放行 ———
  console.log('\n【10】转正 + 材料通过后高风险功能放行');
  const publishStatus = await page.evaluate(async () => {
    const mod = await import('/src/api/client.ts');
    try { await mod.api.publish('ui-nonexistent-project'); return 200; }
    catch (e) { return e?.statusCode ?? -1; }
  });
  check('发布接口不再返回策略层 403', publishStatus !== 403, `status=${publishStatus}`);
  check('未再弹出统一拒绝提示', !(await page.$('[data-testid="policy-denied-notice"]')));
  await page.goto(`${WEB}/user/works`, { waitUntil: 'domcontentloaded' });
  await sleep(600);
  check('正式会员全站无预备会员浮动条', !(await page.$('[data-testid="member-status-bar"]')));
}

let exitCode = 0;
try {
  await main();
} catch (e) {
  fail += 1;
  console.error('\n💥 UI 校验异常：', e);
} finally {
  await cleanup();
  console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`);
  exitCode = fail > 0 ? 1 : 0;
}
process.exit(exitCode);
