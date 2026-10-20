/* 探针2：admin UI 切英文后 reload 是否保持；web 端 localStorage 方式是否生效 */
import { chromium } from 'playwright';

const ADMIN = 'http://localhost:5174';
const WEB = 'http://localhost:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({ headless: true });

  /* ── admin：UI 切英文 → reload → 是否保持 ── */
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle' });
  await sleep(800);
  await page.locator('#account').fill('13800000002');
  await page.locator('#password').fill('dev123456');
  await page.getByRole('button', { name: /登\s*录/ }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 }).catch(() => {});
  await sleep(1500);
  await page.goto(`${ADMIN}/user/social-circles/new`, { waitUntil: 'networkidle' });
  await sleep(2000);

  // UI 切英文
  await page.locator('.ant-select').filter({ hasText: '简体中文' }).first().click();
  await sleep(600);
  await page.locator('.ant-select-item-option', { hasText: 'English' }).first().click();
  await sleep(2000);
  const afterSwitch = await page.evaluate(() => ({
    ls: localStorage.getItem('admin-lang'),
    sel: document.querySelector('.ant-select-selection-item')?.textContent?.trim(),
    en: (document.body.textContent ?? '').includes('Activity Design'),
  }));
  console.log('admin UI 切换后:', JSON.stringify(afterSwitch));

  // reload 后
  await page.reload({ waitUntil: 'networkidle' });
  await sleep(2500);
  const afterReload = await page.evaluate(() => ({
    ls: localStorage.getItem('admin-lang'),
    sel: document.querySelector('.ant-select-selection-item')?.textContent?.trim(),
    en: (document.body.textContent ?? '').includes('Activity Design'),
  }));
  console.log('admin reload 后:', JSON.stringify(afterReload));
  await ctx.close();

  /* ── web：localStorage i18nextLng=en 是否生效 ── */
  const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const p2 = await ctx2.newPage();
  await p2.goto(`${WEB}/login`, { waitUntil: 'networkidle' });
  await sleep(800);
  await p2.locator('input[type="tel"]').first().fill('13900001001');
  await p2.locator('input[type="password"]').first().fill('Test123456');
  await p2.locator('button[type="submit"]').first().click();
  await p2.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 }).catch(() => {});
  await sleep(1000);
  const lsBefore = await p2.evaluate(() => Object.keys(localStorage).filter((k) => /lang|i18n/i.test(k)).map((k) => [k, localStorage.getItem(k)]));
  console.log('web 登录后 lang 相关 ls:', JSON.stringify(lsBefore));
  await p2.evaluate(() => localStorage.setItem('i18nextLng', 'en'));
  await p2.goto(`${WEB}/user/social-circles/new`, { waitUntil: 'networkidle' });
  await sleep(2500);
  const webProbe = await p2.evaluate(() => ({
    ls: localStorage.getItem('i18nextLng'),
    en: (document.body.textContent ?? '').includes('Activity Design'),
    zh: (document.body.textContent ?? '').includes('活动设计'),
  }));
  console.log('web localStorage+goto:', JSON.stringify(webProbe));
  await ctx2.close();

  await browser.close();
})().catch((e) => { console.error('probe2 error:', e); process.exit(1); });
