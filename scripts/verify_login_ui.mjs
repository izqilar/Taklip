/**
 * 前端登录错误提示真机验证（puppeteer-core + 系统 Chrome）
 *
 * 用法：node scripts/verify_login_ui.mjs [account] [password] [截图名]
 *   node scripts/verify_login_ui.mjs 13900006473 dev123456 ui-login-disabled
 *
 * 验证点（2026-10-30 修复）：
 *   - 服务端返回 code=ACCOUNT_DISABLED 时，Web 端必须显示「账户已被停用…」
 *     而不是笼统的「登录失败，请检查手机号和密码」（历史误导性提示）；
 *   - 服务端返回 code=ACCOUNT_OR_PASSWORD_INVALID 时，仍显示原「检查手机号和密码」文案（不回归）。
 *
 * 依赖：puppeteer-core（apps/server 依赖）+ 本机 Chrome。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, '../apps/server/package.json'));
const puppeteer = require('puppeteer-core');

const [, , account = '13900006473', password = 'dev123456', shot = 'ui-login'] = process.argv;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const WEB = process.env.WEB_BASE || 'http://localhost:5173';
const SHOT_DIR = path.join(__dirname, '../shots');

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 900, height: 900, deviceScaleFactor: 2 });

  // 抓取 /api/auth 请求与响应，定位失败原因的真实来源
  const netLog = [];
  page.on('response', async (res) => {
    const u = res.url();
    if (u.includes('/api/auth/')) {
      let body = '';
      try { body = await res.text(); } catch { /* ignore */ }
      netLog.push({ url: u.replace(/^https?:\/\/[^/]+/, ''), status: res.status(), body: body.slice(0, 300) });
    }
  });

  await page.goto(`${WEB}/login`, { waitUntil: 'networkidle2', timeout: 30000 });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'networkidle2' });

  // 默认标识类型为 phone，直接填手机号 + 密码
  const inputs = await page.$$('input');
  await inputs[0].type(account);
  await inputs[1].type(password);
  await (await page.$$('button[type="submit"]'))[0].click();

  await page
    .waitForFunction(() => !!document.querySelector('.bg-red-900\\/40'), { timeout: 15000 })
    .catch(() => console.log('!! 15s 内未出现错误提示框'));

  const uiText = await page.evaluate(() => {
    const el = document.querySelector('.bg-red-900\\/40');
    return el ? el.textContent.trim() : '(无错误提示框)';
  });

  console.log('=== 前端页面实际显示的提示 ===');
  console.log('  ', uiText);
  console.log('\n=== 触发的 /api/auth 请求 ===');
  for (const n of netLog) console.log('  ', n.status, n.url, '=>', n.body);

  await page.screenshot({ path: path.join(SHOT_DIR, `${shot}.png`) });
  console.log(`\n截图: shots/${shot}.png`);
} finally {
  await browser.close();
}
