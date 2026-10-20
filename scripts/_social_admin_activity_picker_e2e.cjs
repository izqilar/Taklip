/**
 * 真实浏览器端到端验证：admin 端「发起活动」页内嵌的社交圈多源人员选取器（下一轮衔接）。
 * 用例：登录(ADMIN) → 进发起活动页 → 填表(非婚礼) → 打开多源选取 → 选来源+人员 → 确认
 *      → 创建活动 → 详情页宾客表包含该成员。
 * 前置：:5174 / :3000 在跑；ADMIN 账号 13800000002 / dev123456。
 */
const { chromium } = require('C:\\Users\\Administrator\\.workbuddy\\binaries\\node\\workspace\\node_modules\\playwright');

const ADMIN = 'http://localhost:5174';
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

  // 取一个 circleId 用于路由（ADMIN 视角，ADMIN 自有圈充足）
  const loginRes = await fetch(`${API}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account: '13800000002', password: 'dev123456' }),
  });
  const tok = await loginRes.json();
  const srcRes = await fetch(`${API}/social-circles/picker-sources`, { headers: { Authorization: 'Bearer ' + tok.accessToken } });
  const src = await srcRes.json();
  const circleId = (src.circlesOwned && src.circlesOwned[0] && src.circlesOwned[0].id)
    || (src.circlesJoined && src.circlesJoined[0] && src.circlesJoined[0].id) || '';
  ok('取得 circleId 用于路由', !!circleId, circleId);

  // 1) 登录 admin
  await page.goto(`${ADMIN}/login`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  await page.getByPlaceholder(/管理员手机号|手机号|账号/).first().fill('13800000002');
  await page.locator('input[type="password"]').first().fill('dev123456');
  await page.getByRole('button', { name: /登\s*录/ }).last().click();
  await page.waitForTimeout(3500);
  ok('登录后进入后台', page.url() !== `${ADMIN}/login`, page.url());

  // 2) 进发起活动页
  await page.goto(`${ADMIN}/user/social-circles/${circleId}/activities/new`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1800);

  // 3) 填表：标题 + 类型(选非婚礼) + 日期
  await page.getByPlaceholder(/新婚盛典|如：/).first().fill('ADMIN-E2E活动-' + Date.now());
  await page.getByLabel('活动类型').selectOption('PARTY');
  await page.locator('input[type="datetime-local"]').first().fill('2027-06-01T10:00');
  await page.waitForTimeout(300);

  // 4) 打开多源选取弹窗
  const openBtn = page.getByRole('button', { name: /从社交圈 \/ 名单一键选取/ });
  await openBtn.waitFor({ state: 'visible', timeout: 8000 });
  await openBtn.click();
  await page.waitForTimeout(800);

  // 5) 勾选第一个来源
  const firstSource = page.locator('label input[type="checkbox"]').first();
  await firstSource.waitFor({ state: 'visible', timeout: 8000 });
  await firstSource.check();
  const firstRow = page.locator('table tbody tr').first();
  await firstRow.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  const rowCount = await page.locator('table tbody tr').count();
  ok('来源载入后人员表有数据', rowCount > 0, 'rows=' + rowCount);
  const pickedName = ((await firstRow.locator('td').nth(1).innerText().catch(() => '')) || '').trim();

  await firstRow.locator('input[type="checkbox"]').check();
  // 6) 确认选取
  await page.getByRole('button', { name: '确认选择' }).click();
  await page.waitForTimeout(600);
  const chip = page.getByText(pickedName, { exact: false }).first();
  ok('确认后页面出现已选人员', (await chip.count()) > 0, 'name=' + pickedName);

  // 7) 创建活动
  await page.getByRole('button', { name: '创建活动' }).last().click();
  await page.waitForURL(/social-activities\//, { timeout: 12000 }).catch(() => {});
  ok('创建后跳转活动详情', /social-activities\//.test(page.url()), page.url());

  // 8) 详情页含导入宾客
  if (/social-activities\//.test(page.url())) {
    await page.waitForTimeout(1800);
    const body = await page.locator('body').innerText().catch(() => '');
    ok('活动详情含导入的宾客', body.includes(pickedName), pickedName);
  } else {
    ok('活动详情含导入的宾客', false, '未跳转');
  }

  await page.screenshot({ path: 'scripts/_e2e_admin_activity_picker_last.png', fullPage: false });
  await browser.close();

  const failed = results.filter((r) => !r.pass);
  console.log('\n==== 汇总 ====');
  console.log(`total=${results.length} pass=${results.length - failed.length} fail=${failed.length}`);
  console.log(consoleErrors.length ? 'console errors: ' + JSON.stringify(consoleErrors.slice(0, 5)) : 'console errors: none');
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
