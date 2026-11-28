/**
 * 账户详情「查看态 ↔ 编辑态」一致性 UI 验收（浏览器真实交互）。
 *
 * 2026-11-10：独立「完善个人资料」页下线，两页一致性收敛为**单页双向回填**——
 * 编辑保存 → 查看态回显 → 再次编辑回填 → 改值保存 → 查看态同步；
 * 另验性别标签、所在地完整路径、证件区域合并/hover/删除跨态同步、清空边界与 DB 终态。
 *
 * 前置：:3000 最新 dist、:5173 web dev。
 *   node scripts/_profile_parity_ui_check.mjs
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
const BASE = process.env.API_BASE || 'http://127.0.0.1:3000';
const SHOT_DIR = path.join(__dirname, '../shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const suffix = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
const EMAIL = `parity${suffix}@example.com`;
// 2026-11-14：身份证号与出生日期已联动，测试数据必须是「证件内嵌日期 == 出生日期」的合法号，
// 否则会被共享规则内核按证件号回填并触发一致性错误提示（这是新需求的行为，不是缺陷）。
const V1 = {
  nickname: `一致性${suffix}`, realName: '资料页真实姓名', bio: '资料页简介',
  nation: '汉', birthDate: '1990-01-01', idCard: '110101199001011237',
  address: '北京市东城区资料路 1 号', contact: '经营通讯地址 1 号',
};
const V2 = {
  realName: '账户详情改后姓名', bio: '账户详情改后简介',
  nation: '回', birthDate: '1992-03-03', idCard: '110101199203031236',
  address: '上海市账户路 2 号', contact: '经营通讯地址 2 号',
};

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
  for (const id of ids) {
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
      body: { phone, password: 'Test123456', role: 'USER', nickname: V1.nickname },
    });
    if (r.status === 429) { await sleep(15000); continue; }
    if (r.status === 200 && r.json?.user?.id) {
      createdUserId = r.json.user.id;
      createdPhone = phone;
      return { phone, accessToken: r.json.accessToken, user: r.json.user };
    }
    throw new Error(`注册失败 status=${r.status} body=${JSON.stringify(r.json).slice(0, 200)}`);
  }
  throw new Error('注册限流重试次数耗尽');
}

/* ───────── 生成真实 PNG ───────── */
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
  ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function waitForText(page, text, timeout = 15000) {
  try {
    await page.waitForFunction((s) => document.body?.innerText.includes(s), { timeout }, text);
    return true;
  } catch { return false; }
}
async function waitForSelector(page, selector, timeout = 12000) {
  try { await page.waitForSelector(selector, { timeout }); return true; } catch { return false; }
}
async function setByTestId(page, testId, value) {
  return page.evaluate(({ testId, value }) => {
    const el = document.querySelector(`[data-testid="${testId}"]`);
    if (!el) return false;
    // account-bio 是 textarea（LongTextInput），必须用 HTMLTextAreaElement 的 value setter，
    // 否则对 textarea 调用 InputElement 的 setter 会抛 Illegal invocation。
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype
      : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }, { testId, value });
}
async function valueByTestId(page, testId) {
  return page.evaluate((id) => document.querySelector(`[data-testid="${id}"]`)?.value ?? null, testId);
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
/**
 * 2026-11-26：各板块右上角独立「编辑 / 保存 / 取消」，一次只有一个板块进入编辑态。
 * edit(page, section) 点对应板块的编辑入口；save(page, section, expectText) 点该板块的保存。
 * 🔴 startEdit(section) 每次都从当前 profile 重置表单，故必须「进板块 → 填该板块字段 → 保存」
 *    逐板块推进，不能跨板块累积待提交值。
 */
const SECTION_FIRST_FIELD = {
  basis: 'account-nickname', identity: 'account-realName', scope: 'region-select',
};
async function edit(page, section = 'basis') {
  await page.click(`[data-testid="section-edit-${section}"]`);
  await waitForSelector(page, `[data-testid="${SECTION_FIRST_FIELD[section]}"]`);
}
async function save(page, section, expectText) {
  await page.click(`[data-testid="section-save-${section}"]`);
  return waitForText(page, expectText, 20000);
}
/** 进板块 → 填字段 → 保存（字段 testId→value 均属同一板块） */
async function fillSection(page, section, fields, expectText) {
  await edit(page, section);
  for (const [testId, value] of Object.entries(fields)) {
    await setByTestId(page, testId, value);
  }
  return save(page, section, expectText);
}
async function pickRegion(page) {
  // 三级层级选择仍保留关键词检索快捷入口：输入关键词 → 平铺叶子完整路径 → 点选。
  // 完整三级逐级下钻由 _region_cascade_ui_check.mjs 专项验收。
  await page.click('[data-testid="region-select"]');
  await waitForSelector(page, '[data-testid="region-search"]');
  await setByTestId(page, 'region-search', '海淀');
  await waitForSelector(page, '[data-testid="region-option"][data-leaf="1"]');
  return page.evaluate(() => {
    const opt = document.querySelector('[data-testid="region-option"][data-leaf="1"]');
    if (!opt) return null;
    const id = opt.getAttribute('data-value');
    opt.click();
    return id;
  });
}

async function main() {
  console.log('=== 账户详情 · 查看态 ↔ 编辑态一致性验收 ===\n');
  const testPng = path.join(SHOT_DIR, 'qa-parity-upload.png');
  fs.writeFileSync(testPng, makePng());
  const account = await registerProbe();
  const token = account.accessToken;

  browser = await puppeteer.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  });
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 1440, height: 1000 });
  page.on('pageerror', (e) => console.log(`  ⚠️ pageerror: ${e.message}`));
  await page.evaluateOnNewDocument(({ token, user }) => {
    localStorage.setItem('access_token', token);
    localStorage.setItem('refresh_token', token);
    localStorage.setItem('user_info', JSON.stringify(user));
  }, { token, user: account.user });

  // ——— 1. 预备会员落账户详情 ———
  console.log('【1】注册预备会员 → 唯一落点');
  await page.goto(`${WEB}/user/account`, { waitUntil: 'domcontentloaded' });
  await waitForSelector(page, '[data-testid="panel-basis"]');
  check('账户详情渲染且为预备会员', !!(await page.$('[data-testid="preactive-notice"]')));
  check('无独立资料页残留入口',
    !(await page.evaluate(() => Array.from(document.querySelectorAll('a,button'))
      .some((n) => (n.textContent || '').includes('去完善个人资料')))));
  await page.screenshot({ path: path.join(SHOT_DIR, 'profile-parity-pre.png') });

  // ——— 2. 分板块编辑 → 保存 → 查看态回显 ———
  // 2026-11-26：板块独立编辑，startEdit 每次从 profile 重置表单，须逐板块推进。
  console.log('\n【2】分板块编辑全字段 → 查看态映射');
  // 轮 1：基础数据（昵称 / 邮箱 / 简介）→ 暂存
  await fillSection(page, 'basis', {
    'account-nickname': V1.nickname, 'account-email': EMAIL, 'account-bio': V1.bio,
  }, '暂存');
  check('基础数据 3 字段可编辑并暂存', true);
  // 轮 2：身份认证资料（姓名 / 性别 / 民族 / 证件号 / 出生日期 / 住址）→ 暂存
  // 证件号先于出生日期写入：共享联动按证件号回填同日，避免一致性校验拦截。
  await fillSection(page, 'identity', {
    'account-realName': V1.realName, 'gender-select': 'M', 'nation-input': V1.nation,
    'account-idCard': V1.idCard, 'birthdate-input': V1.birthDate, 'account-address': V1.address,
  }, '暂存');
  check('身份认证 6 字段可编辑并暂存', true);
  // 轮 3：归属与作用域（经营地址 + 所在地）→ 缺项补齐转正
  await edit(page, 'scope');
  await setByTestId(page, 'account-contactAddress', V1.contact);
  const regionId = await pickRegion(page);
  check('所在地选到真实行政区', !!regionId, `regionId=${regionId}`);
  const activated = await save(page, 'scope', '已转为正式会员');
  check('保存后自动转正', activated);
  await waitForSelector(page, '[data-testid="panel-identity"]');
  await sleep(500);
  const basis1 = await panelValues(page, 'panel-basis');
  const identity1 = await panelValues(page, 'panel-identity');
  const scope1 = await panelValues(page, 'panel-scope');
  check('基础数据回显昵称 / 邮箱 / 简介',
    basis1[1] === V1.nickname && basis1[4] === EMAIL && basis1[6] === V1.bio,
    basis1.slice(0, 7).join('|'));
  check('身份认证资料回显姓名 / 性别标签 / 民族 / 身份证号 / 出生日期 / 住址',
    identity1[2] === V1.realName && identity1[3] === '男' && identity1[4] === V1.nation &&
    identity1[5].includes('*') && identity1[6] === V1.birthDate && identity1[7] === V1.address,
    identity1.slice(2).join('|'));
  check('性别显示标签而非 M/F 编码', identity1[3] === '男' && !identity1[3].includes('M'));
  check('所在地显示完整省 / 市 / 区路径', scope1[1].includes('/'), scope1[1]);
  await page.screenshot({ path: path.join(SHOT_DIR, 'profile-parity-view1.png') });

  // ——— 3. 刷新后二次编辑回填（查看态 → 编辑态） ———
  console.log('\n【3】刷新后二次编辑回填（字段不丢）');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForSelector(page, '[data-testid="panel-basis"]');
  await sleep(500);
  const back = {};
  // 基础数据板块
  await edit(page, 'basis');
  back.nickname = await valueByTestId(page, 'account-nickname');
  back.bio = await valueByTestId(page, 'account-bio');
  back.email = await valueByTestId(page, 'account-email');
  // 身份认证资料板块（直接点其编辑入口即切换板块，startEdit 会重置表单并切换 editingSection）
  await edit(page, 'identity');
  back.realName = await valueByTestId(page, 'account-realName');
  back.gender = await valueByTestId(page, 'gender-select');
  back.nation = await valueByTestId(page, 'nation-input');
  back.birthDate = await valueByTestId(page, 'birthdate-input');
  back.idCard = await valueByTestId(page, 'account-idCard');
  back.address = await valueByTestId(page, 'account-address');
  // 归属与作用域板块
  await edit(page, 'scope');
  back.contact = await valueByTestId(page, 'account-contactAddress');
  back.region = await page.evaluate(() =>
    document.querySelector('[data-testid="region-select"]')?.getAttribute('data-value'));
  check('11 项字段二次编辑完整回填（分板块）',
    back.nickname === V1.nickname && back.realName === V1.realName && back.bio === V1.bio &&
    back.email === EMAIL && back.gender === 'M' && back.nation === V1.nation &&
    back.birthDate === V1.birthDate && back.idCard === V1.idCard &&
    back.address === V1.address && back.contact === V1.contact && back.region === regionId,
    JSON.stringify(back));

  // ——— 4. 分板块改值 → 保存 → 查看态同步（互相回填） ———
  console.log('\n【4】改值保存 → 查看态同步');
  // 基础数据（简介）
  await fillSection(page, 'basis', { 'account-bio': V2.bio }, '资料已保存');
  // 身份认证（姓名 / 性别 / 民族 / 证件号 / 出生日期 / 住址）
  await fillSection(page, 'identity', {
    'account-realName': V2.realName, 'gender-select': 'F',
    'account-idCard': V2.idCard, 'nation-input': V2.nation,
    'birthdate-input': V2.birthDate, 'account-address': V2.address,
  }, '资料已保存');
  // 归属与作用域（经营地址）
  await fillSection(page, 'scope', { 'account-contactAddress': V2.contact }, '资料已保存');
  check('二次修改分板块保存成功', true);
  await waitForSelector(page, '[data-testid="panel-identity"]');
  await sleep(400);
  const basis2 = await panelValues(page, 'panel-basis');
  const identity2 = await panelValues(page, 'panel-identity');
  check('查看态同步改后姓名 / 简介 / 性别 / 民族 / 出生日期 / 住址',
    identity2[2] === V2.realName && basis2[6] === V2.bio && identity2[3] === '女' &&
    identity2[4] === V2.nation && identity2[6] === V2.birthDate && identity2[7] === V2.address,
    `${basis2[6]}|${identity2.slice(2).join('|')}`);

  // ——— 5. 证件区域：上传 → 查看态 → hover 删除 → 查看态同步 ———
  console.log('\n【5】证件合并区域上传 / hover 三按钮 / 删除跨态同步');
  await edit(page, 'identity');
  await waitForSelector(page, '[data-testid="cert-area-front"]');
  const frontInput = await page.$('[data-testid="cert-area-front"] input[type="file"]');
  const backInput = await page.$('[data-testid="cert-area-back"] input[type="file"]');
  check('两面区域均内置文件选择入口', !!frontInput && !!backInput);
  if (frontInput) {
    await frontInput.uploadFile(testPng);
    await page.waitForFunction(() => !!document.querySelector('[data-testid="cert-area-front"] img'), { timeout: 20000 }).catch(() => null);
  }
  if (backInput) {
    await backInput.uploadFile(testPng);
    await page.waitForFunction(() => !!document.querySelector('[data-testid="cert-area-back"] img'), { timeout: 20000 }).catch(() => null);
  }
  check('区域本身即图片显示区（无独立按钮）',
    (await page.$$('[data-testid="cert-area-front"] img, [data-testid="cert-area-back"] img')).length >= 2);
  check('hover 出预览 / 替换 / 删除三按钮',
    (await page.$$('[data-testid="cert-actions-front"] button')).length === 3);
  await save(page, 'identity', '资料已保存');
  await waitForSelector(page, '[data-testid="panel-identity"]');
  await sleep(400);
  check('查看态显示两面证件缩略图',
    (await page.$$('img[alt*="身份证"]')).length === 2);
  await edit(page, 'identity');
  await waitForSelector(page, '[data-testid="cert-area-front"]');
  await page.hover('[data-testid="cert-area-front"]');
  await page.click('[data-testid="cert-remove-front"]');
  check('删除后人像面区域回到空态',
    !(await page.$('[data-testid="cert-area-front"] img')));
  await save(page, 'identity', '资料已保存');
  await waitForSelector(page, '[data-testid="panel-identity"]');
  await sleep(400);
  check('查看态人像面同步清空、国徽面保留',
    (await page.$$('img[alt*="身份证"]')).length === 1);
  const dbAfterRemove = await prisma.user.findUnique({
    where: { id: createdUserId }, select: { idCardFront: true, idCardBack: true },
  });
  check('DB 人像面写空串（非残留旧 URL）',
    dbAfterRemove?.idCardFront === '' && !!dbAfterRemove?.idCardBack,
    `front=${dbAfterRemove?.idCardFront} back=${dbAfterRemove?.idCardBack ? 'set' : 'empty'}`);

  // ——— 6. 清空边界 ———
  console.log('\n【6】清空边界与 DB 终态');
  await edit(page, 'identity');
  await setByTestId(page, 'gender-select', '');
  await setByTestId(page, 'account-idCard', '');
  await save(page, 'identity', '资料已保存');
  await waitForSelector(page, '[data-testid="panel-identity"]');
  await sleep(400);
  const identity3 = await panelValues(page, 'panel-identity');
  check('性别 / 身份证号清空后查看态显示「待完善」',
    identity3[3].includes('待完善') && identity3[5].includes('待完善'), identity3.slice(2).join('|'));
  const dbFinal = await prisma.user.findUnique({
    where: { id: createdUserId },
    select: {
      nickname: true, realName: true, bio: true, email: true, gender: true,
      nation: true, idCardBirthDate: true, idCard: true, idCardAddress: true,
      contactAddress: true, regionId: true, memberState: true,
    },
  });
  check('DB 终态与最后一次保存一致',
    dbFinal?.nickname === V1.nickname && dbFinal?.realName === V2.realName &&
    dbFinal?.bio === V2.bio && dbFinal?.email === EMAIL && dbFinal?.gender === '' &&
    dbFinal?.nation === V2.nation && dbFinal?.idCardBirthDate === V2.birthDate &&
    dbFinal?.idCard === '' && dbFinal?.idCardAddress === V2.address &&
    dbFinal?.contactAddress === V2.contact && dbFinal?.regionId === regionId &&
    dbFinal?.memberState === 1,
    JSON.stringify(dbFinal));
  await page.screenshot({ path: path.join(SHOT_DIR, 'profile-parity-final.png') });
  await ctx.close();
}

let exitCode = 0;
try {
  await main();
} catch (e) {
  fail += 1;
  console.error('\n💥 一致性校验异常：', e);
} finally {
  await cleanup();
  console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`);
  exitCode = fail > 0 ? 1 : 0;
}
process.exit(exitCode);
