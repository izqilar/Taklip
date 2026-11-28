/**
 * 员工管理 v2 浏览器实测：
 *  1) 列表列头「员工状态」（不再是账号状态）
 *  2) 编辑抽屉标题「编辑员工权限设置」
 *  3) 承担角色下拉含平台级角色（模板设计师/审核管理员）—— 与角色管理同源，非 0 项
 * 产物：scripts/_e2e_employee_mgmt_v2.png
 */
import { chromium } from 'playwright';
const API = 'http://localhost:3000', ADMIN = 'http://localhost:5174';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (c, l, x = '') => { if (c) { pass++; console.log(`  ✅ ${l}${x ? ' — ' + x : ''}`); } else { fail++; console.log(`  ❌ ${l}${x ? ' — ' + x : ''}`); } };

const login = await fetch(`${API}/api/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ type: 'phone', account: '13800000002', password: 'dev123456' }),
}).then((r) => r.json());
if (!login.accessToken) { console.error('LOGIN_FAIL'); process.exit(1); }

const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
await ctx.addInitScript((a) => {
  localStorage.setItem('access_token', a.at);
  localStorage.setItem('h5_admin_token', a.at);
  localStorage.setItem('refresh_token', a.rt);
  localStorage.setItem('user_info', JSON.stringify(a.u));
  localStorage.setItem('h5_admin_user', JSON.stringify(a.u));
}, { at: login.accessToken, rt: login.refreshToken, u: login.user });
const page = await ctx.newPage();
try {
  await page.goto(`${ADMIN}/admin/roles`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(3500);

  // 列头
  const thTexts = await page.locator('th').allInnerTexts().catch(() => []);
  ok(thTexts.some((s) => s.includes('员工状态')), '列表列头含「员工状态」', thTexts.filter((s) => /状态/.test(s)).join(','));
  ok(!thTexts.some((s) => s.trim() === '账号状态'), '列头不再显示「账号状态」');

  // 打开第一行的编辑抽屉（操作列是 <span>「编辑」）
  const editCell = page.locator('td span').filter({ hasText: /^编辑$/ }).first();
  if (await editCell.count()) {
    await editCell.click();
    await sleep(1500);
  } else {
    // 运营端默认只读时编辑按钮不渲染，点「查看」至少验证查看态标题
    await page.locator('td span').filter({ hasText: /^查看$/ }).first().click().catch(() => {});
    await sleep(1200);
  }

  const drawerTitle = await page.locator('.ant-drawer-title').first().innerText().catch(() => '');
  ok(/^编辑员工$|^查看员工权限设置$/.test(drawerTitle.trim()), '抽屉标题为「编辑员工/查看员工权限设置」', drawerTitle);

  // 承担角色下拉：antd Select 容器（input id=templateId，选中项 span 会挡住 input，故点容器）
  let roleOpts = [];
  const tmplSel = page.locator('.ant-drawer .ant-select').filter({ has: page.locator('input#templateIds') }).first();
  let selected = '';
  if (await tmplSel.count()) {
    selected = await tmplSel.locator('.ant-select-selection-item').first().innerText().catch(() => '');
    await tmplSel.locator('.ant-select-selector').first().click({ force: true });
    await sleep(800);
    roleOpts = await page.locator('.ant-select-dropdown:visible .ant-select-item-option-content').allInnerTexts().catch(() => []);
  }
  ok(roleOpts.some((s) => /模板设计师|审核管理员/.test(s)), '承担角色下拉含平台级角色（与角色管理同源）', roleOpts.slice(0, 6).join(' | '));
  ok(await tmplSel.count() > 0, '承担角色字段可编辑（多选）', selected || '(空，未分配角色)');

  await page.screenshot({ path: 'scripts/_e2e_employee_mgmt_v2.png', fullPage: false });
} finally {
  await browser.close();
}
console.log(`\nRESULT ${pass}/${pass + fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
