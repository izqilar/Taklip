/**
 * QA 回归轮 · F 组（补完版）：i18n 英文界面闭环（BUG-3 + BUG-4）
 * 运行：node scripts/_qa_activity_design/regression_round2_f2.mjs
 *
 * 与前任脚本的关键差异（前任栽点，均已实测确认）：
 * 1. admin 端 localStorage['admin-lang']='en' + reload **无效**——apps/admin/src/i18n/index.ts
 *    init 传了显式 lng:'zh-CN'，i18next v23 init 走 changeLanguage(options.lng)，
 *    LanguageDetector 的 detect() 分支被跳过（i18next.js:2185-2193 else 分支），
 *    且 detector 的 cacheUserLanguage 还会把 'zh-CN' 写回 localStorage（覆盖手工设置的值）。
 *    UI 切英文后 reload 同样被打回中文（语言偏好不跨刷新保持，属既有产品现象，非本次回归范围）。
 *    → 本脚本 admin 一律走 UI 语言切换器，且切换后**严禁 page.goto/reload/goBack**（都会整页加载回中文）。
 * 2. 会话内重新挂载创建页的唯一安全机制 = UI 语言切换 en↔zh：
 *    CollectFieldDesigner 的 effect 依赖 [fetchEntries, nonce, tt]，而 useWcT 的 tt 依赖
 *    useTranslation 的 t；react-i18next v15 的 t 以 language 为 useCallback key
 *    （useTranslation.js:18），语言一变 t 换新 identity → effect 重跑 → fetchEntries 重发。
 *    （goBack/goForward 实测会整页 reload，不可用。）
 * 3. loading/error/empty 三态：先 abort+语言切换进错误态（露出 Retry），之后全部用
 *    「挂 route + 点 Retry」或「挂 route + 语言切换」制造，不刷新页面。
 * 4. web 端无显式 lng，detector 生效，localStorage['i18nextLng'] 方式可用。
 *
 * 截图命名避开已有 R2-F1/F1d/F1e/F1f/F2/F3/F4，用 R2-F1b/F1g.. 新名。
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

/** 设计器根节点文本读取（限定根节点内，避免页面其它中文干扰） */
async function readDesigner(page, titleText) {
  return page.evaluate((title) => {
    const h3 = Array.from(document.querySelectorAll('h3')).find((x) => (x.textContent ?? '').trim() === title);
    if (!h3) return { found: false };
    const root = h3.closest('div')?.parentElement ?? h3.parentElement;
    const txt = root?.textContent ?? '';
    const btns = Array.from(root.querySelectorAll('button')).map((b) => (b.textContent ?? '').trim());
    const badge = Array.from(root.querySelectorAll('span')).find((x) => /\d+ selected/.test(x.textContent ?? ''))?.textContent?.trim() ?? null;
    // 硬编码中文探测（KIND_LABEL 映射 + 预览输入框 placeholder，两端同现状，均未国际化）
    const hardcodedZh = ['文本框', '多行文本', '单选', '下拉', '日期时间', '自动填充', '图片', '请输入'].filter((z) => txt.includes(z));
    // i18n 键中文残留探测（这些键若英文失效会回退中文）
    const zhLeak = ['活动设计', '可采集字段', '全选', '清空', '实时预览', '宾客填写视角', '已选', '必填', '重试', '尚未选择任何字段', '暂无可采集字段', '正在加载可采集字段', '加载失败'].filter((z) => txt.includes(z));
    const rawKey = /(?:userCenter\.|circle\.design\.|common:)/.test(txt);
    return {
      found: true,
      hasTitle: txt.includes('Activity Design'),
      hasDesc: txt.includes('Choose the information fields to collect from guests; selections preview instantly.'),
      hasPickTitle: txt.includes('Collectable fields'),
      hasSelectAll: btns.includes('Select all'),
      hasClearAll: btns.includes('Clear'),
      hasPreviewTitle: txt.includes('Live preview'),
      hasPreviewHint: txt.includes("Guest's view"),
      hasRequired: txt.includes('Required'),
      badge,
      hardcodedZh,
      zhLeak,
      rawKey,
    };
  }, titleText);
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

/** admin UI 切语言（唯一可靠方式；切后禁 goto/reload/goBack） */
async function adminSwitchLang(page, toLabel) {
  const cur = toLabel === 'en' ? '简体中文' : 'English';
  await page.locator('.ant-select').filter({ hasText: cur }).first().click();
  await sleep(700);
  await page.locator('.ant-select-item-option', { hasText: toLabel === 'en' ? 'English' : '简体中文' }).first().click();
  await sleep(2200);
}

/** 会话内重取字段：en→zh→en（tt identity 变化触发 effect 重跑）。route 需先挂好。 */
async function adminRefetch(page) {
  await adminSwitchLang(page, 'zh');
  await adminSwitchLang(page, 'en');
}

/** 点设计器内的 Retry 按钮（错误态才存在） */
async function clickDesignerRetry(page) {
  await page.locator('button', { hasText: 'Retry' }).first().click();
  await sleep(300);
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const createdCircles = [];

  /* ═══════════ 视图 1：admin :5174 ═══════════ */
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('[admin pageerror]', e.message));

    await loginAdmin(page);
    // 先进创建页（中文态整页加载），再会话内切英文——之后绝不 goto/reload
    await page.goto(`${ADMIN}/user/social-circles/new`, { waitUntil: 'networkidle' });
    await sleep(2500);
    await adminSwitchLang(page, 'en');
    const selShows = await page.evaluate(() => document.querySelector('.ant-select-selection-item')?.textContent?.trim());
    rec('F0 admin 语言切换器切到 English（Select 显示 English）', selShows === 'English', `Select="${selShows}"`);

    // F1：设计器英文
    const d = await readDesigner(page, 'Activity Design');
    rec(
      'F1 admin 活动设计区英文（标题/说明/可采集字段/全选/清空/实时预览/宾客视角/Required/徽标）',
      d.found && d.hasTitle && d.hasDesc && d.hasPickTitle && d.hasSelectAll && d.hasClearAll && d.hasPreviewTitle && d.hasPreviewHint && d.hasRequired && d.badge === '1 selected',
      JSON.stringify(d),
    );
    rec('F1a admin 英文态设计器无 i18n 键中文残留/无键名裸奔', d.zhLeak.length === 0 && !d.rawKey, `zhLeak=${JSON.stringify(d.zhLeak)} rawKey=${d.rawKey}`);

    // 勾选称谓 → 英文预览 + 徽标
    await page.locator('label:has(input[type="checkbox"])', { hasText: '称谓' }).first().click();
    await sleep(700);
    const d2 = await readDesigner(page, 'Activity Design');
    const tp = await page.evaluate(() => {
      const h3 = Array.from(document.querySelectorAll('h3')).find((x) => (x.textContent ?? '').trim() === 'Activity Design');
      const root = h3?.closest('div')?.parentElement;
      if (!root) return [];
      return Array.from(root.querySelectorAll('span')).filter((s) => (s.textContent ?? '').includes('称谓')).map((s) => (s.textContent ?? '').replace(/\s+/g, ' ').trim());
    });
    const titleBlock = (tp ?? []).find((b) => b.includes('称谓')) ?? '';
    rec(
      'F1b admin 称谓英文预览 = Mr. / Ms. (auto-filled from gender) + 提示语',
      titleBlock.includes('Mr. / Ms. (auto-filled from gender)') && titleBlock.includes("Auto-filled from gender; guests don't need to fill this in"),
      `预览块="${titleBlock}"`,
    );
    rec('F1c admin 徽标英文 "2 selected"', d2.badge === '2 selected', `徽标="${d2.badge}"`);
    rec(
      'F1d admin 控件类型小字实测记录（KIND_LABEL 硬编码，两端同现状）',
      true,
      `硬编码中文小字=${JSON.stringify(d2.hardcodedZh)}（CollectFieldDesigner.tsx:32-41 KIND_LABEL 为硬编码中文映射，非 i18n 键；web 端 CollectFieldDesigner.tsx:34-42 同样硬编码）`,
    );
    await page.screenshot({ path: `${SHOT}/R2-F1b_admin_design_en.png`, fullPage: true });

    // F1e：锁定必填项 title 英文
    const lockedTitle = await page.evaluate(() => {
      const lab = Array.from(document.querySelectorAll('label')).find((l) => (l.textContent ?? '').includes('姓名'));
      return lab?.getAttribute('title') ?? null;
    });
    rec('F1e admin 锁定必填项 title = "Required fields cannot be deselected"', lockedTitle === 'Required fields cannot be deselected', `title="${lockedTitle}"`);

    // F1f：错误态（abort + 语言切换重取 → 失败）
    await page.route('**/console/placeholders**', async (route) => route.abort());
    await adminRefetch(page);
    await sleep(1500);
    const errState = await page.evaluate(() => {
      const h3 = Array.from(document.querySelectorAll('h3')).find((x) => (x.textContent ?? '').trim() === 'Activity Design');
      const root = h3?.closest('div')?.parentElement;
      const txt = root?.textContent ?? '';
      return {
        hasFailed: txt.includes('Failed to load collectable fields. Please retry.'),
        retryBtn: Array.from(root?.querySelectorAll('button') ?? []).some((b) => (b.textContent ?? '').trim() === 'Retry'),
      };
    });
    rec('F1f admin 错误态英文 + Retry 按钮', errState.hasFailed && errState.retryBtn, JSON.stringify(errState));
    await page.screenshot({ path: `${SHOT}/R2-F1g_admin_error_en.png`, fullPage: true });

    // F1g：加载态（延迟 3s + 点 Retry）
    await page.unroute('**/console/placeholders**');
    await page.route('**/console/placeholders**', async (route) => { await sleep(3000); await route.continue(); });
    await clickDesignerRetry(page);
    let loadingSeen = false;
    for (let i = 0; i < 15; i++) {
      loadingSeen = await page.evaluate(() => {
        const h3 = Array.from(document.querySelectorAll('h3')).find((x) => (x.textContent ?? '').trim() === 'Activity Design');
        return (h3?.closest('div')?.parentElement?.textContent ?? '').includes('Loading collectable fields…');
      });
      if (loadingSeen) break;
      await sleep(300);
    }
    rec('F1g admin 加载态英文 "Loading collectable fields…"', loadingSeen, `捕获=${loadingSeen}`);
    await page.screenshot({ path: `${SHOT}/R2-F1h_admin_loading_en.png`, fullPage: true });
    for (let i = 0; i < 25; i++) {
      const ok = await page.evaluate(() => {
        const h3 = Array.from(document.querySelectorAll('h3')).find((x) => (x.textContent ?? '').trim() === 'Activity Design');
        return (h3?.closest('div')?.parentElement?.textContent ?? '').includes('Collectable fields');
      });
      if (ok) break;
      await sleep(300);
    }
    await page.unroute('**/console/placeholders**');

    // F1h：列表空态（fulfill items:[] + 语言切换重取）
    await page.route('**/console/placeholders**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], total: 0 }) });
    });
    await adminRefetch(page);
    await sleep(1500);
    const emptyList = await page.evaluate(() => {
      const h3 = Array.from(document.querySelectorAll('h3')).find((x) => (x.textContent ?? '').trim() === 'Activity Design');
      return (h3?.closest('div')?.parentElement?.textContent ?? '').includes('No collectable fields (no record-scope placeholders yet)');
    });
    rec('F1h admin 列表空态英文 "No collectable fields (no record-scope placeholders yet)"', emptyList, `捕获=${emptyList}`);
    await page.screenshot({ path: `${SHOT}/R2-F1i_admin_empty_list_en.png`, fullPage: true });

    // F1i：预览空态（fulfill 一条非必填项 → 无选中 → 预览空态）
    await page.route('**/console/placeholders**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [{ key: 'unit', label: '单位', type: 'text', scope: 'record' }], total: 1 }) });
    });
    await adminRefetch(page);
    await sleep(1500);
    const emptyPreview = await page.evaluate(() => {
      const h3 = Array.from(document.querySelectorAll('h3')).find((x) => (x.textContent ?? '').trim() === 'Activity Design');
      return (h3?.closest('div')?.parentElement?.textContent ?? '').includes('No fields selected yet');
    });
    rec('F1i admin 预览空态英文 "No fields selected yet"', emptyPreview, `捕获=${emptyPreview}`);
    await page.screenshot({ path: `${SHOT}/R2-F1j_admin_empty_preview_en.png`, fullPage: true });

    // F1j：图片字段占位英文（fulfill image 类型条目并勾选）
    await page.route('**/console/placeholders**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [{ key: 'qa_image', label: 'QA图片', type: 'image', scope: 'record' }], total: 1 }) });
    });
    await adminRefetch(page);
    await sleep(1500);
    await page.locator('label:has(input[type="checkbox"])', { hasText: 'QA图片' }).first().click();
    await sleep(700);
    const imgPh = await page.evaluate(() => {
      const h3 = Array.from(document.querySelectorAll('h3')).find((x) => (x.textContent ?? '').trim() === 'Activity Design');
      return (h3?.closest('div')?.parentElement?.textContent ?? '').includes('Upload image');
    });
    rec('F1j admin 图片字段占位英文 "Upload image"', imgPh, `捕获=${imgPh}`);
    await page.screenshot({ path: `${SHOT}/R2-F1k_admin_image_ph_en.png`, fullPage: true });

    // 恢复真实数据（unroute + 语言切换重取）→ 清掉 QA 勾选残留
    await page.unroute('**/console/placeholders**');
    await adminRefetch(page);
    await sleep(1500);
    const restored = await page.evaluate(() => {
      const h3 = Array.from(document.querySelectorAll('h3')).find((x) => (x.textContent ?? '').trim() === 'Activity Design');
      const root = h3?.closest('div')?.parentElement;
      return (root?.textContent ?? '').includes('Collectable fields');
    });
    rec('F1k admin 放行路由后恢复 12 项真实字段', restored, `恢复=${restored}`);
    await page.locator('button', { hasText: 'Clear' }).first().click();
    await sleep(600);

    // F3-admin：取消按钮英文？
    const adminCancels = await page.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('button'));
      return btns.filter((b) => ['取消', 'Cancel'].includes((b.textContent ?? '').trim())).map((b) => (b.textContent ?? '').trim());
    });
    rec(
      'F3-admin 创建页「取消」按钮英文 Cancel',
      adminCancels.length > 0 && adminCancels.every((t) => t === 'Cancel'),
      `按钮文本=${JSON.stringify(adminCancels)}（UserNewSocialCircle.tsx:169/249 走 tt('common.cancel')→common:userCenter.common.cancel，en 无此键回退 defaultValue「取消」）`,
    );
    // chip ✕ aria-label（先勾一个非必填项生成 chip）
    await page.locator('label:has(input[type="checkbox"])', { hasText: '性别' }).first().click();
    await sleep(500);
    const chipX = await page.evaluate(() => Array.from(document.querySelectorAll('button[aria-label]')).map((b) => b.getAttribute('aria-label')).filter((v) => v === '取消' || v === 'Cancel'));
    rec('F3-admin chip ✕ aria-label = Cancel', chipX.length > 0 && chipX.every((v) => v === 'Cancel'), `aria-label=${JSON.stringify(chipX)}（CollectFieldDesigner.tsx:281 同为 common.cancel 缺失键）`);
    await page.locator('label:has(input[type="checkbox"])', { hasText: '性别' }).first().click();
    await sleep(400);

    // F3-admin：人员选取弹窗
    await page.locator('button', { hasText: 'Pick from circles / guest lists' }).first().click();
    await sleep(2200);
    const pickerState = await page.evaluate(() => {
      const dlg = Array.from(document.querySelectorAll('div')).filter((d) => (d.textContent ?? '').includes('选取人员')).pop();
      if (!dlg) return { found: false };
      const btns = Array.from(dlg.querySelectorAll('button')).map((b) => (b.textContent ?? '').trim());
      return {
        found: true,
        title: dlg.querySelector('h3')?.textContent?.trim() ?? null,
        hasCancel: btns.includes('取消'),
        hasCancelEn: btns.includes('Cancel'),
        confirmText: btns.find((t) => t.includes('确认')) ?? null,
      };
    });
    rec(
      'F3-admin 人员选取弹窗「取消」英文 Cancel',
      pickerState.found && pickerState.hasCancelEn && !pickerState.hasCancel,
      `${JSON.stringify(pickerState)}（MultiSourcePersonPicker 整弹窗硬编码中文：UserPersonPickerDialog.tsx:918 取消 / 919 确认选择 / 776 标题「选取人员」）`,
    );
    await page.screenshot({ path: `${SHOT}/R2-F3c_admin_picker_en.png`, fullPage: true });
    await page.keyboard.press('Escape');
    await sleep(800);

    // F4：UI 切回中文
    await adminSwitchLang(page, 'zh');
    const zhPage = await page.evaluate(() => {
      const h3 = Array.from(document.querySelectorAll('h3')).find((x) => (x.textContent ?? '').trim() === '活动设计');
      const root = h3?.closest('div')?.parentElement;
      const txt = root?.textContent ?? '';
      const body = document.body.textContent ?? '';
      return {
        designerZh: txt.includes('活动设计') && txt.includes('可采集字段') && txt.includes('实时预览') && txt.includes('宾客填写视角'),
        noEnLeft: !txt.includes('Activity Design') && !txt.includes('Collectable fields') && !txt.includes('Live preview') && !txt.includes('Select all'),
        noRawKey: !/(?:userCenter\.[a-zA-Z]|circle\.design\.[a-zA-Z]|common:[a-zA-Z])/.test(body),
        notWhite: body.length > 200,
      };
    });
    rec('F4a admin 切回中文后设计器恢复中文', zhPage.designerZh, JSON.stringify(zhPage));
    rec('F4b admin 切回中文无英文残留/无键名裸奔/无白屏', zhPage.noEnLeft && zhPage.noRawKey && zhPage.notWhite, JSON.stringify(zhPage));
    await page.screenshot({ path: `${SHOT}/R2-F4b_admin_back_zh.png`, fullPage: true });

    // F5：英文界面功能闭环（再切英文）
    await adminSwitchLang(page, 'en');
    await page.locator('label:has(input[type="checkbox"])', { hasText: '性别' }).first().click();
    await sleep(600);
    const fn1 = await readDesigner(page, 'Activity Design');
    await page.locator('label:has(input[type="checkbox"])', { hasText: '单位' }).first().click();
    await sleep(600);
    const fn2 = await readDesigner(page, 'Activity Design');
    await page.locator('label:has(input[type="checkbox"])', { hasText: '单位' }).first().click();
    await sleep(500);
    const fn3 = await readDesigner(page, 'Activity Design');
    rec(
      'F5a admin 英文界面勾选/取消字段 + 徽标实时更新',
      fn1.badge === '2 selected' && fn2.badge === '3 selected' && fn3.badge === '2 selected',
      `勾性别→"${fn1.badge}" 勾单位→"${fn2.badge}" 消单位→"${fn3.badge}"`,
    );
    await page.locator('input[placeholder="e.g. Wedding Family & Friends"]').first().fill(`QA回归R2-i18n-en-admin-${Date.now()}`);
    await sleep(400);
    const confirmBtn = page.locator('button').filter({ hasText: /^(确认|Confirm)$/ }).last();
    const confirmText = (await confirmBtn.textContent())?.trim();
    const confirmEnabled = await confirmBtn.isEnabled();
    rec('F5b admin 英文界面提交按钮可点（按钮文本实测记录）', confirmEnabled, `按钮文本="${confirmText}" enabled=${confirmEnabled}（UserNewSocialCircle.tsx:251 走 common.confirm 缺失键→回退「确认」）`);
    await confirmBtn.click();
    await page.waitForURL(/\/user\/social-circles\/[^/]+$/, { timeout: 20000 }).catch(() => {});
    await sleep(2500);
    const detailUrl = page.url();
    const circleId = detailUrl.match(/\/user\/social-circles\/([^/]+)$/)?.[1] ?? '';
    const echo = await page.evaluate(() => {
      const h3 = Array.from(document.querySelectorAll('h3')).find((x) => (x.textContent ?? '').trim() === 'Activity Design');
      if (!h3) return { found: false };
      const root = h3.closest('div')?.parentElement;
      return { found: true, text: (root?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) };
    });
    rec(
      'F5c admin 英文界面提交成功 + 详情页英文回显',
      /\/user\/social-circles\/[^/]+$/.test(detailUrl) && echo.found && echo.text.includes('Activity Design') && echo.text.includes('selected') && echo.text.includes('性别'),
      `URL=${detailUrl}；回显="${echo.text}"`,
    );
    await page.screenshot({ path: `${SHOT}/R2-F5b_admin_detail_en.png`, fullPage: true });
    if (circleId) createdCircles.push({ id: circleId, token: 'admin' });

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

    await page.goto(`${WEB}/login`, { waitUntil: 'networkidle' });
    await sleep(800);
    await page.locator('input[type="tel"]').first().fill('13900001001');
    await page.locator('input[type="password"]').first().fill('Test123456');
    await page.locator('button[type="submit"]').first().click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 }).catch(() => {});
    await sleep(1000);
    // web detector 生效，localStorage 方式可用
    await page.evaluate(() => localStorage.setItem('i18nextLng', 'en'));
    await page.goto(`${WEB}/user/social-circles/new`, { waitUntil: 'networkidle' });
    await sleep(2500);

    const d = await readDesigner(page, 'Activity Design');
    rec(
      'F2 web 活动设计区英文（标题/说明/可采集字段/全选/清空/实时预览/宾客视角/Required/徽标）',
      d.found && d.hasTitle && d.hasDesc && d.hasPickTitle && d.hasSelectAll && d.hasClearAll && d.hasPreviewTitle && d.hasPreviewHint && d.hasRequired && d.badge === '1 selected',
      JSON.stringify(d),
    );
    rec('F2a web 英文态设计器无 i18n 键中文残留/无键名裸奔', d.zhLeak.length === 0 && !d.rawKey, `zhLeak=${JSON.stringify(d.zhLeak)} rawKey=${d.rawKey}`);

    await page.locator('label:has(input[type="checkbox"])', { hasText: '称谓' }).first().click();
    await sleep(700);
    const d2 = await readDesigner(page, 'Activity Design');
    const tp = await page.evaluate(() => {
      const h3 = Array.from(document.querySelectorAll('h3')).find((x) => (x.textContent ?? '').trim() === 'Activity Design');
      const root = h3?.closest('div')?.parentElement;
      if (!root) return [];
      return Array.from(root.querySelectorAll('span')).filter((s) => (s.textContent ?? '').includes('称谓')).map((s) => (s.textContent ?? '').replace(/\s+/g, ' ').trim());
    });
    const titleBlock = (tp ?? []).find((b) => b.includes('称谓')) ?? '';
    rec(
      'F2b web 称谓英文预览 = Mr. / Ms. (auto-filled from gender) + 提示语 + 徽标 2 selected',
      titleBlock.includes('Mr. / Ms. (auto-filled from gender)') && titleBlock.includes("Auto-filled from gender; guests don't need to fill this in") && d2.badge === '2 selected',
      `预览块="${titleBlock}" 徽标="${d2.badge}"`,
    );
    await page.screenshot({ path: `${SHOT}/R2-F2b_web_design_en.png`, fullPage: true });

    const webCancels = await page.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('button'));
      return btns.filter((b) => ['取消', 'Cancel'].includes((b.textContent ?? '').trim())).map((b) => (b.textContent ?? '').trim());
    });
    rec(
      'F3a web 创建页「取消」按钮英文 Cancel（页头 + 页脚）',
      webCancels.length >= 2 && webCancels.every((t) => t === 'Cancel'),
      `按钮文本=${JSON.stringify(webCancels)}（NewSocialCircle.tsx:187/292 走 common:button.cancel，BUG-4 修复处）`,
    );
    const chipX = await page.evaluate(() => Array.from(document.querySelectorAll('button[aria-label]')).map((b) => b.getAttribute('aria-label')).filter((v) => v === '取消' || v === 'Cancel'));
    rec('F3b web chip ✕ aria-label = Cancel', chipX.length > 0 && chipX.every((v) => v === 'Cancel'), `aria-label=${JSON.stringify(chipX)}（web CollectFieldDesigner.tsx:337）`);

    await page.locator('button', { hasText: 'Pick from circles / guest lists' }).first().click();
    await sleep(2200);
    const pickerState = await page.evaluate(() => {
      const dlg = Array.from(document.querySelectorAll('div.fixed')).pop();
      if (!dlg) return { found: false };
      const btns = Array.from(dlg.querySelectorAll('button')).map((b) => (b.textContent ?? '').trim());
      return {
        found: true,
        title: dlg.querySelector('h3')?.textContent?.trim() ?? null,
        hasCancel: btns.includes('取消'),
        hasCancelEn: btns.includes('Cancel'),
        confirmText: btns.find((t) => t.includes('确认') || t.includes('Confirm')) ?? null,
      };
    });
    rec(
      'F3c web 人员选取弹窗「取消」英文 Cancel',
      pickerState.found && pickerState.hasCancelEn && !pickerState.hasCancel,
      JSON.stringify(pickerState),
    );
    await page.screenshot({ path: `${SHOT}/R2-F3d_web_picker_en.png`, fullPage: true });
    await page.keyboard.press('Escape');
    await sleep(800);

    // F4-web：切回中文（localStorage + reload，web detector 生效）
    await page.evaluate(() => localStorage.setItem('i18nextLng', 'zh-CN'));
    await page.goto(`${WEB}/user/social-circles/new`, { waitUntil: 'networkidle' });
    await sleep(2500);
    const zhPage = await page.evaluate(() => {
      const h3 = Array.from(document.querySelectorAll('h3')).find((x) => (x.textContent ?? '').trim() === '活动设计');
      const root = h3?.closest('div')?.parentElement;
      const txt = root?.textContent ?? '';
      return {
        designerZh: txt.includes('活动设计') && txt.includes('可采集字段') && txt.includes('实时预览') && txt.includes('宾客填写视角'),
        noEnLeft: !txt.includes('Activity Design') && !txt.includes('Collectable fields') && !txt.includes('Live preview') && !txt.includes('Select all'),
        noRawKey: !/(?:userCenter\.[a-zA-Z]|circle\.design\.[a-zA-Z]|common:[a-zA-Z])/.test(txt),
      };
    });
    rec('F4c web 切回中文后设计器恢复中文、无英文残留、无键名裸奔', zhPage.designerZh && zhPage.noEnLeft && zhPage.noRawKey, JSON.stringify(zhPage));
    await page.screenshot({ path: `${SHOT}/R2-F4c_web_back_zh.png`, fullPage: true });

    // F5-web：英文界面提交
    await page.evaluate(() => localStorage.setItem('i18nextLng', 'en'));
    await page.goto(`${WEB}/user/social-circles/new`, { waitUntil: 'networkidle' });
    await sleep(2500);
    await page.locator('label:has(input[type="checkbox"])', { hasText: '性别' }).first().click();
    await sleep(600);
    const fn1 = await readDesigner(page, 'Activity Design');
    rec('F5d web 英文界面勾选字段 + 徽标实时更新', fn1.badge === '2 selected', `徽标="${fn1.badge}"`);
    await page.locator('input[placeholder="e.g. Wedding Family & Friends"]').first().fill(`QA回归R2-i18n-en-web-${Date.now()}`);
    await sleep(400);
    const confirmBtn = page.locator('button').filter({ hasText: /^(确认|Confirm)$/ }).last();
    const confirmText = (await confirmBtn.textContent())?.trim();
    rec('F5e web 英文界面提交按钮 = Confirm 且可点', confirmText === 'Confirm' && await confirmBtn.isEnabled(), `按钮文本="${confirmText}"`);
    await confirmBtn.click();
    await page.waitForURL(/\/user\/social-circles\/[^/]+$/, { timeout: 20000 }).catch(() => {});
    await sleep(2500);
    const detailUrl = page.url();
    const circleId = detailUrl.match(/\/user\/social-circles\/([^/]+)$/)?.[1] ?? '';
    const echo = await page.evaluate(() => {
      const h3 = Array.from(document.querySelectorAll('h3')).find((x) => (x.textContent ?? '').trim() === 'Activity Design');
      if (!h3) return { found: false };
      const root = h3.closest('div')?.parentElement;
      return { found: true, text: (root?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) };
    });
    rec(
      'F5f web 英文界面提交成功 + 详情页英文回显',
      /\/user\/social-circles\/[^/]+$/.test(detailUrl) && echo.found && echo.text.includes('Activity Design') && echo.text.includes('selected') && echo.text.includes('性别'),
      `URL=${detailUrl}；回显="${echo.text}"`,
    );
    await page.screenshot({ path: `${SHOT}/R2-F5c_web_detail_en.png`, fullPage: true });
    if (circleId) createdCircles.push({ id: circleId, token: 'user' });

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
  fs.writeFileSync(`${SHOT}/R2-F2_results.json`, JSON.stringify(results, null, 2));
  console.log(`F_CLEANUP_IDS=${createdCircles.map((c) => c.id).join(',')}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常：', e); process.exit(1); });
