#!/usr/bin/env node
/**
 * 账户详情 v3 浏览器 E2E（2026-11-26）
 * ① 只读板块无「编辑」按钮（Hero / 账号安全 / 会员与资产 / 职能与权限 / 辖区经营 / 服务与资质）
 * ② 身份认证编辑态连续输入不失焦（姓名框逐字符填充后值完整）
 * ③ 所在省/市/区域回填完整路径
 * ④ 角色类型 / 所属主管部门标签与值正确（辖区用户 → 服务商）
 * 只读验收为主；身份认证输入不保存（输入后取消）。
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));
const puppeteer = require('puppeteer-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ADMIN = 'http://localhost:5174';
const API = 'http://localhost:3000/api';
const SHOTS = path.join(ROOT, 'shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const check = (n, ok, d = '') => { if (ok) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, d); } };

const cache = new Map();
async function login(account, password) {
  if (cache.has(account)) return cache.get(account);
  for (let i = 0; i < 8; i++) {
    const r = await fetch(API + '/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'phone', account, password }),
    });
    const j = await r.json().catch(() => ({}));
    if (j.accessToken) { cache.set(account, { token: j.accessToken, user: j.user }); return cache.get(account); }
    if (r.status === 429) { await sleep(15000); continue; }
    throw new Error(`login ${account} failed: ${JSON.stringify(j).slice(0, 160)}`);
  }
  throw new Error('rate limit exhausted ' + account);
}

const { token, user } = await login('13800000002', 'dev123456');
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1800, deviceScaleFactor: 1 });
  await page.goto(ADMIN, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.evaluate((t, u) => {
    // 运营端会话键见 apps/admin/src/utility.ts
    localStorage.setItem('h5_admin_token', t);
    localStorage.setItem('h5_admin_user', JSON.stringify(u));
    localStorage.setItem('layer.view', 'user');
  }, token, user);
  await page.goto(`${ADMIN}/account/profile`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('[data-testid="objscope-search"]', { timeout: 25000 });
  await sleep(700);

  // 用手机号检索 T1（示例辖区用户）
  await page.click('[data-testid="objscope-search"] input, input[data-testid="objscope-search"]');
  await page.type('[data-testid="objscope-search"] input, input[data-testid="objscope-search"]', '18963818841');
  await page.waitForSelector('.ant-select-item-option', { timeout: 15000 });
  await page.click('.ant-select-item-option');
  await page.waitForSelector('.profile-hero', { timeout: 20000 });
  await sleep(1000);

  const snapshot = await page.evaluate(() => {
    const panels = [...document.querySelectorAll('.profile-panel')];
    const find = (title) => panels.find((p) => (p.querySelector('.pp-title, .profile-panel-title, h3, .panel-title')?.textContent || p.textContent || '').includes(title));
    const heroBtns = [...document.querySelectorAll('.profile-hero button')].map((b) => (b.textContent || '').trim());
    const readOnlyTitles = ['账号安全', '会员与资产', '职能与权限', '辖区经营', '服务与资质'];
    const ro = {};
    for (const t of readOnlyTitles) {
      const p = find(t);
      ro[t] = p ? [...p.querySelectorAll('button')].map((b) => (b.textContent || '').trim()).filter((x) => x === '编辑') : null;
    }
    const bodyText = document.body.innerText;
    const scopePanel = find('归属与作用域');
    return {
      heroBtns,
      readOnlyEditButtons: ro,
      hasFullRegion: bodyText.includes('新疆维吾尔自治区 / 乌鲁木齐市 / 水磨沟区'),
      hasRoleType: !!scopePanel && scopePanel.innerText.includes('角色类型'),
      hasSuperior: !!scopePanel && scopePanel.innerText.includes('所属主管部门'),
      hasSuperiorValue: bodyText.includes('阿乐腾请柬设计坊'),
      noOldLabels: !bodyText.includes('登录层级') && !bodyText.includes('系统角色'),
    };
  });
  console.log('SNAPSHOT', JSON.stringify(snapshot, null, 2));

  check('① Hero 无编辑/保存/取消按钮', snapshot.heroBtns.every((b) => !['编辑', '保存', '取消', '代管编辑'].includes(b)), JSON.stringify(snapshot.heroBtns));
  for (const [t, btns] of Object.entries(snapshot.readOnlyEditButtons)) {
    // null = 该视角下不渲染此角色专属板块（如 USER 视角无职能与权限），视为通过
    check(`①「${t}」无编辑按钮`, btns === null || btns.length === 0, JSON.stringify(btns));
  }
  check('③ 完整区域路径回填', snapshot.hasFullRegion);
  check('④ 角色类型标签', snapshot.hasRoleType);
  check('④ 所属主管部门标签', snapshot.hasSuperior);
  check('④ 主管部门值=阿乐腾请柬设计坊', snapshot.hasSuperiorValue);
  check('④ 旧标签已移除', snapshot.noOldLabels);

  // 截图查看态
  await page.screenshot({ path: path.join(SHOTS, 'account-v3-console-user-view.png'), fullPage: true });

  // ② 身份认证编辑态：连续输入姓名不失焦
  const editBtn = await page.$('[data-testid="section-action-identity"] button');
  check('② 身份认证板块有编辑按钮', !!editBtn);
  if (editBtn) {
    await editBtn.click();
    await page.waitForSelector('[data-testid="panel-identity-material"] input[placeholder="真实姓名"]', { timeout: 15000 }).catch(() => {});
    await sleep(500);
    // 真实姓名输入框（共享模块渲染，placeholder 定位）
    const nameSel = '[data-testid="panel-identity-material"] input[placeholder="真实姓名"]';
    const nameInput = await page.$(nameSel);
    if (nameInput) {
      const before = await page.$eval(nameSel, (el) => el.value);
      await nameInput.click();
      await page.keyboard.down('Control');
      await page.keyboard.press('KeyA');
      await page.keyboard.up('Control');
      // 🔴 失焦根因回归：若每次 onChange 触发子树重建，输入框会中途失焦导致后续字符丢失。
      // 逐字符延迟输入，验证 5 个字符全部落入（全选后应精确等于输入串）。
      const typedText = '阿卜杜拉力';
      await nameInput.type(typedText, { delay: 120 });
      await sleep(400);
      const typed = await page.$eval(nameSel, (el) => el.value);
      check('② 姓名连续输入完整（不失焦）', typed === typedText, `前=${before} 后=${typed}`);
      await page.screenshot({ path: path.join(SHOTS, 'account-v3-identity-edit.png'), fullPage: true });
      // 取消编辑，不保存
      const cancel = await page.$('[data-testid="section-action-identity"] button:last-child');
      if (cancel) await cancel.click();
    } else {
      check('② 姓名输入框可定位', false, 'selector not found');
    }
  }

  console.log(`\n=== ${pass} PASS / ${fail} FAIL ===`);
} finally {
  await browser.close();
}
process.exitCode = fail ? 1 : 0;
