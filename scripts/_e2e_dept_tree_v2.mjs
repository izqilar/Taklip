/**
 * 部门管理 v2.0 · 浏览器 E2E（admin:5174 / api:3000 需已启动）
 * 验证：
 *  1) 列表列：无「层级/上级部门/部门邮箱/排序」，新增「创建时间」，状态 Switch；
 *  2) 部门树可折叠：根/非叶节点有 chevron，点击可折叠/展开子节点行；
 *  3) 新建表单：上级部门为可折叠树下拉（switcherIcon chevron）、无「显示排序」、
 *     负责人/联系电话为组合框 AutoComplete、状态为左右滑块（停用|启用）；
 *  4) 联系电话下拉含员工手机号候选。
 */
import { chromium } from 'playwright';

const API = 'http://localhost:3000/api';
const ADMIN = 'http://localhost:5174';
const RUN = Date.now().toString().slice(-8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  ✅', n); } else { fail++; console.log('  ❌', n, d ? '→ ' + d : ''); } };

async function login(account, password) {
  const r = await fetch(`${API}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account, password }),
  });
  return r.json();
}
async function openView(page, sess, view, url) {
  await page.goto(`${ADMIN}/login`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(([tk, us, v]) => {
    localStorage.setItem('access_token', tk);
    localStorage.setItem('h5_admin_token', tk);
    localStorage.setItem('user_info', JSON.stringify(us));
    localStorage.setItem('h5_admin_user', JSON.stringify(us));
    localStorage.setItem('layer.view', v);
  }, [sess.accessToken, sess.user ?? {}, view]);
  await page.goto(`${ADMIN}${url}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(2200);
}
async function switchToSuperMode(page) {
  const modes = page.locator('.ap-mode');
  const n = await modes.count();
  if (n > 1) {
    for (let i = 0; i < n; i++) {
      const txt = (await modes.nth(i).innerText()) || '';
      if (!/只读/.test(txt)) { await modes.nth(i).click(); await sleep(300); break; }
    }
  }
}

const browser = await chromium.launch({ headless: true });
try {
  const sess = await login('13800000002', 'dev123456');
  ok('ADMIN 登录', !!sess.accessToken);
  const page = await browser.newPage({ viewport: { width: 1500, height: 980 } });
  await openView(page, sess, 'console', '/admin/org-depts');
  await switchToSuperMode(page);
  await sleep(500);
  // v2.1：顶部改为四选一 Radio.Button，默认即「管理总台」(orgId=console)，无需再操作下拉/组织ID输入框。
  const rowCount0 = await page.locator('.ant-table-tbody tr.ant-table-row').count();
  ok('已切到 CONSOLE 视角（有真实部门树）', rowCount0 > 1, `rows=${rowCount0}`);

  /* ===== 1) 列表列字段 ===== */
  console.log('\n===== 列表列字段 =====');
  const head = await page.locator('.ant-table-thead').first().innerText().catch(() => '');
  ok('列表有「部门名称」列', /部门名称/.test(head), head.slice(0, 200));
  ok('列表无「层级」列', !/层级/.test(head), head.slice(0, 200));
  ok('列表无「上级部门」列', !/上级部门/.test(head), head.slice(0, 200));
  ok('列表无「部门邮箱」列', !/部门邮箱/.test(head), head.slice(0, 200));
  ok('列表无「排序」列', !/(^|\s)排序(\s|$)/.test(head), head.slice(0, 200));
  ok('列表有「创建时间」列', /创建时间/.test(head), head.slice(0, 200));
  ok('列表有「状态」列', /状态/.test(head), head.slice(0, 200));
  const sw = page.locator('.ant-table-tbody .ant-switch');
  ok('状态列渲染为 Switch', await sw.count() > 0, `switches=${await sw.count()}`);

  /* ===== 2) 可折叠树 chevron ===== */
  console.log('\n===== 部门树折叠交互 =====');
  // 有数据的视角（v2.1 默认 CONSOLE/console：平台设计部/招商部二级 + 子部门三级）
  const bodyBefore = await page.locator('.ant-table-tbody').first().innerText().catch(() => '');
  ok('部门树初始有节点', bodyBefore.length > 0, bodyBefore.slice(0, 160));
  const chevronHasSvg = await page.locator('.ant-table-tbody svg').count();
  ok('chevron 为自定义 SVG 箭头', chevronHasSvg > 0, `svg=${chevronHasSvg}`);
  // 折叠：点根节点行的 chevron（第一个 svg 的父 span），观察子节点行消失
  const rowsBefore = await page.locator('.ant-table-tbody tr.ant-table-row').count();
  const rootChevron = page.locator('.ant-table-tbody .dept-tree-chevron').first();
  ok('根节点有可点击 chevron', await rootChevron.count() > 0);
  if (await rootChevron.count() > 0) {
    await rootChevron.click();
    await sleep(400);
    const rowsAfter = await page.locator('.ant-table-tbody tr.ant-table-row').count();
    ok('点击 chevron 可折叠子节点', rowsAfter < rowsBefore, `before=${rowsBefore} after=${rowsAfter}`);
    await page.locator('.ant-table-tbody .dept-tree-chevron').first().click();
    await sleep(400);
    const rowsRestored = await page.locator('.ant-table-tbody tr.ant-table-row').count();
    ok('再次点击可展开恢复', rowsRestored > rowsAfter, `collapsed=${rowsAfter} restored=${rowsRestored}`);
  }

  /* ===== 3) 新建表单 ===== */
  console.log('\n===== 新建部门表单 =====');
  await page.getByRole('button', { name: /新建部门/ }).first().click();
  await sleep(600);
  const drawer = page.locator('.ant-drawer').last();
  const dText = await drawer.innerText();
  ok('抽屉打开', /新建部门/.test(dText));
  ok('无「显示排序」组件', !/显示排序/.test(dText), dText.slice(0, 300));
  ok('有「上级部门」字段', /上级部门/.test(dText));
  ok('有「负责人」字段', /负责人/.test(dText));
  ok('有「联系电话」字段', /联系电话/.test(dText));
  ok('有「状态」字段', /状态/.test(dText));
  // 状态滑块：抽屉内 Switch + 停用/启用标签
  const dSwitch = drawer.locator('.ant-switch');
  ok('状态渲染为滑块 Switch', await dSwitch.count() > 0, `switches=${await dSwitch.count()}`);
  ok('滑块含「停用」「启用」标签', /停用/.test(dText) && /启用/.test(dText), dText.slice(0, 300));
  // 负责人/电话组合框：AutoComplete 以 input 呈现（非纯 Input 或有下拉触发器）
  ok('负责人输入框存在', await drawer.locator('input#leader').count() > 0);
  ok('联系电话输入框存在', await drawer.locator('input#phone').count() > 0);

  /* ===== 4) 上级部门树下拉 ===== */
  console.log('\n===== 上级部门树下拉 =====');
  const parentSelector = drawer.locator('.ant-select').first();
  await parentSelector.locator('.ant-select-selector').click();
  await sleep(500);
  const dropdownVisible = await page.locator('.ant-select-dropdown:visible').count();
  ok('上级部门下拉打开', dropdownVisible > 0, `dropdowns=${dropdownVisible}`);
  const ddText = await page.locator('.ant-select-dropdown:visible').first().innerText().catch(() => '');
  ok('下拉含平台根节点「庆柬云」', /庆柬云/.test(ddText), ddText.slice(0, 160));
  const ddSvg = await page.locator('.ant-select-dropdown:visible .ant-select-tree-switcher svg').count();
  ok('下拉树 switcher 为 chevron SVG', ddSvg > 0, `svg=${ddSvg}`);
  await page.keyboard.press('Escape');
  await sleep(300);

  /* ===== 5) 联系电话下拉含员工手机号 ===== */
  console.log('\n===== 联系电话组合框候选 =====');
  // 重新打开抽屉，避免前段关闭下拉时 antd 连带关闭抽屉造成状态污染
  if (await drawer.isVisible().catch(() => false)) {
    await drawer.locator('.ant-drawer-close').click().catch(() => {});
    await sleep(300);
  }
  await page.getByRole('button', { name: /新建部门/ }).first().click();
  await sleep(600);
  const drawer2 = page.locator('.ant-drawer').last();
  const phoneInput = drawer2.locator('input#phone');
  await phoneInput.scrollIntoViewIfNeeded().catch(() => {});
  await phoneInput.click({ force: true });
  await sleep(600);
  const phoneDd = await page.locator('.ant-select-dropdown:visible').last().innerText().catch(() => '');
  ok('联系电话下拉出现候选', phoneDd.trim().length > 0, phoneDd.slice(0, 200));
  const hasPhone = /(1[3-9]\d{9})|（.*·.*）/.test(phoneDd);
  ok('联系电话候选来自员工手机号', hasPhone, phoneDd.slice(0, 200));

  await page.screenshot({ path: 'shots/_e2e_dept_tree_v2_form.png', fullPage: false }).catch(() => {});
  console.log(`\n==== RESULT pass=${pass} fail=${fail} ====`);
  if (fail > 0) process.exitCode = 1;
} catch (e) {
  fail++;
  console.error('  EXCEPTION', e?.message || e);
  console.log(`\n==== RESULT pass=${pass} fail=${fail} ====`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
