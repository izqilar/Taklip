/**
 * 运营端（admin :5174）「从社交圈创建名单」同源改动 · 真机 UI 验证（2026-10-23）
 * 与 web 端 _from_circle_ui_tweaks.mjs 同构，覆盖三处优化的运营端镜像：
 *  ① 弹窗「取消」次级按钮（创建名单右侧、白底描边、点击关闭且不建名单）
 *  ② 已选字段标签「×」图标（hover 变红 + button/aria-label 键盘可访问 + 仅移除该条）
 *  ③ 宾客名单页入口按钮绿色主色 #16a34a（hover #15803d）
 * 运营端全内联样式（无 CSS hover），hover 由 React 状态驱动，本脚本用真实鼠标移动取证。
 *
 * 用法：node scripts/_from_circle_admin_ui_tweaks.mjs （admin :5174、api :3000 需已启动）
 * 产出：shots/_from_circle_admin_ui_{1..3}_*.png
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const API = 'http://127.0.0.1:3000';
const ADMIN_WEB = 'http://localhost:5174';
const OUT = path.resolve('shots');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };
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

/* ── 夹具：被视察用户 13900001001 的社交圈 + 3 名成员 ── */
const userLogin = await api('POST', '/api/auth/login', { body: USER });
const token = userLogin.data?.accessToken;
if (!token) throw new Error('user login failed');
const stamp = Date.now();
const suffix = String(stamp).slice(-8);
const circleName = `ADMIN取消钮圈-${stamp}`;
const circle = await api('POST', '/api/social-circles', {
  token,
  body: {
    name: circleName,
    type: 'WEDDING',
    visibility: 'PRIVATE',
    collectFieldDefs: [
      { key: 'guest_name', label: '姓名', type: 'text', kind: 'text', required: true },
      { key: 'husband_name', label: '丈夫姓名', type: 'text', kind: 'text', required: true },
      { key: 'wife_name', label: '夫人姓名', type: 'text', kind: 'text', required: true },
      { key: 'work_unit', label: '工作单位', type: 'text', kind: 'text' },
      { key: 'phone', label: '手机号', type: 'text', kind: 'text' },
      { key: 'relationship', label: '社交关系', type: 'text', kind: 'text' },
      { key: 'table_no', label: '桌号', type: 'text', kind: 'text' },
    ],
  },
});
const circleId = circle.data?.id;
await api('POST', `/api/social-circles/${circleId}/members`, {
  token,
  body: {
    members: [
      { name: '亚森江', phone: `139${suffix}`, unit: '新疆大学', relation: 'KIN', extra: { husband_name: '亚森江', wife_name: '阿曼古丽', table_no: '1' } },
      { name: '张帆', phone: `137${suffix}`, unit: '税务局', relation: 'COLLEAGUE', extra: { husband_name: '张帆', wife_name: '王慧', table_no: '2' } },
    ],
  },
});
const listsBefore = await api('GET', '/api/guest-lists', { token });
const countBefore = Array.isArray(listsBefore.data) ? listsBefore.data.length : 0;
console.log(`fixture: circle=${circleId} name=${circleName}`);

const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push('pageerror:' + e.message));

try {
  /* ── 登录运营端 → 用户视角 ── */
  await page.goto(`${ADMIN_WEB}/login`, { waitUntil: 'domcontentloaded' });
  await sleep(1200);
  await page.locator('#account').fill(ADMIN.account);
  await page.locator('#password').fill(ADMIN.password);
  await page.getByRole('button', { name: /登\s*录/ }).click();
  await sleep(3500);
  await page.getByRole('button', { name: '用户视角' }).click();
  await sleep(2000);

  await page.goto(`${ADMIN_WEB}/user/invitations/lists`, { waitUntil: 'domcontentloaded' });
  await sleep(3500);

  /* ── 对象检索条选被视察用户 ── */
  const search = page.locator('[data-testid="objscope-search"] input');
  await search.fill(USER.account);
  await page.getByRole('button', { name: /检\s*索/ }).click();
  await sleep(2500);
  const opt = page.locator('.ant-select-item').first();
  ok('B0 检索返回被视察用户选项', (await opt.count()) >= 1, `options x${await opt.count()}`);
  await opt.click();
  await sleep(4000);

  /* ── 权限模式切「超级管理员」（解除只读 → canWrite）── */
  await page.locator('.acc-trigger').click();
  await sleep(800);
  const superMode = page.locator('.ap-mode', { hasText: '超级管理员' }).first();
  if ((await superMode.count()) === 1) {
    await superMode.click();
    await sleep(1200);
    await page.keyboard.press('Escape');
    await sleep(600);
  }

  /* ───────── ③ 入口按钮绿色 ───────── */
  console.log('\n=== ③ 运营端入口按钮绿色化 ===');
  const entry = page.getByTestId('from-circle-entry');
  ok('入口按钮存在', (await entry.count()) === 1);
  const entryBg = await entry.evaluate((el) => getComputedStyle(el).backgroundColor);
  ok('入口按钮为绿色主色 #16a34a', entryBg === GREEN, entryBg);
  await entry.hover();
  await sleep(400);
  const entryBgHover = await entry.evaluate((el) => getComputedStyle(el).backgroundColor);
  ok('hover 态为深绿 #15803d（内联样式 + 状态驱动）', entryBgHover === GREEN_HOVER, entryBgHover);
  await page.screenshot({ path: path.join(OUT, '_from_circle_admin_ui_1_entry_green.png') });

  /* ───────── 打开弹窗 ───────── */
  await entry.click();
  await sleep(800);
  const dlg = page.getByTestId('from-circle-dialog');
  ok('弹窗打开', (await dlg.count()) === 1);
  await page.getByTestId('from-circle-select').selectOption({ label: circleName });
  await sleep(1200);

  /* ───────── ① 取消按钮 ───────── */
  console.log('\n=== ① 运营端取消次级按钮 ===');
  const create = page.getByTestId('from-circle-create');
  const cancel = page.getByTestId('from-circle-cancel');
  ok('存在「取消」按钮', (await cancel.count()) === 1);
  ok('「取消」文案正确', (await cancel.innerText()).trim() === '取消', await cancel.innerText());
  const geom = await page.evaluate(() => {
    const c = document.querySelector('[data-testid="from-circle-create"]').getBoundingClientRect();
    const x = document.querySelector('[data-testid="from-circle-cancel"]').getBoundingClientRect();
    return { rightOf: x.left >= c.right - 2, sameRow: Math.abs(c.top - x.top) < 6, gap: Math.round(x.left - c.right) };
  });
  ok('「取消」位于「创建名单」右侧且同一行', geom.rightOf && geom.sameRow, JSON.stringify(geom));
  const cancelStyle = await cancel.evaluate((el) => ({
    bg: getComputedStyle(el).backgroundColor,
    border: getComputedStyle(el).borderTopWidth,
    color: getComputedStyle(el).color,
  }));
  ok('「取消」为次级样式（白底 + 描边 + 深灰字）',
    cancelStyle.bg === 'rgb(255, 255, 255)' && cancelStyle.border === '1px' && cancelStyle.color !== 'rgb(255, 255, 255)',
    JSON.stringify(cancelStyle));
  const createBg = await create.evaluate((el) => getComputedStyle(el).backgroundColor);
  ok('「创建名单」仍为绿色（提交逻辑与样式未动）', createBg === GREEN, createBg);
  await cancel.hover();
  await sleep(400);
  const cancelHover = await cancel.evaluate((el) => ({
    bg: getComputedStyle(el).backgroundColor,
    color: getComputedStyle(el).color,
  }));
  ok('「取消」hover 态（背景变浅灰 + 文字加深）',
    cancelHover.bg === 'rgb(243, 244, 246)' && cancelHover.color === 'rgb(31, 41, 55)', JSON.stringify(cancelHover));

  /* ───────── ② 标签 × ───────── */
  console.log('\n=== ② 运营端已选标签 × 图标 ===');
  const tagsRow = page.getByTestId('from-circle-field-tags');
  const tagsText = await tagsRow.innerText();
  ok('默认标签行（丈夫姓名/夫人姓名/工作单位/手机号/社交关系）',
    ['丈夫姓名', '夫人姓名', '工作单位', '手机号', '社交关系'].every((s) => tagsText.includes(s)), tagsText);
  const xButtons = tagsRow.locator('button');
  ok('每个标签均带「×」按钮', (await xButtons.count()) === 5, `×${await xButtons.count()}`);
  const phoneX = page.getByTestId('from-circle-tag-remove-phone');
  const meta = await phoneX.evaluate((el) => ({
    tag: el.tagName,
    text: el.textContent.trim(),
    aria: el.getAttribute('aria-label'),
  }));
  ok('× 为原生 button + 文本「×」+ aria-label（键盘/读屏可访问）',
    meta.tag === 'BUTTON' && meta.text === '×' && !!meta.aria && meta.aria.includes('移除字段'), JSON.stringify(meta));
  await phoneX.hover();
  await sleep(400);
  const hov = await phoneX.evaluate((el) => ({
    color: getComputedStyle(el).color,
    bg: getComputedStyle(el).backgroundColor,
  }));
  ok('× hover 态：红色图标 + 浅红底（内联样式 + 状态驱动）', hov.color === RED && hov.bg === RED_BG, JSON.stringify(hov));
  await page.screenshot({ path: path.join(OUT, '_from_circle_admin_ui_2_tags_x.png') });

  await phoneX.click();
  await sleep(500);
  const afterX = await tagsRow.innerText();
  ok('点 × 移除「手机号」', !afterX.includes('手机号'), afterX);
  ok('其余已选项不受影响', ['丈夫姓名', '夫人姓名', '工作单位', '社交关系'].every((s) => afterX.includes(s)), afterX);
  const headNoPhone = await dlg.locator('table thead').innerText();
  ok('表格同步移除「手机号」列', !/手机号/.test(headNoPhone), headNoPhone);

  // 键盘：聚焦 + Enter
  const relX = page.getByTestId('from-circle-tag-remove-relation');
  await relX.focus();
  await sleep(300);
  const focused = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
  ok('× 可键盘聚焦', focused === 'from-circle-tag-remove-relation', String(focused));
  await page.keyboard.press('Enter');
  await sleep(500);
  const afterKb = await tagsRow.innerText();
  ok('Enter 键可激活移除（键盘可操作）', !afterKb.includes('社交关系'), afterKb);
  await page.screenshot({ path: path.join(OUT, '_from_circle_admin_ui_3_after_x.png') });

  /* ───────── 取消：不创建名单 ───────── */
  const cbs = dlg.locator('table tbody input[type="checkbox"]');
  const n = await cbs.count();
  for (let i = 0; i < n; i += 1) {
    const cb = cbs.nth(i);
    if (!(await cb.isChecked())) await cb.check().catch(() => {});
  }
  await sleep(300);
  await cancel.click();
  await sleep(800);
  ok('点「取消」后弹窗关闭', (await page.getByTestId('from-circle-dialog').count()) === 0);
  const listsAfter = await api('GET', '/api/guest-lists', { token });
  const countAfter = Array.isArray(listsAfter.data) ? listsAfter.data.length : 0;
  ok('「取消」不创建名单（名单数不变）', countAfter === countBefore, `${countBefore} → ${countAfter}`);

  ok('无页面运行时错误', errs.length === 0, errs.join(' | '));
} finally {
  const lists = await api('GET', '/api/guest-lists', { token });
  for (const l of Array.isArray(lists.data) ? lists.data : []) {
    if (l.name === circleName) await api('DELETE', `/api/guest-lists/${l.id}`, { token });
  }
  await api('DELETE', `/api/social-circles/${circleId}`, { token });
  await api('DELETE', `/api/social-circles/${circleId}/permanent`, { token });
  console.log('  · 夹具清理完成');
  await browser.close();
}

console.log(`\n结果：${pass} 通过 / ${fails.length} 失败`);
if (fails.length) {
  console.log('失败项：\n - ' + fails.join('\n - '));
  process.exit(1);
}
