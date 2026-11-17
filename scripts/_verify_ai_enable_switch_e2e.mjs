/**
 * 管理总台「AI接入」→「模型接入」末端启用滑块的端到端验收（2026-11-17）。
 *
 * 业务契约：
 *  1) 每条记录末端有左右滑块（Switch），开=启用该模型、关=停用；
 *  2) 多条记录时同一时间仅允许一条处于启用状态（后端事务互斥）；
 *  3) 允许全部关闭（无启用项）；
 *  4) 存在启用项 ⇒ GET /api/ai/config globalEnabled=true ⇒ 全平台长文本框润色按钮显示可用；
 *     全部关闭 ⇒ globalEnabled=false ⇒ 润色按钮隐藏。
 *
 * 覆盖：
 *  A. API 层：建两条 provider，验证互斥（同时仅一条 isDefault=true）、可全关（globalEnabled=false）。
 *  B. 浏览器层：运营端 /admin/ai-providers 列表末端滑块存在，可切换。
 *  C. 联动层：通过滑块启用 ⇒ web 反馈弹窗 AI 按钮出现；关闭全部 ⇒ 按钮消失。
 *  D. 表单抽屉里的「设为默认」开关仍保留（不破坏新增/编辑）。
 *
 * 自带 mock OpenAI 兼容上游（127.0.0.1:4211），cleanup 恢复基线默认 provider。
 * 前置：:3000 / :5173 / :5174 在线。用法：node scripts/_verify_ai_enable_switch_e2e.mjs
 */
import { chromium } from 'playwright';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const API = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const WEB = process.env.WEB_BASE || 'http://localhost:5173';
const ADMIN_WEB = process.env.ADMIN_BASE || 'http://localhost:5174';
const MOCK_PORT = Number(process.env.MOCK_PORT || 4211);
const SHOT = path.join(__dirname, '../shots');

const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };
const USER = { type: 'phone', account: '13900001001', password: 'Test123456' };

let pass = 0;
const fails = [];
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log(`  ✅ ${name}`); }
  else { fails.push(name); console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + JSON.stringify(extra) : ''}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const mock = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    if (req.url?.startsWith('/v1/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-polish-1' }] }));
      return;
    }
    let body = {};
    try { body = JSON.parse(raw); } catch { /* ignore */ }
    const usr = body.messages?.find?.((m) => m.role === 'user')?.content ?? '';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{ index: 0, message: { role: 'assistant', content: usr } }],
      usage: { total_tokens: 20 },
    }));
  });
});

async function api(method, p, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const txt = await res.text().catch(() => '');
  let data = null;
  try { data = txt ? JSON.parse(txt) : null; } catch { data = txt; }
  return { status: res.status, data };
}
async function login(acc) {
  const { status, data } = await api('POST', '/auth/login', { body: acc });
  if (status !== 200 || !data?.accessToken) throw new Error(`login failed ${status}: ${JSON.stringify(data)}`);
  return data;
}

let browser = null;
const created = { ids: [], restoreDefaultId: null };
let adminToken = null;

async function newWebCtx(data) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await ctx.addInitScript(([t, r, u]) => {
    localStorage.setItem('access_token', t);
    if (r) localStorage.setItem('refresh_token', r);
    if (u) localStorage.setItem('user_info', u);
  }, [data.accessToken, data.refreshToken ?? '', JSON.stringify(data.user ?? {})]);
  return ctx;
}
async function newAdminCtx(data) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  await ctx.addInitScript(([t, u]) => {
    localStorage.setItem('h5_admin_token', t);
    if (u) localStorage.setItem('h5_admin_user', u);
  }, [data.accessToken, JSON.stringify(data.user ?? {})]);
  return ctx;
}

async function main() {
  await new Promise((r, j) => mock.listen(MOCK_PORT, '127.0.0.1', r).on('error', j));
  const adm = await login(ADMIN);
  adminToken = adm.accessToken;

  // 基线：记录原默认项，清理后恢复
  const existing = await api('GET', '/admin/ai-providers', { token: adminToken });
  created.restoreDefaultId = (existing.data ?? []).find((p) => p.isDefault)?.id ?? null;

  /* ═════════ A. API 层互斥 / 全关 ═════════ */
  console.log('\n=== A. API 层：互斥 + 可全关 + globalEnabled 联动 ===');
  const p1 = await api('POST', '/admin/ai-providers', {
    token: adminToken,
    body: { name: 'E2E Switch-A', vendor: 'custom', baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, apiKey: 'sk-a', model: 'mock-polish-1', isDefault: true },
  });
  const p2 = await api('POST', '/admin/ai-providers', {
    token: adminToken,
    body: { name: 'E2E Switch-B', vendor: 'custom', baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, apiKey: 'sk-b', model: 'mock-polish-1', isDefault: true },
  });
  created.ids.push(p1.data?.id, p2.data?.id);
  ok('A1 两条 provider 均创建成功', !!p1.data?.id && !!p2.data?.id, { a: p1.data?.id, b: p2.data?.id });

  // 互斥：建 B(isDefault=true) 后，A 应被自动停用，仅 B 启用
  let list = await api('GET', '/admin/ai-providers', { token: adminToken });
  const a1 = (list.data ?? []).find((p) => p.id === p1.data.id);
  const b1 = (list.data ?? []).find((p) => p.id === p2.data.id);
  ok('A2 互斥：新建启用项后，原启用项自动停用', a1?.isDefault === false && b1?.isDefault === true, { a: a1?.isDefault, b: b1?.isDefault });
  const enabledCount = (list.data ?? []).filter((p) => p.isDefault).length;
  ok('A3 同一时间仅一条启用', enabledCount === 1, { enabledCount });

  // PATCH 把 B 关掉 ⇒ 全部关闭 ⇒ globalEnabled=false
  const offB = await api('PATCH', `/admin/ai-providers/${p2.data.id}`, { token: adminToken, body: { isDefault: false } });
  ok('A4 PATCH isDefault:false 成功', offB.status === 200 && offB.data?.isDefault === false, offB.data);
  let cfg = await api('GET', '/ai/config', { token: adminToken });
  const allDisabled = (list.data ?? []).length >= 2 && (await api('GET', '/admin/ai-providers', { token: adminToken })).data.every((p) => !p.isDefault);
  ok('A5 全部关闭（存在记录但无启用项）⇒ globalEnabled=false', cfg.data?.globalEnabled === false && allDisabled, { globalEnabled: cfg.data?.globalEnabled, allDisabled });

  // 重新启用 A ⇒ globalEnabled=true（验证双向可逆）
  await api('PATCH', `/admin/ai-providers/${p1.data.id}`, { token: adminToken, body: { isDefault: true } });
  cfg = await api('GET', '/ai/config', { token: adminToken });
  ok('A6 重新启用 ⇒ globalEnabled=true（双向可逆）', cfg.data?.globalEnabled === true, cfg.data);

  /* ═════════ B. 浏览器滑块 UI ═════════ */
  console.log('\n=== B. 浏览器：运营端列表末端滑块 ===');
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  {
    const ctx = await newAdminCtx(adm);
    const page = await ctx.newPage();
    await page.goto(`${ADMIN_WEB}/admin/ai-providers`, { waitUntil: 'domcontentloaded' });
    await sleep(1500);
    const switches = page.locator('button.ant-switch');
    const cnt = await switches.count();
    ok('B1 每条记录末端均有滑块控件（ant-switch）', cnt >= 2, { switchCount: cnt });
    const testIdSw = page.locator(`[data-testid="provider-enable-${p1.data.id}"]`);
    ok('B2 滑块带稳定 data-testid（便于回归）', (await testIdSw.count()) === 1, { count: await testIdSw.count() });
    await page.screenshot({ path: path.join(SHOT, '_ai_enable_switch_list.png'), fullPage: true });

    // 点击 B 的滑块：B 开、A 关（UI 层互斥）
    const bSw = page.locator(`[data-testid="provider-enable-${p2.data.id}"]`);
    if (await bSw.count()) await bSw.click();
    await sleep(900);
    const aChecked = await testIdSw.getAttribute('aria-checked');
    const bChecked = await bSw.getAttribute('aria-checked');
    ok('B3 点击 B 滑块 ⇒ B 开、A 自动关（UI 互斥）', aChecked === 'false' && bChecked === 'true', { aChecked, bChecked });
    await ctx.close();
  }

  /* ═════════ C. 联动：滑块控制全平台 AI 按钮显隐 ═════════ */
  console.log('\n=== C. 联动：启用/全关 ⇒ web 长文本框润色按钮显隐 ===');
  const user = await login(USER);
  // C1：当前有启用项（B），web 反馈弹窗应有 AI 按钮
  {
    const ctx = await newWebCtx(user);
    const page = await ctx.newPage();
    await page.goto(`${WEB}/user/feedback`, { waitUntil: 'domcontentloaded' });
    const addBtn = page.locator('button', { hasText: '＋' }).first();
    await addBtn.waitFor({ state: 'visible', timeout: 20000 });
    await addBtn.click();
    await page.waitForSelector('[role="dialog"] textarea', { timeout: 15000 });
    await sleep(500);
    const hasBtn = await page.evaluate(() => {
      const ta = document.querySelector('[role="dialog"] textarea');
      return !!ta?.parentElement?.querySelector('button');
    });
    ok('C1 存在启用项 ⇒ web 反馈弹窗 AI 润色按钮可见', hasBtn, { hasBtn });
    await ctx.close();
  }
  // C2：通过 API 关闭全部启用项，重新打开页面 ⇒ 按钮消失
  const list2 = await api('GET', '/admin/ai-providers', { token: adminToken });
  for (const p of (list2.data ?? []).filter((x) => x.isDefault)) {
    await api('PATCH', `/admin/ai-providers/${p.id}`, { token: adminToken, body: { isDefault: false } });
  }
  cfg = await api('GET', '/ai/config', { token: adminToken });
  ok('C2 全关后 globalEnabled=false', cfg.data?.globalEnabled === false, cfg.data);
  {
    const ctx = await newWebCtx(user);
    const page = await ctx.newPage();
    await page.goto(`${WEB}/user/feedback`, { waitUntil: 'domcontentloaded' });
    const addBtn = page.locator('button', { hasText: '＋' }).first();
    await addBtn.waitFor({ state: 'visible', timeout: 20000 });
    await addBtn.click();
    await page.waitForSelector('[role="dialog"] textarea', { timeout: 15000 });
    await sleep(500);
    const hasBtn = await page.evaluate(() => {
      const ta = document.querySelector('[role="dialog"] textarea');
      return !!ta?.parentElement?.querySelector('button');
    });
    ok('C3 全部关闭 ⇒ web 反馈弹窗 AI 润色按钮隐藏', hasBtn === false, { hasBtn });
    await page.screenshot({ path: path.join(SHOT, '_ai_enable_switch_web_disabled.png') });
    await ctx.close();
  }

  /* ═════════ D. 新增/编辑抽屉的「设为默认」开关保留 ═════════ */
  console.log('\n=== D. 表单抽屉开关保留 ===');
  {
    const ctx = await newAdminCtx(adm);
    const page = await ctx.newPage();
    await page.goto(`${ADMIN_WEB}/admin/ai-providers`, { waitUntil: 'domcontentloaded' });
    await sleep(1200);
    const addBtn = page.locator('button', { hasText: /新增接入/ });
    if (await addBtn.count()) await addBtn.first().click();
    await sleep(500);
    const drawerSwitch = page.locator('.ant-drawer .ant-switch');
    ok('D1 新增接入抽屉内仍保留「设为默认」开关', (await drawerSwitch.count()) >= 1, { count: await drawerSwitch.count() });
    await ctx.close();
  }
}

async function cleanup() {
  try {
    for (const id of created.ids) {
      if (id && adminToken) await api('DELETE', `/admin/ai-providers/${id}`, { token: adminToken });
    }
    if (created.restoreDefaultId && adminToken) {
      await api('PATCH', `/admin/ai-providers/${created.restoreDefaultId}`, { token: adminToken, body: { isDefault: true } });
    }
  } catch { /* ignore */ }
  mock.close();
  if (browser) await browser.close().catch(() => {});
}

main().catch((e) => { fails.push('脚本异常'); console.error('\n💥', e?.stack || e); })
  .finally(async () => { await cleanup(); console.log(`\n════════ PASS ${pass} / FAIL ${fails.length} ════════\n`); process.exit(fails.length ? 1 : 0); });
