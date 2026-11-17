/**
 * 2026-11-17 追加验收：启用滑块「不置顶」+「跨页面按钮同步」+「提示文案简化」。
 *
 * 覆盖：
 *  E. 后端列表按 createdAt 排序：启用第二条后，顺序不因启用而改变（不置顶）。
 *  F. 跨页面同步：两个 admin 页面实例同时打开；A 页点滑块停用到全关；
 *     B 页（未刷新）通过 localStorage 版本戳 + storage 事件自动 reload ⇒ 润色按钮隐藏。
 *  G. 提示文案简化：enableOn 不再含「其余接入已自动停用」（中英 i18n + 源码）。
 *
 * 自带 mock 上游（127.0.0.1:4213）；cleanup 恢复基线默认 provider。
 * 前置：:3000 / :5174 在线。用法：node scripts/_verify_ai_enable_sync_20261117.mjs
 */
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const API = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const ADMIN_WEB = process.env.ADMIN_BASE || 'http://localhost:5174';
const MOCK_PORT = Number(process.env.MOCK_PORT || 4213);
const SHOT = path.join(__dirname, '../shots');
const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };

let pass = 0;
const fails = [];
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log(`  ✅ ${name}`); }
  else { fails.push(name); console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + JSON.stringify(extra) : ''}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const mock = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-polish-1' }], choices: [{ index: 0, message: { role: 'assistant', content: 'ok' } }] }));
});

async function api(method, p, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const txt = await res.text().catch(() => '');
  let data = null; try { data = txt ? JSON.parse(txt) : null; } catch { data = txt; }
  return { status: res.status, data };
}
const login = async (acc) => {
  const { status, data } = await api('POST', '/auth/login', { body: acc });
  if (status !== 200 || !data?.accessToken) throw new Error('login failed');
  return data;
};

// 渲染角色抽屉里的 LongTextArea 是否有 AI 按钮
const SCAN_BTN = () => [...document.querySelectorAll('textarea')].map((ta) => ({
  ph: ta.getAttribute('placeholder')?.slice(0, 12),
  hasBtn: !!ta.parentElement?.querySelector('button'),
}));
async function openRoleDrawerAndScan(page) {
  const tab = page.locator('.ant-tabs-tab', { hasText: /渲染角色/ });
  if (await tab.count()) await tab.first().click();
  await sleep(400);
  const add = page.locator('button', { hasText: /新增角色/ });
  if (await add.count()) await add.first().click();
  await sleep(500);
  return page.evaluate(SCAN_BTN);
}
async function gotoProviders(page) {
  const tab = page.locator('.ant-tabs-tab', { hasText: /模型接入/ });
  if (await tab.count()) await tab.first().click();
  await sleep(400);
}

let browser = null;
const created = { ids: [], restoreDefaultId: null };
let adminToken = null;

async function newAdminCtx(data) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  await ctx.addInitScript(([t, u]) => {
    localStorage.setItem('h5_admin_token', t);
    localStorage.setItem('h5_admin_user', u);
  }, [data.accessToken, JSON.stringify(data.user ?? {})]);
  return ctx;
}

async function main() {
  await new Promise((r, j) => mock.listen(MOCK_PORT, '127.0.0.1', r).on('error', j));
  const adm = await login(ADMIN);
  adminToken = adm.accessToken;
  const baseline = (await api('GET', '/admin/ai-providers', { token: adminToken })).data;
  created.restoreDefaultId = baseline.find((p) => p.isDefault)?.id ?? null;
  const baseOrder = baseline.map((p) => p.id);

  // 额外建两条，便于观察顺序与互斥
  const p1 = await api('POST', '/admin/ai-providers', {
    token: adminToken,
    body: { name: 'E2E Sync-1', vendor: 'custom', baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, apiKey: 'k1', model: 'mock-polish-1', isDefault: false },
  });
  const p2 = await api('POST', '/admin/ai-providers', {
    token: adminToken,
    body: { name: 'E2E Sync-2', vendor: 'custom', baseUrl: `http://0.0.0.1:${MOCK_PORT}/v1`, apiKey: 'k2', model: 'mock-polish-1', isDefault: false },
  });
  created.ids.push(p1.data?.id, p2.data?.id);

  /* E. 启用不置顶 */
  console.log('\n=== E. 启用记录不置顶（保持创建顺序）===');
  const orderBefore = (await api('GET', '/admin/ai-providers', { token: adminToken })).data.map((p) => p.id);
  // 启用最后一条 p2
  await api('PATCH', `/admin/ai-providers/${p2.data.id}`, { token: adminToken, body: { isDefault: true } });
  const orderAfter = (await api('GET', '/admin/ai-providers', { token: adminToken })).data.map((p) => p.id);
  ok('E1 启用非首条记录后列表顺序不变（未置顶）', JSON.stringify(orderBefore) === JSON.stringify(orderAfter), { orderBefore, orderAfter });
  const p2Index = orderAfter.indexOf(p2.data.id);
  ok('E2 被启用记录仍在原位置（非首位）', p2Index === orderAfter.length - 1, { p2Index, len: orderAfter.length });

  /* G. 提示文案简化（静态） */
  console.log('\n\n=== G. 提示文案简化 ===');
  const zh = JSON.parse(fs.readFileSync(path.join(__dirname, '../apps/admin/src/i18n/locales/zh-CN/ai-providers.json'), 'utf8'));
  const en = JSON.parse(fs.readFileSync(path.join(__dirname, '../apps/admin/src/i18n/locales/en/ai-providers.json'), 'utf8'));
  ok('G1 中文 enableOn 不含「其余接入已自动停用」', !zh.aiProvider.enableOn.includes('其余接入已自动停用'), zh.aiProvider.enableOn);
  ok('G2 英文 enableOn 不含 automatically disabled', !/automatically\s+disabled/i.test(en.aiProvider.enableOn), en.aiProvider.enableOn);

  /* F. 跨页面同步 */
  console.log('\n\n=== F. 跨页面：全停后其他页面按钮自动隐藏 ===');
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  // 🔴 跨页面同步依赖同源共享 localStorage + storage 事件 ⇒ 必须用同一个 context 的两个标签页，
  //    不同 context 的 localStorage 相互隔离，storage 事件不会传播。
  const ctx = await newAdminCtx(adm);
  const pageA = await ctx.newPage();
  const pageB = await ctx.newPage();

  // 先确保有启用项；两个页面各自 mount Provider
  await api('PATCH', `/admin/ai-providers/${p2.data.id}`, { token: adminToken, body: { isDefault: true } });
  await Promise.all([
    pageA.goto(`${ADMIN_WEB}/admin/ai-providers`, { waitUntil: 'domcontentloaded' }),
    pageB.goto(`${ADMIN_WEB}/admin/ai-providers`, { waitUntil: 'domcontentloaded' }),
  ]);
  await sleep(1600);

  // B 页确认有启用项时按钮可见
  const bWith = await openRoleDrawerAndScan(pageB);
  ok('F1 B 页有启用项时润色按钮可见', bWith.length > 0 && bWith.every((x) => x.hasBtn), bWith);
  await pageB.locator('.ant-drawer-close').first().click().catch(() => {});
  await gotoProviders(pageB);

  // A 页：点滑块把当前启用项全部停用
  await gotoProviders(pageA);
  const enabled = (await api('GET', '/admin/ai-providers', { token: adminToken })).data.filter((p) => p.isDefault);
  for (const p of enabled) {
    const sw = pageA.locator(`[data-testid="provider-enable-${p.id}"]`);
    if (await sw.count()) await sw.click();
    await sleep(600);
  }
  const cfg = await api('GET', '/ai/config', { token: adminToken });
  ok('F2 A 页全停后 config.globalEnabled=false', cfg.data?.globalEnabled === false, cfg.data);

  // B 页不刷新，等待 storage 事件触发的 reload
  await sleep(1500);
  const bAfter = await openRoleDrawerAndScan(pageB);
  ok('F3 B 页未刷新，但润色按钮已自动隐藏（跨页面同步生效）', bAfter.length > 0 && bAfter.every((x) => !x.hasBtn), bAfter);
  await pageB.screenshot({ path: path.join(SHOT, '_ai_enable_sync_b_hidden.png'), fullPage: true });

  await ctx.close();
}

async function cleanup() {
  try {
    for (const id of created.ids) if (id && adminToken) await api('DELETE', `/admin/ai-providers/${id}`, { token: adminToken });
    if (created.restoreDefaultId && adminToken) {
      await api('PATCH', `/admin/ai-providers/${created.restoreDefaultId}`, { token: adminToken, body: { isDefault: true } });
    }
  } catch { /* ignore */ }
  mock.close();
  if (browser) await browser.close().catch(() => {});
}

main().catch((e) => { fails.push('脚本异常'); console.error('\n💥', e?.stack || e); })
  .finally(async () => { await cleanup(); console.log(`\n════════ PASS ${pass} / FAIL ${fails.length} ════════\n`); process.exit(fails.length ? 1 : 0); });
