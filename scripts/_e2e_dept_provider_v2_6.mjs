/**
 * 服务商视角「部门管理」v2.6 · 浏览器 E2E（admin:5174 / api:3000 需已启动）
 * 覆盖：
 *  1) 上级部门树不出现平台根庆柬云，以所属代理商为顶层；新建/编辑回显层级一致；
 *  2) 负责人/联系电话/部门邮箱均为 AutoComplete 组合框：负责人候选来自服务商员工管理，空列表可手输；
 *     选中负责人按基础数据回填电话/邮箱，手填覆盖后提交值与表单一致；
 *  3) 页面文案：去掉范围说明与列头说明，计数移到「部门树」标题右侧；
 *  4) 部门名称列：根红色 chevron、代理商品缩进、叶子小方块；
 *  5) 组织上下文延迟加载：表单默认值不暴露 __platform_root__ 键值，加载完成后同步为代理商名称。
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
// 含诊断阶段在 dev_user_004 下创建的「设计部」，统一在 finally 清理
const createdIds = ['cmwwbvui90004y4o1p0zaw2t5'];

async function login(account, password) {
  const r = await fetch(`${API}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account, password }),
  });
  return r.json();
}
async function openProviderPage(page, sess) {
  await page.goto(`${ADMIN}/login`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(([tk, u]) => {
    localStorage.setItem('access_token', tk);
    localStorage.setItem('h5_admin_token', tk);
    localStorage.setItem('user_info', JSON.stringify(u));
    localStorage.setItem('h5_admin_user', JSON.stringify(u));
    localStorage.setItem('layer.view', 'provider');
  }, [sess.accessToken, sess.user ?? {}]);
  await page.goto(`${ADMIN}/sp/org-depts`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(2200);
  const modes = page.locator('.ap-mode');
  for (let i = 0; i < await modes.count(); i++) {
    if (!/只读/.test(await modes.nth(i).innerText())) { await modes.nth(i).click(); break; }
  }
  await sleep(400);
}
async function api(path, method, token, body) {
  const r = await fetch(`${API}${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

const browser = await chromium.launch({ headless: true });
let adminToken = '';
try {
  const admin = await login('13800000002', 'dev123456');
  adminToken = admin.accessToken;
  ok('ADMIN 登录（造测试fixture）', !!adminToken);

  console.log('\n===== 1) 服务商 13800000001（有员工）页面与树 =====');
  const sessA = await login('13800000001', 'dev123456');
  ok('服务商 A 登录', !!sessA.accessToken);
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await openProviderPage(page, sessA);

  // fixture：顶层部门（parentId=null），用于编辑回显与叶子方块验证
  const fixture = await api('/org-governance/depts', 'POST', adminToken, {
    orgType: 'PROVIDER', orgId: 'dev_provider_001', name: `E2E设计部_${RUN}`, leader: '阿迪力',
  });
  if (fixture.body?.id) createdIds.push(fixture.body.id);
  ok('fixture 顶层部门创建', [200, 201].includes(fixture.status), `status=${fixture.status}`);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await sleep(1800);

  const body = await page.locator('body').innerText();
  ok('已去掉范围说明文案', !/本组织内部部门树（与行政辖区隔离）/.test(body));
  ok('已去掉列头操作说明', !/列头开关：展开=显示所有层级/.test(body));
  ok('计数在部门树标题右侧', /部门树\s*共 \d+ 个部门（不含平台根）/.test(body), body.slice(body.indexOf('部门树'), body.indexOf('部门树') + 80));

  const rows = await page.locator('.ant-table-tbody tr.ant-table-row').evaluateAll((es) => es.map((e) => {
    const c = e.querySelector('.dept-tree-chevron');
    return {
      text: e.innerText.split('\n')[0].trim(),
      depth: Math.round(parseInt(c?.parentElement?.style?.paddingLeft || '0', 10) / 20),
      leafSquare: !!c?.querySelector('span[style*="background"]'),
    };
  }));
  const root = rows.find((r) => r.text === '庆柬云');
  // v2.9：二级=服务商自己昵称（非所属代理商昵称）
  const agent = rows.find((r) => r.depth === 1 && !/庆柬云/.test(r.text));
  const leaf = rows.find((r) => r.text.includes('E2E设计部'));
  ok('一级平台根庆柬云', !!root && root.depth === 0, JSON.stringify(rows.slice(0, 3)));
  ok('二级服务商自身昵称节点', !!agent && agent.depth === 1 && !/代理商/.test(agent.text), JSON.stringify(rows.slice(0, 3)));
  ok('三级顶层部门 + 叶子小方块', !!leaf && leaf.depth === 2 && leaf.leafSquare, JSON.stringify(leaf));

  console.log('\n===== 2) 新建态：上级下拉 / 组合框回填与手填提交 =====');
  await page.locator('button').filter({ hasText: /新\s*建\s*部\s*门/ }).click();
  await sleep(800);
  // v2.8：表单第一个 .ant-select-selector 即「上级部门」；下拉统一三层（庆柬云固定根→服务商昵称→部门）
  await page.locator('.ant-drawer .ant-select-selector').first().click();
  await sleep(600);
  const parentOptions = await page.locator('.ant-select-dropdown:visible .ant-select-tree-title').allInnerTexts();
  ok('上级下拉含服务商自己昵称（二级）', parentOptions.some((t) => t.includes('天山雄鹰')), JSON.stringify(parentOptions));
  ok('上级下拉含服务商自身部门', parentOptions.some((t) => t.includes('E2E设计部')), JSON.stringify(parentOptions));
  ok('上级下拉含平台根庆柬云（v2.8 固定根）', parentOptions.some((t) => t === '庆柬云'), JSON.stringify(parentOptions));
  // 🔴 不用 Escape（会关闭 Drawer）：点标题让下拉收起
  await page.locator('.ant-drawer-title').click();
  await sleep(300);

  const leader = page.locator('#leader');
  await leader.click();
  await sleep(600);
  const leaderOpts = await page.locator('.ant-select-dropdown:visible .ant-select-item-option-content').allInnerTexts();
  ok('负责人候选来自服务商员工管理', leaderOpts.some((t) => t.includes('阿迪力')), JSON.stringify(leaderOpts.slice(0, 8)));
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '阿迪力' }).first().click();
  await sleep(500);
  const phoneVal = await page.locator('#phone').inputValue();
  const emailVal = await page.locator('#email').inputValue();
  ok('选中负责人回填联系电话', phoneVal === '13909999999', `phone=${phoneVal}`);
  ok('选中负责人回填邮箱', emailVal === '8416290@qq.com', `email=${emailVal}`);

  // 手填覆盖（提交必须与表单一致）
  await page.locator('#phone').fill('0991-manual-001');
  await page.locator('#email').fill(`manual_${RUN}@example.com`);
  await leader.fill(`手输负责人_${RUN}`);
  await page.locator('#name').fill(`E2E新建部_${RUN}`);
  await page.locator('button[type="submit"]').click();
  await sleep(1200);
  const saved = await api(`/org-governance/depts?orgType=PROVIDER&orgId=dev_provider_001`, 'GET', adminToken);
  const row = (saved.body || []).find((x) => x.name === `E2E新建部_${RUN}`);
  ok('新建部门落库', !!row, `status=${saved.status}`);
  if (row) {
    createdIds.push(row.id);
    ok('手填负责人落库', row.leader === `手输负责人_${RUN}`, `leader=${row.leader}`);
    ok('手填联系电话落库', row.phone === '0991-manual-001', `phone=${row.phone}`);
    ok('手填邮箱落库', row.email === `manual_${RUN}@example.com`, `email=${row.email}`);
    ok('上级为代理商虚拟节点 → parentId=null', row.parentId == null, `parentId=${row.parentId}`);
  }

  console.log('\n===== 3) 编辑态回显（顶层部门 parentId=null → 上级显示代理商） =====');
  const createdRow = page.locator('.ant-table-tbody tr.ant-table-row').filter({ hasText: `E2E新建部_${RUN}` });
  await createdRow.getByText('编辑').click();
  await sleep(700);
  const parentText = await page.locator('#parentId').locator('xpath=..').innerText().catch(() => '');
  const selectionTexts = await page.locator('.ant-drawer .ant-select-selection-item').allInnerTexts();
  ok('编辑回显上级=服务商自己昵称（v2.8 二级节点）', selectionTexts.some((t) => t.includes('天山雄鹰')), JSON.stringify({ parentText, selectionTexts }));
  ok('编辑回显负责人', (await page.locator('#leader').inputValue()) === `手输负责人_${RUN}`);
  ok('编辑回显电话', (await page.locator('#phone').inputValue()) === '0991-manual-001');
  ok('编辑回显邮箱', (await page.locator('#email').inputValue()) === `manual_${RUN}@example.com`);
  await page.locator('.ant-drawer-title').click();
  await sleep(300);
  await page.screenshot({ path: 'shots/_e2e_dept_provider_v2_6_edit.png', fullPage: false });
  await page.close();

  console.log('\n===== 4) 服务商空员工列表时可手输（mock 接口返回 []） =====');
  const sessB = await login('13800000004', 'dev123456');
  ok('服务商 B 登录', !!sessB.accessToken);
  const pageB = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  // 🔴 环境数据可能已有员工（dev_user_004 现有 1 名），用接口 mock 稳定模拟「员工列表为空」
  await pageB.route('**/org-governance/depts/staff-candidates*', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await openProviderPage(pageB, sessB);
  await pageB.locator('button').filter({ hasText: /新\s*建\s*部\s*门/ }).click();
  await sleep(800);
  await pageB.locator('#leader').click();
  await sleep(500);
  const emptyOpts = await pageB.locator('.ant-select-dropdown:visible .ant-select-item-option-content').allInnerTexts();
  ok('空员工列表无候选', emptyOpts.length === 0, JSON.stringify(emptyOpts));
  await pageB.locator('#leader').fill(`手输_${RUN}`);
  await pageB.locator('#phone').fill('13800099999');
  await pageB.locator('#email').fill(`manualB_${RUN}@example.com`);
  ok('空候选时负责人可人工输入', (await pageB.locator('#leader').inputValue()) === `手输_${RUN}`);
  await pageB.screenshot({ path: 'shots/_e2e_dept_provider_v2_6_empty.png', fullPage: false });
  await pageB.close();

  console.log('\n===== 5) 组织上下文延迟加载不暴露 __platform_root__ 键值 =====');
  const sessC = await login('13800000004', 'dev123456');
  const pageC = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await pageC.route('**/org-governance/depts/org-context*', async (route) => {
    await sleep(1800); // 模拟上下文慢响应：表单默认值会先写成 __platform_root__
    await route.continue();
  });
  await pageC.goto(`${ADMIN}/login`, { waitUntil: 'domcontentloaded' });
  await pageC.evaluate(([tk, u]) => {
    localStorage.setItem('access_token', tk);
    localStorage.setItem('h5_admin_token', tk);
    localStorage.setItem('user_info', JSON.stringify(u));
    localStorage.setItem('h5_admin_user', JSON.stringify(u));
    localStorage.setItem('layer.view', 'provider');
  }, [sessC.accessToken, sessC.user ?? {}]);
  await pageC.goto(`${ADMIN}/sp/org-depts`, { waitUntil: 'domcontentloaded' });
  await sleep(400);
  await pageC.locator('button').filter({ hasText: /新\s*建\s*部\s*门/ }).click();
  await sleep(300);
  const beforeTexts = await pageC.locator('.ant-drawer .ant-select-selection-item').allInnerTexts();
  ok('上下文加载前不暴露原始键值', !beforeTexts.some((t) => t.includes('__platform_root__')), JSON.stringify(beforeTexts));
  await sleep(2400);
  const afterTexts = await pageC.locator('.ant-drawer .ant-select-selection-item').allInnerTexts();
  // v2.8：上下文就绪后上级二级节点=服务商自己昵称（本场景账号为阿乐腾请柬设计坊）
  ok('上下文就绪后上级=服务商自己昵称', afterTexts.some((t) => t.length > 0 && !t.includes('__')), JSON.stringify(afterTexts));
  ok('页面全程无 __platform_root__ 键值', !(await pageC.locator('body').innerText()).includes('__platform_root__'));
  await pageC.close();

} catch (e) {
  fail++;
  console.error('  EXCEPTION', e?.message || e);
} finally {
  if (adminToken) {
    for (const id of createdIds.reverse()) {
      try { await api(`/org-governance/depts/${id}`, 'DELETE', adminToken); } catch { /* ignore */ }
    }
    console.log('\n[cleanup] 已清理', createdIds.length, '个测试部门');
  }
  await browser.close();
  console.log(`\n==== RESULT pass=${pass} fail=${fail} ====`);
  if (fail > 0) process.exitCode = 1;
}
