/** 展开「查看进度」并截图，校验 状态链图标化 / 6px 间距 / 三块标题底色。 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, '../apps/server/package.json'));
const puppeteer = require('puppeteer-core');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SHOT_DIR = path.join(__dirname, '../shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const isolatedPage = async (browser) => {
  const ctx = await browser.createBrowserContext();
  return { ctx, page: await ctx.newPage() };
};

const login = async (page, base, account, password, prefilled = false) => {
  await page.goto(`${base}/login`, { waitUntil: 'networkidle2', timeout: 60000 });
  await new Promise((r) => setTimeout(r, 700));
  if (!prefilled) {
    const inputs = await page.$$('form input');
    const setVal = (h, v) =>
      h.evaluate((el, val) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }, v);
    if (inputs.length >= 2) {
      await setVal(inputs[0], account);
      await setVal(inputs[1], password);
    }
  }
  await page.evaluate(() => document.querySelector('button[type="submit"]')?.click());
  await new Promise((r) => setTimeout(r, 3500));
};

const clickViewProgress = async (page) => {
  // web 端按钮 / 运营端按钮都含「查看进度」
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => (b.innerText || '').includes('查看进度'));
    btn?.click();
  });
  await new Promise((r) => setTimeout(r, 1200));
};

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  defaultViewport: { width: 1600, height: 1400 },
});

try {
  // ── web 端 服务商视角 ──
  console.log('web SP 视角：展开详情截图');
  {
    const { ctx, page } = await isolatedPage(browser);
    await login(page, 'http://localhost:5173', '13800000001', 'dev123456');
    await page.goto('http://localhost:5173/user/apply', { waitUntil: 'networkidle2' });
    await new Promise((r) => setTimeout(r, 2400));
    await clickViewProgress(page);
    await page.screenshot({ path: path.join(SHOT_DIR, 'apply-web-sp-expanded.png'), fullPage: false });
    await ctx.close();
  }

  // ── 运营端 服务商视角（顶栏切视角 + 对象检索） ──
  console.log('admin 服务商视角：展开详情截图');
  {
    const { ctx, page } = await isolatedPage(browser);
    await login(page, 'http://localhost:5174', '13800000002', 'dev123456', true);
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('header button')].find((b) => b.innerText.trim() === '服务商视角');
      btn?.click();
    });
    await new Promise((r) => setTimeout(r, 2200));
    const keyword = '天山雄鹰金牌服务商';
    const input = await page.evaluateHandle(() => {
      const ph = [...document.querySelectorAll('.ant-select-selection-placeholder')].find((s) =>
        (s.textContent ?? '').includes('后点'),
      );
      return ph?.closest('.ant-select')?.querySelector('input') ?? null;
    });
    if (input.asElement()) {
      await input.asElement().evaluate((node, kw) => {
        node.focus();
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(node, kw);
        node.dispatchEvent(new Event('input', { bubbles: true }));
      }, keyword);
      await new Promise((r) => setTimeout(r, 300));
      await page.evaluate(() => {
        const btn = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === '检索');
        btn?.click();
      });
      try {
        await page.waitForSelector('.ant-select-item-option', { timeout: 15000 });
      } catch {}
      const opts = await page.$$('.ant-select-item-option');
      for (const o of opts) {
        const text = (await o.evaluate((n) => n.innerText.trim())) || '';
        if (text.includes(keyword)) {
          await o.evaluate((node) => {
            node.scrollIntoView({ block: 'center' });
            node.click();
          });
          break;
        }
      }
    }
    await new Promise((r) => setTimeout(r, 2500));
    await page.evaluate(() => {
      const item = document.querySelector('[data-menu="sp/qualification-apply"]');
      item?.click();
    });
    await new Promise((r) => setTimeout(r, 3000));
    await clickViewProgress(page);
    await page.screenshot({ path: path.join(SHOT_DIR, 'apply-admin-sp-expanded.png'), fullPage: false });
    await ctx.close();
  }
} finally {
  await browser.close();
}
console.log('done');
