/**
 * 「从社交圈创建名单」三处交互与样式优化 · 浏览器真机 UI 验证（2026-10-23）
 *
 * ① 弹窗新增「取消」次级按钮（位于「创建名单」右侧）：点击关闭弹窗、不创建名单、
 *    不保留本次已选内容（重开后回到默认勾选 / 已移除成员恢复）；「创建名单」提交逻辑不变。
 * ② 已选字段标签右侧新增「×」图标：点击即刻移除该条已选，不影响其他已选项；
 *    具备 hover 态（红底红字）与键盘可访问性（button + aria-label + Enter 可激活）。
 * ③ 宾客名单页「从社交圈创建名单」入口按钮改为绿色主色 #16a34a（hover #15803d），
 *    hover / disabled 状态样式齐全。
 *
 * 用法：node scripts/_from_circle_ui_tweaks.mjs （web :5173 需已启动，api :3000）
 * 产出：shots/_from_circle_ui_tweaks_{1..4}_*.png
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const API = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const WEB = process.env.WEB_BASE || 'http://127.0.0.1:5173';
const OUT = path.resolve('shots');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

const USER = { type: 'phone', account: '13900001001', password: 'Test123456' };
const GREEN = 'rgb(22, 163, 74)';
const GREEN_HOVER = 'rgb(21, 128, 61)';
const RED = 'rgb(220, 38, 38)';
const RED_BG = 'rgb(254, 242, 242)';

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

const login = await api('POST', '/auth/login', { body: USER });
if (!login.data?.accessToken) throw new Error('login failed');
const token = login.data.accessToken;
const userInfo = login.data.user ?? login.data.userInfo ?? null;

const stamp = Date.now();
const suffix = String(stamp).slice(-8);
const collectFieldDefs = [
  { key: 'guest_name', label: '姓名', type: 'text', kind: 'text', required: true },
  { key: 'husband_name', label: '丈夫姓名', type: 'text', kind: 'text', required: true },
  { key: 'wife_name', label: '夫人姓名', type: 'text', kind: 'text', required: true },
  { key: 'work_unit', label: '工作单位', type: 'text', kind: 'text' },
  { key: 'phone', label: '手机号', type: 'text', kind: 'text' },
  { key: 'relationship', label: '社交关系', type: 'text', kind: 'text' },
  { key: 'table_no', label: '桌号', type: 'text', kind: 'text' },
];
const circleName = `UI取消钮圈-${stamp}`;
const circle = await api('POST', '/social-circles', {
  token,
  body: { name: circleName, type: 'WEDDING', visibility: 'PRIVATE', collectFieldDefs },
});
const circleId = circle.data?.id;
await api('POST', `/social-circles/${circleId}/members`, {
  token,
  body: {
    members: [
      { name: '亚森江', phone: `139${suffix}`, unit: '新疆大学', relation: 'KIN', extra: { husband_name: '亚森江', wife_name: '阿曼古丽', table_no: '1' } },
      { name: '张帆', phone: `137${suffix}`, unit: '税务局', relation: 'COLLEAGUE', extra: { husband_name: '张帆', wife_name: '王慧', table_no: '2' } },
      { name: '李明', phone: `136${suffix}`, unit: '设计院', relation: 'FRIEND', extra: { husband_name: '李明', wife_name: '赵蕾', table_no: '3' } },
    ],
  },
});
console.log(`fixture: circle=${circleId} name=${circleName}`);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('  [pageerror]', e.message));

await page.addInitScript(
  ([t, u]) => {
    localStorage.setItem('access_token', t);
    if (u) localStorage.setItem('user_info', u);
  },
  [token, userInfo ? JSON.stringify(userInfo) : ''],
);

/* ───────── ③ 入口按钮：绿色主色 + hover + disabled 样式 ───────── */
console.log('\n=== ③ 入口按钮绿色化 ===');
await page.goto(`${WEB}/user/invitations/lists`, { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
const entry = page.getByTestId('from-circle-entry');
ok('入口按钮存在', (await entry.count()) === 1);
const entryBg = await entry.evaluate((el) => getComputedStyle(el).backgroundColor);
ok('入口按钮为绿色主色 #16a34a', entryBg === GREEN, entryBg);
const entryColor = await entry.evaluate((el) => getComputedStyle(el).color);
ok('入口按钮文字为白色', entryColor === 'rgb(255, 255, 255)', entryColor);
await entry.hover();
await page.waitForTimeout(300);
const entryBgHover = await entry.evaluate((el) => getComputedStyle(el).backgroundColor);
ok('hover 态为深绿 #15803d', entryBgHover === GREEN_HOVER, entryBgHover);
const entryCls = await entry.getAttribute('class');
ok('保留 disabled 状态样式（不可点 / 半透明）',
  /disabled:cursor-not-allowed/.test(entryCls) && /disabled:opacity-50/.test(entryCls), entryCls);
await page.screenshot({ path: path.join(OUT, '_from_circle_ui_tweaks_1_entry_green.png') });

const listsBefore = await api('GET', '/guest-lists', { token });
const countBefore = Array.isArray(listsBefore.data) ? listsBefore.data.length : 0;

/* ───────── 打开弹窗 ───────── */
await entry.click();
await page.waitForTimeout(600);
const dlg = page.getByTestId('from-circle-dialog');
ok('弹窗打开', (await dlg.count()) === 1);
await page.getByTestId('from-circle-select').selectOption({ label: circleName });
await page.waitForTimeout(1000);

/* ───────── ① 取消按钮 ───────── */
console.log('\n=== ① 取消次级按钮 ===');
const create = page.getByTestId('from-circle-create');
const cancel = page.getByTestId('from-circle-cancel');
ok('存在「取消」按钮', (await cancel.count()) === 1);
ok('「取消」文案正确', (await cancel.innerText()).trim() === '取消', await cancel.innerText());
const geom = await page.evaluate(() => {
  const c = document.querySelector('[data-testid="from-circle-create"]').getBoundingClientRect();
  const x = document.querySelector('[data-testid="from-circle-cancel"]').getBoundingClientRect();
  return { rightOf: x.left >= c.right - 2, sameRow: Math.abs(c.top - x.top) < 4, gap: Math.round(x.left - c.right) };
});
ok('「取消」位于「创建名单」右侧且同一行', geom.rightOf && geom.sameRow, JSON.stringify(geom));
const cancelBg = await cancel.evaluate((el) => getComputedStyle(el).backgroundColor);
const cancelBorder = await cancel.evaluate((el) => getComputedStyle(el).borderTopWidth);
ok('「取消」为次级样式（白底 + 描边）', cancelBg === 'rgb(255, 255, 255)' && cancelBorder === '1px', `${cancelBg} / ${cancelBorder}`);
const createBg = await create.evaluate((el) => getComputedStyle(el).backgroundColor);
ok('「创建名单」仍为绿色（提交逻辑与样式未动）', createBg === GREEN, createBg);
await cancel.hover();
await page.waitForTimeout(300);
const cancelBgHover = await cancel.evaluate((el) => getComputedStyle(el).backgroundColor);
ok('「取消」有 hover 态（背景变浅灰）', cancelBgHover === 'rgb(249, 250, 251)', cancelBgHover);

/* ───────── ② 已选标签 × 图标 ───────── */
console.log('\n=== ② 已选标签 × 图标 ===');
const tagsRow = page.getByTestId('from-circle-field-tags');
const tagsText = await tagsRow.innerText();
ok('默认标签行（丈夫姓名/夫人姓名/工作单位/手机号/社交关系）',
  ['丈夫姓名', '夫人姓名', '工作单位', '手机号', '社交关系'].every((s) => tagsText.includes(s)), tagsText);
const xButtons = tagsRow.locator('button');
const tagCount = await tagsRow.locator('span').count();
ok('每个标签均带「×」按钮（数量与标签一致）', (await xButtons.count()) === 5 && tagCount >= 5, `×${await xButtons.count()} / span${tagCount}`);
const xMeta = await xButtons.first().evaluate((el) => ({
  tag: el.tagName,
  text: el.textContent.trim(),
  aria: el.getAttribute('aria-label'),
  title: el.getAttribute('title'),
}));
ok('× 为原生 button（键盘可聚焦）', xMeta.tag === 'BUTTON', xMeta.tag);
ok('× 文本为「×」', xMeta.text === '×', xMeta.text);
ok('× 具备 aria-label（屏幕阅读器可读）', !!xMeta.aria && xMeta.aria.includes('移除'), xMeta.aria);
ok('× 具备 title 提示', !!xMeta.title, xMeta.title);
// hover 态
const phoneX = page.getByTestId('from-circle-tag-remove-phone');
await phoneX.hover();
await page.waitForTimeout(300);
const hov = await phoneX.evaluate((el) => ({
  color: getComputedStyle(el).color,
  bg: getComputedStyle(el).backgroundColor,
}));
ok('× hover 态：红色图标 + 浅红底', hov.color === RED && hov.bg === RED_BG, JSON.stringify(hov));
await page.screenshot({ path: path.join(OUT, '_from_circle_ui_tweaks_2_tags_x.png') });

// 点击移除「手机号」：仅影响该条，其余仍在
await phoneX.click();
await page.waitForTimeout(400);
const afterX = await tagsRow.innerText();
ok('点 × 移除「手机号」', !afterX.includes('手机号'), afterX);
ok('其余已选项不受影响', ['丈夫姓名', '夫人姓名', '工作单位', '社交关系'].every((s) => afterX.includes(s)), afterX);
const headNoPhone = await dlg.locator('table thead').innerText();
ok('表格同步移除「手机号」列', !/手机号/.test(headNoPhone), headNoPhone);
ok('计数同步刷新为「已选 4 / 7 项」', /已选\s*4\s*\/\s*7\s*项/.test(await page.innerText('body')));

// 键盘可访问性：聚焦 + Enter 激活移除「社交关系」
const relX = page.getByTestId('from-circle-tag-remove-relation');
await relX.focus();
const focused = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
ok('× 可键盘聚焦', focused === 'from-circle-tag-remove-relation', String(focused));
await page.keyboard.press('Enter');
await page.waitForTimeout(400);
const afterKb = await tagsRow.innerText();
ok('Enter 键可激活移除（键盘可操作）', !afterKb.includes('社交关系'), afterKb);
ok('Enter 移除后其余标签仍在', ['丈夫姓名', '夫人姓名', '工作单位'].every((s) => afterKb.includes(s)), afterKb);
await page.screenshot({ path: path.join(OUT, '_from_circle_ui_tweaks_3_after_x.png') });

/* ───────── 取消：不创建名单 + 不保留已选 ───────── */
// 先制造「本次已选内容」：勾成员 + 移除一名成员
const cbs = dlg.locator('table tbody input[type="checkbox"]');
const cbCount = await cbs.count();
for (let i = 0; i < cbCount; i += 1) {
  const cb = cbs.nth(i);
  if (!(await cb.isChecked())) await cb.check().catch(() => {});
}
const targetRow = dlg.locator('table tbody tr', { hasText: '阿曼古丽' });
await targetRow.locator('button:has-text("移除")').click();
await page.waitForTimeout(400);
const beforeCancel = await dlg.locator('table tbody').innerText();
ok('取消前：已勾选成员且已移除一行（存在可丢弃状态）', !beforeCancel.includes('阿曼古丽'), beforeCancel.slice(0, 200));

await cancel.click();
await page.waitForTimeout(600);
ok('点「取消」后弹窗关闭', (await page.getByTestId('from-circle-dialog').count()) === 0);
const listsAfterCancel = await api('GET', '/guest-lists', { token });
const countAfterCancel = Array.isArray(listsAfterCancel.data) ? listsAfterCancel.data.length : 0;
ok('「取消」不创建名单（名单数不变）', countAfterCancel === countBefore, `${countBefore} → ${countAfterCancel}`);

// 重开弹窗：回到默认勾选 + 已移除成员恢复（不保留上次已选内容）
await page.getByTestId('from-circle-entry').click();
await page.waitForTimeout(600);
ok('重开弹窗：社交圈下拉回到未选（已选内容未保留）',
  (await page.getByTestId('from-circle-select').inputValue()) === '', await page.getByTestId('from-circle-select').inputValue());
await page.getByTestId('from-circle-select').selectOption({ label: circleName });
await page.waitForTimeout(1000);
const reopenText = await page.innerText('body');
ok('重开后回到默认勾选（已选 5 / 7 项）', /已选\s*5\s*\/\s*7\s*项/.test(reopenText), reopenText.slice(0, 300));
const reopenBody = await page.getByTestId('from-circle-dialog').locator('table tbody').innerText();
ok('重开后被移除的成员恢复（不保留上次移除）', reopenBody.includes('阿曼古丽'), reopenBody.slice(0, 200));
const reopenChecked = await page.getByTestId('from-circle-dialog').locator('table tbody input[type="checkbox"]:checked').count();
ok('重开后成员勾选状态清空', reopenChecked === 0, `checked=${reopenChecked}`);
await page.screenshot({ path: path.join(OUT, '_from_circle_ui_tweaks_4_reopen_reset.png') });

/* ───────── 「创建名单」提交逻辑未受影响（回归） ───────── */
const cbs2 = page.getByTestId('from-circle-dialog').locator('table tbody input[type="checkbox"]');
const n2 = await cbs2.count();
for (let i = 0; i < n2; i += 1) {
  const cb = cbs2.nth(i);
  if (!(await cb.isChecked())) await cb.check().catch(() => {});
}
await page.waitForTimeout(300);
await page.getByTestId('from-circle-create').click();
await page.waitForTimeout(1800);
ok('「创建名单」提交仍跳转编辑器（逻辑未动）', /\/user\/invitations\/lists\/[^/]+$/.test(page.url()), page.url());

/* ───────── 清理夹具 ───────── */
const lists = await api('GET', '/guest-lists', { token });
for (const l of Array.isArray(lists.data) ? lists.data : []) {
  if (l.name === circleName) await api('DELETE', `/guest-lists/${l.id}`, { token });
}
await api('DELETE', `/social-circles/${circleId}`, { token });
await api('DELETE', `/social-circles/${circleId}/permanent`, { token });
console.log('  · 夹具清理完成');

await browser.close();
console.log(`\n结果：${pass} 通过 / ${fails.length} 失败`);
if (fails.length) {
  console.log('失败项：\n - ' + fails.join('\n - '));
  process.exit(1);
}
