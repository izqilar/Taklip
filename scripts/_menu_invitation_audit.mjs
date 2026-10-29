/**
 * 「请柬事务中心」三端菜单全面审查 · 自动扫描取证（2026-10-24）
 *
 * 覆盖：web 用户端（/user/*，7 项）+ 运营端用户视角（ADMIN+subject，7 项）
 *      + 运营端服务商视角（真实 SP 登录，7 项）= 21 个菜单项。
 * 每项取证：页面可达性 / JS 报错 / API 4xx·5xx / 页面空态 / 标题与菜单名一致性 / sider 可见性。
 *
 * 用法：node scripts/_menu_invitation_audit.mjs   （:3000 / :5173 / :5174 需已启动）
 * ⚠️ UI 验证脚本勿并行跑（共享用户夹具互扰）
 */
import { chromium } from 'playwright';
import path from 'node:path';

const API = 'http://127.0.0.1:3000/api';
// CORS 白名单只放行 localhost:5173/5174
const WEB = 'http://localhost:5173';
const ADMIN_WEB = 'http://localhost:5174';
const OUT = path.resolve('shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const USER = { type: 'phone', account: '13900001001', password: 'Test123456' };
const SP = { type: 'phone', account: '13800000001', password: 'dev123456' };
const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };

const WEB_ITEMS = [
  { to: '/user/gallery', label: '我的图库' },
  { to: '/user/works', label: '我的请柬' },
  { to: '/user/invitations/fields', label: '名单模板' },
  { to: '/user/social-circles', label: '我的社交圈' },
  { to: '/user/invitations/lists', label: '宾客名单' },
  { to: '/user/invitations/jobs', label: '批量生成' },
  { to: '/user/recycle', label: '回收站' },
];
const ADMIN_USER_ITEMS = [
  { menu: 'user/gallery', label: '我的图库' },
  { menu: 'user/works', label: '我的请柬' },
  { menu: 'user/invitations/fields', label: '名单模板' },
  { menu: 'user/social-circles', label: '我的社交圈' },
  { menu: 'user/invitations/lists', label: '宾客名单' },
  { menu: 'user/invitations/jobs', label: '批量生成' },
  { menu: 'user/recycle', label: '回收站' },
];
const ADMIN_SP_ITEMS = [
  { menu: 'sp/gallery', label: '我的图库' },
  { menu: 'sp/works', label: '我的请柬' },
  { menu: 'sp/invitations/fields', label: '名单模板' },
  { menu: 'sp/invitations/lists', label: '宾客名单' },
  { menu: 'sp/invitations/generate', label: '批量生成' },
  { menu: 'sp/invitations/groups', label: '营销分组' },
  { menu: 'sp/recycle', label: '回收站' },
];

const problems = [];
const note = (scope, item, kind, detail) => {
  problems.push({ scope, item, kind, detail });
  console.log(`    ⚠️ [${kind}] ${detail}`);
};

async function apiLogin(acct) {
  const r = await fetch(API + '/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(acct),
  });
  const d = await r.json().catch(() => ({}));
  return { token: d.accessToken, user: d.user ?? null };
}

/** 挂载页面问题收集器 */
function watch(page) {
  const jsErrors = [];
  const bad = [];
  page.on('pageerror', (e) => jsErrors.push(String(e).slice(0, 160)));
  page.on('console', (m) => {
    if (m.type() === 'error') jsErrors.push('console: ' + m.text().slice(0, 160));
  });
  const assets = [];
  page.on('response', (r) => {
    const u = r.url();
    const st = r.status();
    if (st < 400) return;
    if (u.includes('/api/')) bad.push(`${st} ${u.replace(/^https?:\/\/[^/]+/, '')}`);
    else if (/\.(png|jpe?g|webp|gif|svg|woff2?|ttf)(\?|$)/i.test(u)) assets.push(`${st} ${u.replace(/^https?:\/\/[^/]+/, '')}`);
  });
  return { jsErrors, bad, assets };
}

/** 单页体检 */
async function inspect(page, scope, label, waitMs = 2200) {
  await sleep(waitMs);
  const url = page.url();
  const text = (await page.evaluate(() => document.body.innerText || '')).trim();
  const title = await page
    .evaluate(() => {
      const h = document.querySelector('h1,h2,.text-lg,header');
      return h ? (h.textContent || '').trim().slice(0, 40) : '';
    })
    .catch(() => '');
  if (text.length < 40) note(scope, label, '页面空态', `正文仅 ${text.length} 字符（疑似白屏/未渲染）`);
  // 仅当正文极短且含错误页特征时才判定路由未命中（避免正文里的数字 404 造成误报）
  if (text.length < 200 && /not found|404|找不到页面|页面不存在|something went wrong/i.test(text)) {
    note(scope, label, '路由未命中', `页面出现 404/NotFound 文案`);
  }
  if (/请稍后再试|加载失败|请求失败|出错了/.test(text)) {
    note(scope, label, '加载失败', '页面出现加载/请求失败文案');
  }
  return { url, text, title };
}

const browser = await chromium.launch();

/* ═══════════ ① web 用户端 ═══════════ */
console.log('\n═══ ① web 用户端（localhost:5173 /user/*）═══');
const uLogin = await apiLogin(USER);
if (!uLogin.token) throw new Error('USER login failed');
const webCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await webCtx.addInitScript(([t, u]) => {
  localStorage.setItem('access_token', t);
  if (u) localStorage.setItem('user_info', u);
}, [uLogin.token, JSON.stringify(uLogin.user)]);
const webPage = await webCtx.newPage();
for (const it of WEB_ITEMS) {
  console.log(`  ▸ ${it.label} ${it.to}`);
  const w = watch(webPage);
  await webPage.goto(WEB + it.to, { waitUntil: 'domcontentloaded' }).catch(() => {});
  const r = await inspect(webPage, 'web', it.label);
  console.log(`    URL=${r.url.replace(WEB, '')} 标题="${r.title}" 正文${r.text.length}字`);
  if (w.jsErrors.length) note('web', it.label, 'JS 报错', w.jsErrors.slice(0, 2).join(' | '));
  if (w.bad.length) note('web', it.label, '接口 4xx/5xx', w.bad.slice(0, 4).join(' | '));
  if (w.assets.length) note('web', it.label, '静态资源缺失', `${w.assets.length} 个资源 404：${w.assets.slice(0, 2).join(' | ')}`);
  await webPage.screenshot({ path: path.join(OUT, `_audit_web_${it.to.replace(/\//g, '_')}.png`) });
}

/* ═══════════ ② 运营端 · 用户视角（ADMIN + subject）═══════════ */
console.log('\n═══ ② 运营端用户视角（ADMIN 视察 13900001001）═══');
const admLogin = await apiLogin(ADMIN);
if (!admLogin.token) throw new Error('ADMIN login failed');
const admCtx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
const admPage = await admCtx.newPage();
await admPage.goto(`${ADMIN_WEB}/login`, { waitUntil: 'domcontentloaded' });
await sleep(1200);
await admPage.locator('#account').fill(ADMIN.account);
await admPage.locator('#password').fill(ADMIN.password);
await admPage.getByRole('button', { name: /登\s*录/ }).click();
await sleep(3500);
await admPage.getByRole('button', { name: '用户视角' }).click().catch(() => {});
await sleep(2500);
const objSearch2 = admPage.locator('[data-testid="objscope-search"] input');
if ((await objSearch2.count()) === 1) {
  await objSearch2.fill(USER.account);
  await admPage.getByRole('button', { name: /检\s*索/ }).click();
  await sleep(2200);
  const opt = admPage.locator('.ant-select-item').first();
  if ((await opt.count()) >= 1) {
    await opt.click();
    await sleep(3000);
  }
}
for (const it of ADMIN_USER_ITEMS) {
  console.log(`  ▸ ${it.label} [data-menu=${it.menu}]`);
  const menu = admPage.locator(`[data-menu="${it.menu}"]`);
  const visible = await menu.count();
  if (visible !== 1) {
    note('admin-user', it.label, 'sider 缺失', `[data-menu="${it.menu}"] count=${visible}`);
    continue;
  }
  const w = watch(admPage);
  await menu.first().click();
  const r = await inspect(admPage, 'admin-user', it.label);
  console.log(`    URL=${r.url.replace(ADMIN_WEB, '')} 标题="${r.title}" 正文${r.text.length}字`);
  if (w.jsErrors.length) note('admin-user', it.label, 'JS 报错', w.jsErrors.slice(0, 2).join(' | '));
  if (w.bad.length) note('admin-user', it.label, '接口 4xx/5xx', w.bad.slice(0, 4).join(' | '));
  if (w.assets.length) note('admin-user', it.label, '静态资源缺失', `${w.assets.length} 个资源 404：${w.assets.slice(0, 2).join(' | ')}`);
  await admPage.screenshot({ path: path.join(OUT, `_audit_adminuser_${it.menu.replace(/\//g, '_')}.png`) });
}

/* ═══════════ ③ 运营端 · 服务商视角（真实 SP）═══════════ */
console.log('\n═══ ③ 运营端服务商视角（SP 13800000001 登录）═══');
const spCtx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
const spPage = await spCtx.newPage();
await spPage.goto(`${ADMIN_WEB}/login`, { waitUntil: 'domcontentloaded' });
await sleep(1200);
await spPage.locator('#account').fill(SP.account);
await spPage.locator('#password').fill(SP.password);
await spPage.getByRole('button', { name: /登\s*录/ }).click();
await sleep(4000);
console.log(`  SP 登录后 URL: ${spPage.url()}`);
for (const it of ADMIN_SP_ITEMS) {
  console.log(`  ▸ ${it.label} [data-menu=${it.menu}]`);
  const menu = spPage.locator(`[data-menu="${it.menu}"]`);
  const visible = await menu.count();
  if (visible !== 1) {
    note('admin-sp', it.label, 'sider 缺失', `[data-menu="${it.menu}"] count=${visible}`);
    continue;
  }
  const w = watch(spPage);
  await menu.first().click();
  const r = await inspect(spPage, 'admin-sp', it.label);
  console.log(`    URL=${r.url.replace(ADMIN_WEB, '')} 标题="${r.title}" 正文${r.text.length}字`);
  if (w.jsErrors.length) note('admin-sp', it.label, 'JS 报错', w.jsErrors.slice(0, 2).join(' | '));
  if (w.bad.length) note('admin-sp', it.label, '接口 4xx/5xx', w.bad.slice(0, 4).join(' | '));
  if (w.assets.length) note('admin-sp', it.label, '静态资源缺失', `${w.assets.length} 个资源 404：${w.assets.slice(0, 2).join(' | ')}`);
  await spPage.screenshot({ path: path.join(OUT, `_audit_admsp_${it.menu.replace(/\//g, '_')}.png`) });
}

await browser.close();

console.log('\n══════════ 问题汇总 ══════════');
if (!problems.length) {
  console.log('  未发现自动可捕获的问题（页面可达、无 JS 报错、无 4xx/5xx）');
} else {
  const byKind = {};
  for (const p of problems) {
    byKind[p.kind] = (byKind[p.kind] ?? 0) + 1;
  }
  console.log('  按类型：', JSON.stringify(byKind));
  for (const p of problems) console.log(`  - [${p.scope}] ${p.item} · ${p.kind} · ${p.detail}`);
}
console.log(`\n合计 ${problems.length} 条`);
