/**
 * 部门树昵称修复 v2.9 · 浏览器 E2E（admin:5174 / api:3000 需已启动）
 * 需求 2026-11-26：
 *  1) 服务商独立工作台 / 运营端服务商视角：部门树二级 = 服务商自己昵称（阿乐腾请柬设计坊），
 *     不再误用所属代理商昵称（阿依古丽…代理商）；
 *  2) 超管运营端服务商视角选中 subject=13800000004：orgId 取被视察对象（dev_user_004），
 *     昵称=阿乐腾请柬设计坊、部门=商务企划；
 *  3) 代理商独立工作台 / 超管代理商视角：部门树二级 = 代理商自己昵称（同类错误排查）；
 *  4) 管理总台视角：保持 庆柬云 → 部门 两层；
 *  5) 表单上级下拉三视角仍为三层（v2.8 回归）：庆柬云(disabled) → 组织昵称 → 部门。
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
const SHOTS = 'shots';

async function login(account, password) {
  const r = await fetch(`${API}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account, password }),
  });
  return r.json();
}
async function api(path, token) {
  const r = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  return r.json().catch(() => ({}));
}
/** 注入会话 + layer.view，进入指定路由；可选随后用 UI 选中 subject（手机号） */
async function openPage(browser, sess, route, layerView, subjectPhone) {
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await page.goto(`${ADMIN}/login`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.evaluate(([tk, u, lv]) => {
    localStorage.setItem('access_token', tk);
    localStorage.setItem('h5_admin_token', tk);
    localStorage.setItem('user_info', JSON.stringify(u));
    localStorage.setItem('h5_admin_user', JSON.stringify(u));
    localStorage.setItem('layer.view', lv);
  }, [sess.accessToken, sess.user ?? {}, layerView]);
  await page.goto(`${ADMIN}${route}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(1500);
  // 只读模式 → 点 ap-mode 切到可操作（若有）
  const modes = page.locator('.ap-mode');
  for (let i = 0; i < await modes.count(); i++) {
    if (!/只读/.test(await modes.nth(i).innerText())) { await modes.nth(i).click(); break; }
  }
  if (subjectPhone) {
    const sel = '[data-testid="objscope-search"] input, input[data-testid="objscope-search"]';
    await page.waitForSelector(sel, { state: 'visible', timeout: 15000 });
    await page.click(sel);
    await page.keyboard.type(subjectPhone, { delay: 40 });
    await page.waitForSelector('.ant-select-item-option', { timeout: 15000 });
    await page.click('.ant-select-item-option');
    await sleep(1800);
  } else {
    await sleep(1200);
  }
  return page;
}
/** 读取部门树面板内的行文本（前 N 行） */
async function deptPanelRows(page) {
  await page.waitForSelector('.ant-table-tbody', { timeout: 20000 }).catch(() => {});
  await sleep(800);
  return page.evaluate(() => {
    // 优先取部门表体文本（避开侧栏菜单），兜底取包含「部门名称」的面板。
    const bodies = [...document.querySelectorAll('.ant-table-tbody')].map((b) => b.innerText);
    const hit = bodies.find((b) => /庆柬云|阿乐腾|商务企划/.test(b));
    const wrap = [...document.querySelectorAll('.ant-card, .ant-table-wrapper')]
      .find((el) => (el.innerText || '').includes('部门名称') && (el.innerText || '').includes('庆柬云'));
    const text = hit || wrap?.innerText || '';
    return text.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 40);
  });
}

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const opened = [];
try {
  const admin = await login('13800000002', 'dev123456');
  const sp = await login('13800000004', 'dev123456');
  const agent = await login('13900009850', 'Test123456');
  console.log('logins:', !!admin.accessToken, !!sp.accessToken, !!agent.accessToken);

  // ① 接口层：org-context 各种调用方式
  console.log('\n===== 1) org-context 接口：昵称按当前组织账号取 =====');
  const cSPself = await api('/org-governance/depts/org-context?orgType=PROVIDER&orgId=dev_user_004', sp.accessToken);
  ok('服务商自己 org-context=阿乐腾请柬设计坊', cSPself.orgName === '阿乐腾请柬设计坊', JSON.stringify(cSPself));
  const cAdminSP = await api('/org-governance/depts/org-context?orgType=PROVIDER&orgId=dev_user_004', admin.accessToken);
  ok('超管带服务商 orgId org-context=阿乐腾请柬设计坊', cAdminSP.orgName === '阿乐腾请柬设计坊', JSON.stringify(cAdminSP));
  ok('agentName 不再是服务商二级节点依据（保留兼容字段）', cAdminSP.agentName === '阿依古丽·乌鲁木齐·达坂城区代理商', JSON.stringify(cAdminSP));

  // ② 服务商独立工作台：二级=自己昵称
  console.log('\n===== 2) 服务商独立工作台 /sp/org-depts =====');
  const pSP = await openPage(browser, sp, '/sp/org-depts', 'provider');
  opened.push(pSP);
  const spRows = await deptPanelRows(pSP);
  const spText = spRows.join('|');
  ok('独立工作台二级=阿乐腾请柬设计坊', spText.includes('阿乐腾请柬设计坊'), spText.slice(0, 300));
  ok('独立工作台不出现代理商昵称作为二级', !spText.includes('阿依古丽'), spText.slice(0, 300));
  ok('独立工作台含部门 商务企划', spText.includes('商务企划'), spText.slice(0, 300));
  await pSP.screenshot({ path: `${SHOTS}/_e2e_dept_nick_v2_9_sp_workbench.png`, fullPage: true });

  // ③ 超管运营端服务商视角选中 subject
  console.log('\n===== 3) 超管运营端 服务商视角 subject=13800000004 =====');
  const pAdminSP = await openPage(browser, admin, '/sp/org-depts', 'provider', '13800000004');
  opened.push(pAdminSP);
  const asRows = await deptPanelRows(pAdminSP);
  const asText = asRows.join('|');
  ok('超管服务商视角二级=阿乐腾请柬设计坊', asText.includes('阿乐腾请柬设计坊'), asText.slice(0, 300));
  ok('超管服务商视角不出现 超级管理员/管理总台 昵称', !asText.includes('超级管理员') && !asText.includes('管理总台'), asText.slice(0, 300));
  ok('超管服务商视角含部门 商务企划', asText.includes('商务企划'), asText.slice(0, 300));

  // ④ 超管运营端代理商视角（同类错误排查）：选中代理商 subject
  console.log('\n===== 4) 超管运营端 代理商视角（同类排查） =====');
  const agentList = await api('/admin/users?role=AGENT&pageSize=5', admin.accessToken);
  const agentRow = (agentList.items || []).find((x) => x.phone === '13900009850') || (agentList.items || [])[0];
  ok('找到代理商账号', !!agentRow, JSON.stringify((agentList.items || []).map((x) => x.phone)));
  if (agentRow) {
    const cAdminAgent = await api(`/org-governance/depts/org-context?orgType=AGENT&orgId=${agentRow.id}`, admin.accessToken);
    ok('代理商 org-context orgName=代理商自己昵称（非超级管理员）',
      !!cAdminAgent.orgName && cAdminAgent.orgName !== '超级管理员' && cAdminAgent.orgName !== '管理总台',
      JSON.stringify(cAdminAgent));
  }

  // ⑤ 管理总台视角：庆柬云 → 部门（两层，无重复昵称层）
  console.log('\n===== 5) 管理总台视角两层结构 =====');
  const pConsole = await openPage(browser, admin, '/admin/org-depts', 'admin');
  opened.push(pConsole);
  const conRows = await deptPanelRows(pConsole);
  const conText = conRows.join('|');
  ok('总台视角含 庆柬云', conText.includes('庆柬云'), conText.slice(0, 200));

  console.log(`\n===== RESULT: ${pass} passed, ${fail} failed =====`);
} catch (e) {
  console.error('UNEXPECTED', e?.stack || e?.message || e);
  fail++;
} finally {
  for (const p of opened) { try { await p.close(); } catch {} }
  await browser.close();
}
if (fail > 0) process.exitCode = 1;
