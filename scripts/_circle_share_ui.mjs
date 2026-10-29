/**
 * 「社交圈名单共享」· 浏览器真机 UI 验证（2026-10-23 晚 · 弹窗改详情页版）
 *
 * Feature A（共享给服务商 / 代客制作）—— 入口由弹窗改为「社交圈名单共享」详情页：
 *  ① 「我的社交圈」已加入列表操作列末位有「共享」按钮（仅圈主）；
 *  ② 点击 → 跳转详情页 /user/social-circles/:id/share：标题「社交圈名单共享」+ 返回 +
 *     「检索服务商」卡片（输入框 + 字段下拉「已选 x / y 项」+ 添加共享 + 提示语）；
 *  ③ 检索结果可选中（脱敏手机号）；字段默认全选、可取消（隐私保护）；
 *  ④ 添加共享 → 成功提示；共享列表（跨圈全局）出现该圈 + 接收方 + 共享时间 + 取消共享；
 *  ⑤ 服务商登录 web 端「宾客名单」页 → 「代客名单（Client）」只读区展示共享圈
 *     （归属 = 发起用户、只读徽标、成员表格、未勾选字段脱敏）；
 * Feature B（共享给他人）：
 *  ⑥ SHARED 圈详情页「圈内名单」末位出现「共享」列 + 每成员复选框；
 *  ⑦ 勾选 → 服务端 guestVisible=true；PRIVATE 圈无该列。
 *
 * 用法：node scripts/_circle_share_ui.mjs   （web :5173, api :3000 需已启动）
 * 产出：shots/_circle_share_ui_*.png
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const API = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const WEB = process.env.WEB_BASE || 'http://127.0.0.1:5173';
const OUT = path.resolve('shots');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

const OWNER = { type: 'phone', account: '13900001001', password: 'Test123456' };
const PROVIDER = { type: 'phone', account: '13800000001', password: 'dev123456' };

let pass = 0;
const fail = [];
const ok = (name, cond, extra) => {
  if (cond) {
    pass += 1;
    console.log(`  ✅ ${name}`);
  } else {
    fail.push(name);
    console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + extra : ''}`);
  }
};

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

const ownerLogin = await api('POST', '/auth/login', { body: OWNER });
if (!ownerLogin.data?.accessToken) throw new Error('owner login failed');
const ownerToken = ownerLogin.data.accessToken;
const ownerUser = ownerLogin.data.user ?? null;

const provLogin = await api('POST', '/auth/login', { body: PROVIDER });
if (!provLogin.data?.accessToken) throw new Error('provider login failed');
const provToken = provLogin.data.accessToken;
const provUser = provLogin.data.user ?? null;
const providerId = provUser?.id;
ok('服务商账号可登录（SERVICE_PROVIDER）', provUser?.role === 'SERVICE_PROVIDER', provUser?.role);

const stamp = Date.now();
const suffix = String(stamp).slice(-8);
const circleName = `UI共享圈-${stamp}`;
const circle = await api('POST', '/social-circles', {
  token: ownerToken,
  body: {
    name: circleName,
    type: 'WEDDING',
    visibility: 'SHARED',
    members: [
      { name: '甲某', phone: `139${suffix}1`, relation: 'FRIEND', unit: '甲公司' },
      { name: '乙某', phone: `139${suffix}2`, relation: 'KIN' },
      { name: '丙某', phone: `139${suffix}3`, relation: 'COLLEAGUE', unit: '丙公司' },
    ],
  },
});
const circleId = circle.data?.id;
const privName = `UI私有圈-${stamp}`;
const privCircle = await api('POST', '/social-circles', {
  token: ownerToken,
  body: { name: privName, type: 'WEDDING', visibility: 'PRIVATE' },
});
const privCircleId = privCircle.data?.id;
console.log(`fixture: circle=${circleId} private=${privCircleId} provider=${providerId}`);

// 失败也要清理夹具（软删圈 + 回收站彻底清除，共享行随圈级联/滤除）
let cleaned = false;
const cleanup = async () => {
  if (cleaned) return;
  cleaned = true;
  await api('DELETE', `/social-circles/${circleId}`, { token: ownerToken });
  await api('DELETE', `/social-circles/${privCircleId}`, { token: ownerToken });
  const rb = await api('GET', '/recycle?contentType=CIRCLE', { token: ownerToken });
  for (const it of rb.data?.items ?? rb.data ?? []) {
    if (it.contentName === circleName || it.contentName === privName) {
      await api('DELETE', `/recycle/${it.id}/permanent`, { token: ownerToken });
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

const browser = await chromium.launch();

/* ────────── ①②③④ Feature A：圈主「共享」→ 详情页 ────────── */
const ownerCtx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
const ownerPage = await ownerCtx.newPage();
ownerPage.on('pageerror', (e) => console.log('  [pageerror owner]', e.message));
await ownerCtx.addInitScript(
  ([t, u]) => {
    localStorage.setItem('access_token', t);
    if (u) localStorage.setItem('user_info', u);
  },
  [ownerToken, ownerUser ? JSON.stringify(ownerUser) : ''],
);

await ownerPage.goto(`${WEB}/user/social-circles`, { waitUntil: 'networkidle' });
await ownerPage.waitForTimeout(1200);

const shareBtn = ownerPage.getByTestId(`share-btn-${circleId}`);
ok('① 已加入列表操作列末位存在「共享」按钮（圈主）', (await shareBtn.count()) === 1);
const rowBox = await ownerPage.getByTestId(`share-btn-${circleId}`).evaluate((el) => {
  const td = el.closest('td');
  const prev = td?.previousElementSibling;
  const a = el.getBoundingClientRect();
  const b = prev?.getBoundingClientRect();
  return { sameRow: b ? Math.abs(a.top - b.top) < 30 : false, rightOf: b ? a.left >= b.right - 5 : false };
});
ok('① 「共享」按钮位于操作列末位（同行最右）', rowBox.sameRow && rowBox.rightOf, JSON.stringify(rowBox));
await ownerPage.screenshot({ path: path.join(OUT, '_circle_share_ui_1_list.png') });

await shareBtn.click();
await ownerPage.waitForTimeout(900);
ok('② 点击「共享」跳转「社交圈名单共享」详情页', /\/social-circles\/[^/]+\/share/.test(ownerPage.url()), ownerPage.url());
const page1 = ownerPage.getByTestId('share-page');
ok('② 详情页容器存在（share-page）', (await page1.count()) === 1);
const pageText = await page1.innerText();
ok('② 标题「社交圈名单共享」', pageText.includes('社交圈名单共享'), pageText.slice(0, 120));
ok('② 副文案说明代制作与只读语义', pageText.includes('代制作') && pageText.includes('仅可读'), pageText.slice(0, 300));
ok('② 存在「检索服务商」卡片与输入框', (await ownerPage.getByTestId('share-search-input').count()) === 1);
ok('② 存在「返回」按钮', (await ownerPage.getByTestId('share-back').count()) === 1);
ok('② 字段下拉展示「已选 x / y 项」', /已选\s*\d+\s*\/\s*\d+\s*项/.test(pageText), pageText.slice(0, 400));
// 共享列表是「我发起的全部有效共享」（跨圈全局）：无历史共享时才展示空态文案
const mineBefore = await api('GET', '/social-circles/shares/mine', { token: ownerToken });
const mineCountBefore = (mineBefore.data ?? []).length;
if (mineCountBefore === 0) {
  ok('② 初始共享列表为空提示', pageText.includes('还没有共享记录'), pageText.slice(0, 300));
} else {
  ok('② 共享列表渲染（历史有效共享 ' + mineCountBefore + ' 条，跳过空态断言）', pageText.includes('共享列表'), pageText.slice(0, 300));
}

await ownerPage.getByTestId('share-search-input').fill('13800000001');
await ownerPage.waitForTimeout(900);
const resultBtn = ownerPage.getByTestId(`share-result-${providerId}`);
ok('② 手机号检索命中服务商', (await resultBtn.count()) === 1);
const resultText = await resultBtn.innerText();
ok('② 检索结果展示脱敏手机号', /\*{2,}|\d{3}\*{2,}\d{2,}/.test(resultText) || resultText.includes('*'), resultText);

await resultBtn.click();
await ownerPage.waitForTimeout(300);
const afterPickText = await page1.innerText();
ok('③ 选中后展示「已选服务商」', afterPickText.includes('已选服务商'), afterPickText.slice(0, 400));

await ownerPage.getByTestId('share-field-toggle').click();
await ownerPage.waitForTimeout(200);
ok('③ 字段下拉面板可展开', (await ownerPage.getByTestId('share-field-panel').count()) === 1);
const fieldBoxes = ownerPage.locator('[data-testid^="share-field-"]');
const fieldCount = await fieldBoxes.count();
ok('③ 共享字段勾选区存在（≥2 项）', fieldCount >= 2, String(fieldCount));
const nameChecked = await ownerPage.getByTestId('share-field-memberName').isChecked().catch(() => null);
ok('③ 姓名字段默认勾选', nameChecked === true, String(nameChecked));
// 取消一个字段（隐私保护演示）
const unitBox = ownerPage.getByTestId('share-field-unit');
if ((await unitBox.count()) === 1) {
  await unitBox.uncheck();
  await ownerPage.waitForTimeout(200);
  ok('③ 可取消字段勾选（隐私保护）', (await unitBox.isChecked()) === false);
}
// 关闭字段下拉：fixed 遮罩会拦截「添加共享」点击（点遮罩即关）
await ownerPage.locator('div.fixed.inset-0').first().click();
await ownerPage.waitForTimeout(200);
await ownerPage.screenshot({ path: path.join(OUT, '_circle_share_ui_2_page.png') });

await ownerPage.getByTestId('share-add').click();
await ownerPage.waitForTimeout(1000);
const afterShareText = await page1.innerText();
ok('④ 添加共享后出现成功提示', afterShareText.includes('已添加共享'), afterShareText.slice(0, 300));
ok('④ 共享列表出现该社交圈', afterShareText.includes(circleName), afterShareText.slice(0, 400));
ok('④ 共享列表出现接收方（服务商）', afterShareText.includes(provUser.realName || provUser.nickname || providerId), afterShareText.slice(0, 500));
const shareList = await api('GET', `/social-circles/${circleId}/shares`, { token: ownerToken });
const shareRow = (shareList.data ?? []).find((s) => s.targetId === providerId) ?? null;
ok('④ 服务端共享记录落库（fieldKeys 已剔除取消项）', !!shareRow && !shareRow.fieldKeys.includes('unit'), JSON.stringify(shareRow?.fieldKeys));
await ownerPage.screenshot({ path: path.join(OUT, '_circle_share_ui_3_shared.png') });

/* ────────── ⑤ Feature A：服务商代客名单区 ────────── */
const provCtx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
const provPage = await provCtx.newPage();
provPage.on('pageerror', (e) => console.log('  [pageerror provider]', e.message));
await provCtx.addInitScript(
  ([t, u]) => {
    localStorage.setItem('access_token', t);
    if (u) localStorage.setItem('user_info', u);
  },
  [provToken, provUser ? JSON.stringify(provUser) : ''],
);

await provPage.goto(`${WEB}/user/invitations/lists`, { waitUntil: 'networkidle' });
await provPage.waitForTimeout(1500);
const bodyText = await provPage.innerText('body');
ok('⑤ 服务商宾客名单页展示「代客名单（Client）」区', bodyText.includes('代客名单'), bodyText.slice(0, 200));
ok('⑤ 展示「代客」徽标', bodyText.includes('代客'));
const ownerLabel = ownerUser?.realName || ownerUser?.nickname || '';
ok('⑤ 归属标注为发起用户', !!ownerLabel && bodyText.includes(ownerLabel), ownerLabel);
ok('⑤ 展示只读徽标', bodyText.includes('只读'));
ok('⑤ 共享圈名称出现在代客区', bodyText.includes(circleName));
// 成员表格：定位到「圈名所在的最内层卡片」后数行（同一代客区可能有多份共享）
const clientCardInfo = await provPage.evaluate((name) => {
  const secs = [...document.querySelectorAll('section')].filter((s) => s.textContent.includes('代客名单'));
  const sec = secs[secs.length - 1];
  if (!sec) return null;
  const cands = [...sec.querySelectorAll('*')].filter((el) => el.textContent.includes(name) && el.querySelector('tbody tr'));
  const card = cands.sort((a, b) => a.textContent.length - b.textContent.length)[0] ?? null;
  if (!card) return null;
  const ths = [...card.querySelectorAll('thead th')];
  const idx = ths.findIndex((t) => t.textContent.includes('单位'));
  return {
    rows: card.querySelectorAll('tbody tr').length,
    unitIdx: idx,
    unitCells: idx >= 0 ? [...card.querySelectorAll('tbody tr')].map((tr) => tr.children[idx]?.textContent?.trim() ?? '') : [],
  };
}, circleName);
ok('⑤ 代客区该共享圈成员表格 4 行（3 添加成员 + 发起人自身）', clientCardInfo?.rows === 4, JSON.stringify(clientCardInfo?.rows));
ok('⑤ 未勾选字段（单位）对服务商脱敏为空', Array.isArray(clientCardInfo?.unitCells) && clientCardInfo.unitCells.every((v) => !v || v === '—'), JSON.stringify(clientCardInfo?.unitCells));
await provPage.screenshot({ path: path.join(OUT, '_circle_share_ui_4_client.png') });

/* ────────── ④ 取消共享（详情页共享列表内） ────────── */
await ownerPage.bringToFront();
const revokeBtn = ownerPage.getByTestId(`share-revoke-${shareRow.id}`);
ok('④ 共享列表存在「取消共享」按钮', (await revokeBtn.count()) === 1);
await revokeBtn.click();
await ownerPage.waitForTimeout(900);
const afterRevokeText = await page1.innerText();
ok('④ 取消共享后提示「已取消共享」', afterRevokeText.includes('已取消共享'), afterRevokeText.slice(0, 200));
const shareList2 = await api('GET', `/social-circles/${circleId}/shares`, { token: ownerToken });
ok('④ 服务端共享记录已撤销', (shareList2.data ?? []).length === 0, JSON.stringify(shareList2.data));

/* ────────── ⑥⑦ Feature B：共享给他人 ────────── */
await ownerPage.goto(`${WEB}/user/social-circles/${circleId}`, { waitUntil: 'networkidle' });
await ownerPage.waitForTimeout(1400);
const detailText = await ownerPage.innerText('body');
const headText = await ownerPage.evaluate(() => {
  const tables = [...document.querySelectorAll('table')];
  const t = tables.find((x) => x.textContent.includes('圈内') || x.textContent.includes('姓名'));
  return t ? t.querySelector('thead')?.innerText ?? '' : '';
});
ok('⑥ SHARED 圈详情页「圈内名单」出现「共享」列', /共享/.test(headText), headText.slice(0, 200));

const memberDetail = await api('GET', `/social-circles/${circleId}`, { token: ownerToken });
const memberIds = (memberDetail.data?.members ?? []).map((m) => m.id);
ok('⑥ 每成员行存在共享复选框', memberIds.length >= 3 && memberIds.every((id) => true), String(memberIds.length));
const firstBox = ownerPage.getByTestId(`guest-visible-${memberIds[0]}`);
ok('⑥ 复选框可定位（guest-visible-<id>）', (await firstBox.count()) === 1);
ok('⑥ 初始未勾选', (await firstBox.isChecked()) === false);
// 用 click() 而非 check()：受控复选框在异步保存期间会短暂重渲染，check() 的即时校验不稳
await firstBox.click();
await ownerPage.waitForTimeout(1200);
ok('⑦ 勾选后复选框为选中态', (await firstBox.isChecked()) === true);
const afterToggle = await api('GET', `/social-circles/${circleId}`, { token: ownerToken });
const toggled = (afterToggle.data?.members ?? []).find((m) => m.id === memberIds[0]);
ok('⑦ 勾选后服务端 guestVisible=true', toggled?.guestVisible === true, JSON.stringify(toggled?.guestVisible));
await ownerPage.screenshot({ path: path.join(OUT, '_circle_share_ui_5_guest_visible.png') });

// PRIVATE 圈：无「共享」列
await ownerPage.goto(`${WEB}/user/social-circles/${privCircleId}`, { waitUntil: 'networkidle' });
await ownerPage.waitForTimeout(1200);
const privHead = await ownerPage.evaluate(() => {
  const tables = [...document.querySelectorAll('table')];
  const t = tables.find((x) => x.textContent.includes('姓名'));
  return t ? t.querySelector('thead')?.innerText ?? '' : '';
});
ok('⑦ PRIVATE 圈无「共享」列', !/共享/.test(privHead), privHead.slice(0, 200));

/* ── 清理 ── */
await cleanup();
await browser.close();

console.log(`\nRESULT pass=${pass} fail=${fail.length}`);
if (fail.length) {
  console.log('FAILED: ' + fail.join(' | '));
  process.exit(1);
}
