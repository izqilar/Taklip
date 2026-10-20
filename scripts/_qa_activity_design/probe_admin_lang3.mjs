/* 探针3：admin 会话内不刷新页面重新挂载创建页的两种机制
 * A. page.goBack() + goForward()（SPA 历史导航）
 * B. UI 语言切换 en→zh→en（CollectFieldDesigner effect 依赖 tt，语言变化重跑 effect 重取）
 * 观察：URL 是否回到创建页、/console/placeholders 请求是否重新发出、语言是否保持
 */
import { chromium } from 'playwright';

const ADMIN = 'http://localhost:5174';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  let phCount = 0;
  page.on('request', (r) => { if (r.url().includes('/console/placeholders')) phCount++; });

  await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle' });
  await sleep(800);
  await page.locator('#account').fill('13800000002');
  await page.locator('#password').fill('dev123456');
  await page.getByRole('button', { name: /登\s*录/ }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 }).catch(() => {});
  await sleep(1500);
  await page.goto(`${ADMIN}/user/social-circles/new`, { waitUntil: 'networkidle' });
  await sleep(2500);
  const langSwitch = async (to) => {
    const cur = to === 'en' ? '简体中文' : 'English';
    await page.locator('.ant-select').filter({ hasText: cur }).first().click();
    await sleep(700);
    await page.locator('.ant-select-item-option', { hasText: to === 'en' ? 'English' : '简体中文' }).first().click();
    await sleep(2000);
  };
  await langSwitch('en');
  console.log('初始: phCount =', phCount, 'url =', page.url());

  // 机制 A：goBack + goForward
  const before = phCount;
  await page.goBack();
  await sleep(1500);
  const midUrl = page.url();
  await page.goForward();
  await sleep(2500);
  const afterUrl = page.url();
  const langA = await page.evaluate(() => document.querySelector('.ant-select-selection-item')?.textContent?.trim());
  const designA = await page.evaluate(() => (document.body.textContent ?? '').includes('Activity Design'));
  console.log(`机制A goBack/forward: phCount ${before}→${phCount} midUrl=${midUrl} afterUrl=${afterUrl} lang=${langA} enDesign=${designA}`);

  // 机制 B：语言切换 en→zh→en
  const before2 = phCount;
  await langSwitch('zh');
  await langSwitch('en');
  const after2 = phCount;
  const langB = await page.evaluate(() => document.querySelector('.ant-select-selection-item')?.textContent?.trim());
  const designB = await page.evaluate(() => (document.body.textContent ?? '').includes('Activity Design'));
  console.log(`机制B langToggle: phCount ${before2}→${after2} lang=${langB} enDesign=${designB}`);

  await browser.close();
})().catch((e) => { console.error('probe3 error:', e); process.exit(1); });
