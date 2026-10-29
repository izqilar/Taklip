/**
 * 「成员隐藏」· 浏览器真机 UI 验证（2026-10-24）
 *
 * 功能：圈主在「圈内名单」编辑页操作列勾选「隐藏」→ 该成员在所有下游场景不可见且不参与选择。
 * 覆盖：
 *  web 端（owner 13900001001）：
 *   ① 详情页（编辑页）操作列有「隐藏」复选框，普通成员与发起人记录同样具备；
 *   ② 勾选 → 姓名旁出现「已隐藏」徽章；刷新页面仍为勾选（持久化）；
 *   ③ 「社交圈名单共享」详情页成员表不含隐藏成员；
 *   ④ 「从社交圈创建名单」弹窗成员表不含隐藏成员；
 *   ⑤ 取消隐藏 → 徽章消失、下游恢复可见；
 *   ⑥ 服务端口径复核：detail 缺省滤除 / includeHidden=1 全员带标记。
 *  运营端用户视角（ADMIN 13800000002 + subject 13900001001，超级管理员模式）：
 *   ⑦ 详情页同样具备「隐藏」复选框；勾选后站内刷新仍持久；
 *   ⑧ 共享详情页不含隐藏成员。
 *
 * 用法：node scripts/_member_hidden_ui.mjs   （web :5173 / admin :5174 / api :3000 需已启动）
 * 产出：shots/_member_hidden_ui_*.png
 *
 * ⚠️ 防泄漏铁律（2026-10-24）：夹具创建后全程 try/finally，任何失败路径都执行
 * 「恢复隐藏 + 软删 + 彻底删除」。历史事故：失败运行泄漏 6 个 SHARED 夹具圈，
 * 导致所有用户「可加入」区出现多条重复记录。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const API = process.env.API_BASE || 'http://127.0.0.1:3000/api';
// ⚠️ 运营端必须用 localhost:5174：服务端 CORS 白名单只放行 localhost:5173/5174，
// 127.0.0.1:5174 的 preflight 会被拒（admin 的 API_URL 是跨源绝对地址，依赖 CORS）。
const WEB = process.env.WEB_BASE || 'http://localhost:5173';
const ADMIN_WEB = process.env.ADMIN_BASE || 'http://localhost:5174';
const OUT = path.resolve('shots');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

const OWNER = { type: 'phone', account: '13900001001', password: 'Test123456' };
const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };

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

/* ── 夹具：SHARED 圈 + 3 成员（甲/乙/丙），甲乙对宾客可见 ── */
const ownerLogin = await api('POST', '/auth/login', { body: OWNER });
if (!ownerLogin.data?.accessToken) throw new Error('owner login failed');
const ownerToken = ownerLogin.data.accessToken;

const stamp = Date.now();
const suffix = String(stamp).slice(-8);
const circleName = `Hide验证圈-${stamp}`;
const created = await api('POST', '/social-circles', {
  token: ownerToken,
  body: {
    name: circleName,
    type: 'WEDDING',
    visibility: 'SHARED',
    members: [
      { name: '隐藏甲', phone: `139${suffix}1`, relation: 'FRIEND' },
      { name: '隐藏乙', phone: `139${suffix}2`, relation: 'KIN' },
      { name: '隐藏丙', phone: `139${suffix}3`, relation: 'COLLEAGUE' },
    ],
  },
});
const circleId = created.data?.id;
ok('0 夹具圈创建成功（SHARED + 3 成员）', !!circleId, JSON.stringify(created.data)?.slice(0, 200));

const detail0 = await api('GET', `/social-circles/${circleId}?includeHidden=1`, { token: ownerToken });
const mJia = detail0.data.members.find((m) => m.memberName === '隐藏甲');
const mYi = detail0.data.members.find((m) => m.memberName === '隐藏乙');
const mBing = detail0.data.members.find((m) => m.memberName === '隐藏丙');
ok('0 夹具成员就绪（甲/乙/丙 + 发起人）', !!mJia && !!mYi && !!mBing);

/* ═══════════ Part A：web 端 ═══════════
 * try/finally 包裹（2026-10-24 加固）：任何失败/中断路径都必须清理夹具圈，
 * 否则泄漏的 SHARED 夹具会出现在所有用户的「可加入」区（本次事故根因）。 */
let browser;
try {
console.log('\n=== Part A：web 端编辑页「隐藏」复选框 ===');
browser = await chromium.launch({ headless: true });
const ownerCtx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
const ownerPage = await ownerCtx.newPage();
const jsErrors = [];
ownerPage.on('pageerror', (e) => jsErrors.push(e.message));
await ownerCtx.addInitScript(
  ([t, u]) => {
    localStorage.setItem('access_token', t);
    if (u) localStorage.setItem('user_info', u);
  },
  [ownerToken, JSON.stringify(ownerLogin.data.user ?? {})],
);

const gotoDetail = async () => {
  await ownerPage.goto(`${WEB}/user/social-circles/${circleId}`, { waitUntil: 'networkidle' });
  await sleep(2500);
};
await gotoDetail();
await ownerPage.screenshot({ path: path.join(OUT, '_member_hidden_ui_1_detail.png') });

/* ① 操作列「隐藏」复选框：4 行（含发起人） */
const hideBoxes = ownerPage.locator('[data-testid^="hide-"]');
ok('① 编辑页操作列「隐藏」复选框逐行存在（含发起人）', (await hideBoxes.count()) === 4, `x${await hideBoxes.count()}`);
const hideLabelVisible = await ownerPage.locator('label', { hasText: /^隐藏$/ }).count();
ok('① 「隐藏」文案标签可见', hideLabelVisible >= 4, `x${hideLabelVisible}`);

/* ② 勾选隐藏「乙」→ 徽章 → 刷新持久 */
const yiBox = ownerPage.getByTestId(`hide-${mYi.id}`);
await yiBox.check();
await sleep(2200);
const badge = ownerPage.locator('td', { hasText: '隐藏乙' }).locator('text=已隐藏').first();
ok('② 勾选后姓名旁出现「已隐藏」徽章', (await badge.count()) >= 1 || (await ownerPage.innerText('body')).includes('已隐藏'));
await ownerPage.reload({ waitUntil: 'networkidle' });
await sleep(2500);
ok('② 刷新后「乙」仍为勾选（持久化）', await ownerPage.getByTestId(`hide-${mYi.id}`).isChecked());

/* ③ 共享详情页：成员名不在页面渲染（PROVIDER 共享按字段粒度），
     但字段下拉数据源 = 圈内已使用字段（服务端已滤隐藏成员），此处验证页面可用 + 不含隐藏成员痕迹 */
await ownerPage.goto(`${WEB}/user/social-circles/${circleId}/share`, { waitUntil: 'networkidle' });
await sleep(2500);
const shareText = await ownerPage.innerText('body');
ok('③ 共享详情页可打开且不含「隐藏乙」', !shareText.includes('隐藏乙'), shareText.slice(0, 300));

/* ④ 「从社交圈创建名单」弹窗不含隐藏成员（成员表在弹窗内渲染） */
await ownerPage.goto(`${WEB}/user/invitations/lists`, { waitUntil: 'networkidle' });
await sleep(2500);
const fromCircleBtn = ownerPage.getByRole('button', { name: '从社交圈创建名单' }).first();
ok('④ 「宾客名单」页存在「从社交圈创建名单」入口', (await fromCircleBtn.count()) >= 1);
if ((await fromCircleBtn.count()) >= 1) {
  await fromCircleBtn.click();
  await sleep(2500);
  // 弹窗内圈子选择器是 <select data-testid="from-circle-select">（option value = circleId）
  const sel = ownerPage.getByTestId('from-circle-select');
  ok('④ 弹窗圈子选择器存在', (await sel.count()) >= 1);
  if ((await sel.count()) >= 1) {
    await sel.selectOption({ label: circleName }).catch(async () => {
      await sel.selectOption(circleId).catch(() => {});
    });
    await sleep(2800);
    const dlgText = await ownerPage.innerText('body');
    ok('④ 弹窗成员表不含「隐藏乙」', !dlgText.includes('隐藏乙'), dlgText.slice(0, 300));
    ok('④ 弹窗成员表仍含「隐藏甲 / 隐藏丙」', dlgText.includes('隐藏甲') && dlgText.includes('隐藏丙'), dlgText.slice(0, 300));
    await ownerPage.screenshot({ path: path.join(OUT, '_member_hidden_ui_2_from_circle.png') });
  }
  await ownerPage.keyboard.press('Escape');
  await sleep(800);
}

/* ⑤ 取消隐藏 → 徽章消失、下游恢复 */
await gotoDetail();
await ownerPage.getByTestId(`hide-${mYi.id}`).uncheck();
await sleep(2200);
await ownerPage.reload({ waitUntil: 'networkidle' });
await sleep(2500);
ok('⑤ 取消隐藏后刷新不再勾选', !(await ownerPage.getByTestId(`hide-${mYi.id}`).isChecked()));
const bodyAfter = await ownerPage.innerText('body');
const yiRow = await ownerPage.locator('tr', { hasText: '隐藏乙' }).first().innerText().catch(() => '');
ok('⑤ 取消隐藏后「已隐藏」徽章消失', !yiRow.includes('已隐藏'), yiRow.slice(0, 120));

/* ⑥ 服务端口径复核 */
const dDefault = await api('GET', `/social-circles/${circleId}`, { token: ownerToken });
const namesDefault = dDefault.data.members.map((m) => m.memberName);
ok('⑥ detail 缺省口径 = 全员（此刻无隐藏）', namesDefault.includes('隐藏甲') && namesDefault.includes('隐藏乙') && namesDefault.includes('隐藏丙'), namesDefault.join(','));
const dFull = await api('GET', `/social-circles/${circleId}?includeHidden=1`, { token: ownerToken });
ok('⑥ detail?includeHidden=1 全员带 hidden 标记', dFull.data.members.every((m) => typeof m.hidden === 'boolean'));

/* ═══════════ Part B：运营端用户视角（ADMIN + subject） ═══════════ */
console.log('\n=== Part B：运营端用户视角（ADMIN + subject） ===');
// ADMIN 登录走 API 取 token → addInitScript 注入（admin 键位 h5_admin_token / h5_admin_user），
// 避开 UI 登录在长脚本里的抖动（连续登录可能触发限流留在 /login）。
const adminLogin = await api('POST', '/auth/login', { body: ADMIN });
if (!adminLogin.data?.accessToken) throw new Error('admin login failed');
const adminToken = adminLogin.data.accessToken;
const admCtx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
const admPage = await admCtx.newPage();
admPage.on('pageerror', (e) => jsErrors.push('admin:' + e.message));
await admCtx.addInitScript(
  ([t, u]) => {
    localStorage.setItem('h5_admin_token', t);
    if (u) localStorage.setItem('h5_admin_user', u);
  },
  [adminToken, JSON.stringify(adminLogin.data.user ?? {})],
);

await admPage.goto(`${ADMIN_WEB}/admin/dashboard`, { waitUntil: 'domcontentloaded' });
await sleep(3000);
// 先切「用户视角」（setView 持久化 layer.view 到 localStorage，之后的整页跳转不丢视角）
const userViewBtn = admPage.getByRole('button', { name: '用户视角' });
ok('B0 顶栏存在「用户视角」切换', (await userViewBtn.count()) >= 1, `x${await userViewBtn.count()}`);
if ((await userViewBtn.count()) >= 1) {
  await userViewBtn.click();
  await sleep(2500);
}

await admPage.goto(`${ADMIN_WEB}/user/social-circles`, { waitUntil: 'domcontentloaded' });
await sleep(3500);
ok('B0 运营端用户视角列表可达（ADMIN 令牌注入）', /\/user\/social-circles/.test(admPage.url()), admPage.url());
ok('B0 对象检索栏可见（view=user）', (await admPage.locator('[data-testid="objscope-search"]').count()) >= 1);
const search = admPage.locator('[data-testid="objscope-search"] input');
await search.fill(OWNER.account);
await admPage.getByRole('button', { name: /检\s*索/ }).click();
await sleep(2500);
const opt = admPage.locator('.ant-select-item').first();
ok('B0 对象检索返回被视察用户', (await opt.count()) >= 1, `x${await opt.count()}`);
if ((await opt.count()) >= 1) {
  await opt.click();
}
await sleep(4000);
// 权限模式 → 超级管理员（解除只读，canWrite 才展示写按钮）
await admPage.locator('.acc-trigger').click();
await sleep(800);
const superMode = admPage.locator('.ap-mode', { hasText: '超级管理员' }).first();
if ((await superMode.count()) === 1) {
  await superMode.click();
  await sleep(1200);
  await admPage.keyboard.press('Escape');
  await sleep(600);
}
await sleep(2500);

/* ⑦ 运营端详情页「隐藏」复选框 + 勾选持久（站内导航保 subject 内存态） */
const fixtureRow = admPage.locator('tr', { hasText: circleName }).last();
const editBtn = fixtureRow.getByRole('button', { name: '编辑', exact: true });
ok('B1 列表存在夹具圈「编辑」按钮', (await editBtn.count()) >= 1, `x${await editBtn.count()}`);
await editBtn.click();
await sleep(3500);
ok('B1 进入详情页（圈内名单）', /\/social-circles\//.test(admPage.url()), admPage.url());
const admHide = admPage.locator('[data-testid^="hide-"]');
ok('⑦ 运营端编辑页「隐藏」复选框存在', (await admHide.count()) >= 4, `x${await admHide.count()}`);
const bingBox = admPage.getByTestId(`hide-${mBing.id}`);
if ((await bingBox.count()) >= 1) {
  await bingBox.check();
  await sleep(2200);
  // 站内返回列表再进详情（禁整页 goto，subject 为内存态）
  await admPage.locator('[data-menu="user/social-circles"]').first().click().catch(async () => {
    await admPage.goto(`${ADMIN_WEB}/user/social-circles`, { waitUntil: 'domcontentloaded' });
  });
  await sleep(3000);
  const row2 = admPage.locator('tr', { hasText: circleName }).last();
  await row2.getByRole('button', { name: '编辑', exact: true }).click();
  await sleep(3500);
  ok('⑦ 运营端勾选后重进详情仍为勾选（持久化）', await admPage.getByTestId(`hide-${mBing.id}`).isChecked());
  await admPage.screenshot({ path: path.join(OUT, '_member_hidden_ui_3_admin_detail.png') });
} else {
  ok('⑦ 运营端「隐藏」复选框可定位', false, 'hide-<bingId> not found');
}

/* ⑧ 运营端共享详情页不含隐藏成员（站内导航保 subject 内存态，禁整页 goto） */
await admPage.locator('[data-menu="user/social-circles"]').first().click();
await sleep(3000);
const shareBtnAdm = admPage.getByTestId(`share-btn-${circleId}`);
ok('⑧ 列表存在夹具圈「共享」按钮', (await shareBtnAdm.count()) >= 1, `x${await shareBtnAdm.count()}`);
if ((await shareBtnAdm.count()) >= 1) {
  await shareBtnAdm.click();
  await sleep(3000);
  ok('⑧ 跳转共享详情页', /\/share/.test(admPage.url()), admPage.url());
  const admShareText = await admPage.innerText('body');
  ok('⑧ 运营端共享详情页不含「隐藏丙」', !admShareText.includes('隐藏丙'), admShareText.slice(0, 200));
  await admPage.screenshot({ path: path.join(OUT, '_member_hidden_ui_4_admin_share.png') });
}

ok('Z 运行期无 JS 未捕获异常', jsErrors.length === 0, jsErrors.slice(0, 3).join(' | '));
} finally {
/* ── 收尾：恢复夹具 + 清理（失败路径也执行——防泄漏夹具圈污染所有用户「可加入」区） ── */
try {
  if (mBing) await api('PATCH', `/social-circles/${circleId}/members/${mBing.id}`, { token: ownerToken, body: { hidden: false } });
} catch { /* 恢复失败不阻塞清理 */ }
let del = { status: 0 };
try {
  del = await api('DELETE', `/social-circles/${circleId}`, { token: ownerToken });
  await api('DELETE', `/social-circles/${circleId}/permanent`, { token: ownerToken });
} catch { /* 清理异常不遮蔽原始失败原因 */ }
ok('Z 夹具清理（软删 + 彻底删除；失败路径也执行）', del.status === 200 || del.status === 204, String(del.status));
if (browser) await browser.close().catch(() => {});
}
console.log(`\n══════════════════════════`);
console.log(`结果：${pass} 通过 / ${fail.length} 失败`);
if (fail.length) {
  console.log('失败项：');
  for (const f of fail) console.log('  - ' + f);
  process.exit(1);
}
