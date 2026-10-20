/**
 * 真实浏览器端到端验证：运营端「我的社交圈」五个页面（ADMIN 用户视角）。
 * 前置：:5174 dev server 在跑、:3000 API 在跑、ADMIN 账号可登录。
 */
const { chromium } = require('C:\\Users\\Administrator\\.workbuddy\\binaries\\node\\workspace\\node_modules\\playwright');

const BASE = 'http://localhost:5174';
const results = [];
function ok(name, pass, extra) {
  results.push({ name, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${extra ? '  → ' + extra : ''}`);
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => consoleErrors.push('PAGEERROR: ' + e.message.slice(0, 200)));

  // 1) 登录运营端
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.getByPlaceholder('管理员手机号').fill('13800000002');
  await page.locator('input[type="password"]').first().fill('dev123456');
  await page.getByRole('button', { name: /登 录/ }).last().click();
  await page.waitForTimeout(4000);
  ok('登录运营端', !/\/login/.test(page.url()), page.url());

  // 2) 列表页（ADMIN 自身视角 → 写按钮可见；分区加载需等待）
  await page.goto(`${BASE}/user/social-circles`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3500);
  const h2 = await page.locator('h2').first().textContent().catch(() => '');
  ok('运营端列表页标题渲染', (h2 || '').includes('我的社交圈'), h2);
  const h3s = await page.locator('h3').allTextContents();
  ok('三分区标题齐全', h3s.some((z) => z.includes('已加入')) && h3s.some((z) => z.includes('可加入')), h3s.join(' | ').slice(0, 80));
  const errBar = await page.locator('div').filter({ hasText: /操作失败|加载失败/ }).count();
  ok('无错误反馈条', errBar === 0);

  // 3) 建圈（ADMIN 用户视角无 subject 时为自己；这里只验证页面可提交）
  const circleName = 'ADMIN-E2E-' + Date.now();
  await page.goto(`${BASE}/user/social-circles/new`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  await page.getByPlaceholder('如：王家婚礼亲友团').fill(circleName);
  await page.getByRole('button', { name: '确认' }).last().click();
  await page.waitForTimeout(2000);
  const url3 = page.url();
  ok('建圈后跳转名单页', /social-circles\/cm/.test(url3), url3);

  // 等详情加载完成（发起活动按钮仅在详情拉取后渲染；避免写按钮查找竞态）
  await page.waitForSelector("button:has-text('发起活动')", { timeout: 15000 }).catch(() => {});

  // 4) 名单页渲染 + 添加成员
  const addBtn = page.getByRole('button', { name: '添加成员' }).first();
  await addBtn.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
  if (await addBtn.count()) {
    await addBtn.click();
    await page.waitForTimeout(800);
    // 排除顶栏 antd Select 搜索框（role=combobox）与敏感列勾选框（type=checkbox），定位弹窗内首个文本输入框（姓名）
    await page.locator('input:visible:not([role="combobox"]):not([type="checkbox"])').first().fill('运营端成员甲');
    await page.getByRole('button', { name: '确认' }).last().click();
    await page.waitForTimeout(2000);
    const body = await page.locator('table').first().innerText().catch(() => '');
    ok('运营端成员添加成功', body.includes('运营端成员甲'), body.slice(0, 100).replace(/\n/g, ' '));
  } else {
    ok('运营端成员添加成功', false, '未找到添加成员按钮');
  }

  // 5) 发起活动（婚礼校验）
  await page.getByRole('button', { name: '发起活动' }).first().click({ force: true });
  await page.waitForURL(/activities\/new/, { timeout: 10000 });
  await page.waitForTimeout(800);
  await page.getByPlaceholder('如：张先生 & 李女士 新婚盛典').fill('ADMIN-E2E婚礼');
  await page.locator('input[type="datetime-local"]').first().fill('2027-05-01T10:00');
  await page.getByRole('button', { name: '创建活动' }).click();
  await page.waitForTimeout(800);
  const errText = await page.locator('div').filter({ hasText: '婚礼活动必须同时填写新郎与新娘姓名' }).count();
  ok('婚礼缺新郎/新娘被拦截', errText > 0);

  // 6) 补齐后创建（groomName/brideName 为无 type 属性的文本输入框）
  const textInputs = page.locator('input:not([type])');
  await textInputs.nth(1).fill('管理员新郎');
  await textInputs.nth(2).fill('管理员新娘');
  await page.getByRole('button', { name: '创建活动' }).click();
  await page.waitForTimeout(2500);
  ok('运营端婚礼活动创建成功', /social-activities\/cm/.test(page.url()), page.url());

  await page.screenshot({ path: 'scripts/_e2e_admin_social_last.png' });
  await browser.close();

  const failed = results.filter((r) => !r.pass);
  console.log('\n==== 汇总 ====');
  console.log(`total=${results.length} pass=${results.length - failed.length} fail=${failed.length}`);
  console.log('console errors:', consoleErrors.length ? JSON.stringify(consoleErrors.slice(0, 5)) : 'none');
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
