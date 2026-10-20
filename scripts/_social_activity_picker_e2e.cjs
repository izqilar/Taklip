/**
 * 真实浏览器端到端验证：web 端「发起活动」页内嵌的社交圈多源人员选取器（下一轮衔接）。
 * 用例：登录 → 进发起活动页 → 填表单(非婚礼) → 打开多源选取 → 选来源+人员 → 确认
 *      → 创建活动 → 详情页宾客表包含该成员。
 * 前置：:5173 / :3000 在跑；种子账号 13900001001 / Test123456。
 */
const { chromium } = require('C:\\Users\\Administrator\\.workbuddy\\binaries\\node\\workspace\\node_modules\\playwright');

const WEB = 'http://localhost:5173';
const API = 'http://localhost:3000/api';
const results = [];
function ok(name, pass, extra) {
  results.push({ name, pass, extra });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${extra ? '  → ' + extra : ''}`);
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => consoleErrors.push('PAGEERROR: ' + e.message.slice(0, 200)));

  // 取一个 circleId 用于路由
  const loginRes = await fetch(`${API}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account: '13900001001', password: 'Test123456' }),
  });
  const tok = await loginRes.json();
  const srcRes = await fetch(`${API}/social-circles/picker-sources`, { headers: { Authorization: 'Bearer ' + tok.accessToken } });
  const src = await srcRes.json();
  const circleId = (src.circlesJoined && src.circlesJoined[0] && src.circlesJoined[0].id)
    || (src.circlesOwned && src.circlesOwned[0] && src.circlesOwned[0].id) || '';
  ok('取得 circleId 用于路由', !!circleId, circleId);

  // 1) 登录
  await page.goto(`${WEB}/login`, { waitUntil: 'domcontentloaded' });
  await page.getByPlaceholder('13800138000').first().fill('13900001001');
  await page.locator('input[type="password"]').first().fill('Test123456');
  await page.getByRole('button', { name: /^登录$/ }).last().click();
  await page.waitForURL(/\/user/, { timeout: 15000 }).catch(() => {});
  ok('登录成功', /\/user/.test(page.url()), page.url());

  // 2) 进发起活动页
  await page.goto(`${WEB}/user/social-circles/${circleId}/activities/new`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);

  // 3) 填表：标题 + 类型(选非婚礼) + 日期
  await page.getByPlaceholder(/张先生 & 李女士 新婚盛典/).fill('E2E活动多源-' + Date.now());
  await page.locator('label:has-text("活动类型") select').selectOption('PARTY');
  await page.locator('input[type="datetime-local"]').first().fill('2027-06-01T10:00');
  await page.waitForTimeout(300);

  // 4) 打开多源选取弹窗
  const openBtn = page.getByRole('button', { name: /从社交圈 \/ 名单一键选取/ });
  await openBtn.waitFor({ state: 'visible', timeout: 8000 });
  await openBtn.click();
  await page.waitForTimeout(800);
  const pickTitle = await page.getByRole('heading', { name: '选取人员' }).count();
  ok('多源选取弹窗打开', pickTitle > 0);

  // 5) 勾选第一个来源
  const firstSource = page.locator('label input[type="checkbox"]').first();
  await firstSource.waitFor({ state: 'visible', timeout: 8000 });
  await firstSource.check();

  // 6) 等待人员表载入并勾选第一个人员
  const firstRow = page.locator('table tbody tr').first();
  await firstRow.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  const rowCount = await page.locator('table tbody tr').count();
  ok('来源载入后人员表有数据', rowCount > 0, 'rows=' + rowCount);
  const pickedName = ((await firstRow.locator('td').nth(1).innerText().catch(() => '')) || '').trim();

  await firstRow.locator('input[type="checkbox"]').check();
  // 7) 确认选取
  await page.getByRole('button', { name: '确认选择' }).click();
  await page.waitForTimeout(600);

  // 8) 确认后页面出现已选人员 chip
  const chip = page.getByText(pickedName, { exact: false }).first();
  ok('确认后页面出现已选人员', (await chip.count()) > 0, 'name=' + pickedName);

  // 9) 创建活动
  await page.getByRole('button', { name: '创建活动' }).last().click();
  await page.waitForURL(/social-activities\/.*/, { timeout: 12000 }).catch(() => {});
  ok('创建后跳转活动详情', /social-activities\//.test(page.url()), page.url());

  // 10) 详情页宾客表包含该成员
  if (/social-activities\//.test(page.url())) {
    await page.waitForTimeout(1800);
    const body = await page.locator('body').innerText().catch(() => '');
    ok('活动详情含导入的宾客', body.includes(pickedName), pickedName);
  } else {
    ok('活动详情含导入的宾客', false, '未跳转');
  }

  await page.screenshot({ path: 'scripts/_e2e_activity_picker_last.png', fullPage: false });
  await browser.close();

  const failed = results.filter((r) => !r.pass);
  console.log('\n==== 汇总 ====');
  console.log(`total=${results.length} pass=${results.length - failed.length} fail=${failed.length}`);
  console.log(consoleErrors.length ? 'console errors: ' + JSON.stringify(consoleErrors.slice(0, 5)) : 'console errors: none');
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
