/**
 * 注册管线「本轮补充项」浏览器验收（web :5173 + 运营端 :5174）。
 *
 * 运行：node scripts/_registration_gap_ui_check.mjs
 * 前置：:3000 新 dist、:5173 web dev、:5174 admin dev 均已启动。
 *
 * 覆盖：
 *  R1 首屏会员态对齐：篡改 localStorage 快照为「正式会员」后，App 根同步回服务端 PRE_ACTIVE，展示条出现；
 *  R6 多语言：切 en 后完善资料页显示英文，不再回落中文 defaultValue；
 *  R5 运营端一致性：真实 403（dataProvider.parse 派发）→ 统一弹窗原文一致 → 票据桥 URL；
 *    另模拟 IDENTITY_MATERIAL_REQUIRED 引导，验证 #identity-material 锚点在桥接 URL 中保留。
 *
 * E2E 防泄漏：try/finally + SIGINT/SIGTERM + 清理幂等；exit 移出 try/finally。
 * 每个相位用独立 browser context（localhost cookie 不按端口隔离）。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, '../apps/server/package.json'));
const puppeteer = require('puppeteer-core');
const localRequire = createRequire(import.meta.url);
process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const { PrismaClient } = localRequire('../apps/server/prisma/prisma-client/index.js');
const prisma = new PrismaClient();

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const WEB = process.env.WEB_BASE || 'http://localhost:5173';
const ADMIN = process.env.ADMIN_BASE || 'http://localhost:5174';
const BASE = 'http://127.0.0.1:3000';
const PRE_ACTIVE_MESSAGE =
  '你当前处于预备会员状态，无权使用此服务，请前往「账户详情」点击「编辑」完善资料，成为正式会员并申请相关权限后再试。';
const IDENTITY_MESSAGE =
  '该操作属于高风险功能，需要先完成身份证正反面证件材料的合法性校验。请前往「账户详情」点击「编辑」，在「身份认证资料」上传身份证正反面照片并完成校验后即可继续。';
const NOTICE_BODY =
  '你当前处于预备会员状态，无权使用部分功能和服务，请尽快完善个人资料，成为正式会员。转正还需补齐：电子邮箱、身份认证资料、归属与作用域（所在城市、经营 / 通讯地址）等内容';

let pass = 0;
let fail = 0;
let browser = null;
let createdUserId = null;
let stopped = false;

function check(name, ok, detail = '') {
  if (ok) {
    pass += 1;
    console.log(`  ✅ ${name}${detail ? ' — ' + detail : ''}`);
  } else {
    fail += 1;
    console.log(`  ❌ ${name}${detail ? ' — ' + detail : ''}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cleanup() {
  if (browser) {
    try { await browser.close(); } catch { /* ignore */ }
    browser = null;
  }
  if (createdUserId) {
    try {
      await prisma.project.deleteMany({ where: { userId: createdUserId } });
      await prisma.identityMaterialCheck.deleteMany({ where: { userId: createdUserId } });
      await prisma.user.deleteMany({ where: { id: createdUserId } });
      console.log(`\n🧹 清理完成：测试账号 ${createdUserId}`);
    } catch (e) {
      console.log(`\n⚠️ 清理异常（可重跑，幂等）：${e.message}`);
    }
  }
  try { await prisma.$disconnect(); } catch { /* ignore */ }
}
function onStop() {
  if (stopped) return;
  stopped = true;
  cleanup().finally(() => process.exit(130));
}
process.on('SIGINT', onStop);
process.on('SIGTERM', onStop);

async function api(pathname, { method = 'GET', token, body } = {}) {
  const res = await fetch(BASE + pathname, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text.slice(0, 160) }; }
  return { status: res.status, json };
}

/** 注册一个预备会员服务商（运营端可登录的三角色之一），撞 429 时等待重试 */
async function registerProbe() {
  const suffix = Date.now().toString().slice(-8);
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const phone = `139${String(Number(suffix) + attempt).padStart(8, '0')}`.slice(0, 11);
    const r = await api('/api/auth/register', {
      method: 'POST',
      body: { phone, password: 'Test123456', role: 'SERVICE_PROVIDER', nickname: `缺口验收${suffix}${attempt}` },
    });
    if (r.status === 429) {
      await sleep(15000);
      continue;
    }
    if (r.status === 200 && r.json?.user?.id) {
      createdUserId = r.json.user.id;
      return { ...r.json, phone };
    }
    throw new Error(`注册失败 status=${r.status} body=${JSON.stringify(r.json).slice(0, 200)}`);
  }
  throw new Error('注册限流重试次数耗尽');
}

function injectSession(page, { origin, token, user }) {
  return page.evaluateOnNewDocument(({ origin, token, user }) => {
    try {
      if (origin === 'web') {
        localStorage.setItem('access_token', token);
        localStorage.setItem('refresh_token', token);
        localStorage.setItem('user_info', JSON.stringify(user));
      } else {
        localStorage.setItem('h5_admin_token', token);
        localStorage.setItem('h5_admin_user', JSON.stringify(user));
      }
    } catch { /* 隐私模式忽略 */ }
    // 拦截新标签页：只记录 URL，不真的打开窗口
    try {
      window.__bridgeUrl = null;
      window.open = (url) => { window.__bridgeUrl = String(url); return null; };
    } catch { /* ignore */ }
  }, { origin, token, user });
}

async function main() {
  console.log('=== 注册管线补充项 · 两端浏览器验收 ===\n');
  const account = await registerProbe();
  const token = account.accessToken;
  const user = account.user ?? {};
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });

  // ——— R1：首屏会员态对齐（展示条已下线，改以账户详情页内提示卡判定） ———
  console.log('【R1】web 首屏按服务端修正陈旧的 localStorage 快照');
  {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: 1440, height: 960 });
    // 故意把 memberState 篡改成 1（正式会员），服务端实际仍是 0
    await injectSession(page, { origin: 'web', token, user: { ...user, memberState: 1 } });
    await page.goto(`${WEB}/user/account`, { waitUntil: 'domcontentloaded' });
    await sleep(2600);
    check('陈旧快照被服务端修正 → 账户详情出现预备会员页内提示卡',
      !!(await page.$('[data-testid="preactive-notice"]')));
    const snapState = await page.evaluate(() => {
      try { return JSON.parse(localStorage.getItem('user_info') || '{}').memberState ?? null; }
      catch { return null; }
    });
    check('localStorage 的 memberState=1 被修正为 0', snapState === 0, `memberState=${snapState}`);
    const notice = await page.evaluate(() =>
      document.querySelector('[data-testid="preactive-notice"]')?.innerText ?? '');
    check('页内提示卡使用 2026-11-10 新文案（一字不差）', notice.trim() === NOTICE_BODY, notice.slice(0, 60));
    check('全站浮动提示条已移除', !(await page.$('[data-testid="member-status-bar"]')));
    await ctx.close();
  }

  // ——— R6：en 文案生效（唯一落点 = 账户详情） ———
  console.log('\n【R6】切换英文后账户详情使用已登记译文');
  {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: 1440, height: 960 });
    await page.evaluateOnNewDocument(() => {
      try { localStorage.setItem('i18nextLng', 'en'); } catch { /* ignore */ }
    });
    await injectSession(page, { origin: 'web', token, user });
    await page.goto(`${WEB}/user/account`, { waitUntil: 'domcontentloaded' });
    await sleep(2600);
    const body = await page.evaluate(() => document.body.innerText || '');
    check('页面标题为英文 Account', body.includes('Account'));
    check('会员徽章为英文 Pre-member', body.includes('Pre-member'));
    check('分区标题为英文 Account Security', body.includes('Account Security'));
    check('基础数据 hint 为英文 Account and identity information',
      body.includes('Account and identity information'));
    check('未回落中文 defaultValue', !body.includes('账号与身份标识信息') &&
      !body.includes('你当前处于预备会员状态'));
    await ctx.close();
  }

  // ——— R5：运营端统一拒绝 + 票据桥 ———
  console.log('\n【R5】运营端真实 403 → 统一弹窗 → web 端票据桥');
  {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: 1440, height: 960 });
    await injectSession(page, {
      origin: 'admin', token,
      user: { ...user, role: 'SERVICE_PROVIDER', home: { origin: 'admin', path: '/sp/studio' } },
    });
    await page.goto(`${ADMIN}/sp/studio`, { waitUntil: 'domcontentloaded' });
    await sleep(2800);
    const preBar = await page.$('[data-testid="admin-member-status-bar"]');
    check('运营端预备会员展示条出现', !!preBar);

    // 真实调用 dataProvider.create → /api/projects 403 → parse 派发事件
    const err = await page.evaluate(async () => {
      try {
        const mod = await import('/src/providers/dataProvider.ts');
        await mod.dataProvider.create({ resource: 'projects', variables: { title: '缺口验收' } });
        return null;
      } catch (e) {
        return e?.message ?? String(e);
      }
    });
    check('dataProvider 真实写请求被策略层拒绝', !!err, (err || '').slice(0, 60));
    await sleep(700);
    const modalText = await page.evaluate(() => {
      const n = document.querySelector('[data-testid="admin-policy-denied-notice"]');
      return n?.textContent || '';
    });
    check('统一弹窗展示服务端原文（与 web 一致）', modalText.includes(PRE_ACTIVE_MESSAGE));

    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.ant-modal-footer button'))
        .find((b) => (b.textContent || '').includes('前往账户详情'));
      btn?.click();
    });
    await sleep(900);
    const bridge1 = await page.evaluate(() => window.__bridgeUrl);
    check('引导按钮生成 web 端 /user/account 票据桥',
      !!bridge1 && bridge1.includes('/user/account?ticket=') && !bridge1.includes('access_token'),
      (bridge1 || '').replace(/ticket=[^&#]+/, 'ticket=<hidden>'));

    // 高风险引导需保留 #identity-material 锚点
    await page.evaluate((msg) => {
      window.__bridgeUrl = null;
      window.dispatchEvent(new CustomEvent('app:policy-denied', {
        detail: {
          code: 'IDENTITY_MATERIAL_REQUIRED', message: msg,
          guide: '/user/account#identity-material', feature: 'PUBLISH', source: 'admin',
        },
      }));
    }, IDENTITY_MESSAGE);
    await sleep(600);
    const modalText2 = await page.evaluate(() =>
      document.querySelector('[data-testid="admin-policy-denied-notice"]')?.textContent || '');
    check('高风险拒绝文案与 web 一致', modalText2.includes(IDENTITY_MESSAGE));
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.ant-modal-footer button'))
        .find((b) => (b.textContent || '').includes('前往账户详情'));
      btn?.click();
    });
    await sleep(900);
    const bridge2 = await page.evaluate(() => window.__bridgeUrl);
    check('桥接 URL 保留身份材料锚点',
      !!bridge2 && bridge2.includes('/user/account?ticket=') && bridge2.includes('#identity-material'),
      (bridge2 || '').replace(/ticket=[^&#]+/, 'ticket=<hidden>'));
    await ctx.close();
  }
}

let exitCode = 0;
try {
  await main();
} catch (e) {
  fail += 1;
  console.error('\n💥 验收脚本异常：', e);
} finally {
  await cleanup();
  console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`);
  exitCode = fail > 0 ? 1 : 0;
}
process.exit(exitCode);
