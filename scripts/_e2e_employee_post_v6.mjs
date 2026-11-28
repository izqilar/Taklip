/**
 * 岗位管理 v1.6 · 浏览器 E2E（admin:5174 / api:3000 需已启动）
 * 验证：
 *  1) 总台列表：无「排序」列 / 保留「序号」 / 有「岗位编码」「来源」/ 状态 Switch；
 *  2) 顶部三单选（管理总台/代理商/服务商），默认选中管理总台；无「从代码真源 seed」按钮；
 *  3) 新建表单：无「岗位编码（标准岗位参考）」/ 无「排序」/ 无「默认功能权限」组件；
 *  4) 只填名称提交 → 后端隐式生成 code 落库、来源=内置（ADMIN）；
 *  5) 分层视角 owner 新建 → 来源=自定义；
 *  6) DB 直连清理（内置岗位不可 API 删除）。
 */
import { chromium } from 'playwright';
import { createRequire } from 'node:module';
import path from 'node:path';
const localRequire = createRequire(import.meta.url);
process.env.DATABASE_URL = process.env.DATABASE_URL ||
  'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const { PrismaClient } = localRequire('../apps/server/prisma/prisma-client/index.js');
const prisma = new PrismaClient();

const API = 'http://localhost:3000/api';
const ADMIN = 'http://localhost:5174';
const OUT = path.resolve('shots');
const RUN = Date.now().toString().slice(-8);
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
  const adminSess = await login('13800000002', 'dev123456');
  const agentSess = await login('13900003004', 'Test123456');
  const spSess = await login('13800000001', 'dev123456');
  ok('三方登录', !!adminSess.accessToken && !!agentSess.accessToken && !!spSess.accessToken);
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminSess.accessToken}` };

  /* ===== 1) 总台岗位列表字段 ===== */
  console.log('\n===== 总台岗位列表 =====');
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  await openView(page, adminSess, 'console', '/admin/org-posts');
  await switchToSuperMode(page);
  await sleep(400);
  const headText = await page.locator('.ant-table-thead').first().innerText().catch(() => '');
  ok('列表无「排序」列', !/排序/.test(headText), headText.slice(0, 160));
  ok('列表保留「序号」列', /序号/.test(headText), headText.slice(0, 160));
  ok('列表有「岗位编码」列', /岗位编码/.test(headText), headText.slice(0, 160));
  ok('列表有「来源」列', /来源/.test(headText), headText.slice(0, 160));
  ok('列表无「工种」列', !/工种/.test(headText));
  ok('列表无「默认权限」列', !/默认权限/.test(headText));
  const swCount = await page.locator('.ant-table-tbody .ant-switch').count();
  ok('状态列渲染为 Switch', swCount > 0, `switches=${swCount}`);

  /* ===== 2) 顶部三单选 + 无 seed 按钮 ===== */
  console.log('\n===== 顶部组织层单选 =====');
  const radios = page.locator('.ant-radio-button-wrapper');
  const radioCount = await radios.count();
  const radioTexts = (await radios.allInnerTexts()).join('|');
  ok('顶部为三个单选按钮', radioCount === 3, `count=${radioCount} texts=${radioTexts}`);
  ok('含管理总台/代理商/服务商', /管理总台/.test(radioTexts) && /代理商/.test(radioTexts) && /服务商/.test(radioTexts), radioTexts);
  const checkedText = await page.locator('.ant-radio-button-wrapper-checked').first().innerText().catch(() => '');
  ok('默认选中「管理总台」', /管理总台/.test(checkedText), `checked=${checkedText}`);
  ok('无「从代码真源 seed」按钮', !(await page.locator('body').innerText()).includes('从代码真源'));
  ok('无「全部组织层」下拉项', !(await page.locator('body').innerText()).includes('全部组织层'));

  /* ===== 3) 新建表单字段收敛 ===== */
  console.log('\n===== 总台新建表单 =====');
  const createBtn = page.getByRole('button', { name: /新建岗位/ }).first();
  ok('可见「新建岗位」按钮', await createBtn.count() > 0);
  await createBtn.click();
  await sleep(600);
  const drawer = page.locator('.ant-drawer').last();
  const drawerText = await drawer.innerText();
  ok('新建抽屉打开', /新建岗位/.test(drawerText));
  ok('无「岗位编码（标准岗位参考）」组件', !/岗位编码/.test(drawerText), drawerText.slice(0, 260));
  ok('无「排序」组件', !/排序/.test(drawerText));
  ok('无「默认功能权限」字段', !/默认功能权限/.test(drawerText));
  ok('无 code 输入框', await drawer.locator('input#code').count() === 0);
  ok('无 sort 输入框', await drawer.locator('input#sort').count() === 0);

  /* ===== 4) 只填名称提交 → 隐式编码 + 来源内置 ===== */
  const newName = `E2E内置岗_${RUN}`;
  await drawer.locator('input#name').fill(newName);
  await sleep(250);
  await drawer.getByRole('button', { name: /保\s*存/ }).click();
  await sleep(800);
  const listResp = await fetch(`${API}/org-governance/posts?orgType=CONSOLE&status=ACTIVE`, { headers: H }).then((r) => r.json());
  const createdRow = (Array.isArray(listResp) ? listResp : listResp?.data || []).find((p) => p.name === newName);
  ok('新建提交成功并落库', !!createdRow, newName);
  ok('岗位编码隐式生成为 CONSOLE::名称', createdRow?.code === `CONSOLE::${newName}`, createdRow?.code);
  ok('来源=内置（builtin=true）', createdRow?.builtin === true, `builtin=${createdRow?.builtin}`);
  await page.screenshot({ path: path.join(OUT, `_e2e_v6_posts_console.png`), fullPage: false }).catch(() => {});
  await page.locator('.ant-drawer-close').last().click().catch(() => {});
  await sleep(300);

  /* ===== 5) 分层视角 owner 新建 → 来源自定义 ===== */
  console.log('\n===== 分层视角来源判定 =====');
  for (const c of [
    { label: '代理商', sess: agentSess, view: 'agent', url: '/agent/org-posts', tag: 'AGENT' },
    { label: '服务商', sess: spSess, view: 'provider', url: '/sp/org-posts', tag: 'SP' },
  ]) {
    const p = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await openView(p, c.sess, c.view, c.url);
    await switchToSuperMode(p);
    await sleep(400);
    const btn = p.getByRole('button', { name: /新建岗位/ }).first();
    ok(`${c.label} 可见「新建岗位」入口`, await btn.count() > 0);
    if (await btn.count() > 0) {
      await btn.click(); await sleep(500);
      const d = p.locator('.ant-drawer').last();
      const nm = `E2E自定义${c.label}_${RUN}`;
      await d.locator('input#name').fill(nm);
      await sleep(200);
      await d.getByRole('button', { name: /保\s*存/ }).click();
      await sleep(800);
      const resp = await fetch(`${API}/org-governance/posts?status=ACTIVE`, { headers: H }).then((r) => r.json());
      const row = (Array.isArray(resp) ? resp : resp?.data || []).find((x) => x.name === nm);
      ok(`${c.label} 新建成功`, !!row, nm);
      ok(`${c.label} 编码前缀 ${c.tag}::`, row?.code?.startsWith(`${c.tag}::`), row?.code);
      ok(`${c.label} 来源=自定义（builtin=false）`, row?.builtin === false, `builtin=${row?.builtin}`);
      await p.screenshot({ path: path.join(OUT, `_e2e_v6_posts_${c.view}.png`), fullPage: false }).catch(() => {});
    }
    await p.close();
  }
  await page.close();
} finally {
  const del = await prisma.orgPost.deleteMany({ where: { name: { contains: RUN } } });
  console.log(`\n清理：DB 直连删除 ${del.count} 个测试岗位（含内置）`);
  await prisma.$disconnect();
  await browser.close();
}

console.log(`\nRESULT ${pass}/${pass + fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
