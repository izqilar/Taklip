/**
 * 找回密码页真机验证（puppeteer-core + 系统 Chrome）
 *
 * 用法：node scripts/verify_forgot_ui.mjs [identifier]
 *   node scripts/verify_forgot_ui.mjs 13900006473
 *
 * 验证点（2026-10-30 修复）：
 *   - 已停用账户（回收站软删除 / 服务商挂起）走忘记密码时，服务端**不发放**重置凭证，
 *     前端必须提示「未找到该账户，或该账户已被停用」并**停在第 1 步**；
 *     历史缺陷是照发凭证 → 显示「密码已重置」→ 但该账户仍登不上（虚假成功）。
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, '../apps/server/package.json'));
const puppeteer = require('puppeteer-core');

const [, , identifier = '13900006473', shot = 'ui-forgot'] = process.argv;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const WEB = process.env.WEB_BASE || 'http://localhost:5173';
const SHOT_DIR = path.join(__dirname, '../shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 900, height: 900, deviceScaleFactor: 2 });

  const netLog = [];
  page.on('response', async (res) => {
    const u = res.url();
    if (u.includes('/api/auth/forgot-password')) {
      let body = '';
      try { body = await res.text(); } catch { /* ignore */ }
      netLog.push({ status: res.status(), body: body.slice(0, 300) });
    }
  });

  await page.goto(`${WEB}/forgot-password`, { waitUntil: 'networkidle2', timeout: 30000 });
  const inputs = await page.$$('input');
  await inputs[0].type(identifier);
  await (await page.$$('button[type="submit"]'))[0].click();

  await page
    .waitForFunction(() => !!document.querySelector('.bg-red-900\\/40'), { timeout: 15000 })
    .catch(() => console.log('!! 未出现错误提示'));

  const uiText = await page.evaluate(() => {
    const el = document.querySelector('.bg-red-900\\/40');
    return el ? el.textContent.trim() : '(无错误提示框)';
  });
  const step2Visible = await page.evaluate(() =>
    [...document.querySelectorAll('label')].some((l) => l.textContent.includes('重置令牌')),
  );

  console.log('=== 找回密码页实际显示 ===');
  console.log('   提示:', uiText);
  console.log('   是否进入了第 2 步（重置令牌表单）:', step2Visible ? '是' : '否');
  console.log('   预期：账户可用 → 是（拿到 devCode 正常进入重置）；账户不可用 → 否（提示不可用并停留第 1 步）');
  console.log('\n=== /api/auth/forgot-password 响应 ===');
  for (const n of netLog) console.log('  ', n.status, n.body);

  await page.screenshot({ path: path.join(SHOT_DIR, `${shot}.png`) });
  console.log(`\n截图: shots/${shot}.png`);
} finally {
  await browser.close();
}
