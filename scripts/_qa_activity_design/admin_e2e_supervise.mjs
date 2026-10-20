/**
 * QA 独立验收 · B 组补充 v2：subject 监督窗口只读闸门（清单 10）
 * 注意：subject 只在内存（scopeStore 模块变量），刷新即丢 → 选定对象后必须客户端导航。
 * 运行：node scripts/_qa_activity_design/admin_e2e_supervise.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const SHOT = 'scripts/_qa_activity_design';
fs.mkdirSync(SHOT, { recursive: true });
const BASE = 'http://localhost:5174';

const results = [];
function rec(id, pass, observed) {
  results.push({ id, pass, observed });
  console.log(`${pass ? 'PASS' : 'FAIL'} [${id}] ${observed}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('[pageerror]', e.message));

  // ── 登录 ──
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await sleep(1000);
  await page.locator('#account').fill('13800000002');
  await page.locator('#password').fill('dev123456');
  await page.getByRole('button', { name: /登\s*录/ }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 }).catch(() => {});
  await sleep(1500);

  // ── 切到用户视角并加载（出现 gate） ──
  await page.evaluate(() => localStorage.setItem('layer.view', 'user'));
  await page.goto(`${BASE}/user/social-circles/new`, { waitUntil: 'networkidle' });
  await sleep(3000);

  // ── 检索并选定视察对象 13900001001 ──
  await page.locator('[data-testid="objscope-search"] input').fill('13900001001');
  await sleep(2500);
  const option = page.locator('.ant-select-dropdown .ant-select-item-option', { hasText: '13900001001' }).first();
  await option.waitFor({ state: 'visible', timeout: 10000 });
  await option.click();
  await sleep(2500);
  const scopeState = await page.evaluate(() => ({
    gateGone: !(document.body.textContent ?? '').includes('未选定视察对象'),
  }));
  console.log('选定对象后 gate 消失:', JSON.stringify(scopeState));

  // ── 客户端导航到创建页（readonly 模式下 UI 无入口，用 pushState+popstate 触发 Router） ──
  await page.evaluate(() => {
    window.history.pushState({}, '', '/user/social-circles/new');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await sleep(3000);
  console.log('创建页 URL:', page.url());
  await page.screenshot({ path: `${SHOT}/B08_supervise_readonly.png`, fullPage: true });

  const gate = await page.evaluate(() => {
    const cbs = Array.from(document.querySelectorAll('label > input[type="checkbox"]'));
    const btns = Array.from(document.querySelectorAll('button'));
    const selectAll = btns.find((b) => b.textContent?.trim() === '全选');
    const clearAll = btns.find((b) => b.textContent?.trim() === '清空');
    const confirmBtn = btns.find((b) => b.textContent?.trim() === '确认');
    const designTitle = Array.from(document.querySelectorAll('h3')).some((h) => h.textContent?.trim() === '活动设计');
    return {
      designTitle,
      checkboxCount: cbs.length,
      allDisabled: cbs.length > 0 && cbs.every((x) => x.disabled),
      selectAllDisabled: selectAll?.disabled,
      clearAllDisabled: clearAll?.disabled,
      confirmDisabled: confirmBtn?.disabled,
    };
  });
  console.log('监督窗口（只读）状态:', JSON.stringify(gate));
  rec('10a 监督窗口（readonly）设计器整体禁用', gate.designTitle && gate.allDisabled && gate.selectAllDisabled && gate.clearAllDisabled && gate.confirmDisabled, JSON.stringify(gate));

  // ── 切「超级管理员」权限模式解除只读 ──
  await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('button, div[role="button"], span')).find((b) => /超级管理员/.test(b.textContent ?? '') && (b.textContent ?? '').length < 30);
    if (btn) btn.click();
  });
  await sleep(1500);
  await page.screenshot({ path: `${SHOT}/B09_perm_mode_dropdown.png`, fullPage: true });
  await page.evaluate(() => {
    const items = Array.from(document.querySelectorAll('.ant-select-item-option, li, div[role="option"]'));
    const it = items.find((x) => (x.textContent ?? '').trim().startsWith('超级管理员'));
    if (it) it.click();
  });
  await sleep(2000);

  // ── 客户端导航回创建页（此时权限模式已解除只读，创建按钮应出现） ──
  await page.evaluate(() => {
    window.history.pushState({}, '', '/user/social-circles');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await sleep(2000);
  const createBtn2 = page.getByRole('button', { name: /创建社交圈/ }).first();
  if (await createBtn2.count()) { await createBtn2.click(); } else {
    await page.evaluate(() => {
      window.history.pushState({}, '', '/user/social-circles/new');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
  }
  await sleep(3000);
  await page.screenshot({ path: `${SHOT}/B10_supermode_writable.png`, fullPage: true });

  const gate2 = await page.evaluate(() => {
    const cbs = Array.from(document.querySelectorAll('label > input[type="checkbox"]'));
    const nameCb = cbs.find((x) => x.closest('label')?.textContent?.includes('姓名'));
    const genderCb = cbs.find((x) => x.closest('label')?.textContent?.includes('性别'));
    const btns = Array.from(document.querySelectorAll('button'));
    const confirmBtn = btns.find((b) => b.textContent?.trim() === '确认');
    const designTitle = Array.from(document.querySelectorAll('h3')).some((h) => h.textContent?.trim() === '活动设计');
    return {
      designTitle,
      checkboxCount: cbs.length,
      nameDisabled: nameCb?.disabled,
      genderDisabled: genderCb?.disabled,
      confirmDisabled: confirmBtn?.disabled,
    };
  });
  console.log('超级管理员模式状态:', JSON.stringify(gate2));
  rec('10b 切权限模式后设计器恢复可勾选（姓名仍锁定、可提交）', gate2.designTitle && gate2.checkboxCount === 12 && gate2.genderDisabled === false && gate2.nameDisabled === true && gate2.confirmDisabled === false, JSON.stringify(gate2));

  await browser.close();
  const fail = results.filter((r) => !r.pass).length;
  console.log(`\n== B 组补充结果：${results.length - fail}/${results.length} 通过 ==`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常：', e); process.exit(1); });
