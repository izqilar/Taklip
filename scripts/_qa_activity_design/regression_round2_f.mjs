/**
 * QA 回归轮 · F 组：i18n 英文界面闭环（BUG-3 + BUG-4）
 * F1 admin「活动设计」区英文文案（含 loading/error/empty 三态，用 page.route 客户端拦截制造，不动数据）
 * F2 web 端同类抽查
 * F3 两端创建页/弹窗「取消」按钮英文 Cancel（BUG-4；含 PersonPickerDialog 与 chip ✕ aria-label）
 * F4 切回中文恢复（走 UI 切换器）
 * F5 英文界面功能可用（勾选/预览/提交；提交产物在本脚本末尾清理）
 * 运行：node scripts/_qa_activity_design/regression_round2_f.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const SHOT = 'scripts/_qa_activity_design';
fs.mkdirSync(SHOT, { recursive: true });
const BASE_API = 'http://localhost:3000';
const ADMIN = 'http://localhost:5174';
const WEB = 'http://localhost:5173';

const results = [];
function rec(id, pass, observed) {
  results.push({ id, pass, observed });
  console.log(`${pass ? 'PASS' : 'FAIL'} [${id}] ${observed}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const T = {
  title: 'Activity Design',
  desc: 'Choose the information fields to collect from guests; selections preview instantly.',
  pickTitle: 'Collectable fields',
  selectAll: 'Select all',
  clearAll: 'Clear',
  previewTitle: 'Live preview',
  previewHint: "Guest's view",
  autoByGender: 'Mr. / Ms. (auto-filled from gender)',
  autoHint: "Auto-filled from gender; guests don't need to fill this in",
  requiredBadge: 'Required',
  loading: 'Loading collectable fields…',
  loadFailed: 'Failed to load collectable fields. Please retry.',
  retry: 'Retry',
  empty: 'No collectable fields (no record-scope placeholders yet)',
  cancel: 'Cancel',
};

/** 读取设计器英文态：标题区 + 预览块 */
async function readDesignerEn(page) {
  return page.evaluate(() => {
    const body = document.body.textContent ?? '';
    const span = Array.from(document.querySelectorAll('span')).find((s) => (s.textContent ?? '').trim() === 'Live preview');
    let blocks = [];
    if (span) {
      const container = span.closest('div')?.parentElement;
      const grids = Array.from(container.querySelectorAll('div')).filter((d) => getComputedStyle(d).display === 'grid');
      if (grids.length) blocks = Array.from(grids[grids.length - 1].children).map((b) => b.textContent?.replace(/\s+/g, ' ').trim() ?? '');
    }
    const badge = Array.from(document.querySelectorAll('span')).find((x) => /\d+ selected/.test(x.textContent ?? ''))?.textContent?.trim() ?? null;
    return {
      hasTitle: body.includes('Activity Design'),
      hasDesc: body.includes('Choose the information fields to collect from guests'),
      hasPickTitle: body.includes('Collectable fields'),
      hasSelectAll: Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.trim() === 'Select all'),
      hasClearAll: Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.trim() === 'Clear'),
      hasPreviewTitle: body.includes('Live preview'),
      hasPreviewHint: body.includes("Guest's view"),
      hasRequired: body.includes('Required'),
      badge,
      blocks,
      // 中文残留探测（这些键若修复失效会回退中文）
      zhLeak: ['活动设计', '可采集字段', '全选', '清空', '实时预览', '宾客填写视角', '已选'].filter((z) => body.includes(z)),
    };
  });
}

async function loginAdmin(page) {
  await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle' });
  await sleep(1000);
  await page.locator('#account').fill('13800000002');
  await page.locator('#password').fill('dev123456');
  await page.getByRole('button', { name: /登\s*录/ }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 }).catch(() => {});
  await sleep(1500);
}

async function loginWeb(page) {
  await page.goto(`${WEB}/login`, { waitUntil: 'networkidle' });
  await page.locator('input[type="tel"]').first().fill('13900001001');
  await page.locator('input[type="password"]').first().fill('Test123456');
  await page.locator('button[type="submit"]').first().click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 }).catch(() => {});
  await sleep(800);
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const createdCircles = []; // {id, token:'user'|'admin'}

  /* ═══════════ 视图 1：admin :5174 ═══════════ */
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('[admin pageerror]', e.message));

    await loginAdmin(page);
    // 切英文（admin 语言持久化键为 admin-lang）
    await page.evaluate(() => localStorage.setItem('admin-lang', 'en'));
    await page.goto(`${ADMIN}/user/social-circles/new`, { waitUntil: 'networkidle' });
    await sleep(2500);

    // F1：活动设计区英文
    const d = await readDesignerEn(page);
    rec(
      'F1 admin 活动设计区英文（标题/说明/可采集字段/全选/清空/实时预览/宾客视角/Required）',
      d.hasTitle && d.hasDesc && d.hasPickTitle && d.hasSelectAll && d.hasClearAll && d.hasPreviewTitle && d.hasPreviewHint && d.hasRequired,
      JSON.stringify({ hasTitle: d.hasTitle, hasDesc: d.hasDesc, hasPickTitle: d.hasPickTitle, hasSelectAll: d.hasSelectAll, hasClearAll: d.hasClearAll, hasPreviewTitle: d.hasPreviewTitle, hasPreviewHint: d.hasPreviewHint, hasRequired: d.hasRequired }),
    );
    rec('F1a admin 英文界面无中文残留（design 区键名修复生效）', d.zhLeak.length === 0, `中文残留=${JSON.stringify(d.zhLeak)}`);

    // 勾选称谓 → 英文预览
    await page.locator('label:has(input[type="checkbox"])', { hasText: '称谓' }).first().click();
    await sleep(600);
    const d2 = await readDesignerEn(page);
    const titleBlock = d2.blocks.find((b) => b.includes('称谓'));
    rec(
      'F1b admin 称谓英文预览 = Mr. / Ms. (auto-filled from gender)',
      !!titleBlock && titleBlock.includes(T.autoByGender) && titleBlock.includes(T.autoHint),
      `预览块="${titleBlock}"`,
    );
    rec('F1c admin 徽标英文 "n selected"', d2.badge === '2 selected', `徽标="${d2.badge}"（姓名默认 1 + 称谓 1）`);
    await page.screenshot({ path: `${SHOT}/R2-F1_admin_design_en.png`, fullPage: true });

    // F1d loading 态（route 延迟 3s）
    await page.route('**/console/placeholders**', async (route) => {
      await sleep(3000);
      await route.continue();
    });
    await page.goto(`${ADMIN}/user/social-circles/new`, { waitUntil: 'domcontentloaded' });
    let loadingSeen = false;
    for (let i = 0; i < 12; i++) {
      loadingSeen = await page.evaluate(() => (document.body.textContent ?? '').includes('Loading collectable fields'));
      if (loadingSeen) break;
      await sleep(400);
    }
    await page.screenshot({ path: `${SHOT}/R2-F1d_admin_loading.png`, fullPage: true });
    rec('F1d admin loading 态英文 "Loading collectable fields…"', loadingSeen, `捕获=${loadingSeen}`);
    await page.unroute('**/console/placeholders**');

    // F1e error 态（route abort）
    await page.route('**/console/placeholders**', async (route) => route.abort());
    await page.goto(`${ADMIN}/user/social-circles/new`, { waitUntil: 'networkidle' });
    await sleep(2500);
    const errState = await page.evaluate(() => {
      const body = document.body.textContent ?? '';
      const retryBtn = Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.trim() === 'Retry');
      return { hasFailed: body.includes('Failed to load collectable fields. Please retry.'), retryBtn };
    });
    await page.screenshot({ path: `${SHOT}/R2-F1e_admin_error.png`, fullPage: true });
    rec('F1e admin error 态英文 + Retry 按钮', errState.hasFailed && errState.retryBtn, JSON.stringify(errState));
    await page.unroute('**/console/placeholders**');

    // F1f empty 态（route fulfill 空 items）
    await page.route('**/console/placeholders**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], total: 0 }) });
    });
    await page.goto(`${ADMIN}/user/social-circles/new`, { waitUntil: 'networkidle' });
    await sleep(2500);
    const emptySeen = await page.evaluate(() => (document.body.textContent ?? '').includes('No collectable fields (no record-scope placeholders yet)'));
    await page.screenshot({ path: `${SHOT}/R2-F1f_admin_empty.png`, fullPage: true });
    rec('F1f admin empty 态英文', emptySeen, `捕获=${emptySeen}`);
    await page.unroute('**/console/placeholders**');

    // F3-admin：创建页取消按钮英文？
    await page.goto(`${ADMIN}/user/social-circles/new`, { waitUntil: 'networkidle' });
    await sleep(2500);
    const adminCancel = await page.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('button'));
      const cancels = btns.filter((b) => ['取消', 'Cancel'].includes((b.textContent ?? '').trim()));
      return cancels.map((b) => (b.textContent ?? '').trim());
    });
    rec(
      'F3-admin 创建页「取消」按钮英文 Cancel',
      adminCancel.length > 0 && adminCancel.every((t) => t === 'Cancel'),
      `按钮文本=${JSON.stringify(adminCancel)}（admin 侧取消键走 useWcT→common:userCenter.common.cancel，属 BUG-4 未覆盖的 admin 残留，如实记录）`,
    );

    // F4：UI 切回中文
    const langSelect = page.locator('.ant-select').filter({ hasText: 'English' }).first();
    if (await langSelect.count()) {
      await langSelect.click();
      await sleep(600);
      await page.locator('.ant-select-item-option', { hasText: '简体中文' }).first().click();
      await sleep(1500);
    }
    await page.goto(`${ADMIN}/user/social-circles/new`, { waitUntil: 'networkidle' });
    await sleep(2500);
    const zhBack = await page.evaluate(() => {
      const body = document.body.textContent ?? '';
      return body.includes('活动设计') && body.includes('可采集字段') && body.includes('实时预览');
    });
    await page.screenshot({ path: `${SHOT}/R2-F4_admin_back_zh.png`, fullPage: true });
    rec('F4a admin 切回中文后显示正常', zhBack, `活动设计/可采集字段/实时预览 中文恢复=${zhBack}`);

    // F5：英文界面功能（勾选/预览/提交）——再切英文（UI）
    const langSelect2 = page.locator('.ant-select').filter({ hasText: '简体中文' }).first();
    if (await langSelect2.count()) {
      await langSelect2.click();
      await sleep(600);
      await page.locator('.ant-select-item-option', { hasText: 'English' }).first().click();
      await sleep(1500);
    }
    await page.goto(`${ADMIN}/user/social-circles/new`, { waitUntil: 'networkidle' });
    await sleep(2500);
    await page.locator('label:has(input[type="checkbox"])', { hasText: '称谓' }).first().click();
    await sleep(500);
    const fnOk = await page.evaluate(() => {
      const body = document.body.textContent ?? '';
      const cb = Array.from(document.querySelectorAll('label > input[type="checkbox"]')).find((x) => x.closest('label')?.textContent?.includes('称谓'));
      return { checked: cb?.checked === true, preview: body.includes('Mr. / Ms. (auto-filled from gender)') };
    });
    await page.locator('input[placeholder="e.g. Mr. / Ms. / Family"]').first().fill(`QA回归R2-i18n-en-admin-${Date.now()}`);
    await sleep(300);
    const confirmEn = await page.evaluate(() => {
      const b = Array.from(document.querySelectorAll('button')).find((x) => x.textContent?.trim() === 'Confirm');
      return !!b && !b.disabled;
    });
    rec('F5a admin 英文界面可勾选 + 预览正常 + Confirm 可点', fnOk.checked && fnOk.preview && confirmEn, JSON.stringify({ ...fnOk, confirmEn }));
    await page.screenshot({ path: `${SHOT}/R2-F5_admin_en_functional.png`, fullPage: true });

    // 提交（验证英文界面完整闭环）→ 记录 id 供清理
    await page.getByRole('button', { name: 'Confirm' }).first().click();
    await page.waitForURL(/\/user\/social-circles\/[^/]+$/, { timeout: 15000 }).catch(() => {});
    await sleep(2000);
    const adminDetailUrl = page.url();
    const adminCircleId = adminDetailUrl.match(/\/user\/social-circles\/([^/]+)$/)?.[1] ?? '';
    const adminEcho = await page.evaluate(() => {
      const h = Array.from(document.querySelectorAll('h3')).find((x) => x.textContent?.trim() === 'Activity Design');
      return h ? (h.closest('div')?.parentElement?.textContent?.replace(/\s+/g, ' ').trim()?.slice(0, 160) ?? '') : '';
    });
    rec(
      'F5b admin 英文界面提交成功 + 详情回显',
      /\/user\/social-circles\/[^/]+$/.test(adminDetailUrl) && adminEcho.includes('称谓'),
      `URL=${adminDetailUrl}；回显="${adminEcho}"`,
    );
    await page.screenshot({ path: `${SHOT}/R2-F5b_admin_detail_en.png`, fullPage: true });
    if (adminCircleId) createdCircles.push({ id: adminCircleId, token: 'admin' });

    await ctx.close();
  } catch (e) {
    console.error('VIEW-ADMIN SCRIPT ERROR:', e);
    rec('F-admin', 'admin 视图脚本异常', false, e.message);
  }

  /* ═══════════ 视图 2：web :5173 ═══════════ */
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('[web pageerror]', e.message));

    await loginWeb(page);
    await page.evaluate(() => localStorage.setItem('i18nextLng', 'en'));
    await page.goto(`${WEB}/user/social-circles/new`, { waitUntil: 'networkidle' });
    await sleep(2500);

    // F2：web 活动设计区英文
    const d = await readDesignerEn(page);
    rec(
      'F2 web 活动设计区英文（标题/说明/可采集字段/全选/清空/实时预览/宾客视角/Required）',
      d.hasTitle && d.hasDesc && d.hasPickTitle && d.hasSelectAll && d.hasClearAll && d.hasPreviewTitle && d.hasPreviewHint && d.hasRequired,
      JSON.stringify({ hasTitle: d.hasTitle, hasDesc: d.hasDesc, hasPickTitle: d.hasPickTitle, hasSelectAll: d.hasSelectAll, hasClearAll: d.hasClearAll, hasPreviewTitle: d.hasPreviewTitle, hasPreviewHint: d.hasPreviewHint, hasRequired: d.hasRequired }),
    );
    rec('F2a web 英文界面无中文残留（design 区键名修复生效）', d.zhLeak.length === 0, `中文残留=${JSON.stringify(d.zhLeak)}`);

    await page.locator('label:has(input[type="checkbox"])', { hasText: '称谓' }).first().click();
    await sleep(600);
    const d2 = await readDesignerEn(page);
    const titleBlock = d2.blocks.find((b) => b.includes('称谓'));
    rec(
      'F2b web 称谓英文预览 = Mr. / Ms. (auto-filled from gender)',
      !!titleBlock && titleBlock.includes(T.autoByGender) && titleBlock.includes(T.autoHint),
      `预览块="${titleBlock}"`,
    );
    await page.screenshot({ path: `${SHOT}/R2-F2_web_design_en.png`, fullPage: true });

    // F3-web：取消按钮英文（BUG-4）
    const headerCancel = await page.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('button, a'));
      return btns.filter((b) => ['取消', 'Cancel'].includes((b.textContent ?? '').trim())).map((b) => (b.textContent ?? '').trim());
    });
    rec(
      'F3a web 创建页「取消」按钮英文 Cancel',
      headerCancel.length >= 2 && headerCancel.every((t) => t === 'Cancel'),
      `按钮文本=${JSON.stringify(headerCancel)}`,
    );

    // chip ✕ aria-label = Cancel
    const chipX = await page.evaluate(() => Array.from(document.querySelectorAll('button[aria-label]')).some((b) => b.getAttribute('aria-label') === 'Cancel'));
    rec('F3b web  chips ✕ 按钮 aria-label = Cancel', chipX, `捕获=${chipX}`);

    // PersonPickerDialog 取消
    await page.getByRole('button', { name: /Pick from circles/ }).first().click();
    await sleep(1500);
    const pickerCancels = await page.evaluate(() => {
      const dlg = Array.from(document.querySelectorAll('div.fixed')).pop();
      if (!dlg) return { found: false, texts: [] };
      const texts = Array.from(dlg.querySelectorAll('button')).map((b) => (b.textContent ?? '').trim()).filter((t) => ['取消', 'Cancel', 'Confirm selection', '确认选择'].includes(t));
      return { found: true, texts };
    });
    rec(
      'F3c web 人员选取弹窗「取消」英文 Cancel',
      pickerCancels.found && pickerCancels.texts.includes('Cancel') && !pickerCancels.texts.includes('取消'),
      JSON.stringify(pickerCancels),
    );
    await page.screenshot({ path: `${SHOT}/R2-F3_web_picker_en.png`, fullPage: true });
    // 关闭弹窗
    await page.keyboard.press('Escape').catch(() => {});
    const dlgMask = page.locator('div.fixed').last();
    if (await dlgMask.count()) { await dlgMask.click({ position: { x: 5, y: 5 } }).catch(() => {}); }
    await sleep(800);

    // F4：web UI 切回中文（SiteHeader 地球图标）
    const globe = page.locator('button[aria-label="switch language"]').first();
    if (await globe.count()) {
      await globe.click();
      await sleep(500);
      await page.getByRole('button', { name: '简体中文' }).first().click();
      await sleep(1500);
    }
    const zhBack = await page.evaluate(() => {
      const body = document.body.textContent ?? '';
      return body.includes('活动设计') && body.includes('可采集字段') && body.includes('实时预览');
    });
    rec('F4b web 切回中文后显示正常', zhBack, `中文恢复=${zhBack}`);
    await page.screenshot({ path: `${SHOT}/R2-F4_web_back_zh.png`, fullPage: true });

    // F5：web 英文界面提交
    await page.evaluate(() => localStorage.setItem('i18nextLng', 'en'));
    await page.goto(`${WEB}/user/social-circles/new`, { waitUntil: 'networkidle' });
    await sleep(2500);
    await page.locator('label:has(input[type="checkbox"])', { hasText: '称谓' }).first().click();
    await sleep(500);
    await page.locator('input[placeholder="e.g. John & Jane Wedding"]').first().fill(`QA回归R2-i18n-en-web-${Date.now()}`);
    await sleep(300);
    await page.getByRole('button', { name: 'Confirm' }).first().click();
    await page.waitForURL(/\/user\/social-circles\/[^/]+$/, { timeout: 15000 }).catch(() => {});
    await sleep(2000);
    const webDetailUrl = page.url();
    const webCircleId = webDetailUrl.match(/\/user\/social-circles\/([^/]+)$/)?.[1] ?? '';
    const webEcho = await page.evaluate(() => {
      const h = Array.from(document.querySelectorAll('h3')).find((x) => x.textContent?.trim() === 'Activity Design');
      return h ? (h.closest('div')?.parentElement?.textContent?.replace(/\s+/g, ' ').trim()?.slice(0, 160) ?? '') : '';
    });
    rec(
      'F5c web 英文界面提交成功 + 详情回显',
      /\/user\/social-circles\/[^/]+$/.test(webDetailUrl) && webEcho.includes('称谓'),
      `URL=${webDetailUrl}；回显="${webEcho}"`,
    );
    await page.screenshot({ path: `${SHOT}/R2-F5c_web_detail_en.png`, fullPage: true });
    if (webCircleId) createdCircles.push({ id: webCircleId, token: 'user' });

    await ctx.close();
  } catch (e) {
    console.error('VIEW-WEB SCRIPT ERROR:', e);
    rec('F-web', 'web 视图脚本异常', false, e.message);
  }

  await browser.close();

  /* ═══════════ 清理 F 组提交产物 ═══════════ */
  for (const c of createdCircles) {
    const phone = c.token === 'admin' ? '13800000002' : '13900001001';
    const pwd = c.token === 'admin' ? 'dev123456' : 'Test123456';
    const lr = await fetch(`${BASE_API}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'phone', account: phone, password: pwd }) });
    const token = (await lr.json()).accessToken;
    const dr = await fetch(`${BASE_API}/api/social-circles/${c.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    rec(`F-cleanup 软删 ${c.id}`, dr.status === 200, `HTTP ${dr.status} body=${(await dr.text()).slice(0, 100)}`);
  }

  const fail = results.filter((r) => !r.pass).length;
  console.log(`\n== F 组回归结果：${results.length - fail}/${results.length} 通过 ==`);
  console.log(`F_CLEANUP_IDS=${createdCircles.map((c) => c.id).join(',')}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常：', e); process.exit(1); });
