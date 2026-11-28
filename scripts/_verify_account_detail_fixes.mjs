import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));
const puppeteer = require('puppeteer-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const WEB = 'http://localhost:5173';

const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, ok: !!cond, extra });
  console.log(`${cond ? 'PASS' : 'FAIL'} - ${name}${extra ? ' :: ' + extra : ''}`);
};

// 测试前复位测试用户（13911110001）的 regionId，避免历史「保存」把 regionId 落库后，
// 需求1 的「缺项含所在省/市/区域」与需求3 的「首开仅省列」断言被污染（幂等前置清理）。
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
try {
  const { PrismaClient } = require('./prisma/prisma-client');
  const prisma = new PrismaClient();
  await prisma.user.updateMany({ where: { phone: '13911110001' }, data: { regionId: null } });
  await prisma.$disconnect();
  console.log('RESET test user regionId cleared');
} catch (e) {
  console.error('RESET skipped:', e.message);
}

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 1000 });

// 用真实登录态注入 localStorage（与真实用户链路一致，避免假阳性）
const phone = '13911110001';
const pwd = 'dev123456';
const loginRes = await fetch(`${WEB}/api/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ type: 'phone', account: phone, password: pwd }),
});
const login = await loginRes.json();
if (loginRes.status !== 200 || !login.accessToken) {
  console.error('LOGIN FAIL', loginRes.status, login);
  await browser.close();
  process.exit(1);
}
await page.goto(WEB, { waitUntil: 'networkidle2' });
await page.evaluate((t, u) => {
  localStorage.setItem('access_token', t.accessToken);
  localStorage.setItem('refresh_token', t.refreshToken || '');
  localStorage.setItem('user_info', JSON.stringify(u));
  function trySet(key, val) { try { localStorage.setItem(key, val); } catch (e) {} }
  trySet('auth_access_token', t.accessToken);
  trySet('token', t.accessToken);
}, login, login.user);

await page.goto(`${WEB}/user/account`, { waitUntil: 'networkidle2' });
await page.waitForSelector('[data-testid="panel-scope"]', { timeout: 15000 });

// ---- 需求 2：正常态「经营 / 通讯地址」可见 ----
const scopeText = await page.$eval('[data-testid="panel-scope"]', (el) => el.innerText);
check('需求2 正常态展示「经营 / 通讯地址」标签', /经营 \/ 通讯地址|经营\/通讯地址/.test(scopeText), scopeText.replace(/\n/g, ' ').slice(0, 120));

// ---- 需求 1：保存提示规范化 ----
// 点击「编辑」
const clickedEdit = await page.evaluate(() => {
  // 2026-11-26：各板块独立编辑，区域选择器在「归属与作用域」板块
  const btn = document.querySelector('[data-testid="section-edit-scope"]');
  if (btn) { btn.click(); return true; }
  return false;
});
check('进入编辑态', clickedEdit);
await new Promise((r) => setTimeout(r, 400));

// 直接点「保存」（不填写任何缺失项）→ 触发暂存 + 缺项提示
await page.evaluate(() => {
  const btn = document.querySelector('[data-testid="section-save-scope"]');
  if (btn) btn.click();
});
await new Promise((r) => setTimeout(r, 800));

const msg = await page.evaluate(() => {
  // 2026-11-26：提示横幅有稳定钩子 data-testid="account-message"（Hero 板块内），
  // 优先取它；否则退回到「最短的」含关键字元素，避免误取包裹整页的 body 大 div。
  const banner = document.querySelector('[data-testid="account-message"]');
  if (banner && /转正还需补|暂存/.test(banner.textContent || '')) return (banner.textContent || '').trim();
  const candidates = [...document.querySelectorAll('div, p, span')]
    .map((e) => e.innerText || '')
    .filter((t) => /转正还需补|暂存/.test(t))
    .sort((a, b) => a.length - b.length);
  return candidates[0] || '';
});
check('需求1 提示含「转正还需补：」前缀', /转正还需补：/.test(msg), msg.replace(/\n/g, ' ').slice(0, 200));
// 缺项随测试账号实际数据浮动（13911110001 已有邮箱 → 仅缺所在省/市/区域）；
// 断言只要求提示里的字段标签用规范文案，不绑死「必须同时缺两个」（数据无关）。
check('需求1 提示含规范字段标签（安全邮箱 / 所在省\/市\/区域）', /安全邮箱|所在省\/市\/区域/.test(msg), msg.replace(/\n/g, ' ').slice(0, 200));
check('需求1 字段以全角分号「；」分隔', /安全邮箱；所在省\/市\/区域|所在省\/市\/区域；/.test(msg) || (msg.split('；').length >= 2), msg.replace(/\n/g, ' ').slice(0, 200));
check('需求1 不再含混乱的「（归属与作用域）」括号', !/（归属与作用域）/.test(msg) && !/（基础数据）/.test(msg), msg.replace(/\n/g, ' ').slice(0, 200));
await page.screenshot({ path: path.join(ROOT, 'shots', 'account-web-saveprompt.png') });

// ---- 需求 3：区域下拉三列 + 打开即回填 + 路径高亮 ----
// 区域选择器仅在编辑态渲染：若当前不在编辑态（例如前序保存退出了编辑），先点「编辑」
const hasRegionSelect = await page.$('[data-testid="region-select"]');
if (!hasRegionSelect) {
  await page.evaluate(() => {
    const btn = document.querySelector('[data-testid="section-edit-scope"]');
    if (btn) btn.click();
  });
  await page.waitForSelector('[data-testid="region-select"]', { timeout: 8000 });
  await new Promise((r) => setTimeout(r, 300));
}

// 打开区域下拉（此时无预选值，应只有省列）
// 归属与作用域面板位于长页面底部，需先把触发器滚入视口，否则 fixed 浮层落在视口外、截图看不到
await page.evaluate(() => {
  const sel = document.querySelector('[data-testid="region-select"]');
  if (sel) sel.scrollIntoView({ block: 'center' });
});
await new Promise((r) => setTimeout(r, 300));
await page.evaluate(() => {
  const sel = document.querySelector('[data-testid="region-select"]');
  if (sel) sel.click();
});
await page.waitForSelector('[data-testid="region-dropdown"]', { timeout: 8000 });
const colCount1 = await page.$$eval('[data-testid="region-column"]', (els) => els.length);
check('需求3 打开时至少一列（省列）', colCount1 >= 1, `columns=${colCount1}`);

// 用搜索模式直接选中一个三级叶子（省/市/区完整路径），验证「点击列表即回填」与提交后回显
await page.focus('[data-testid="region-search"]');
await page.type('[data-testid="region-search"]', '东城区', { delay: 30 });
await new Promise((r) => setTimeout(r, 400));
const clickedLeaf = await page.evaluate(() => {
  const opts = [...document.querySelectorAll('[data-testid="region-option"]')];
  // 搜索结果渲染完整路径项（含两个 /），取首个命中
  const hit = opts.find((o) => (o.getAttribute('data-name') || '').split('/').length >= 3);
  if (hit) { hit.click(); return hit.getAttribute('data-name') || ''; }
  return '';
});
await new Promise((r) => setTimeout(r, 400));
check('需求3 搜索选中三级叶子（省/市/区完整路径）', /.*\/.*\/.*/.test(clickedLeaf), clickedLeaf);

const afterSelect = await page.evaluate(() => {
  const sel = document.querySelector('[data-testid="region-select"]');
  return sel ? sel.getAttribute('data-label') : '';
});
check('需求3 选中后回填完整路径（含两个 /）', (afterSelect.match(/\//g) || []).length >= 2, afterSelect);

// 保存（其余缺项仍会 暂存，但 regionId 已落库），再重新打开验证「预展开三列 + 路径高亮」
await page.evaluate(() => {
  const btn = document.querySelector('[data-testid="section-save-scope"]');
  if (btn) btn.click();
});
await new Promise((r) => setTimeout(r, 900));

// 2026-11-26：保存成功后编辑态退出（setEditingSection(null)），须重新进入 scope 编辑态再验回显
await page.evaluate(() => {
  const btn = document.querySelector('[data-testid="section-edit-scope"]');
  if (btn) btn.click();
});
await page.waitForSelector('[data-testid="region-select"]', { timeout: 8000 });
await new Promise((r) => setTimeout(r, 300));
await page.evaluate(() => {
  const sel = document.querySelector('[data-testid="region-select"]');
  if (sel) sel.scrollIntoView({ block: 'center' });
});
await new Promise((r) => setTimeout(r, 300));
await page.evaluate(() => {
  const sel = document.querySelector('[data-testid="region-select"]');
  if (sel) sel.click();
});
await page.waitForSelector('[data-testid="region-dropdown"]', { timeout: 8000 });
await new Promise((r) => setTimeout(r, 400));
const colCount2 = await page.$$eval('[data-testid="region-column"]', (els) => els.length);
check('需求3 重新打开预展开到三列（回填已填写内容）', colCount2 === 3, `columns=${colCount2}`);
const pathHighlight = await page.evaluate(() => {
  const opts = [...document.querySelectorAll('[data-testid="region-option"]')];
  const selected = opts.filter((o) => o.getAttribute('data-selected') === '1').length;
  // 背景色被浏览器规范为 rgb()：#fbeee2 -> rgb(251, 238, 226)
  const onPath = opts.filter((o) => /251,\s*238,\s*226/.test(o.style.backgroundColor || '')).length;
  return { selected, onPath };
});
check('需求3 已选路径整条高亮（含祖先，浅粉 rgb(251,238,226)）', pathHighlight.selected >= 1 && pathHighlight.onPath >= 3, JSON.stringify(pathHighlight));
await page.screenshot({ path: path.join(ROOT, 'shots', 'account-web-region-cascade.png') });

await browser.close();
const passed = results.filter((r) => r.ok).length;
console.log(`\n==== ${passed}/${results.length} PASS ====`);
process.exit(passed === results.length ? 0 : 1);
