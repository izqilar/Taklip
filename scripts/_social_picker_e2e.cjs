/**
 * 真实浏览器端到端验证：web 端「创建社交圈」内嵌的社交圈多源人员选取弹窗（P4c）。
 * 前置：:5173 dev server 在跑、:3000 API 在跑、种子账号可登录（13900001001 / Test123456）。
 * 用例：登录 → 进创建页 → 打开多源选取 → 勾选来源(宾客名单) → 勾选人员 → 确认 → 名单页出现该成员。
 */
const { chromium } = require('C:\\Users\\Administrator\\.workbuddy\\binaries\\node\\workspace\\node_modules\\playwright');

const BASE = 'http://localhost:5173';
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
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200));
  });
  page.on('pageerror', (e) => consoleErrors.push('PAGEERROR: ' + e.message.slice(0, 200)));

  // 1) 登录
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.getByPlaceholder('13800138000').first().fill('13900001001');
  await page.locator('input[type="password"]').first().fill('Test123456');
  await page.getByRole('button', { name: /^登录$/ }).last().click();
  await page.waitForURL(/\/user/, { timeout: 15000 }).catch(() => {});
  ok('登录成功进入个人中心', /\/user/.test(page.url()), page.url());

  // 2) 进创建社交圈页
  await page.goto(`${BASE}/user/social-circles/new`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  await page.getByPlaceholder(/王家婚礼亲友团/).fill('E2E多源选取-' + Date.now());

  // 3) 打开多源人员选取弹窗
  const openBtn = page.getByRole('button', { name: /从社交圈 \/ 名单一键选取/ });
  await openBtn.waitFor({ state: 'visible', timeout: 8000 });
  await openBtn.click();
  await page.waitForTimeout(800);
  // 弹窗标题「选取人员」
  const pickTitle = await page.getByRole('heading', { name: '选取人员' }).count();
  ok('多源选取弹窗打开', pickTitle > 0);

  // 4) 勾选第一个来源（左侧 label 内的 checkbox = 来源；右侧人员行是 tr>td>input，不在 label 内）
  const firstSource = page.locator('label input[type="checkbox"]').first();
  await firstSource.waitFor({ state: 'visible', timeout: 8000 });
  await firstSource.check();

  // 5) 等待右侧人员表载入（取第一行姓名，用于后续断言）
  const firstRow = page.locator('table tbody tr').first();
  await firstRow.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  const rowCount = await page.locator('table tbody tr').count();
  ok('来源载入后人员表有数据', rowCount > 0, 'rows=' + rowCount);
  const pickedName = (await firstRow.locator('td').nth(1).innerText().catch(() => '')) || '';

  // 6) 勾选第一个人员
  await firstRow.locator('input[type="checkbox"]').check();
  // 7) 确认选取
  await page.getByRole('button', { name: '确认选择' }).click();
  await page.waitForTimeout(600);

  // 8) 弹窗关闭 + 出现已选人员 chip（chip 文案含姓名）
  const chip = page.getByText(pickedName.trim(), { exact: false }).first();
  ok('确认后页面出现已选人员', (await chip.count()) > 0, 'name=' + pickedName.trim());

  // 9) 创建社交圈
  await page.getByRole('button', { name: '确认' }).last().click();
  await page.waitForURL(/social-circles\/cm/, { timeout: 12000 }).catch(() => {});
  ok('建圈后跳转名单页', /social-circles\/cm/.test(page.url()), page.url());

  // 10) 名单页出现被选取的成员
  if (/social-circles\/cm/.test(page.url())) {
    await page.waitForTimeout(1500);
    const body = await page.locator('table').first().innerText().catch(() => '');
    ok('名单页包含多源选取的成员', body.includes(pickedName.trim()), pickedName.trim());
  } else {
    ok('名单页包含多源选取的成员', false, '未跳转');
  }

  await page.screenshot({ path: 'scripts/_e2e_picker_last.png', fullPage: false });
  await browser.close();

  const failed = results.filter((r) => !r.pass);
  console.log('\n==== 汇总 ====');
  console.log(`total=${results.length} pass=${results.length - failed.length} fail=${failed.length}`);
  if (consoleErrors.length) {
    console.log('console errors:', JSON.stringify(consoleErrors.slice(0, 5), null, 1));
  } else {
    console.log('console errors: none');
  }
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
