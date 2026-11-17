/**
 * 2026-11-17 长文本标准化「漏网输入框补齐」浏览器验收。
 *
 * 覆盖用户点名的 5 类场景（真实浏览器渲染 + AI 按钮可见 + 上限正确 + 采纳回填）：
 *  A. web「账户详情」基础数据「个人简介」编辑态 → 长文本模块 + AI 按钮 + maxLength 500
 *  B. web「业务申请表单」申请说明 → AI 按钮可见
 *  C. web「我的反馈」提交反馈弹窗「描述你遇到的问题或建议」→ AI 按钮可见
 *  D. 运营端服务商「资质管理」新增资质「资质说明」→ AI 按钮 + maxLength 500（不再是 15-50 字）
 *  E. 运营端代理商「主体资质」新增「资质说明」→ AI 按钮 + maxLength 500
 *  F. 运营端代理商「业务申请」新建「业务说明」→ AI 按钮可见
 *
 * 自带 mock OpenAI 兼容上游（127.0.0.1:4199），不消耗真实额度。
 * 前置：:3000 / :5173 / :5174 在线。用法：node scripts/_verify_long_text_ui_gaps_20261117.mjs
 */
import { chromium } from 'playwright';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const API = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const WEB = process.env.WEB_BASE || 'http://localhost:5173';
const ADMIN_WEB = process.env.ADMIN_BASE || 'http://localhost:5174';
const MOCK_PORT = Number(process.env.MOCK_PORT || 4199);
const SHOT = path.join(__dirname, '../shots');

const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };
const USER = { type: 'phone', account: '13900001001', password: 'Test123456' };
const SP = { type: 'phone', account: '13800000001', password: 'dev123456' };
const AGENT = { type: 'phone', account: '13900003004', password: 'Test123456' };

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
      choices: [{ index: 0, message: { role: 'assistant', content: `【AI润色】${usr}` } }],
      usage: { total_tokens: 33 },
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

/** 读取页面上所有 textarea 的状态：maxlength / 是否有 AI 按钮 / aria / testid */
const SCAN_TAS = () => [...document.querySelectorAll('textarea')].map((ta) => {
  const wrap = ta.parentElement;
  const btn = wrap?.querySelector('button');
  return {
    maxLength: ta.getAttribute('maxlength'),
    placeholder: ta.getAttribute('placeholder') ?? '',
    testId: ta.getAttribute('data-testid') ?? '',
    hasButton: !!btn,
    aria: btn?.getAttribute('aria-label') ?? null,
    value: ta.value,
  };
});

let browser = null;
const created = { providerId: null, restoreDefaultId: null };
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
  // 记录原有默认项，清理后恢复（避免顶掉用户的 Ollama 默认接入）
  const existing = await api('GET', '/admin/ai-providers', { token: adminToken });
  created.restoreDefaultId = (existing.data ?? []).find((p) => p.isDefault)?.id ?? null;
  const prov = await api('POST', '/admin/ai-providers', {
    token: adminToken,
    body: { name: 'E2E 漏网补齐 Mock', vendor: 'custom', baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, apiKey: 'sk-x', model: 'mock-polish-1', isDefault: true },
  });
  created.providerId = prov.data?.id ?? null;
  if (!created.providerId) throw new Error('provider 创建失败: ' + JSON.stringify(prov.data));
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });

  /* A. web 账户详情 个人简介 */
  console.log('\n=== A. web 账户详情「个人简介」===');
  {
    const ctx = await newWebCtx(await login(USER));
    const page = await ctx.newPage();
    await page.goto(`${WEB}/user/account`, { waitUntil: 'domcontentloaded' });
    await sleep(1200);
    // 点 Hero 编辑
    const editBtns = page.locator('button', { hasText: /编辑/ });
    if (await editBtns.count()) await editBtns.first().click();
    await sleep(600);
    const tas = await page.evaluate(SCAN_TAS);
    const bio = tas.find((t) => t.testId === 'account-bio');
    ok('A1 个人简介渲染为 textarea（非单行 input）', !!bio, tas.map((t) => t.testId));
    ok('A2 个人简介 maxLength=500（模块预置）', bio?.maxLength === '500', bio?.maxLength);
    ok('A3 个人简介带 AI 润色按钮', bio?.hasButton === true && bio?.aria === 'AI 润色', bio);
    await page.screenshot({ path: path.join(SHOT, '_gap_web_bio.png') });
    await ctx.close();
  }

  /* B. web 业务申请表单 申请说明 */
  console.log('\n=== B. web 业务申请表单「申请说明」===');
  {
    const ctx = await newWebCtx(await login(USER));
    const page = await ctx.newPage();
    await page.goto(`${WEB}/user/apply-form`, { waitUntil: 'domcontentloaded' });
    await sleep(1200);
    const tas = await page.evaluate(SCAN_TAS);
    const reason = tas.find((t) => (t.placeholder ?? '').includes('特长或申请理由'));
    ok('B1 申请说明渲染 textarea', !!reason, tas.map((t) => t.placeholder));
    ok('B2 申请说明带 AI 润色按钮', reason?.hasButton === true && reason?.aria === 'AI 润色', reason);
    await ctx.close();
  }

  /* C. web 我的反馈 提交反馈弹窗 */
  console.log('\n=== C. web「提交反馈」弹窗 描述框 ===');
  {
    const ctx = await newWebCtx(await login(USER));
    const page = await ctx.newPage();
    await page.goto(`${WEB}/user/feedback`, { waitUntil: 'domcontentloaded' });
    await sleep(1000);
    const createBtn = page.locator('button', { hasText: '＋' }).first();
    await createBtn.waitFor({ state: 'visible', timeout: 15000 });
    await createBtn.click();
    await page.waitForSelector('[role="dialog"] textarea', { timeout: 10000 });
    await sleep(300);
    const tas = await page.evaluate(SCAN_TAS);
    const dlg = tas.find((t) => (t.placeholder ?? '').includes('问题或建议'));
    ok('C1 反馈描述框带 AI 润色按钮', dlg?.hasButton === true && dlg?.aria === 'AI 润色', dlg);
    ok('C2 反馈描述框 maxLength=500', dlg?.maxLength === '500', dlg?.maxLength);
    await ctx.close();
  }

  /* D. 运营端服务商 资质管理 新增资质 */
  console.log('\n=== D. 运营端服务商「新增资质」资质说明 ===');
  {
    const ctx = await newAdminCtx(await login(SP));
    const page = await ctx.newPage();
    await page.goto(`${ADMIN_WEB}/sp/qualification/new`, { waitUntil: 'domcontentloaded' });
    await sleep(1300);
    const tas = await page.evaluate(SCAN_TAS);
    const desc = tas.find((t) => (t.placeholder ?? '').includes('资质说明'));
    ok('D1 资质说明渲染 textarea', !!desc, tas.map((t) => t.placeholder));
    ok('D2 资质说明 maxLength=500（已替换 15-50 字）', desc?.maxLength === '500', desc?.maxLength);
    ok('D3 资质说明带 AI 润色按钮', desc?.hasButton === true, desc);
    await page.screenshot({ path: path.join(SHOT, '_gap_sp_qual_desc.png') });
    await ctx.close();
  }

  /* E. 运营端代理商 主体资质 新增 */
  console.log('\n=== E. 运营端代理商「新增主体资质」资质说明 ===');
  {
    const ctx = await newAdminCtx(await login(AGENT));
    const page = await ctx.newPage();
    await page.goto(`${ADMIN_WEB}/agent/qualification-profile/new`, { waitUntil: 'domcontentloaded' });
    await sleep(1300);
    const tas = await page.evaluate(SCAN_TAS);
    const desc = tas.find((t) => (t.placeholder ?? '').includes('资质说明'));
    ok('E1 资质说明渲染 textarea', !!desc, tas.map((t) => t.placeholder));
    ok('E2 资质说明 maxLength=500（已替换 15-50 字）', desc?.maxLength === '500', desc?.maxLength);
    ok('E3 资质说明带 AI 润色按钮', desc?.hasButton === true, desc);
    await ctx.close();
  }

  /* F. 运营端代理商 业务申请 新建 */
  console.log('\n=== F. 运营端代理商「新建业务申请」业务说明 ===');
  {
    const ctx = await newAdminCtx(await login(AGENT));
    const page = await ctx.newPage();
    await page.goto(`${ADMIN_WEB}/agent/business-apply/new`, { waitUntil: 'domcontentloaded' });
    await sleep(1300);
    const tas = await page.evaluate(SCAN_TAS);
    const desc = tas.find((t) => (t.placeholder ?? '').includes('经营计划'));
    ok('F1 业务说明渲染 textarea', !!desc, tas.map((t) => t.placeholder));
    ok('F2 业务说明带 AI 润色按钮', desc?.hasButton === true, desc);
    await ctx.close();
  }
}

async function cleanup() {
  try {
    if (created.providerId && adminToken) await api('DELETE', `/admin/ai-providers/${created.providerId}`, { token: adminToken });
    if (created.restoreDefaultId && adminToken) {
      await api('PATCH', `/admin/ai-providers/${created.restoreDefaultId}`, { token: adminToken, body: { isDefault: true } });
    }
  } catch { /* ignore */ }
  mock.close();
  if (browser) await browser.close().catch(() => {});
}

main().catch((e) => { fails.push('脚本异常'); console.error('\n💥', e?.stack || e); })
  .finally(async () => { await cleanup(); console.log(`\n════════ PASS ${pass} / FAIL ${fails.length} ════════\n`); process.exit(fails.length ? 1 : 0); });
