/**
 * 组织治理 v1.2 分层下沉 · UI 真机验证
 * 验证：SP / AGENT 工作台侧栏出现治理菜单，页面按 scope 渲染（岗位字典只读、组织级读写、日志只读）。
 * 用法：node scripts/_e2e_org_governance_layering_ui.mjs （admin:5174 / api:3000 需已启动）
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

const browser = await chromium.launch({ headless: true });
try {
  const cases = [
    { label: '服务商', account: '13800000001', pw: 'dev123456', view: 'provider',
      paths: [
        { url: '/sp/org-posts', title: '岗位管理', readOnly: true },
        { url: '/sp/role-templates', title: '角色模板' },
        { url: '/sp/org-depts', title: '组织部门' },
        { url: '/sp/org-audit', title: '操作日志' },
      ] },
    { label: '代理商', account: '13900003004', pw: 'Test123456', view: 'agent',
      paths: [
        { url: '/agent/org-posts', title: '岗位管理', readOnly: true },
        { url: '/agent/role-templates', title: '角色模板' },
        { url: '/agent/org-depts', title: '组织部门' },
        { url: '/agent/org-audit', title: '操作日志' },
      ] },
  ];

  for (const c of cases) {
    console.log(`\n===== ${c.label}工作台 =====`);
    const sess = await login(c.account, c.pw);
    if (!sess.accessToken) { ok(`${c.label} 登录`, false, sess.message); continue; }
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${ADMIN}/login`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(([tk, us, v]) => {
      localStorage.setItem('access_token', tk);
      localStorage.setItem('h5_admin_token', tk);
      localStorage.setItem('user_info', JSON.stringify(us));
      localStorage.setItem('h5_admin_user', JSON.stringify(us));
      localStorage.setItem('layer.view', v);
    }, [sess.accessToken, sess.user ?? {}, c.view]);
    await page.goto(`${ADMIN}${c.paths[0].url}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(2000);

    // 侧栏治理菜单
    const siderText = await page.evaluate(() => {
      const aside = document.querySelector('aside');
      return aside ? aside.innerText : '';
    });
    for (const label of ['岗位字典', '角色模板', '组织部门', '操作日志']) {
      ok(`${c.label} 侧栏含「${label}」`, siderText.includes(label), siderText.slice(0, 200));
    }

    for (const p of c.paths) {
      await page.goto(`${ADMIN}${p.url}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await sleep(2800);
      const body = await page.evaluate(() => document.body.innerText);
      ok(`${c.label} ${p.title} 页渲染`, body.includes(p.title) && !body.includes('404'), body.slice(0, 120));
      if (p.readOnly) {
        // v1.4 变更：下层岗位字典可「新建本层岗位」，平台 seed 仍 ADMIN-only。
        ok(`${c.label} 岗位字典可新建本层（无 seed）`, body.includes('新建岗位') && !body.includes('重新 seed'), body.slice(0, 200));
      }
      await page.screenshot({ path: path.join(OUT, `_layering_ui_${c.view}_${p.url.split('/').pop()}.png`), fullPage: false });
    }
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(`\n==== UI RESULT pass=${pass} fail=${fail} ====`);
process.exit(fail ? 1 : 0);
