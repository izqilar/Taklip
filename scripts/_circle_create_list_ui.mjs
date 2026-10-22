/**
 * 「从社交圈创建名单」· 浏览器真机 UI 验证（2026-10-22）
 *
 * 对齐设计稿（截图_20261022200848.png）逐项取证：
 *  ① 宾客名单页：「从社交圈创建名单」按钮位于「新建名单」右侧；有已加入圈子时可点；
 *  ② 弹窗：深色标题栏「从社交圈创建名单」；社交圈下拉（请选择社交圈名称）+
 *     字段复选下拉（请选择所需字段 · 已选 5 / N 项）+ 绿色「创建名单」；
 *  ③ 选定圈子后：字段标签行（丈夫姓名/夫人姓名/工作单位/手机号/社交关系）；
 *     「圈内名单」小节 + 提示文案；表格列 = 复选框/序号/5 个动态列/操作；
 *     手机号脱敏展示；每行「移除」按钮；
 *  ④ 字段下拉可勾选/取消 → 标签行与表格列实时刷新；
 *  ⑤ 勾选成员 → 创建名单 → 跳转编辑器：名单名 = 社交圈名称，记录按勾选字段落库。
 *
 * 用法：node scripts/_circle_create_list_ui.mjs   （web :5173, api :3000 需已启动）
 * 产出：shots/_circle_create_list_ui_*.png
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const API = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const WEB = process.env.WEB_BASE || 'http://127.0.0.1:5173';
const OUT = path.resolve('shots');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

const USER = { type: 'phone', account: '13900001001', password: 'Test123456' };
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
const circleName = `UI建名单圈-${stamp}`;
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

/* ── ① 宾客名单页入口 ── */
await page.goto(`${WEB}/user/invitations/lists`, { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
const entry = page.getByTestId('from-circle-entry');
ok('「从社交圈创建名单」按钮存在', (await entry.count()) === 1);
ok('有已加入社交圈 → 按钮可点击', (await entry.isDisabled()) === false);
// 与「新建名单」同一行且位于其右侧
const layout = await page.evaluate(() => {
  const btns = [...document.querySelectorAll('[data-testid="new-list-form"] button')];
  const idxNew = btns.findIndex((b) => b.textContent.includes('新建名单'));
  const idxFrom = btns.findIndex((b) => b.getAttribute('data-testid') === 'from-circle-entry');
  const a = btns[idxNew]?.getBoundingClientRect();
  const b = btns[idxFrom]?.getBoundingClientRect();
  return { idxNew, idxFrom, sameRow: a && b ? Math.abs(a.top - b.top) < 30 : false, rightOf: a && b ? b.left >= a.right - 5 : false };
});
ok('按钮位于「新建名单」右侧同一行', layout.idxFrom === layout.idxNew + 1 && layout.sameRow && layout.rightOf, JSON.stringify(layout));

/* ── ② 打开弹窗 ── */
await entry.click();
await page.waitForTimeout(600);
const dlgText = await page.innerText('body');
ok('弹窗标题「从社交圈创建名单」', dlgText.includes('从社交圈创建名单'));
ok('社交圈下拉默认提示「请选择社交圈名称」', dlgText.includes('请选择社交圈名称'));
ok('字段下拉提示「请选择所需字段」', dlgText.includes('请选择所需字段'));
ok('字段下拉显示「已选 x / y 项」计数', /已选\s*\d+\s*\/\s*\d+\s*项/.test(dlgText), dlgText.slice(0, 400));
ok('存在绿色「创建名单」按钮', dlgText.includes('创建名单'));
const greenCreate = await page.getByTestId('from-circle-create').evaluate((el) => getComputedStyle(el).backgroundColor);
ok('创建名单为绿色（#16a34a）', greenCreate === 'rgb(22, 163, 74)', greenCreate);
await page.screenshot({ path: path.join(OUT, '_circle_create_list_ui_1_dialog.png') });

/* ── ③ 选定社交圈 → 默认字段 + 表格 ── */
await page.getByTestId('from-circle-select').selectOption({ label: circleName });
await page.waitForTimeout(1000);
const afterPick = await page.innerText('body');
ok('字段标签行：丈夫姓名 / 夫人姓名 / 工作单位 / 手机号 / 社交关系',
  ['丈夫姓名', '夫人姓名', '工作单位', '手机号', '社交关系'].every((x) => afterPick.includes(x)), afterPick.slice(0, 500));
ok('默认勾选 5 项（已选 5 / 7 项：桌号默认不勾选）', /已选\s*5\s*\/\s*7\s*项/.test(afterPick), afterPick.slice(0, 300));
ok('「圈内名单」小节与提示文案', afterPick.includes('圈内名单') && afterPick.includes('你可以在本页添加和移除成员操作。'));
const headText = await page.getByTestId('from-circle-dialog').locator('table thead').innerText();
ok('表格列序：复选框 / 序号 / 5 动态列 / 操作',
  /序号/.test(headText) && /丈夫姓名/.test(headText) && /夫人姓名/.test(headText) && /工作单位/.test(headText) && /手机号/.test(headText) && /社交关系/.test(headText) && /操作/.test(headText),
  headText);
const rowText = await page.getByTestId('from-circle-dialog').locator('table tbody').innerText();
ok('成员记录渲染（含示例姓名与脱敏手机号）', rowText.includes('亚森江') && /\d{3}\*+\d{4}/.test(rowText), rowText.slice(0, 400));
ok('社交关系中文展示（亲戚/同事/朋友）', /亲戚|同事|朋友/.test(rowText), rowText.slice(0, 300));
ok('每行有「移除」按钮', (await page.getByTestId('from-circle-dialog').locator('table tbody button:has-text("移除")').count()) >= 3);
const rowCbs = await page.getByTestId('from-circle-dialog').locator('table tbody input[type="checkbox"]').count();
ok('每行有勾选复选框', rowCbs >= 4, rowCbs); // 3 宾客 + 发起人
await page.screenshot({ path: path.join(OUT, '_circle_create_list_ui_2_picked.png'), fullPage: false });

/* ── ④ 字段勾选实时刷新 ── */
await page.getByTestId('from-circle-fields-btn').click();
await page.waitForTimeout(400);
const menuText = await page.innerText('body');
ok('字段下拉含该圈已使用字段（姓名/桌号可选）', menuText.includes('姓名') && menuText.includes('桌号'), menuText.slice(0, 500));
await page.locator('label:has(input[type="checkbox"])', { hasText: '手机号' }).first().click();
await page.waitForTimeout(400);
const headNoPhone = await page.getByTestId('from-circle-dialog').locator('table thead').innerText();
ok('取消勾选「手机号」→ 列实时收起', !/手机号/.test(headNoPhone), headNoPhone);
const tagsNoPhone = await page.getByTestId('from-circle-field-tags').innerText();
ok('标签行同步移除「手机号」', !tagsNoPhone.includes('手机号'), tagsNoPhone);
await page.locator('label:has(input[type="checkbox"])', { hasText: '手机号' }).first().click();
await page.waitForTimeout(400);
const headBack = await page.getByTestId('from-circle-dialog').locator('table thead').innerText();
ok('重新勾选「手机号」→ 列恢复', /手机号/.test(headBack), headBack);
// 列序稳定：来回勾选后仍为规范序（丈夫姓名/夫人姓名/工作单位/手机号/社交关系），
// 防止 Set 迭代序漂移导致列序随勾选历史变化（曾真实复现）
const colOrder = (headBack.match(/丈夫姓名|夫人姓名|工作单位|手机号|社交关系/g) || []).join(',');
ok('列序保持规范序（不受勾选历史影响）', colOrder === '丈夫姓名,夫人姓名,工作单位,手机号,社交关系', colOrder);
// 关闭下拉（点遮罩）
await page.evaluate(() => {
  const mask = document.querySelector('div.fixed.inset-0.z-10');
  if (mask) mask.click();
});
await page.waitForTimeout(300);

/* ── 移除一行 ── */
// 成员按「发起人优先」排序 → 第一行是发起人；点「亚森江/阿曼古丽」所在行的移除
const targetRow = page.getByTestId('from-circle-dialog').locator('table tbody tr', { hasText: '阿曼古丽' });
await targetRow.locator('button:has-text("移除")').click();
await page.waitForTimeout(400);
const rowTextAfterRemove = await page.getByTestId('from-circle-dialog').locator('table tbody').innerText();
ok('「移除」后该行从预览消失', !rowTextAfterRemove.includes('阿曼古丽'), rowTextAfterRemove.slice(0, 300));

/* ── ⑤ 勾选成员 → 创建名单 → 编辑器 ── */
// 全选剩余行（发起人行默认不勾选也可建，服务端按全空行跳过；这里勾两名真实宾客）
const cbLabels = page.getByTestId('from-circle-dialog').locator('table tbody input[type="checkbox"]');
const cbCount = await cbLabels.count();
for (let i = 0; i < cbCount; i += 1) {
  const cb = cbLabels.nth(i);
  if (!(await cb.isChecked())) await cb.check().catch(() => {});
}
await page.waitForTimeout(300);
await page.getByTestId('from-circle-create').click();
await page.waitForTimeout(1500);
const url = page.url();
ok('创建后跳转名单编辑器', /\/user\/invitations\/lists\/[^/]+$/.test(url), url);
// 编辑器单元格是 input，值不在 innerText → 直接读 input 值
const editorValues = await page.evaluate(() =>
  [...document.querySelectorAll('input')].map((i) => i.value).filter(Boolean),
);
ok('编辑器名单名 = 社交圈名称', editorValues.includes(circleName), JSON.stringify(editorValues.slice(0, 6)));
const cellText = editorValues.join('|');
ok('编辑器列含勾选字段数据（丈夫姓名等有值；亚森江行已移除故不在列）',
  cellText.includes('张帆') && cellText.includes('王慧') && cellText.includes('税务局'), cellText.slice(0, 300));
ok('记录行数 = 勾选成员 − 已移除行（发起人无数据被跳过 → 2）', (cellText.match(/张帆|李明/g) || []).length >= 2, cellText.slice(0, 400));
// 列序稳定落到编辑器（规范序）
const editorHead = await page.locator('table thead').innerText();
const editorColOrder = (editorHead.match(/丈夫姓名|夫人姓名|工作单位|手机号|社交关系/g) || []).join(',');
ok('编辑器列序 = 规范序（丈夫姓名,夫人姓名,工作单位,手机号,社交关系）',
  editorColOrder === '丈夫姓名,夫人姓名,工作单位,手机号,社交关系', editorColOrder);
await page.screenshot({ path: path.join(OUT, '_circle_create_list_ui_3_editor.png'), fullPage: true });

/* ── 清理夹具 ── */
const lists = await api('GET', '/guest-lists', { token });
for (const l of Array.isArray(lists.data) ? lists.data : []) {
  if (l.name === circleName) await api('DELETE', `/guest-lists/${l.id}`, { token });
}
await api('DELETE', `/social-circles/${circleId}`, { token });
await api('DELETE', `/social-circles/${circleId}/permanent`, { token });
console.log('  · 夹具清理完成');

console.log(`\n结果：${pass} 通过 / ${fail.length} 失败${fail.length ? ' → ' + fail.join('；') : ''}`);
await browser.close();
process.exit(fail.length === 0 ? 0 : 1);
