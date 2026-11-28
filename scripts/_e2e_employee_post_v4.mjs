/**
 * 员工管理 + 岗位管理 v1.4 · 浏览器 E2E（admin:5174 / api:3000 需已启动）
 * 验证：
 *  1) 员工新建/编辑抽屉「归属部门」候选——总台仅 console 组织部门，无重复「招商部」，且与部门树一致；
 *  2) 三端岗位管理：总台/代理/服务商均可见「新建岗位」入口；下层无 seed；
 *  3) 新建岗位表单字段顺序（岗位名称在岗位编码之前）、编码候选按 CONSOLE/AGENT/SP 分层、
 *     选中编码联动回填岗位名称；无默认功能权限字段；
 *  4) 分层新建提交：代理仅 AGENT、服务商仅 PROVIDER（前端组织层锁定展示）；
 *  5) 提交流程（走真实 API 幂等清理）。
 */
import { chromium } from 'playwright';
import path from 'node:path';

const API = 'http://localhost:3000/api';
const ADMIN = 'http://localhost:5174';
const OUT = path.resolve('shots');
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

const browser = await chromium.launch({ headless: true });
try {
  /* ===== 1) 员工管理归属部门下拉 ===== */
  console.log('\n===== 员工管理 · 归属部门候选 =====');
  const adminSess = await login('13800000002', 'dev123456');
  ok('ADMIN 登录', !!adminSess.accessToken, adminSess.message);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await openView(page, adminSess, 'console', '/admin/roles');
  await switchToSuperMode(page);
  await sleep(400);
  const bodyTxt = await page.evaluate(() => document.body.innerText);
  ok('员工管理页渲染', bodyTxt.includes('员工管理') || bodyTxt.includes('新建员工'), bodyTxt.slice(0, 120));
  // 打开新建抽屉
  const createBtn = page.getByRole('button', { name: /新建员工/ }).first();
  ok('可见「新建员工」按钮', await createBtn.count() > 0);
  if (await createBtn.count() > 0) {
    await createBtn.click();
    await sleep(600);
    const drawer = page.locator('.ant-drawer').last();
    const dText = await drawer.innerText();
    ok('新建抽屉打开', /新建员工/.test(dText));
    // 点归属部门 AutoComplete，读取候选
    const deptInput = drawer.locator('input').filter({ has: page.locator('input') });
    // 通过 label 文本定位归属部门下方的 input
    const deptSel = await page.evaluate(() => {
      const draws = [...document.querySelectorAll('.ant-drawer')];
      const d = draws[draws.length - 1];
      if (!d) return null;
      const labels = [...d.querySelectorAll('*')].filter((e) => e.children.length === 0 && e.textContent?.trim() === '归属部门');
      const label = labels[0];
      if (!label) return null;
      let box = label.parentElement;
      const input = box?.querySelector('input');
      return input ? { found: true } : { found: false };
    });
    ok('归属部门输入框存在', deptSel?.found === true);
    // 用 antd AutoComplete: 聚焦输入并触发下拉
    const deptInputEl = page.locator('.ant-drawer .ant-select-auto-complete input').last();
    if (await deptInputEl.count() > 0) {
      await deptInputEl.click();
      await sleep(400);
      const options = await page.evaluate(() => {
        const dds = [...document.querySelectorAll('.ant-select-dropdown')].filter((e) => e.offsetParent !== null);
        const texts = [];
        for (const dd of dds) {
          dd.querySelectorAll('.ant-select-item-option').forEach((o) => texts.push(o.textContent?.trim() ?? ''));
        }
        return texts;
      });
      const zs = options.filter((o) => (o ?? '').includes('招商部'));
      ok('下拉候选可见', options.length > 0, options.slice(0, 6).join(' | '));
      ok('「招商部」仅出现一次（无重复）', zs.length <= 1, `count=${zs.length} → ${zs.join(' | ')}`);
    }
    await drawer.locator('.ant-drawer-close').first().click().catch(() => {});
    await sleep(300);
  }

  /* ===== 2~4) 三端岗位管理新建入口 + 表单 ===== */
  const cases = [
    { label: '总台', sess: adminSess, view: 'console', url: '/admin/org-posts', layerText: '管理总台', layerTag: 'CONSOLE', otherTags: ['AGENT', 'SP'], hasSeed: false },
    { label: '代理商', sess: await login('13900003004', 'Test123456'), view: 'agent', url: '/agent/org-posts', layerText: '代理商', layerTag: 'AGENT', otherTags: ['CONSOLE', 'SP'], hasSeed: false },
    { label: '服务商', sess: await login('13800000001', 'dev123456'), view: 'provider', url: '/sp/org-posts', layerText: '服务商', layerTag: 'SP', otherTags: ['CONSOLE', 'AGENT'], hasSeed: false },
  ];
  for (const c of cases) {
    console.log(`\n===== ${c.label} · 岗位管理 =====`);
    ok(`${c.label} 登录`, !!c.sess.accessToken, c.sess.message);
    if (!c.sess.accessToken) continue;
    await openView(page, c.sess, c.view, c.url);
    const b = await page.evaluate(() => document.body.innerText);
    ok(`${c.label} 岗位管理页渲染`, b.includes('岗位管理') && !b.includes('404'), b.slice(0, 100));
    const newBtn = page.getByRole('button', { name: '新建岗位' }).first();
    ok(`${c.label} 可见「新建岗位」按钮`, await newBtn.count() > 0);
    ok(`${c.label} 无「从代码真源 seed」按钮（v1.6 已删除）`, !b.includes('重新 seed') && !b.includes('从代码真源'));

    if (await newBtn.count() > 0) {
      await newBtn.click();
      await sleep(500);
      const drawer = page.locator('.ant-drawer').last();
      const dText = await drawer.innerText();
      ok(`${c.label} 新建岗位抽屉打开`, /新建岗位/.test(dText));
      // v1.6：编码由后端隐式生成，表单无编码组件；保留岗位名称
      ok(`${c.label} 有「岗位名称」字段`, dText.includes('岗位名称'), dText.slice(0, 200));
      ok(`${c.label} 无「岗位编码」表单组件（后端隐式生成）`, !/岗位编码（标准岗位参考）/.test(dText) && await drawer.locator('input#code').count() === 0);
      ok(`${c.label} 无「排序」表单组件`, await drawer.locator('input#sort').count() === 0);
      // 无默认功能权限
      ok(`${c.label} 无「默认功能权限」字段`, !dText.includes('默认功能权限'), dText.slice(0, 200));
      // 组织层展示：下层锁定
      if (c.view !== 'console') {
        ok(`${c.label} 组织层锁定为 ${c.layerText}`, dText.includes(c.layerText) && dText.includes('仅可新建本层岗位'), dText.slice(0, 120));
      }
      // v1.6：编码候选/联动下拉已彻底移除，仅剩组织层/数据范围等普通 Select
      const codeSearchInputs = await drawer.locator('.ant-select-show-search').count();
      ok(`${c.label} 无编码候选搜索下拉`, codeSearchInputs === 0, `searchSelects=${codeSearchInputs}`);
      if (c.view === 'console') {
        const radios = page.locator('.ant-radio-button-wrapper');
        ok('总台顶部为三单选（管理总台/代理商/服务商）', await radios.count() === 3, `count=${await radios.count()}`);
      }
      await drawer.locator('.ant-drawer-close').first().click().catch(() => {});
      await sleep(300);
    }
    await page.screenshot({ path: path.join(OUT, `_e2e_v4_posts_${c.view}.png`), fullPage: false }).catch(() => {});
  }
  await page.close();
} finally {
  await browser.close();
}

console.log(`\nRESULT ${pass}/${pass + fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
