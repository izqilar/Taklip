/** 浏览器级 E2E：批量生成期作品「编辑提示」对话框三按钮流程（调试用，可删） */
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';

const BASE = 'http://localhost:3000/api';
const db = (sql) =>
  execFileSync('docker', ['exec', 'h5design-postgres', 'psql', '-U', 'h5design', '-d', 'h5design_platform', '-t', '-A', '-c', sql], { encoding: 'utf8' }).trim();

const PROMPT = '该作品处于批量生成期，如果编辑，部分自动化内容可能会失效。是否确实进行编辑，或创建其副本';

const login = async (type, account, password) => {
  const r = await fetch(`${BASE}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type, account, password }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`login failed ${r.status}`);
  return j.accessToken ?? j.data?.accessToken;
};
const api = async (method, path, token, body) => {
  const r = await fetch(`${BASE}${path}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`); };

/** 在作品网格里按标题定位卡片并点「编辑」 */
const clickCardEdit = async (page, title) => {
  const card = page.locator('.group.relative').filter({ hasText: title }).first();
  await card.waitFor({ state: 'visible', timeout: 10000 });
  await card.hover();
  await card.locator('button', { hasText: /^编辑$/ }).first().click();
};

const browser = await chromium.launch();

/* ═══════════ Part 1：web 端（alice） ═══════════ */
{
  const token = await login('phone', '13900001001', 'Test123456');
  const created = await api('POST', '/projects', token, { title: 'e2e-dlg-src-web' });
  const srcId = created.body?.id ?? created.body?.data?.id;
  db(`INSERT INTO "BatchRenderProject" (id, owner_id, list_id, template_id, state) VALUES ('e2e_dlg_web_${Date.now()}', '13900001001', 'e2e_frozen_list', '${srcId}', 'RENDERING');`);
  console.log('web fixture:', srcId);

  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 200)));

  await page.goto('http://localhost:5173/login', { waitUntil: 'networkidle' });
  await page.fill('input:not([type="password"])', '13900001001');
  await page.fill('input[type="password"]', 'Test123456');
  await page.click('button[type="submit"]');
  await page.waitForTimeout(4000);
  await page.goto('http://localhost:5173/user/works', { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);

  const urlBefore = page.url();
  await clickCardEdit(page, 'e2e-dlg-src-web');
  await page.waitForTimeout(1200);
  // ① 不跳转 + 对话框 + 固定文案 + 三按钮
  check('冻结作品点编辑不跳转', page.url() === urlBefore, page.url().replace('http://localhost:5173', ''));
  const dlg = page.locator('div.max-w-sm').filter({ hasText: PROMPT });
  check('编辑提示对话框出现（固定文案逐字一致）', await dlg.count() > 0);
  check('对话框含「编辑」按钮', await dlg.locator('button', { hasText: /^编辑$/ }).count() > 0);
  check('对话框含「创建副本」按钮', await dlg.locator('button', { hasText: '创建副本' }).count() > 0);
  check('对话框含「取消」按钮', await dlg.locator('button', { hasText: /^取消$/ }).count() > 0);

  // ② 取消 → 关闭，停留原页
  await dlg.locator('button', { hasText: /^取消$/ }).click();
  await page.waitForTimeout(600);
  check('取消后对话框关闭', (await dlg.count()) === 0);
  check('取消后停留原页面', page.url() === urlBefore);

  // ③ 编辑 → 进入编辑器
  await clickCardEdit(page, 'e2e-dlg-src-web');
  await page.waitForTimeout(800);
  await dlg.locator('button', { hasText: /^编辑$/ }).click();
  await page.waitForTimeout(4000);
  check('「编辑」进入编辑器', page.url().includes(`/editor/${srcId}`), page.url().replace('http://localhost:5173', ''));
  check('编辑器画布渲染', await page.evaluate(() => !!document.querySelector('canvas')));

  // ④ 冻结作品编辑 + 保存成功（核心回归：旧行为 409）
  await page.click('button:has-text("文本")');
  await page.waitForTimeout(1000);
  const first = page.locator('[class*="menu"] button, [class*="Menu"] button').first();
  if (await first.count()) await first.click();
  await page.waitForTimeout(1800);
  check('插入元素后出现未保存标记', await page.evaluate(() => document.body.innerText.includes('未保存')));
  await page.click('button[title="保存"]');
  await page.waitForTimeout(3000);
  const st = await page.evaluate(() => ({ flash: document.body.innerText.includes('✓'), unsaved: document.body.innerText.includes('未保存') }));
  check('冻结作品保存成功（✓ 已保存）', st.flash && !st.unsaved, JSON.stringify(st));
  await page.click('button[title="退出编辑"]');
  await page.waitForTimeout(3000);
  check('退出回到作品列表', page.url().includes('/user/works'), page.url().replace('http://localhost:5173', ''));

  // ⑤ 创建副本 → 进入新副本编辑器
  await clickCardEdit(page, 'e2e-dlg-src-web');
  await page.waitForTimeout(800);
  await dlg.locator('button', { hasText: '创建副本' }).click();
  await page.waitForTimeout(5000);
  const copyUrl = page.url();
  check('「创建副本」进入新副本编辑器', /\/editor\/[^/]+/.test(copyUrl) && !copyUrl.includes(srcId), copyUrl.replace('http://localhost:5173', ''));
  check('副本编辑器画布渲染', await page.evaluate(() => !!document.querySelector('canvas')));
  const copyId = copyUrl.match(/\/editor\/([^/?]+)/)?.[1];
  if (copyId) {
    const cd = await api('GET', `/projects/${copyId}`, token);
    check('副本标题带「副本」后缀', (cd.body?.title ?? '').endsWith('副本'), cd.body?.title);
    check('副本未冻结', cd.body?.frozen === false);
    check('副本状态 draft', cd.body?.status === 'draft');
  }
  await page.close();

  // 清理：先解绑再删（delete 冻结闸门保留，见 API E2E 同款说明）
  db(`DELETE FROM "BatchRenderProject" WHERE template_id='${srcId}' AND list_id='e2e_frozen_list'; DELETE FROM "ProjectVersion" WHERE "projectId" IN ('${srcId}','${copyId ?? 'none'}');`);
  await api('DELETE', `/projects/${srcId}`, token).catch(() => {});
  if (copyId) await api('DELETE', `/projects/${copyId}`, token).catch(() => {});
  console.log('  web fixture 已清理');
}

/* ═══════════ Part 2：运营端（SP 13800000001） ═══════════ */
{
  const token = await login('phone', '13800000001', 'dev123456');
  const created = await api('POST', '/provider/works', token, { title: 'e2e-dlg-src-sp' });
  const srcId = created.body?.id ?? created.body?.data?.id;
  db(`INSERT INTO "BatchRenderProject" (id, owner_id, list_id, template_id, state) VALUES ('e2e_dlg_sp_${Date.now()}', 'dev_provider_001', 'e2e_frozen_list', '${srcId}', 'RENDERING');`);
  console.log('SP fixture:', srcId);

  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 200)));

  await page.goto('http://localhost:5174/login', { waitUntil: 'networkidle' });
  await page.fill('#account', '13800000001');
  await page.fill('#password', 'dev123456');
  await page.click('button[type="submit"]');
  await page.waitForTimeout(4000);
  await page.goto('http://localhost:5174/sp/works', { waitUntil: 'networkidle' });
  await page.waitForTimeout(3500);

  const urlBefore = page.url();
  // 卡片定位：标题文本节点 → 上两级即卡片容器
  const titleNode = page.getByText('e2e-dlg-src-sp', { exact: true }).first();
  await titleNode.waitFor({ state: 'visible', timeout: 10000 });
  const card = titleNode.locator('xpath=../..');
  await card.hover();
  await card.locator('button', { hasText: /^编辑$/ }).first().click();
  await page.waitForTimeout(1200);

  check('SP 冻结作品点编辑不跳转', page.url() === urlBefore, page.url().replace('http://localhost:5174', ''));
  const modal = page.locator('.ant-modal').filter({ hasText: PROMPT });
  check('SP 编辑提示对话框出现（固定文案逐字一致）', await modal.count() > 0);
  check('SP 对话框含三按钮',
    (await modal.locator('button', { hasText: /^编辑$/ }).count()) > 0 &&
    (await modal.locator('button', { hasText: '创建副本' }).count()) > 0 &&
    (await modal.locator('button', { hasText: /^取消$/ }).count()) > 0);

  // 取消 → 关闭停留
  await modal.locator('button', { hasText: /^取消$/ }).click();
  await page.waitForTimeout(600);
  check('SP 取消后对话框关闭且停留', (await modal.count()) === 0 && page.url() === urlBefore);

  // 创建副本 → 新副本编辑器
  await card.hover();
  await card.locator('button', { hasText: /^编辑$/ }).first().click();
  await page.waitForTimeout(800);
  await modal.locator('button', { hasText: '创建副本' }).click();
  await page.waitForTimeout(5000);
  const copyUrl = page.url();
  check('SP「创建副本」进入新副本编辑器', /\/sp\/works\/[^/]+\/editor/.test(copyUrl) && !copyUrl.includes(srcId), copyUrl.replace('http://localhost:5174', ''));
  check('SP 副本编辑器画布渲染', await page.evaluate(() => !!document.querySelector('canvas')));
  const copyId = copyUrl.match(/\/sp\/works\/([^/]+)\/editor/)?.[1];
  if (copyId) {
    const cd = await api('GET', `/provider/works/${copyId}`, token);
    check('SP 副本标题带「副本」后缀', (cd.body?.title ?? '').endsWith('副本'), cd.body?.title);
    check('SP 副本未冻结', cd.body?.frozen === false);
  }
  await page.close();

  // 清理：先解绑再删（delete 冻结闸门保留）
  db(`DELETE FROM "BatchRenderProject" WHERE template_id='${srcId}' AND list_id='e2e_frozen_list'; DELETE FROM "ProjectVersion" WHERE "projectId" IN ('${srcId}','${copyId ?? 'none'}');`);
  await api('DELETE', `/provider/works/${srcId}`, token).catch(() => {});
  if (copyId) await api('DELETE', `/provider/works/${copyId}`, token).catch(() => {});
  console.log('  SP fixture 已清理');
}

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n总计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length}`);
process.exit(failed.length ? 1 : 0);
