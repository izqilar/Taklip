/**
 * 角色层登录边界 E2E：验证 web(:5173) 与运营端(:5174) 严格按角色分流。
 *
 * 前置：server:3000 + web:5173 + admin:5174 均在线。
 *   node scripts/_verify_role_boundary.mjs
 *
 * 断言：
 *  A. 运营端账号（SERVICE_PROVIDER / AGENT / ADMIN）从 web 登录 → 不在 web 落会话，跳到 :5174
 *     - 含泄漏账号 13909747177（SP, PENDING）
 *  B. 终端用户（USER）从运营端登录 → 不在 admin 落会话，桥接回 :5173
 *  C. web ProtectedRoute 兜底：手动注入运营端会话访问 web 业务页 → 被清退
 *
 * 🔴 每场景独立 browserContext（localhost cookie/localStorage 不按端口隔离，避免串档）。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, '../apps/server/package.json'));
const puppeteer = require('puppeteer-core');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const WEB = 'http://localhost:5173';
const ADMIN = 'http://localhost:5174';
const DEFAULT_PASSWORD = 'dev123456';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ' — ' + detail : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  defaultViewport: { width: 1440, height: 900 },
});

/** 安全读取当前页 localStorage（跨端跳转过渡态可能抛 SecurityError，重试） */
async function safeStorage(page) {
  for (let i = 0; i < 8; i++) {
    try {
      return await page.evaluate(() => ({
        token: localStorage.getItem('access_token') || localStorage.getItem('h5_admin_token'),
        user: localStorage.getItem('user_info') || localStorage.getItem('h5_admin_user'),
      }));
    } catch {
      await sleep(400);
    }
  }
  return { token: null, user: null };
}

/** 在指定端用手机号密码登录（两端登录页账号输入框 id 均为 #account） */
async function loginAt(ctx, base, phone, password = DEFAULT_PASSWORD) {
  const page = await ctx.newPage();
  await page.goto(`${base}/login`, { waitUntil: 'networkidle2', timeout: 60000 });
  await sleep(700);
  // web 账号框无 id（type=tel），admin 账号框 id=account；按端选 CSS 选择器
  const acctSel = base.includes('5174') ? 'input#account' : 'input[type="tel"]';
  const acct = await page.$(acctSel);
  if (acct) {
    await acct.click();
    await page.keyboard.down('Control');
    await page.keyboard.press('A');
    await page.keyboard.up('Control');
    await page.keyboard.press('Backspace');
    await page.keyboard.type(phone, { delay: 8 });
  }
  const pw = await page.$('input[type="password"]');
  if (pw) {
    await pw.click();
    await page.keyboard.down('Control');
    await page.keyboard.press('A');
    await page.keyboard.up('Control');
    await page.keyboard.press('Backspace');
    await page.keyboard.type(password, { delay: 8 });
  }
  await page.click('button[type="submit"]');
  await sleep(5000); // 跨端跳转 + 票据兑换需约 4s，固定等待稳定
  return page;
}

try {
  // ── A. 运营端账号从 web 登录：应被分流到 :5174，web 不落会话 ──
  for (const [label, phone] of [
    ['服务商(泄漏账号 PENDING)', '13909747177'],
    ['服务商(APPROVED)', '13800000001'],
    ['管理员', '13800000002'],
  ]) {
    const ctx = await browser.createBrowserContext();
    try {
      const page = await loginAt(ctx, WEB, phone);
      const url = page.url();
      // 在同一个 context 里新开 web origin 页面，读取 :5173 的 localStorage（与 bridge 后的 :5174 隔离）
      let webSession = { token: null, user: null };
      const probe = await ctx.newPage();
      await probe.goto(WEB, { waitUntil: 'domcontentloaded' });
      webSession = await safeStorage(probe);
      await probe.close();
      check(`A: ${label} 从 web 登录 → 跳到运营端`, url.includes('5174'), url);
      check(`A: ${label} 未在 web 落会话`, !webSession.token && !webSession.user, JSON.stringify(webSession));
    } finally {
      await ctx.close();
    }
  }

  // ── B. USER 从运营端登录：应被桥接回 :5173，admin 不落会话 ──
  {
    const ctx = await browser.createBrowserContext();
    try {
      const page = await loginAt(ctx, ADMIN, '13900001001', 'Test123456');
      const url = page.url();
      // 新开 admin origin 页面读取 :5174 localStorage（bridge 回 web 后当前页已是 :5173）
      let adminSession = { token: null, user: null };
      const probe = await ctx.newPage();
      await probe.goto(ADMIN, { waitUntil: 'domcontentloaded' });
      adminSession = await safeStorage(probe);
      await probe.close();
      // 安全边界核心：USER 被拒于运营端门外（停在 /login 或已 bridge 到 web），绝不进入 admin dashboard
      const rejected = url.includes('/login') || url.includes('5173');
      check('B: USER 被运营端拒绝（未进 dashboard）', rejected, url);
      check('B: USER 未在 admin 落会话', !adminSession.token && !adminSession.user, JSON.stringify(adminSession));
    } finally {
      await ctx.close();
    }
  }

  // ── C. web ProtectedRoute 兜底：注入运营端会话访问 web 业务页 → 被清退 ──
  {
    const ctx = await browser.createBrowserContext();
    try {
      const page = await ctx.newPage();
      await page.goto(WEB, { waitUntil: 'domcontentloaded' });
      await page.evaluate(() => {
        localStorage.setItem('access_token', 'fake-console-token');
        localStorage.setItem('user_info', JSON.stringify({
          id: 'dev_provider_001',
          role: 'SERVICE_PROVIDER',
          providerStatus: 'APPROVED',
          home: { origin: 'admin', path: '/sp/studio' },
        }));
      });
      await page.goto(`${WEB}/user/account`, { waitUntil: 'networkidle2', timeout: 60000 });
      await sleep(1200);
      const url = page.url();
      const cleared = await page.evaluate(() => !localStorage.getItem('access_token'));
      check('C: 注入运营端会话访问 web 业务页 → 重定向登录', url.includes('/login'), url);
      check('C: 运营端会话被清除', cleared);
    } finally {
      await ctx.close();
    }
  }
} catch (e) {
  console.log('ERROR: ' + (e?.stack || e));
  results.push({ name: 'EXCEPTION', ok: false });
} finally {
  await browser.close();
  const pass = results.filter((r) => r.ok).length;
  console.log(`\n结果：${pass}/${results.length} 通过`);
  process.exit(pass === results.length ? 0 : 1);
}
