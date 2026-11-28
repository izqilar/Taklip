/**
 * 员工管理 v3 浏览器实测：
 *  1) 列表列头：员工编号 / 聘用岗位 / 数据权限（显示权限范围文案）
 *  2) 新建按钮「新建员工」；编辑抽屉标题「编辑员工」
 *  3) 表单无「功能权限」「平铺视图/菜单视图」「权限作用域」；承担角色为多选；授权滑块保留
 *  4) 删除确认弹窗标题含员工姓名
 *  5) 角色管理表单无「权限域」
 * 产物：scripts/_e2e_employee_mgmt_v3.png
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

  // 1) 列头
  const thTexts = (await page.locator('th').allInnerTexts().catch(() => [])).map((s) => s.trim());
  ok(thTexts.includes('员工编号'), '列头含「员工编号」', thTexts.join(' | '));
  ok(thTexts.includes('聘用岗位'), '列头含「聘用岗位」');
  ok(thTexts.includes('数据权限'), '列头含「数据权限」');
  ok(!thTexts.includes('成员编号') && !thTexts.includes('团队角色'), '无旧列头「成员编号/团队角色」');

  // 数据权限列显示权限范围文案（非 self/all code）
  const dataCells = await page.locator('td').allInnerTexts().catch(() => []);
  ok(!dataCells.some((s) => /^(self|all|dept|deptAndBelow|provider|agent|region|service)$/.test(s.trim())) && dataCells.some((s) => /[一-龥]{2,}、/.test(s)), '数据权限列显示权限范围自然语言（非 dataScope code）', dataCells.filter((s) => /、/.test(s)).slice(0, 2).join(' | '));

  // 2) 新建按钮
  const btnTexts = await page.locator('button').allInnerTexts().catch(() => []);
  ok(btnTexts.some((s) => /新建员工/.test(s)), '按钮=新建员工', btnTexts.filter((s) => /新建/.test(s)).join(','));
  ok(!btnTexts.some((s) => /新建成员/.test(s)), '按钮无「新建成员」');

  // 3) 打开编辑抽屉
  const editCell = page.locator('td span').filter({ hasText: /^编辑$/ }).first();
  if (await editCell.count()) {
    await editCell.click();
    await sleep(1200);
  } else {
    await page.locator('td span').filter({ hasText: /^查看$/ }).first().click().catch(() => {});
    await sleep(1000);
  }
  const drawerTitle = await page.locator('.ant-drawer-title').first().innerText().catch(() => '');
  ok(/^编辑员工$/.test(drawerTitle.trim()), '抽屉标题=编辑员工', drawerTitle);

  const drawerText = await page.locator('.ant-drawer').first().innerText().catch(() => '');
  ok(!/功能权限/.test(drawerText), '表单无「功能权限」');
  ok(!/平铺视图|菜单视图/.test(drawerText), '表单无「平铺视图/菜单视图」');
  ok(!/权限作用域/.test(drawerText), '表单无「权限作用域」');
  ok(/承担角色/.test(drawerText), '表单保留「承担角色」');
  ok(/授权/.test(drawerText), '表单保留「授权」滑块');

  // 承担角色多选：antd mode=multiple 容器带 .ant-select-multiple
  const multiSel = page.locator('.ant-drawer .ant-select-multiple').filter({ has: page.locator('input#templateIds') }).first();
  ok(await multiSel.count() > 0, '承担角色为多选下拉（ant-select-multiple）');

  // 点多选下拉，验证至少一个候选
  if (await multiSel.count()) {
    await multiSel.locator('.ant-select-selector').first().click({ force: true });
    await sleep(700);
    const opts = await page.locator('.ant-select-dropdown:visible .ant-select-item-option-content').allInnerTexts().catch(() => []);
    ok(opts.length >= 2, '角色候选 ≥ 2', opts.slice(0, 4).join(' | '));
  }
  await page.keyboard.press('Escape');
  await sleep(300);
  await page.locator('.ant-drawer-close').first().click().catch(() => {});
  await sleep(600);

  // 4) 删除确认标题含姓名
  const firstRowName = await page.locator('tbody tr').first().locator('td').nth(1).innerText().catch(() => '');
  const delCell = page.locator('td span').filter({ hasText: /^删除$/ }).first();
  if (await delCell.count()) {
    await delCell.click();
    await sleep(500);
    const modalTitle = await page.locator('.ant-modal-title').first().innerText().catch(() => '');
    const nameInTitle = modalTitle.match(/确认移除该员工(.+?)吗？/)?.[1]?.trim() ?? '';
    ok(/确认移除该员工.+吗？/.test(modalTitle) && !!nameInTitle, '删除确认=确认移除该员工+姓名+吗？', modalTitle);
    ok(!!nameInTitle && nameInTitle !== 'undefined', '删除确认含真实员工姓名', nameInTitle);
    await page.locator('.ant-modal-footer button').filter({ hasText: /取消/ }).first().click().catch(() => {});
    await sleep(300);
  } else {
    ok(false, '删除按钮可见（写权限）');
  }

  // 5) 角色管理表单无权限域
  await page.goto(`${ADMIN}/admin/role-templates`, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  await sleep(2000);
  const createRoleBtn = page.locator('button').filter({ hasText: /新建角色/ }).first();
  if (await createRoleBtn.count()) {
    await createRoleBtn.click();
    await sleep(800);
    const roleDrawer = await page.locator('.ant-drawer').first().innerText().catch(() => '');
    ok(!/权限域/.test(roleDrawer), '角色管理表单无「权限域」', roleDrawer.slice(0, 120));
    ok(/权限范围/.test(roleDrawer), '角色管理保留「权限范围」');
  } else {
    ok(false, '角色管理页面可打开（新建角色按钮）');
  }

  await page.screenshot({ path: 'scripts/_e2e_employee_mgmt_v3.png', fullPage: false });
} finally {
  await browser.close();
}
console.log(`\nRESULT ${pass}/${pass + fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
