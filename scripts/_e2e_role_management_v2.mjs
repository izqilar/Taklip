/**
 * 角色管理 v2.2 · 三视角浏览器 E2E
 * 1) 总台/代理商/服务商角色列表：序号、无岗位、权限域可点、默认/状态 Switch；
 * 2) 角色表单：权限范围/默认/状态置顶同行，新建默认自定义，全部隐藏树并落全量权限；
 * 3) 数据权限域弹窗：仅两档、全部隐藏树、自定义展开树并落库；
 * 4) 默认角色全局互斥 + 状态滑块切换。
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

const browser = await chromium.launch({ headless: true });
const sessions = {};
let adminH;
let prevDefault = null;
const created = [];
try {
  sessions.admin = await login('13800000002', 'dev123456');
  sessions.agent = await login('13900003004', 'Test123456');
  sessions.sp = await login('13800000001', 'dev123456');
  ok('三视角登录', !!(sessions.admin.accessToken && sessions.agent.accessToken && sessions.sp.accessToken));
  adminH = { 'Content-Type': 'application/json', Authorization: `Bearer ${sessions.admin.accessToken}` };
  const api = (p, m = 'get', b) => fetch(`${API}/org-governance${p}`, {
    method: m.toUpperCase(), headers: adminH, body: b ? JSON.stringify(b) : undefined,
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const beforeList = (await api('/templates')).body;
  prevDefault = beforeList.find((t) => t.isDefault) ?? null;

  const nameA = `E2E_ROLE_V2_A_${RUN}`;
  const nameB = `E2E_ROLE_V2_B_${RUN}`;
  const a = await api('/templates', 'post', {
    orgType: 'CONSOLE', name: nameA, funcPerms: ['order:view'], dataScope: 'self',
  });
  created.push(a.body.id);
  const b = await api('/templates', 'post', {
    orgType: 'CONSOLE', name: nameB, funcPerms: ['order:view'], dataScope: 'self',
  });
  created.push(b.body.id);
  ok('准备两条 CONSOLE 测试角色', [200, 201].includes(a.status) && [200, 201].includes(b.status));

  const views = [
    ['console', '/admin/role-templates', sessions.admin],
    ['agent', '/agent/role-templates', sessions.agent],
    ['sp', '/sp/role-templates', sessions.sp],
  ];
  for (const [view, url, sess] of views) {
    console.log(`\n===== ${view} 角色列表 =====`);
    const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
    await openView(page, sess, view, url);
    const headers = await page.locator('th').allInnerTexts();
    ok(`${view} 首列为序号`, /序号/.test(headers[0] ?? ''), `headers=${headers.join('|')}`);
    ok(`${view} 无岗位列`, !headers.some((h) => /^岗位$/.test(h.trim())), `headers=${headers.join('|')}`);
    ok(`${view} 权限域/默认/状态列存在`, ['权限域', '默认', '状态'].every((h) => headers.some((x) => x.includes(h))));

    if (view !== 'console') {
      // 三视角共用表单：下层工作台同样默认「自定义数据权限」并展示权限树
      await page.getByRole('button', { name: '新建角色' }).click();
      const d = page.locator('.ant-drawer-content').filter({ hasText: '新建角色' });
      await d.waitFor({ state: 'visible' });
      ok(`${view} 新建默认自定义数据权限`,
        (await d.locator('[data-testid="role-flags-row"] .ant-select-selection-item').innerText()).includes('自定义数据权限'));
      ok(`${view} 默认展示权限树`, (await d.locator('.ant-tree').count()) > 0);

      // v2.5：下层视角「全部数据权限」可用、可保存、可回显
      const dFlags = d.locator('[data-testid="role-flags-row"]');
      await dFlags.locator('.ant-select-selector').first().click();
      await sleep(250);
      const allOpt = page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '全部数据权限' });
      ok(`${view} 全部数据权限可选`, (await allOpt.count()) > 0
        && !(await allOpt.first().getAttribute('class')).includes('ant-select-item-option-disabled'));
      await allOpt.first().click();
      await sleep(300);
      ok(`${view} 全部数据权限隐藏权限树`, (await d.locator('.ant-tree').count()) === 0);
      await d.screenshot({ path: path.join(OUT, `_e2e_role_v2_all_${view}_${RUN}.png`) });
      const layerAllName = `E2E_ROLE_V2_ALL_${view}_${RUN}`;
      await d.locator('input#name').fill(layerAllName);
      await d.getByRole('button', { name: /保\s*存/ }).click();
      await sleep(900);
      const layerAll = (await api('/templates')).body.find((t) => t.name === layerAllName);
      if (layerAll?.id) created.push(layerAll.id);
      ok(`${view} 全部数据权限已保存`, layerAll?.dataScope === 'all' && (layerAll?.funcPerms?.length ?? 0) > 1,
        `scope=${layerAll?.dataScope} perms=${layerAll?.funcPerms?.length}`);
      const layerRow = page.locator('tbody tr', { hasText: layerAllName }).first();
      await layerRow.getByText('编辑', { exact: true }).click();
      const editD = page.locator('.ant-drawer-content').filter({ hasText: '编辑角色' });
      await editD.waitFor({ state: 'visible' });
      ok(`${view} 编辑态回显全部数据权限`,
        (await editD.locator('[data-testid="role-flags-row"] .ant-select-selection-item').innerText()).includes('全部数据权限'));
      await page.keyboard.press('Escape');
      await sleep(400);
    }

    if (view === 'console') {
      // v2.1 列表筛选：组织层三单选、默认管理总台、状态检索 + 共 N 项
      const radioTexts = await page.locator('.ant-radio-button-wrapper').allInnerTexts();
      ok('组织层三单选按钮', ['管理总台', '代理商', '服务商'].every((x) => radioTexts.some((t) => t.includes(x))), `radios=${radioTexts.join('|')}`);
      const checkedRadio = await page.locator('.ant-radio-button-wrapper-checked').allInnerTexts();
      ok('默认选中管理总台', checkedRadio.some((t) => t.includes('管理总台')), `checked=${checkedRadio.join('|')}`);
      ok('状态检索默认仅看启用', (await page.locator('.ant-select-selection-item').allInnerTexts()).some((t) => t.includes('仅看启用')));

      // v2.2 表单：权限范围/默认/状态置顶同行；默认自定义 + 树可见；切全部隐藏树
      await page.getByRole('button', { name: '新建角色' }).click();
      let drawer = page.locator('.ant-drawer-content').filter({ hasText: '新建角色' });
      await drawer.waitFor({ state: 'visible' });
      const flagsRow = drawer.locator('[data-testid="role-flags-row"]');
      const flagBoxes = await Promise.all([
        flagsRow.locator('.ant-select-selector').first().boundingBox(),
        flagsRow.locator('[aria-label="设为默认角色"]').boundingBox(),
        flagsRow.locator('[aria-label="状态"]').boundingBox(),
      ]);
      ok('权限范围/默认/状态同一行', flagBoxes.every((b) => b && Math.abs(b.y - flagBoxes[0].y) < 18),
        `ys=${flagBoxes.map((b) => b?.y).join(',')}`);
      ok('默认角色文案已更名', (await flagsRow.innerText()).includes('设为默认角色'));
      ok('状态为滑块', (await flagsRow.locator('[aria-label="状态"]').getAttribute('class')).includes('ant-switch'));
      ok('新建默认自定义数据权限', (await flagsRow.locator('.ant-select-selection-item').innerText()).includes('自定义数据权限'));
      ok('默认展示权限树与视图切换', (await drawer.locator('.ant-tree').count()) > 0
        && (await drawer.locator('[data-testid="role-perm-view"]').count()) > 0);
      ok('旧权限范围标签已删除', !(await drawer.innerText()).includes('权限范围（红线项将被拒绝）'));
      await drawer.screenshot({ path: path.join(OUT, `_e2e_role_v2_form_custom_${RUN}.png`) });

      // 切「全部数据权限」→ 树与视图切换隐藏
      await flagsRow.locator('.ant-select-selector').first().click();
      await sleep(250);
      await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '全部数据权限' }).click();
      await sleep(400);
      ok('全部数据权限隐藏权限树', (await drawer.locator('.ant-tree').count()) === 0
        && (await drawer.locator('[data-testid="role-perm-view"]').count()) === 0);
      await drawer.screenshot({ path: path.join(OUT, `_e2e_role_v2_form_all_${RUN}.png`) });

      // 保存「全部数据权限」角色：前端补齐该层全量权限
      const nameAll = `E2E_ROLE_V2_ALL_${RUN}`;
      await drawer.locator('input#name').fill(nameAll);
      await drawer.getByRole('button', { name: /保\s*存/ }).click();
      await sleep(1000);
      const allCreated = (await api('/templates')).body.find((t) => t.name === nameAll);
      if (allCreated?.id) created.push(allCreated.id);
      ok('表单保存全部数据权限', allCreated?.dataScope === 'all' && (allCreated?.funcPerms?.length ?? 0) > 1,
        `scope=${allCreated?.dataScope} perms=${allCreated?.funcPerms?.length}`);

      // 再次新建：默认仍为自定义 → 树恢复 → 保存自定义角色
      await page.getByRole('button', { name: '新建角色' }).click();
      drawer = page.locator('.ant-drawer-content').filter({ hasText: '新建角色' });
      await drawer.waitFor({ state: 'visible' });
      const flagsRow2 = drawer.locator('[data-testid="role-flags-row"]');
      ok('再次新建仍默认自定义数据权限',
        (await flagsRow2.locator('.ant-select-selection-item').innerText()).includes('自定义数据权限'));
      ok('切回自定义恢复权限树', (await drawer.locator('.ant-tree').count()) > 0);
      const nameC = `E2E_ROLE_V2_C_${RUN}`;
      await drawer.locator('input#name').fill(nameC);
      const formBoxes = drawer.locator('.ant-tree-checkbox:not(.ant-tree-checkbox-disabled)');
      ok('表单自定义权限树可勾选', (await formBoxes.count()) > 0, `count=${await formBoxes.count()}`);
      if (await formBoxes.count()) await formBoxes.first().click();
      await sleep(200);
      await drawer.getByRole('button', { name: /保\s*存/ }).click();
      await sleep(1000);
      const formCreated = (await api('/templates')).body.find((t) => t.name === nameC);
      if (formCreated?.id) created.push(formCreated.id);
      ok('表单保存自定义权限范围', formCreated?.dataScope === 'custom' && (formCreated?.funcPerms?.length ?? 0) > 0,
        `scope=${formCreated?.dataScope} perms=${formCreated?.funcPerms}`);

      // 编辑态：全部数据权限角色 → 下拉回填 all 且树隐藏
      const rowAll = page.locator('tbody tr', { hasText: nameAll }).first();
      await rowAll.getByText('编辑', { exact: true }).click();
      drawer = page.locator('.ant-drawer-content').filter({ hasText: '编辑角色' });
      await drawer.waitFor({ state: 'visible' });
      ok('编辑态回填全部数据权限', (await drawer.locator('[data-testid="role-flags-row"] .ant-select-selection-item').innerText()).includes('全部数据权限'));
      ok('编辑态全部数据权限隐藏权限树', (await drawer.locator('.ant-tree').count()) === 0
        && (await drawer.locator('[data-testid="role-perm-view"]').count()) === 0);
      await page.keyboard.press('Escape');
      await sleep(500);

      // v2.3 编辑态组织层下拉可修改，且切层后能保存
      const rowC = page.locator('tbody tr', { hasText: nameC }).first();
      await rowC.getByText('编辑', { exact: true }).click();
      drawer = page.locator('.ant-drawer-content').filter({ hasText: '编辑角色' });
      await drawer.waitFor({ state: 'visible' });
      const orgSelect = drawer.locator('.ant-form-item').filter({ hasText: '组织层' }).first().locator('.ant-select');
      ok('编辑态组织层下拉未禁用', !(await orgSelect.getAttribute('class')).includes('ant-select-disabled'),
        `class=${await orgSelect.getAttribute('class')}`);
      await drawer.screenshot({ path: path.join(OUT, `_e2e_role_v2_edit_layer_${RUN}.png`) });
      await orgSelect.locator('.ant-select-selector').click();
      await sleep(250);
      await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '代理商' }).click();
      await sleep(350);
      ok('切层后权限范围回填沿用',
        (await drawer.locator('[data-testid="role-flags-row"] .ant-select-selection-item').innerText()).includes('自定义数据权限'));
      await drawer.getByRole('button', { name: /保\s*存/ }).click();
      await sleep(1000);
      const moved = (await api('/templates')).body.find((t) => t.id === formCreated.id);
      ok('编辑态组织层变更已落库', moved?.orgType === 'AGENT' && moved?.dataScope === 'custom'
        && (moved?.funcPerms?.length ?? 0) > 0,
        `orgType=${moved?.orgType} scope=${moved?.dataScope} perms=${JSON.stringify(moved?.funcPerms)}`);
      await api(`/templates/${formCreated.id}`, 'patch', {
        orgType: 'CONSOLE', dataScope: 'custom', funcPerms: formCreated.funcPerms,
      });
      await sleep(300);

      // 权限域点击 → 弹窗（两档数据源与表单一致）
      const row = page.locator('tbody tr', { hasText: nameA }).first();
      await row.locator('td').filter({ hasText: '自定义数据权限' }).click();
      await page.locator('.ant-modal').filter({ hasText: '数据权限域' }).waitFor({ state: 'visible' });
      const modal = page.locator('.ant-modal').filter({ hasText: '数据权限域' });
      ok('弹窗标题', (await modal.locator('.ant-modal-title').innerText()).includes('数据权限域'));
      const info = await modal.locator('input.ant-input[disabled]').evaluateAll((els) => els.map((e) => ({
        value: e.value, disabled: e.disabled, bg: getComputedStyle(e).backgroundColor,
      })));
      ok('角色名称/组织层灰色不可编辑', info.length === 2 && info.every((x) => x.disabled
        && !['rgb(255, 255, 255)', 'rgba(0, 0, 0, 0)'].includes(x.bg)), `info=${JSON.stringify(info)}`);
      ok('角色名称回填', info.some((x) => x.value === nameA), `info=${JSON.stringify(info)}`);
      ok('组织层回填', info.some((x) => x.value === '管理总台'), `info=${JSON.stringify(info)}`);

      await modal.locator('.ant-select-selector').first().click();
      await sleep(300);
      const opts = await page.locator('.ant-select-dropdown:visible .ant-select-item-option').allInnerTexts();
      ok('弹窗仅保留两档权限范围', opts.filter((o) => /数据权限/.test(o)).length === 2
        && opts.some((o) => o.includes('全部数据权限')) && opts.some((o) => o.includes('自定义数据权限')), `opts=${opts.join('|')}`);
      ok('弹窗旧档位已删除', !opts.some((o) => /本部门|仅本人/.test(o)), `opts=${opts.join('|')}`);
      await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '全部数据权限' }).click();
      await sleep(350);
      ok('弹窗全部数据权限隐藏树', (await modal.locator('.ant-tree').count()) === 0);

      await modal.locator('.ant-select-selector').first().click();
      await sleep(300);
      await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '自定义数据权限' }).click();
      await sleep(400);
      ok('自定义时展开权限树', (await modal.locator('.ant-tree').count()) > 0);
      await modal.screenshot({ path: path.join(OUT, `_e2e_role_v2_modal_${RUN}.png`) });
      await modal.locator('.ant-modal-footer button').filter({ hasText: '确 定' }).click();
      await sleep(1000);
      const saved = (await api('/templates')).body.find((t) => t.id === a.body.id);
      ok('自定义数据权限已落库', saved?.dataScope === 'custom' && (saved?.funcPerms?.length ?? 0) > 0,
        `scope=${saved?.dataScope} perms=${saved?.funcPerms}`);

      // 默认 Switch：开启 B 后 A（若曾为默认）与其余全部失效
      const rowB = page.locator('tbody tr', { hasText: nameB }).first();
      await rowB.locator('.ant-switch').first().click();
      await sleep(900);
      const afterDefault = (await api('/templates')).body;
      const defaults = afterDefault.filter((t) => t.isDefault);
      ok('默认角色全局唯一', defaults.length === 1 && defaults[0].id === b.body.id,
        `defaults=${defaults.map((t) => t.name).join(',')}`);

      // 状态 Switch：停用 B
      await page.reload({ waitUntil: 'domcontentloaded' });
      await sleep(1500);
      const rowB2 = page.locator('tbody tr', { hasText: nameB }).first();
      await rowB2.locator('.ant-switch').nth(1).click();
      await sleep(900);
      const disabled = (await api('/templates')).body.find((t) => t.id === b.body.id);
      ok('状态滑块可停用', disabled?.status === 'DISABLED', `status=${disabled?.status}`);

      await page.screenshot({ path: path.join(OUT, `_e2e_role_v2_console_${RUN}.png`), fullPage: true });
    }
    await page.close();
  }
} finally {
  if (adminH) {
    const api = (p, m = 'get', b) => fetch(`${API}/org-governance${p}`, {
      method: m.toUpperCase(), headers: adminH, body: b ? JSON.stringify(b) : undefined,
    }).then(async (r) => ({ status: r.status, body: await r.json() }));
    for (const id of created) {
      try { await api(`/templates/${id}`, 'delete'); } catch { /* 清理失败不掩盖断言 */ }
    }
    if (prevDefault) {
      try { await api(`/templates/${prevDefault.id}`, 'patch', { isDefault: true }); } catch { /* 同上 */ }
    }
  }
  await browser.close();
}

console.log(`\n==== RESULT pass=${pass} fail=${fail} ====`);
process.exitCode = fail ? 1 : 0;
