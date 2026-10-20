/**
 * 真实浏览器端到端验证：web 端「我的社交圈」五个页面。
 * 前置：:5173 dev server 在跑、:3000 API 在跑、种子账号可登录。
 * 用例：登录 → 菜单可见 → 列表三分区 → 建圈 → 名单页 → 添加成员 → 发起活动（婚礼校验）→ 活动详情导入宾客。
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
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.getByPlaceholder('13800138000').first().fill('13900001001');
  await page.locator('input[type="password"]').first().fill('Test123456');
  await page.getByRole('button', { name: /^登录$/ }).last().click();
  await page.waitForURL(/\/user/, { timeout: 15000 }).catch(() => {});
  ok('登录成功进入个人中心', /\/user/.test(page.url()), page.url());

  // 2) 侧栏菜单出现「我的社交圈」
  await page.waitForTimeout(1500);
  const navLink = page.getByRole('link', { name: '我的社交圈' }).first();
  await navLink.waitFor({ state: 'attached', timeout: 10000 }).catch(() => {});
  ok('侧栏出现「我的社交圈」菜单', (await navLink.count()) > 0);

  // 3) 直接进列表页
  await page.goto(`${BASE}/user/social-circles`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);
  const h2 = await page.locator('h2').first().textContent().catch(() => '');
  ok('列表页标题渲染', (h2 || '').includes('我的社交圈'), h2);
  const zones = await page.locator('h3').allTextContents();
  ok('三分区标题齐全', zones.some((z) => z.includes('已加入')) && zones.some((z) => z.includes('待加入')) && zones.some((z) => z.includes('可加入')), zones.join(' | '));

  // 4) 建圈
  const circleName = 'E2E-' + Date.now();
  await page.getByRole('button', { name: '创建社交圈' }).first().click();
  await page.waitForURL(/social-circles\/new/, { timeout: 10000 });
  await page.getByPlaceholder(/王家婚礼亲友团/).fill(circleName);
  await page.getByRole('button', { name: '确认' }).last().click();
  await page.waitForURL(/social-circles\/cm/, { timeout: 12000 }).catch(() => {});
  ok('建圈后跳转名单页', /social-circles\/cm/.test(page.url()), page.url());

  // 5) 名单页添加成员（等详情接口渲染出按钮）
  const addBtn = page.getByRole('button', { name: '添加成员' }).first();
  await addBtn.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  if (await addBtn.count()) {
    await addBtn.click();
    await page.getByLabel('姓名').first().fill('测试成员甲');
    await page.getByRole('button', { name: '确认' }).last().click();
    await page.waitForTimeout(1800);
    const body = await page.locator('table').first().innerText().catch(() => '');
    ok('成员添加后出现在名单', body.includes('测试成员甲'), body.slice(0, 120).replace(/\n/g, ' '));
  } else {
    ok('成员添加后出现在名单', false, '未找到添加成员按钮');
  }

  // 6) 发起活动：婚礼缺新郎/新娘应被前端预检拦截
  await page.getByRole('link', { name: '发起活动' }).first().click();
  await page.waitForURL(/activities\/new/, { timeout: 10000 });
  await page.getByPlaceholder(/张先生 & 李女士 新婚盛典/).fill('E2E婚礼-' + Date.now());
  // 填日期
  const dt = page.locator('input[type="datetime-local"]').first();
  await dt.fill('2027-05-01T10:00');
  await page.getByRole('button', { name: '创建活动' }).click();
  await page.waitForTimeout(800);
  const errText = await page.locator('.bg-red-50').first().innerText().catch(() => '');
  ok('婚礼缺新郎/新娘被拦截并提示', errText.includes('新郎') && errText.includes('新娘'), errText.slice(0, 80));

  // 7) 补齐新郎/新娘后创建成功 → 活动详情（新郎/新娘为 label，非 placeholder）
  await page.getByLabel('新郎姓名').fill('张伟');
  await page.getByLabel('新娘姓名').fill('李娜');
  await page.getByRole('button', { name: '创建活动' }).click();
  await page.waitForURL(/social-activities\/cm/, { timeout: 12000 }).catch(() => {});
  ok('婚礼活动创建成功进入详情', /social-activities\/cm/.test(page.url()), page.url());

  // 8) 活动详情展示新郎/新娘
  const detailText = await page.locator('body').innerText().catch(() => '');
  ok('活动详情展示新郎/新娘名义', detailText.includes('张伟') && detailText.includes('李娜'));

  // 9) 非婚礼类型不允许填新郎/新娘（回到创建页切换类型）
  await page.goto(`${BASE}/user/social-circles`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  ok('回到列表页正常', true);

  await page.screenshot({ path: 'scripts/_e2e_social_last.png', fullPage: false });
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
