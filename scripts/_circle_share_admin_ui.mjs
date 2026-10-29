/**
 * 运营端（admin :5174）「社交圈名单共享」镜像 · 真机 UI 验证（2026-10-23 晚 · 弹窗改详情页版）
 *
 * 与 web 端 _circle_share_ui.mjs 同构，覆盖 Feature A/B 的运营端镜像：
 *  ① 「我的社交圈」已加入列表操作列末位「共享」按钮（圈主 + 可写）；
 *  ② 点击 → 跳转「社交圈名单共享」详情页 /user/social-circles/:id/share：
 *     标题 / 副文案 / 检索服务商（手机号命中，脱敏）/ 字段下拉「已选 x / y 项」/ 添加共享；
 *  ③ 共享列表（跨圈全局）：社交圈名称[蓝] / 接收方[绿] / 共享时间 / 取消共享[红]；
 *  ④ SHARED 圈详情页「圈内名单」末位「共享」列 + 每成员复选框（guestVisible）；
 *  ⑤ PRIVATE 圈无该列。
 *
 * 运营端约定：全内联样式（无 CSS hover → React 状态驱动）；subject 为内存态，禁整页 goto。
 * 用法：node scripts/_circle_share_admin_ui.mjs （admin :5174、api :3000 需已启动）
 * 产出：shots/_circle_share_admin_ui_*.png
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const API = 'http://127.0.0.1:3000';
const ADMIN_WEB = 'http://localhost:5174';
const OUT = path.resolve('shots');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };
const OWNER = { type: 'phone', account: '13900001001', password: 'Test123456' };
const PROVIDER = { type: 'phone', account: '13800000001', password: 'dev123456' };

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
  const res = await fetch(API + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty */
  }
  return { status: res.status, data };
}

/* ── 夹具 ── */
const ownerLogin = await api('POST', '/api/auth/login', { body: OWNER });
const ownerToken = ownerLogin.data?.accessToken;
const provLogin = await api('POST', '/api/auth/login', { body: PROVIDER });
const providerId = provLogin.data?.user?.id;
const stamp = Date.now();
const suffix = String(stamp).slice(-8);
const circleName = `ADMIN共享圈-${stamp}`;
const circle = await api('POST', '/api/social-circles', {
  token: ownerToken,
  body: {
    name: circleName,
    type: 'WEDDING',
    visibility: 'SHARED',
    members: [
      { name: '甲某', phone: `139${suffix}1`, relation: 'FRIEND', unit: '甲公司' },
      { name: '乙某', phone: `139${suffix}2`, relation: 'KIN' },
    ],
  },
});
const circleId = circle.data?.id;
const privName = `ADMIN私有圈-${stamp}`;
const privCircle = await api('POST', '/api/social-circles', {
  token: ownerToken,
  body: { name: privName, type: 'WEDDING', visibility: 'PRIVATE' },
});
const privCircleId = privCircle.data?.id;
console.log(`fixture: circle=${circleId} private=${privCircleId}`);

let cleaned = false;
const cleanup = async () => {
  if (cleaned) return;
  cleaned = true;
  await api('DELETE', `/api/social-circles/${circleId}`, { token: ownerToken });
  await api('DELETE', `/api/social-circles/${privCircleId}`, { token: ownerToken });
  const rb = await api('GET', '/api/recycle?contentType=CIRCLE', { token: ownerToken });
  for (const it of rb.data?.items ?? rb.data ?? []) {
    if (it.contentName === circleName || it.contentName === privName) {
      await api('DELETE', `/api/recycle/${it.id}/permanent`, { token: ownerToken });
    }
  }
};
process.on('unhandledRejection', async (e) => {
  console.error('UNHANDLED:', e);
  await cleanup();
  process.exit(1);
});
/* 防泄漏（2026-10-24）：Ctrl+C / kill 中断也要清理夹具 */
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    console.log(`\n收到 ${sig}：清理夹具后退出…`);
    try {
      await cleanup();
    } catch {
      /* ignore */
    }
    process.exit(130);
  });
}

const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push('pageerror:' + e.message));

try {
  /* ── 登录运营端 → 用户视角（subject 为内存态，选中后勿整页 goto） ── */
  await page.goto(`${ADMIN_WEB}/login`, { waitUntil: 'domcontentloaded' });
  await sleep(1200);
  await page.locator('#account').fill(ADMIN.account);
  await page.locator('#password').fill(ADMIN.password);
  await page.getByRole('button', { name: /登\s*录/ }).click();
  await sleep(3500);
  await page.getByRole('button', { name: '用户视角' }).click();
  await sleep(2000);

  await page.goto(`${ADMIN_WEB}/user/social-circles`, { waitUntil: 'domcontentloaded' });
  await sleep(3000);
  const search = page.locator('[data-testid="objscope-search"] input');
  await search.fill(OWNER.account);
  await page.getByRole('button', { name: /检\s*索/ }).click();
  await sleep(2500);
  const opt = page.locator('.ant-select-item').first();
  ok('B0 对象检索返回被视察用户', (await opt.count()) >= 1);
  await opt.click();
  await sleep(4000);

  // 权限模式 → 超级管理员（解除只读，canWrite 才展示写按钮）
  await page.locator('.acc-trigger').click();
  await sleep(800);
  const superMode = page.locator('.ap-mode', { hasText: '超级管理员' }).first();
  if ((await superMode.count()) === 1) {
    await superMode.click();
    await sleep(1200);
    await page.keyboard.press('Escape');
    await sleep(600);
  }
  // 不整页跳转：subject 为内存态，goto 会丢。列表随 objectScope 变化自动重取。
  await sleep(2500);

  /* ───────── ① 共享按钮 ───────── */
  console.log('\n=== ① 已加入列表「共享」按钮 ===');
  const listText = await page.innerText('body');
  ok('① 列表展示夹具社交圈', listText.includes(circleName), listText.slice(0, 300));
  // 限定在夹具圈所在行（列表里可能有历史测试圈，勿用 .last() 误点他人行）
  // ⚠️ 圈名本身含「共享」二字，按钮匹配必须 exact，否则会命中圈名链接按钮
  const fixtureRow = page.locator('tr', { hasText: circleName }).last();
  const shareBtn = fixtureRow.getByRole('button', { name: '共享', exact: true });
  ok('① 存在「共享」按钮', (await shareBtn.count()) === 1, `x${await shareBtn.count()}`);
  // 位于操作列末位：同行最后一个按钮
  const posOk = await page.evaluate((name) => {
    const rows = [...document.querySelectorAll('tr')].filter((tr) => tr.textContent.includes(name));
    const row = rows[rows.length - 1];
    if (!row) return null;
    const btn = [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === '共享');
    if (!btn) return null;
    const kids = [...row.querySelectorAll('td')].pop()?.querySelectorAll('button') ?? [];
    const last = kids[kids.length - 1];
    return { isLast: last === btn, count: kids.length };
  }, circleName);
  ok('① 「共享」为操作列最后一个按钮', posOk?.isLast === true, JSON.stringify(posOk));
  await page.screenshot({ path: path.join(OUT, '_circle_share_admin_ui_1_list.png') });

  /* ───────── ② 共享详情页 ───────── */
  console.log('\n=== ② 「社交圈名单共享」详情页 ===');
  await shareBtn.click();
  await sleep(1000);
  ok('② 点击「共享」跳转详情页', /\/social-circles\/[^/]+\/share/.test(page.url()), page.url());
  const page1 = page.getByTestId('share-page');
  ok('② 详情页容器存在（share-page）', (await page1.count()) === 1);
  const bodyText = await page1.innerText();
  ok('② 标题「社交圈名单共享」', bodyText.includes('社交圈名单共享'), bodyText.slice(0, 120));
  ok('② 副文案含代制作与只读语义', bodyText.includes('代制作') && bodyText.includes('仅可读'), bodyText.slice(0, 300));
  ok('② 存在「返回」按钮', (await page.getByTestId('share-back').count()) === 1);
  ok('② 存在检索输入框', (await page.getByTestId('share-search-input').count()) === 1);
  ok('② 字段下拉展示「已选 x / y 项」', /已选\s*\d+\s*\/\s*\d+\s*项/.test(bodyText), bodyText.slice(0, 400));
  // 共享列表是「我发起的全部有效共享」（跨圈全局）：无历史共享时才展示空态文案
  const mineBefore = await api('GET', '/api/social-circles/shares/mine', { token: ownerToken });
  const mineCountBefore = (mineBefore.data ?? []).length;
  if (mineCountBefore === 0) {
    ok('② 初始共享列表为空提示', bodyText.includes('还没有共享记录'), bodyText.slice(0, 300));
  } else {
    ok('② 共享列表渲染（历史有效共享 ' + mineCountBefore + ' 条，跳过空态断言）', bodyText.includes('共享列表'), bodyText.slice(0, 300));
  }

  /* ───────── ③ 检索 / 选中 / 字段勾选 ───────── */
  console.log('\n=== ③ 检索服务商 + 字段勾选 ===');
  await page.getByTestId('share-search-input').fill('13800000001');
  await sleep(1100);
  const resultBtn = page.getByTestId(`share-result-${providerId}`);
  ok('③ 手机号检索命中服务商', (await resultBtn.count()) === 1);
  const resultText = await resultBtn.innerText();
  ok('③ 检索结果展示脱敏手机号', /\*{2,}|\d{3}\*{2,}\d{2,}/.test(resultText) || resultText.includes('*'), resultText);
  await resultBtn.click();
  await sleep(400);
  const afterPick = await page1.innerText();
  ok('③ 展示「已选服务商」', afterPick.includes('已选服务商'), afterPick.slice(0, 400));

  await page.getByTestId('share-field-toggle').click();
  await sleep(250);
  ok('③ 字段下拉面板可展开', (await page.getByTestId('share-field-panel').count()) === 1);
  const fieldCount = await page.locator('[data-testid^="share-field-"]').count();
  ok('③ 共享字段勾选区存在（≥2 项）', fieldCount >= 2, `x${fieldCount}`);
  const nameChecked = await page.getByTestId('share-field-memberName').isChecked().catch(() => null);
  ok('③ 姓名字段默认勾选', nameChecked === true, String(nameChecked));
  const unitBox = page.getByTestId('share-field-unit');
  if ((await unitBox.count()) === 1) {
    await unitBox.uncheck();
    await sleep(200);
    ok('③ 可取消字段勾选（隐私保护）', (await unitBox.isChecked()) === false);
  }
  // 关闭字段下拉：fixed 遮罩会拦截「添加共享」点击（点遮罩即关）
  await page.mouse.click(10, 300);
  await sleep(250);
  await page.screenshot({ path: path.join(OUT, '_circle_share_admin_ui_2_page.png') });

  /* ───────── ④ 添加共享 + 取消共享 ───────── */
  console.log('\n=== ④ 添加 / 取消共享 ===');
  await page.getByTestId('share-add').click();
  await sleep(1300);
  const afterShare = await page1.innerText();
  ok('④ 添加后成功提示', afterShare.includes('已添加共享'), afterShare.slice(0, 300));
  ok('④ 共享列表出现该社交圈', afterShare.includes(circleName), afterShare.slice(0, 400));
  const shareList = await api('GET', `/api/social-circles/${circleId}/shares`, { token: ownerToken });
  const shareRow = (shareList.data ?? []).find((s) => s.targetId === providerId) ?? null;
  ok('④ 服务端共享记录落库（fieldKeys 已剔除取消项）', !!shareRow && !shareRow.fieldKeys.includes('unit'), JSON.stringify(shareRow?.fieldKeys));
  await page.screenshot({ path: path.join(OUT, '_circle_share_admin_ui_3_shared.png') });

  const revokeBtn = page.getByTestId(`share-revoke-${shareRow.id}`);
  ok('④ 共享列表存在「取消共享」按钮', (await revokeBtn.count()) === 1);
  await revokeBtn.click();
  await sleep(1300);
  const afterRevoke = await page1.innerText();
  ok('④ 取消后提示「已取消共享」', afterRevoke.includes('已取消共享'), afterRevoke.slice(0, 200));
  const shareList2 = await api('GET', `/api/social-circles/${circleId}/shares`, { token: ownerToken });
  ok('④ 服务端共享已撤销', (shareList2.data ?? []).length === 0);

  /* ───────── ⑤ Feature B：详情页共享列 ───────── */
  console.log('\n=== ⑤ 详情页「共享」列（Feature B）===');
  // 站内导航回列表（subject 内存态，禁 goBack 之外的整页跳转）
  await page.getByTestId('share-back').click();
  await sleep(2500);
  await page.locator('button', { hasText: circleName }).first().click();
  await sleep(4000);
  const headText = await page.evaluate(() => {
    const tables = [...document.querySelectorAll('table')];
    const t = tables.find((x) => x.textContent.includes('姓名'));
    return t ? t.querySelector('thead')?.innerText ?? '' : '';
  });
  ok('⑤ SHARED 圈详情页出现「共享」列', /共享/.test(headText), headText.slice(0, 200));
  const gvBoxes = page.locator('input[type="checkbox"][aria-label="共享给他人"]');
  ok('⑤ 每成员行存在共享复选框', (await gvBoxes.count()) >= 3, `x${await gvBoxes.count()}`);
  // 勾选第二个复选框（非发起人）→ 服务端 guestVisible
  const memberDetail = await api('GET', `/api/social-circles/${circleId}`, { token: ownerToken });
  const mids = (memberDetail.data?.members ?? []).map((m) => m.id);
  const box = page.locator('input[type="checkbox"][aria-label="共享给他人"]').nth(1);
  if ((await box.count()) === 1) {
    await box.click();
    await sleep(1200);
    const afterToggle = await api('GET', `/api/social-circles/${circleId}`, { token: ownerToken });
    const toggled = (afterToggle.data?.members ?? []).find((m) => m.id === mids[1]);
    ok('⑤ 勾选后服务端 guestVisible=true', toggled?.guestVisible === true, JSON.stringify(toggled?.guestVisible));
  }
  await page.screenshot({ path: path.join(OUT, '_circle_share_admin_ui_4_guest_visible.png') });

  // 返回列表 → 进 PRIVATE 圈（无共享列）
  await page.goBack();
  await sleep(3500);
  await page.locator('button', { hasText: privName }).first().click();
  await sleep(4000);
  const privHead = await page.evaluate(() => {
    const tables = [...document.querySelectorAll('table')];
    const t = tables.find((x) => x.textContent.includes('姓名'));
    return t ? t.querySelector('thead')?.innerText ?? '' : '';
  });
  ok('⑤ PRIVATE 圈无「共享」列', !/共享/.test(privHead), privHead.slice(0, 200));

  ok('全程无页面 JS 错误', errs.length === 0, errs.slice(0, 3).join(' | '));
} finally {
  await cleanup();
  await browser.close();
}

console.log(`\nRESULT pass=${pass} fail=${fails.length}`);
if (fails.length) {
  console.log('FAILED: ' + fails.join(' | '));
  process.exit(1);
}
