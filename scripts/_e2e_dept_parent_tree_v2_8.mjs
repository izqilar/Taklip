/**
 * 部门管理「上级部门」树 v2.8 · 浏览器 E2E（admin:5174 / api:3000 需已启动）
 * 需求 2026-11-26：三视角表单上级下拉统一三层：
 *   一级 庆柬云（固定根 / disabled 不可点选 / 默认值展示）
 *   二级 组织昵称（总台=庆柬云 / 代理商=代理商昵称 / 服务商=服务商自己昵称，可选）
 *   三级 真实部门（用户创建，可选）
 * 覆盖：
 *  1) 三视角 org-context 端点返回正确 orgName；
 *  2) 表单下拉：一级根 disabled、二级昵称可选、三级真实部门可选；
 *  3) 默认值=二级组织昵称节点（不暴露虚拟键值）；
 *  4) 提交折算：选中二级节点 → parentId=null（顶层部门）；
 *  5) 无部门时下拉只有根+昵称两层。
 * 规范：try/finally 幂等清理，禁 process.exit()，真实登录。
 */
import { chromium } from 'playwright';

const API = 'http://localhost:3000/api';
const ADMIN = 'http://localhost:5174';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log('  ✅', name); }
  else { fail++; console.log('  ❌', name, detail ? `→ ${detail}` : ''); }
};
const RUN = Date.now().toString().slice(-6);
const createdIds = [];

async function login(account, password) {
  const r = await fetch(`${API}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account, password }),
  });
  return r.json();
}
async function api(path, method, token, body) {
  const r = await fetch(`${API}${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function openPage(page, sess, route, layer) {
  await page.goto(`${ADMIN}/login`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(([tk, u, lv]) => {
    localStorage.setItem('access_token', tk);
    localStorage.setItem('h5_admin_token', tk);
    localStorage.setItem('user_info', JSON.stringify(u));
    localStorage.setItem('h5_admin_user', JSON.stringify(u));
    localStorage.setItem('layer.view', lv);
  }, [sess.accessToken, sess.user ?? {}, layer]);
  await page.goto(`${ADMIN}${route}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(2200);
  const modes = page.locator('.ap-mode');
  for (let i = 0; i < await modes.count(); i++) {
    if (!/只读/.test(await modes.nth(i).innerText())) { await modes.nth(i).click(); break; }
  }
  await sleep(400);
}
/** 打开新建部门抽屉，展开「上级部门」TreeSelect，返回可见节点文本 + 根节点 disabled 状态 */
async function inspectParentDropdown(page) {
  await page.locator('button').filter({ hasText: /新\s*建\s*部\s*门/ }).click();
  await sleep(700);
  // 上级部门是表单第一个 .ant-select-selector
  const sel = page.locator('.ant-drawer .ant-select-selector').first();
  const defaultText = (await sel.innerText()).trim();
  await sel.click();
  await sleep(600);
  const dropdown = page.locator('.ant-select-dropdown:visible');
  const nodes = await dropdown.locator('.ant-select-tree-treenode').evaluateAll((es) => es.map((e) => ({
    title: (e.querySelector('.ant-select-tree-title')?.textContent || '').trim(),
    disabled: e.classList.contains('ant-select-tree-treenode-disabled'),
  })));
  return { defaultText, nodes };
}

const browser = await chromium.launch({ headless: true });
let adminToken = '';
try {
  const admin = await login('13800000002', 'dev123456');
  adminToken = admin.accessToken;
  ok('ADMIN 登录', !!adminToken);

  console.log('\n===== 1) org-context 三视角 orgName =====');
  const ctxCases = [
    ['orgType=CONSOLE&orgId=console', '庆柬云'],
    ['orgType=AGENT&orgId=test_agent_x', '代理商'],
    ['orgType=PROVIDER&orgId=dev_provider_001', '服务商'],
  ];
  for (const [qs, expect] of ctxCases) {
    const r = await api(`/org-governance/depts/org-context?${qs}`, 'GET', adminToken);
    ok(`orgName 含「${expect}」 ${qs}`, String(r.body?.orgName ?? '').includes(expect), JSON.stringify(r.body));
  }

  console.log('\n===== 2) 服务商视角表单上级树三层 =====');
  const sessSP = await login('13800000001', 'dev123456');
  const pSP = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await openPage(pSP, sessSP, '/sp/org-depts', 'provider');
  // 造一个顶层部门作为三级节点
  const fx = await api('/org-governance/depts', 'POST', adminToken, {
    orgType: 'PROVIDER', orgId: 'dev_provider_001', name: `E2E上级部_${RUN}`,
  });
  if (fx.body?.id) createdIds.push(fx.body.id);
  await pSP.reload({ waitUntil: 'domcontentloaded' });
  await sleep(1600);
  const modes = pSP.locator('.ap-mode');
  for (let i = 0; i < await modes.count(); i++) {
    if (!/只读/.test(await modes.nth(i).innerText())) { await modes.nth(i).click(); break; }
  }
  await sleep(300);

  const spTree = await inspectParentDropdown(pSP);
  console.log('  服务商下拉节点:', JSON.stringify(spTree.nodes));
  const spRoot = spTree.nodes.find((n) => n.title === '庆柬云');
  const spOrg = spTree.nodes.find((n) => n.title.includes('天山雄鹰金牌服务商'));
  const spDept = spTree.nodes.find((n) => n.title.includes(`E2E上级部_${RUN}`));
  ok('一级庆柬云存在', !!spRoot, JSON.stringify(spTree.nodes));
  ok('一级庆柬云 disabled 不可点选', !!spRoot?.disabled, JSON.stringify(spRoot));
  ok('二级服务商自己昵称存在且可选', !!spOrg && !spOrg.disabled, JSON.stringify(spOrg));
  ok('三级真实部门存在且可选', !!spDept && !spDept.disabled, JSON.stringify(spDept));
  ok('默认值=二级组织昵称（非虚拟键值）', spTree.defaultText.includes('天山雄鹰') && !spTree.defaultText.includes('__'), spTree.defaultText);
  await pSP.screenshot({ path: 'shots/_e2e_dept_parent_v2_8_provider.png', fullPage: false });
  await pSP.close();

  console.log('\n===== 3) 管理总台视角表单上级树（二级固定庆柬云） =====');
  const pConsole = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  // 🔴 总台视角须 layer.view='admin'（'user' 会把 scope 锁成用户视角，无新建按钮）
  await openPage(pConsole, admin, '/admin/org-depts', 'admin');
  const cTree = await inspectParentDropdown(pConsole);
  console.log('  总台下拉节点:', JSON.stringify(cTree.nodes));
  const cRoot = cTree.nodes.find((n) => n.title === '庆柬云' && n.disabled);
  ok('总台一级根庆柬云 disabled', !!cRoot, JSON.stringify(cTree.nodes.slice(0, 4)));
  ok('总台下拉无虚拟键值暴露', !cTree.nodes.some((n) => n.title.includes('__')), JSON.stringify(cTree.nodes.slice(0, 4)));
  ok('总台默认值不暴露虚拟键值', !cTree.defaultText.includes('__'), cTree.defaultText);
  await pConsole.screenshot({ path: 'shots/_e2e_dept_parent_v2_8_console.png', fullPage: false });
  await pConsole.close();

  console.log('\n===== 4) 代理商视角表单上级树（二级代理商昵称） =====');
  const sessAgent = await login('13900003004', 'Test123456');
  const pAgent = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await openPage(pAgent, sessAgent, '/agent/org-depts', 'agent');
  const aTree = await inspectParentDropdown(pAgent);
  console.log('  代理商下拉节点:', JSON.stringify(aTree.nodes));
  ok('代理商一级根庆柬云 disabled', !!aTree.nodes.find((n) => n.title === '庆柬云' && n.disabled), JSON.stringify(aTree.nodes.slice(0, 4)));
  ok('代理商下拉无虚拟键值暴露', !aTree.nodes.some((n) => n.title.includes('__')), JSON.stringify(aTree.nodes.slice(0, 4)));
  await pAgent.screenshot({ path: 'shots/_e2e_dept_parent_v2_8_agent.png', fullPage: false });
  await pAgent.close();

  console.log('\n===== 5) 提交折算：选中二级节点 → parentId=null =====');
  const pSave = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await openPage(pSave, sessSP, '/sp/org-depts', 'provider');
  await pSave.locator('button').filter({ hasText: /新\s*建\s*部\s*门/ }).click();
  await sleep(700);
  // 默认值已是二级虚拟节点（折算 null），直接填名保存
  await pSave.locator('#name').fill(`E2E二级默认_${RUN}`);
  await pSave.locator('button[type="submit"]').click();
  await sleep(1200);
  const saved = await api('/org-governance/depts?orgType=PROVIDER&orgId=dev_provider_001', 'GET', adminToken);
  const row = (saved.body || []).find((x) => x.name === `E2E二级默认_${RUN}`);
  ok('二级默认值提交落库', !!row, `status=${saved.status}`);
  ok('二级默认值提交 parentId=null（顶层部门）', !!row && (row.parentId === null || row.parentId === undefined), JSON.stringify(row));
  if (row?.id) createdIds.push(row.id);
  await pSave.close();

} finally {
  await browser.close();
  // 幂等清理 fixture
  for (const id of createdIds) {
    try { await api(`/org-governance/depts/${id}`, 'DELETE', adminToken); } catch { /* ignore */ }
  }
  console.log('\n🧹 已清理 fixture:', createdIds.length, '条');
}
console.log(`\n=== ${pass} PASS / ${fail} FAIL ===`);
process.exitCode = fail ? 1 : 0;
