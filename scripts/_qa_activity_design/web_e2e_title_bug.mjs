/**
 * QA 独立验收 · A 组补充：勾选「称谓」提交的真机探测（怀疑 buildCollectDefs 未设 autoFrom 导致 400）
 * 运行：node scripts/_qa_activity_design/web_e2e_title_bug.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const SHOT = 'scripts/_qa_activity_design';
fs.mkdirSync(SHOT, { recursive: true });
const BASE = 'http://localhost:5173';

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();

  let postBody = null;
  page.on('request', (req) => {
    if (req.url().includes('/api/social-circles') && req.method() === 'POST') {
      postBody = req.postData();
    }
  });

  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.locator('input[type="tel"]').first().fill('13900001001');
  await page.locator('input[type="password"]').first().fill('Test123456');
  await page.locator('button[type="submit"]').first().click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);

  await page.goto(`${BASE}/user/social-circles/new`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);

  // 勾选：称谓 + 性别 + 手机号（姓名默认锁定）
  for (const name of ['称谓', '性别', '手机号']) {
    await page.locator('label:has(input[type="checkbox"])', { hasText: name }).first().click();
    await page.waitForTimeout(200);
  }
  await page.locator('input[type="text"], input:not([type])').first().fill('QA称谓提交探测');
  await page.screenshot({ path: `${SHOT}/A08_title_selected.png`, fullPage: true });

  await page.getByRole('button', { name: '确认' }).click();
  await page.waitForTimeout(3000);

  const url = page.url();
  const errBar = await page.evaluate(() => {
    const bar = Array.from(document.querySelectorAll('div')).find((d) => d.textContent?.includes('创建社交圈失败') || d.textContent?.includes('INVALID_PARAMS'));
    return bar?.textContent?.replace(/\s+/g, ' ').trim()?.slice(0, 300) ?? null;
  });
  await page.screenshot({ path: `${SHOT}/A09_title_submit_result.png`, fullPage: true });

  console.log('提交后 URL:', url);
  console.log('POST body:', postBody);
  console.log('页面错误条:', errBar);
  console.log('是否跳转到详情页:', /\/user\/social-circles\/[^/]+$/.test(url));

  await browser.close();
})().catch((e) => { console.error('脚本异常：', e); process.exit(1); });
