/* 探针：admin 端 localStorage 切英文是否生效；dump 真实 DOM 供定位参考 */
import { chromium } from 'playwright';

const ADMIN = 'http://localhost:5174';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('[pageerror]', e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.error('[console.error]', m.text().slice(0, 200)); });

  await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle' });
  await sleep(800);
  await page.locator('#account').fill('13800000002');
  await page.locator('#password').fill('dev123456');
  await page.getByRole('button', { name: /登\s*录/ }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 }).catch(() => {});
  await sleep(1500);

  console.log('== 登录后 localStorage ==');
  console.log(await page.evaluate(() => JSON.stringify(Object.keys(localStorage).map((k) => [k, String(localStorage.getItem(k)).slice(0, 60)]))));

  // 方式1：localStorage 设置后 reload
  await page.evaluate(() => localStorage.setItem('admin-lang', 'en'));
  await page.goto(`${ADMIN}/user/social-circles/new`, { waitUntil: 'networkidle' });
  await sleep(2500);
  const probe1 = await page.evaluate(() => {
    const sel = document.querySelector('.ant-select-selection-item');
    const body = document.body.textContent ?? '';
    return {
      lsAdminLang: localStorage.getItem('admin-lang'),
      selectShows: sel?.textContent?.trim(),
      hasActivityDesign: body.includes('Activity Design'),
      hasHuodong: body.includes('活动设计'),
      hasCollectable: body.includes('Collectable fields'),
      hasKecaiji: body.includes('可采集字段'),
      hasSelectAll: body.includes('Select all'),
      hasGuestView: body.includes("Guest's view"),
      hasBinke: body.includes('宾客填写视角'),
      url: location.pathname,
    };
  });
  console.log('== 方式1 localStorage+reload ==');
  console.log(JSON.stringify(probe1, null, 1));
  await page.screenshot({ path: 'scripts/_qa_activity_design/R2-F1b_probe_localstorage.png', fullPage: true });

  // 方式2：UI 切换器
  await page.evaluate(() => localStorage.setItem('admin-lang', 'zh-CN'));
  await page.reload({ waitUntil: 'networkidle' });
  await sleep(2000);
  const sel2 = page.locator('.ant-select').filter({ hasText: '简体中文' }).first();
  console.log('UI 方式：select count =', await sel2.count());
  await sel2.click();
  await sleep(800);
  const itemEn = page.locator('.ant-select-item-option', { hasText: 'English' });
  console.log('UI 方式：English option count =', await itemEn.count());
  await itemEn.first().click();
  await sleep(2500);
  const probe2 = await page.evaluate(() => {
    const sel = document.querySelector('.ant-select-selection-item');
    const body = document.body.textContent ?? '';
    return {
      lsAdminLang: localStorage.getItem('admin-lang'),
      selectShows: sel?.textContent?.trim(),
      hasActivityDesign: body.includes('Activity Design'),
      hasHuodong: body.includes('活动设计'),
      hasCollectable: body.includes('Collectable fields'),
      hasKecaiji: body.includes('可采集字段'),
      hasSelectAll: body.includes('Select all'),
      hasClear: Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.trim() === 'Clear'),
      hasQingkong: Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.trim() === '清空'),
      hasGuestView: body.includes("Guest's view"),
      hasBinke: body.includes('宾客填写视角'),
      hasRequired: body.includes('Required'),
      hasBizhen: body.includes('必填'),
      badge: Array.from(document.querySelectorAll('span')).find((x) => /\d+ selected/.test(x.textContent ?? ''))?.textContent?.trim() ?? null,
      url: location.pathname,
    };
  });
  console.log('== 方式2 UI 切换 = ');
  console.log(JSON.stringify(probe2, null, 1));
  await page.screenshot({ path: 'scripts/_qa_activity_design/R2-F1c_probe_ui_switch.png', fullPage: true });

  await browser.close();
})().catch((e) => { console.error('probe error:', e); process.exit(1); });
