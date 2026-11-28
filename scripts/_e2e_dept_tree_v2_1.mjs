/**
 * 部门管理 v2.2 · 浏览器 E2E（admin:5174 / api:3000 需已启动）
 * 覆盖：
 *  1) 顶部仅「管理总台 / 全平台」双单选，默认管理总台；全平台选中才出现搜索框+搜索按钮；
 *  2) 加载性能：平台树只请求 1 次批量端点，不再 N+1；
 *  3) 固定层级：庆柬云→省全名→州/地区（地级市为城市名·代理商名）→城市名·代理商名→辖区名·服务商名，未绑定归「其他」；
 *     省名保留全名（新疆维吾尔自治区），地区/州保留原名并取其下城市拼代理商（喀什地区→喀什市·代理商），辖区名去市后缀（喀什市→喀什）；
 *  4) 关键词检索（代理商 / 服务商 / 手机号）过滤并保留命中分支；
 *  5) 展开/折叠 Switch 与切回管理总台的状态可预测。
 */
import { chromium } from 'playwright';

const API = 'http://localhost:3000/api';
const ADMIN = 'http://localhost:5174';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  ✅', n); } else { fail++; console.log('  ❌', n, d ? '→ ' + d : ''); } };

async function login(account, password) {
  const r = await fetch(`${API}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account, password }),
  });
  return r.json();
}
async function openView(page, sess, view) {
  await page.goto(`${ADMIN}/login`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(([tk, us, v]) => {
    localStorage.setItem('access_token', tk);
    localStorage.setItem('h5_admin_token', tk);
    localStorage.setItem('user_info', JSON.stringify(us));
    localStorage.setItem('h5_admin_user', JSON.stringify(us));
    localStorage.setItem('layer.view', v);
  }, [sess.accessToken, sess.user ?? {}, view]);
  await page.goto(`${ADMIN}/admin/org-depts`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(2200);
}
async function switchToSuperMode(page) {
  const modes = page.locator('.ap-mode');
  const n = await modes.count();
  if (n > 1) {
    for (let i = 0; i < n; i++) {
      const txt = (await modes.nth(i).innerText()) || '';
      if (!/只读/.test(txt)) { await modes.nth(i).click(); await sleep(300); break; }
    }
  }
}
const rowCount = (page) => page.locator('.ant-table-tbody tr.ant-table-row').count();
const bodyText = (page) => page.locator('.ant-table-tbody').first().innerText().catch(() => '');
const rowDepths = (page) => page.locator('.ant-table-tbody tr.ant-table-row .dept-tree-chevron').evaluateAll(
  (els) => els.map((e) => Math.round(parseInt(e.parentElement?.style?.paddingLeft || '0', 10) / 20)),
);

const browser = await chromium.launch({ headless: true });
try {
  const sess = await login('13800000002', 'dev123456');
  ok('ADMIN 登录', !!sess.accessToken);
  const page = await browser.newPage({ viewport: { width: 1500, height: 980 } });
  const requests = [];
  page.on('request', (r) => requests.push(r.url()));
  await openView(page, sess, 'console');
  await switchToSuperMode(page);
  await sleep(600);

  /* ===== 1) 顶部双单选 + 搜索条件出现 ===== */
  console.log('\n===== 顶部双单选与搜索框 =====');
  const labels = await page.locator('.ant-radio-button-wrapper').allInnerTexts();
  ok('顶部仅两个单选按钮', labels.length === 2, labels.join('|'));
  ok('按钮文案为管理总台/全平台', /管理总台/.test(labels[0] || '') && /全平台/.test(labels[1] || ''), labels.join('|'));
  ok('默认选中管理总台', /管理总台/.test(await page.locator('.ant-radio-button-wrapper-checked').first().innerText()));
  ok('管理总台视角无搜索框', await page.locator('input[aria-label="全平台内容搜索"]').count() === 0);
  ok('默认管理总台有真实部门树', await rowCount(page) > 1);

  /* ===== 2) 全平台视角 + 单次请求 ===== */
  console.log('\n===== 全平台视角与加载性能 =====');
  requests.length = 0;
  const t0 = Date.now();
  await page.locator('.ant-radio-button-wrapper').filter({ hasText: '全平台' }).click();
  // 🔴 v2.4：默认折叠态只显示根+省（约 3 行），不能再等 >5 行；等省级节点「新疆」出现即可
  await page.waitForFunction(() => {
    const t = document.querySelector('.ant-table-tbody');
    return !!t && /新疆/.test(t.innerText || '');
  }, { timeout: 60000 });
  const readyMs = Date.now() - t0;
  ok('平台树快速渲染（<3s）', readyMs < 3000, `${readyMs}ms`);
  const treeCalls = requests.filter((u) => u.includes('org-governance/platform-tree')).length;
  const nPlusOne = requests.filter((u) => u.includes('/admin/agents') || /org-governance\/depts\?orgType=AGENT/.test(u)).length;
  ok('仅 1 次批量取数（in-flight 去重）', treeCalls === 1, `calls=${treeCalls}`);
  ok('无 N+1 逐代理商请求', nPlusOne === 0, `n=${nPlusOne}`);
  ok('全平台视角出现搜索输入框', await page.locator('input[aria-label="全平台内容搜索"]').count() === 1);
  ok('搜索占位符正确', /代理商 \/ 服务商 \/ 手机号/.test(await page.locator('input[aria-label="全平台内容搜索"]').getAttribute('placeholder') || ''));
  // 🔴 antd 两字按钮会插空格（「搜 索」），按 /搜\s*索/ 匹配（与既有 /保\s*存/ 同一坑）
  ok('搜索按钮存在', await page.locator('button').filter({ hasText: /搜\s*索/ }).count() === 1);
  // 🔴 v2.3：选「全平台」时列头开关默认折叠（仅一级根+二级）
  const pSwitchInit = page.locator('.ant-table-thead th').filter({ hasText: '部门名称' }).locator('.ant-switch');
  ok('全平台选中时开关默认折叠', /折\s*叠/.test(await pSwitchInit.locator('.ant-switch-inner').innerText()));
  const initDepths = await rowDepths(page);
  ok('默认折叠仅一级根+二级', initDepths.every((d) => d <= 1) && initDepths.includes(1), `depths=${initDepths.join(',')}`);
  ok('折叠态仅显示根+省（≤5 行）', await rowCount(page) <= 5 && await rowCount(page) >= 2, `rows=${await rowCount(page)}`);
  // 临时展开记录全量行数，供后续搜索恢复对比
  await pSwitchInit.click();
  await sleep(500);
  const allRows = await rowCount(page);
  ok('展开后显示三级节点', (await rowDepths(page)).some((d) => d >= 2), `rows=${allRows}`);
  await pSwitchInit.click();
  await sleep(500);

  /* ===== 3) 固定层级结构 + 省全名/州地区/城市/辖区名 ===== */
  console.log('\n===== 固定层级结构与区域命名 =====');
  const foldedText = await bodyText(page);
  ok('二级省名保留全名（新疆维吾尔自治区）', /新疆维吾尔自治区/.test(foldedText), foldedText.slice(0, 160));
  ok('未绑定记录归入「其他」分组', /其他/.test(foldedText), foldedText.slice(0, 200));
  ok('折叠态仅到二级（不显示代理商）', !/·/.test(foldedText), foldedText.slice(0, 200));
  // 临时展开核对三级 / 四级 / 五级命名，随后回到折叠态
  await pSwitchInit.click();
  await sleep(600);
  const fullText = await bodyText(page);
  // 🔴 代理商绑定辖区会随测试数据漂移（如达坂城区/乌鲁木齐市），只断言「地名·代理商」形态
  ok('地级市三级直接为「城市名·代理商名」', /(市|区|县)·[^·]+/.test(fullText), fullText.slice(0, 400));
  ok('三级保留自治州/地区全名', /昌吉回族自治州/.test(fullText) && /喀什地区/.test(fullText) && /巴音郭楞蒙古自治州/.test(fullText), fullText.slice(0, 400));
  ok('四级「城市名·代理商名」', /喀什市·|昌吉市·|库尔勒市·|伊宁市·/.test(fullText), fullText.slice(0, 500));
  ok('五级「辖区名·服务商名」', /天山区·|沙依巴克区·|疏附县·|库尔勒·|喀什·|阜康·/.test(fullText), fullText.slice(0, 700));
  ok('五层缩进真实存在（depth≥4）', (await rowDepths(page)).some((d) => d >= 4), `depths=${(await rowDepths(page)).join(',')}`);
  ok('一级根节点仍为庆柬云', /庆柬云/.test(fullText));
  await pSwitchInit.click();
  await sleep(500);

  /* ===== 4) 关键词检索 ===== */
  console.log('\n===== 关键词检索（代理商 / 服务商 / 手机号） =====');
  const input = page.locator('input[aria-label="全平台内容搜索"]');
  const search = async (kw) => {
    await input.fill(kw);
    await page.locator('button').filter({ hasText: /搜\s*索/ }).click();
    await sleep(500);
    return { rows: await rowCount(page), text: await bodyText(page), hint: await page.locator('body').innerText() };
  };
  const byAgent = await search('马俊');
  ok('按代理商名检索命中', byAgent.rows > 0 && /马俊/.test(byAgent.text), `rows=${byAgent.rows}`);
  ok('检索结果少于全量', byAgent.rows < allRows, `${byAgent.rows}/${allRows}`);
  ok('检索提示可见', /命中 \d+ 个节点/.test(byAgent.hint));
  const byPhone = await search('13900009850');
  ok('按手机号检索命中', byPhone.rows > 0 && /13900009850/.test(byPhone.text), `rows=${byPhone.rows} text=${byPhone.text.slice(0, 120)}`);
  const byProvider = await search('祖力皮亚');
  ok('按服务商名检索命中', byProvider.rows > 0 && /祖力皮亚/.test(byProvider.text), `rows=${byProvider.rows}`);
  const none = await search('不存在的关键词_zzz');
  ok('无命中时仅保留根节点', none.rows <= 1, `rows=${none.rows}`);
  await search('');
  ok('清空检索恢复全量', await rowCount(page) === allRows, `rows=${await rowCount(page)}`);
  // 🔴 v2.3：点击输入框 × 清空——立即丢弃缓存重新拉数，并回到折叠策略态
  await input.fill('马俊');
  await page.locator('button').filter({ hasText: /搜\s*索/ }).click();
  await sleep(400);
  const beforeClear = requests.filter((u) => u.includes('org-governance/platform-tree')).length;
  // 🔴 antd allowClear 图标是 input 的兄弟节点（在 affix-wrapper 内），不能从 input 内部定位
  const clearIcon = page.locator('.ant-input-clear-icon').first();
  await clearIcon.waitFor({ state: 'visible', timeout: 5000 });
  await clearIcon.click();
  await sleep(1200);
  const afterClear = requests.filter((u) => u.includes('org-governance/platform-tree')).length;
  ok('点击×清空触发平台树重新拉数', afterClear > beforeClear, `${beforeClear}→${afterClear}`);
  const afterClearRows = await rowCount(page);
  ok('点击×清空后恢复全量数据', afterClearRows >= 2 && !/命中 \d+ 个节点/.test(await page.locator('body').innerText()), `rows=${afterClearRows}`);

  /* ===== 5) 展开/折叠与视角切换 ===== */
  console.log('\n===== 展开/折叠与状态重置 =====');
  const pSwitch = page.locator('.ant-table-thead th').filter({ hasText: '部门名称' }).locator('.ant-switch');
  ok('平台树列头复用展开/折叠 Switch', await pSwitch.count() === 1);
  ok('清空后开关回到折叠态', /折\s*叠/.test(await pSwitch.locator('.ant-switch-inner').innerText()));
  await pSwitch.click();
  await sleep(500);
  const depths = await rowDepths(page);
  ok('拨到展开后显示三级', depths.some((d) => d >= 2), `depths=${depths.join(',')}`);
  await pSwitch.click();
  await sleep(500);
  await page.screenshot({ path: 'shots/_e2e_dept_platform_v2_5.png', fullPage: false }).catch(() => {});
  await page.locator('.ant-radio-button-wrapper').filter({ hasText: '管理总台' }).click();
  await sleep(1000);
  ok('切回管理总台', /管理总台/.test(await page.locator('.ant-radio-button-wrapper-checked').first().innerText()));
  ok('切回后搜索框消失', await page.locator('input[aria-label="全平台内容搜索"]').count() === 0);
  const swBack = page.locator('.ant-table-thead th').filter({ hasText: '部门名称' }).locator('.ant-switch');
  ok('切回后开关为展开态', /展\s*开/.test(await swBack.locator('.ant-switch-inner').innerText()));
  ok('切回后树恢复全层级', (await rowDepths(page)).some((d) => d >= 2));
  ok('管理总台板块名为总台部门树', /总台部门树/.test(await page.locator('body').innerText()));

  /* ===== 6) 新建部门表单：去组织字段 + 负责人/邮箱候选 ===== */
  console.log('\n===== 新建部门表单字段与候选 =====');
  await page.locator('button').filter({ hasText: /新\s*建\s*部\s*门/ }).click();
  await sleep(600);
  const drawer = page.locator('.ant-drawer-content');
  ok('新建部门抽屉打开', await drawer.count() === 1);
  const drawerText = await drawer.innerText();
  ok('表单无组织层字段', !/组织层/.test(drawerText), drawerText.slice(0, 200));
  ok('表单无组织ID字段', !/组织\s*ID/.test(drawerText));
  ok('负责人提示文案为只覆盖管理总台员工', /候选人只覆盖管理总台的员工/.test(drawerText));
  // 🔴 antd AutoComplete 底层为 Select，placeholder 落在 .ant-select-selection-placeholder，input 无 placeholder 属性
  ok('部门邮箱为组合框（可输入或选择）', await drawer.locator('#email.ant-select-selection-search-input').count() === 1);
  ok('邮箱组合框提示文案存在', /输入或选择部门邮箱/.test(await drawer.innerText()));
  await drawer.locator('#leader').click();
  await sleep(500);
  const leaderOpts = await page.locator('.ant-select-dropdown:visible .ant-select-item-option').allInnerTexts();
  ok('负责人候选下拉非空', leaderOpts.length > 0, `n=${leaderOpts.length}`);
  ok('负责人候选无组织层标注', !leaderOpts.some((s) => /服务商|代理商/.test(s)), leaderOpts.slice(0, 3).join('|'));
  await page.keyboard.press('Escape');

  console.log(`\n==== RESULT pass=${pass} fail=${fail} ====`);
  if (fail > 0) process.exitCode = 1;
} catch (e) {
  fail++;
  console.error('  EXCEPTION', e?.message || e);
  console.log(`\n==== RESULT pass=${pass} fail=${fail} ====`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
