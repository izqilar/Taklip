/**
 * 岗位名称下拉 ← 字典管理「岗位名称」数据源代码 E2E
 * 1) 总台/代理商/服务商三视角新建表单：选项集合与字典 POST_NAME 完全一致（无硬编码）；
 * 2) 字典新增/删除后，重新展开下拉即时联动；
 * 3) 编辑态回显已有岗位名；历史名不在字典时仍正确回显；
 * 4) 加载中 / 无数据 / 加载失败（含重试入口）三态。
 */
import { chromium } from 'playwright';
import path from 'node:path';

const API = 'http://localhost:3000/api';
const ADMIN = 'http://localhost:5174';
const OUT = path.resolve('shots');
const RUN = Date.now().toString().slice(-8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  PASS', n); } else { fail++; console.log('  FAIL', n, d ? '→ ' + d : ''); } };

async function login(account, password) {
  const r = await fetch(`${API}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account, password }),
  });
  return r.json();
}
async function openView(page, sess, view, url) {
  await page.goto(`${ADMIN}/login`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(([tk, us, v]) => {
    localStorage.setItem('access_token', tk);
    localStorage.setItem('h5_admin_token', tk);
    localStorage.setItem('user_info', JSON.stringify(us));
    localStorage.setItem('h5_admin_user', JSON.stringify(us));
    localStorage.setItem('layer.view', v);
  }, [sess.accessToken, sess.user ?? {}, view]);
  await page.goto(`${ADMIN}${url}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(1800);
}
const nameField = (d) => d.locator('.ant-form-item').filter({ hasText: '岗位名称' });
async function openOptions(page, d) {
  await nameField(d).locator('.ant-select-selector').click();
  await page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden)').first().waitFor({ state: 'visible' });
  await sleep(250);
  return (await page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option').allInnerTexts())
    .map((s) => s.trim()).filter(Boolean);
}
const OPTIONS_PATH = '**/api/console/platform-dicts/post-name-options';

const browser = await chromium.launch({ headless: true });
let adminH, dictId = null, postId = null, legacyName = null;
const dictName = `__E2E_POSTNAME_${RUN}__`;
try {
  const [admin, agent, sp] = await Promise.all([
    login('13800000002', 'dev123456'),
    login('13900003004', 'Test123456'),
    login('13800000001', 'dev123456'),
  ]);
  ok('三视角登录', !!(admin.accessToken && agent.accessToken && sp.accessToken));
  adminH = { 'Content-Type': 'application/json', Authorization: `Bearer ${admin.accessToken}` };
  const api = (p, m = 'get', body, headers = adminH) => fetch(`${API}${p}`, {
    method: m.toUpperCase(), headers, body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));

  // 读取真源 + 准备一条临时字典项
  const base = (await api('/console/platform-dicts/post-name-options', 'get', null, { Authorization: `Bearer ${admin.accessToken}` })).body;
  ok('字典选项端点可读且返回名称数组', Array.isArray(base) && base.length > 0, JSON.stringify(base));
  const created = await api('/console/platform-dicts', 'post', { category: 'POST_NAME', name: dictName, status: 'ACTIVE' });
  dictId = created.body?.id ?? null;
  ok('准备临时岗位名称字典项', [200, 201].includes(created.status) && !!dictId);
  const expected = [...base, dictName].sort();

  // ── 三视角：选项集合 == 字典集合 ──
  const views = [
    ['console', '/admin/org-posts', admin],
    ['agent', '/agent/org-posts', agent],
    ['sp', '/sp/org-posts', sp],
  ];
  for (const [view, url, sess] of views) {
    const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
    await openView(page, sess, view, url);
    await page.getByRole('button', { name: '新建岗位' }).click();
    const d = page.locator('.ant-drawer-content').filter({ hasText: '新建岗位' });
    await d.waitFor({ state: 'visible' });
    ok(`${view} 岗位名称为下拉而非文本输入`,
      (await nameField(d).locator('.ant-select-selector').count()) === 1 &&
      (await nameField(d).locator('input.ant-input').count()) === 0);
    const opts = (await openOptions(page, d)).sort();
    ok(`${view} 下拉选项完全来自字典（无硬编码）`, JSON.stringify(opts) === JSON.stringify(expected),
      `opts=${JSON.stringify(opts)} expected=${JSON.stringify(expected)}`);
    await page.close();
  }

  // ── 总台：新建 → 编辑回显 → 历史名回显 ──
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  await openView(page, admin, 'console', '/admin/org-posts');
  await page.getByRole('button', { name: '新建岗位' }).click();
  let d = page.locator('.ant-drawer-content').filter({ hasText: '新建岗位' });
  await d.waitFor({ state: 'visible' });
  const opts2 = await openOptions(page, d);
  ok('新增字典项后下拉即时联动', opts2.includes(dictName), `opts=${JSON.stringify(opts2)}`);
  await page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')
    .filter({ hasText: dictName }).click();
  await d.getByRole('button', { name: /保\s*存/ }).click();
  await sleep(900);
  const list = (await api('/org-governance/posts')).body;
  const target = Array.isArray(list) ? list.find((r) => r.name === dictName) : null;
  postId = target?.id ?? null;
  ok('通过字典选项成功新建岗位', !!postId, JSON.stringify(list?.slice?.(0, 2)));

  if (postId) {
    const row = page.locator('tr').filter({ hasText: dictName });
    await row.getByText('修改').click();
    d = page.locator('.ant-drawer-content').filter({ hasText: '编辑岗位' });
    await d.waitFor({ state: 'visible' });
    const shown = await nameField(d).locator('.ant-select-selection-item').innerText();
    ok('编辑态正确回显岗位名称', shown.trim() === dictName, `shown=${shown}`);
    await page.getByRole('button', { name: '取消' }).click().catch(() => {});
    await d.locator('.ant-drawer-close').click().catch(() => {});
    await sleep(300);

    // 历史名称不在字典中：仍须回显，不丢失原值
    legacyName = `LEGACY_${RUN}`;
    const patched = await api(`/org-governance/posts/${postId}`, 'patch', { name: legacyName });
    ok('构造历史岗位名（字典中不存在）', [200, 201].includes(patched.status));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await sleep(1600);
    await page.locator('tr').filter({ hasText: legacyName }).getByText('修改').click();
    d = page.locator('.ant-drawer-content').filter({ hasText: '编辑岗位' });
    await d.waitFor({ state: 'visible' });
    const legacyShown = await nameField(d).locator('.ant-select-selection-item').innerText();
    ok('历史名称不在字典时仍回显', legacyShown.trim() === legacyName, `shown=${legacyShown}`);
    await d.locator('.ant-drawer-close').click().catch(() => {});
  }

  // ── 加载失败 / 无数据 ──
  await page.route(OPTIONS_PATH, (route) => route.fulfill({
    status: 500, contentType: 'application/json', body: JSON.stringify({ message: '模拟加载失败' }),
  }));
  await page.getByRole('button', { name: '新建岗位' }).click();
  d = page.locator('.ant-drawer-content').filter({ hasText: '新建岗位' });
  await d.waitFor({ state: 'visible' });
  let empty = await nameField(d).locator('.ant-select-selector').click()
    .then(() => page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden)').first().innerText());
  ok('加载失败态提示与重试入口', /加载失败/.test(empty) && /点击重试/.test(empty), empty);
  await d.locator('.ant-drawer-close').click().catch(() => {});
  await page.unroute(OPTIONS_PATH);

  await page.route(OPTIONS_PATH, (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: '[]',
  }));
  await page.getByRole('button', { name: '新建岗位' }).click();
  d = page.locator('.ant-drawer-content').filter({ hasText: '新建岗位' });
  await d.waitFor({ state: 'visible' });
  empty = await nameField(d).locator('.ant-select-selector').click()
    .then(() => page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden)').first().innerText());
  ok('无数据态引导至字典管理', /暂无岗位名称/.test(empty) && /字典管理/.test(empty), empty);
  await d.locator('.ant-drawer-close').click().catch(() => {});
  await sleep(400);
  await page.unroute(OPTIONS_PATH);

  await page.route(OPTIONS_PATH, async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.fulfill({ status: 200, contentType: 'application/json', body: '["经理"]' });
  });
  await page.getByRole('button', { name: '新建岗位' }).click();
  d = page.locator('.ant-drawer-content').filter({ hasText: '新建岗位' });
  await d.waitFor({ state: 'visible' });
  await nameField(d).locator('.ant-select-selector').click();
  await sleep(200);
  const loadingText = await page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden)').first().innerText();
  const loadingFlag = (await nameField(d).locator('.ant-select-loading').count()) > 0;
  ok('加载中态提示', /加载中/.test(loadingText) || loadingFlag, `text=${loadingText} flag=${loadingFlag}`);
  await d.locator('.ant-drawer-close').click().catch(() => {});
  await page.unroute(OPTIONS_PATH);

  await page.screenshot({ path: path.join(OUT, `_e2e_post_name_dict_${RUN}.png`), fullPage: true });
  await page.close();

  // ── 字典删除后联动 ──
  const page2 = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  await openView(page2, admin, 'console', '/admin/org-posts');
  ok('删除临时字典项', (await api(`/console/platform-dicts/${dictId}`, 'delete')).status === 200);
  dictId = null;
  await page2.getByRole('button', { name: '新建岗位' }).click();
  d = page2.locator('.ant-drawer-content').filter({ hasText: '新建岗位' });
  await d.waitFor({ state: 'visible' });
  const afterDelete = await openOptions(page2, d);
  ok('字典删除后下拉同步移除该项', !afterDelete.includes(dictName), JSON.stringify(afterDelete));
  await page2.close();

  console.log(`\n结果：PASS ${pass} / FAIL ${fail}`);
} finally {
  // 幂等清理（变量均在 try 外声明）
  if (postId) {
    try { await fetch(`${API}/org-governance/posts/${postId}`, { method: 'DELETE', headers: adminH }); } catch {}
  }
  if (dictId) {
    try { await fetch(`${API}/console/platform-dicts/${dictId}`, { method: 'DELETE', headers: adminH }); } catch {}
  }
  await browser.close();
}
