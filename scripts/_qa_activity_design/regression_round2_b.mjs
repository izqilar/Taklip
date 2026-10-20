/**
 * QA 回归轮 · B 组：BUG-2 闭环（admin subject 监督窗口）
 * 验点：
 *   B1 placeholders 请求 URL 为 ?scope=record&subject=xxx（无双问号）
 *   B2 监督窗口下创建页加载 12 个记录性字段 + 姓名默认勾选（不再空态）
 *   B3 只读态设计器整体禁用（复选框/全选/清空/chips✕/确认按钮）
 *   B4 切「超级管理员」后 12 项可勾选、确认按钮可点
 *   B5 超级管理员模式下提交成功（POST body 带 subject）跳详情
 * 运行：node scripts/_qa_activity_design/regression_round2_b.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const SHOT = 'scripts/_qa_activity_design';
fs.mkdirSync(SHOT, { recursive: true });

const results = [];
function rec(id, pass, observed) {
  results.push({ id, pass, observed });
  console.log(`${pass ? 'PASS' : 'FAIL'} [${id}] ${observed}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 客户端导航（subject 在内存，整页刷新会丢） */
async function clientNav(page, path) {
  await page.evaluate((p) => {
    window.history.pushState({}, '', p);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
  await sleep(3000);
}

/** 读取设计器状态 */
async function readDesigner(page) {
  return page.evaluate(() => {
    const cbs = Array.from(document.querySelectorAll('label > input[type="checkbox"]'));
    const btns = Array.from(document.querySelectorAll('button'));
    const selectAll = btns.find((b) => b.textContent?.trim() === '全选');
    const clearAll = btns.find((b) => b.textContent?.trim() === '清空');
    const confirmBtn = btns.find((b) => b.textContent?.trim() === '确认');
    const designTitle = Array.from(document.querySelectorAll('h3')).some((h) => h.textContent?.trim() === '活动设计');
    const emptyState = (document.body.textContent ?? '').includes('暂无可采集字段');
    const genderCb = cbs.find((x) => x.closest('label')?.textContent?.includes('性别'));
    const titleCb = cbs.find((x) => x.closest('label')?.textContent?.includes('称谓'));
    const nameCb = cbs.find((x) => x.closest('label')?.textContent?.includes('姓名'));
    const xBtns = Array.from(document.querySelectorAll('button')).filter((b) => b.textContent?.trim() === '✕');
    return {
      designTitle,
      emptyState,
      checkboxCount: cbs.length,
      allDisabled: cbs.length > 0 && cbs.every((x) => x.disabled),
      genderDisabled: genderCb?.disabled,
      titleDisabled: titleCb?.disabled,
      nameChecked: nameCb?.checked,
      nameDisabled: nameCb?.disabled,
      selectAllDisabled: selectAll?.disabled,
      clearAllDisabled: clearAll?.disabled,
      confirmDisabled: confirmBtn?.disabled,
      xBtnCount: xBtns.length,
      badge: Array.from(document.querySelectorAll('span')).find((x) => /已选 \d+ 项/.test(x.textContent ?? ''))?.textContent?.trim() ?? null,
    };
  });
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('[pageerror]', e.message));

  // 捕获 placeholders 请求 URL（BUG-2 修复的直接证据）
  const phUrls = [];
  page.on('request', (req) => {
    if (req.url().includes('/console/placeholders')) phUrls.push(req.url());
  });
  const postBodies = [];
  page.on('request', (req) => {
    if (/\/api\/social-circles/.test(req.url()) && req.method() === 'POST') postBodies.push(req.postData());
  });

  // ── 登录 admin ──
  await page.goto('http://localhost:5174/login', { waitUntil: 'networkidle' });
  await sleep(1000);
  await page.locator('#account').fill('13800000002');
  await page.locator('#password').fill('dev123456');
  await page.getByRole('button', { name: /登\s*录/ }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 }).catch(() => {});
  await sleep(1500);

  // ── 切用户视角 → 创建页（出 gate） ──
  await page.evaluate(() => localStorage.setItem('layer.view', 'user'));
  await page.goto('http://localhost:5174/user/social-circles/new', { waitUntil: 'networkidle' });
  await sleep(3000);

  // ── 检索并选定视察对象 13900001001 ──
  await page.locator('[data-testid="objscope-search"] input').fill('13900001001');
  await sleep(2500);
  const option = page.locator('.ant-select-dropdown .ant-select-item-option', { hasText: '13900001001' }).first();
  await option.waitFor({ state: 'visible', timeout: 10000 });
  await option.click();
  await sleep(2500);
  const gateGone = await page.evaluate(() => !(document.body.textContent ?? '').includes('未选定视察对象'));
  console.log('选定对象后 gate 消失:', gateGone);

  // ── 客户端导航到创建页 ──
  await clientNav(page, '/user/social-circles/new');

  // B1: placeholders URL 无双问号
  const phUrl = phUrls.find((u) => u.includes('scope=record'));
  const urlOk = !!phUrl && /scope=record&subject=/.test(phUrl) && !phUrl.includes('record?subject');
  rec('B1 placeholders URL = ?scope=record&subject=xxx（无双问号）', urlOk, `URL=${phUrl ?? '未捕获'}`);

  // B2: 12 字段 + 姓名默认勾选 + 无空态
  const d1 = await readDesigner(page);
  rec(
    'B2 监督窗口创建页 12 项字段 + 姓名默认勾选（BUG-2 核心）',
    d1.designTitle && !d1.emptyState && d1.checkboxCount === 12 && d1.nameChecked === true,
    JSON.stringify(d1),
  );
  await page.screenshot({ path: `${SHOT}/R2-B5_supervise_12fields.png`, fullPage: true });

  // B3: 只读态整体禁用（填名称后确认按钮仍 disabled → 隔离 canWrite 因素）
  await page.locator('input[placeholder="如：王家婚礼亲友团"]').fill('QA回归-BUG2-只读态探针');
  await sleep(500);
  const d2 = await readDesigner(page);
  rec(
    'B3 只读态设计器整体禁用（复选框/全选/清空/无✕/确认）',
    d2.allDisabled && d2.genderDisabled === true && d2.titleDisabled === true && d2.selectAllDisabled === true && d2.clearAllDisabled === true && d2.confirmDisabled === true && d2.xBtnCount === 0,
    JSON.stringify(d2),
  );
  await page.screenshot({ path: `${SHOT}/R2-B5b_supervise_readonly.png`, fullPage: true });

  // ── 切「超级管理员」权限模式 ──
  await page.locator('.acc-trigger').click();
  await sleep(800);
  const superMode = page.locator('.ap-mode', { hasText: '超级管理员' }).first();
  await superMode.waitFor({ state: 'visible', timeout: 5000 });
  await superMode.click();
  await sleep(1200);
  await page.screenshot({ path: `${SHOT}/R2-B6_switch_supermode.png`, fullPage: true });

  // ── 回到创建页 ──
  await clientNav(page, '/user/social-circles/new');
  const d3 = await readDesigner(page);
  rec(
    'B4 超级管理员模式 12 项可勾选（姓名仍锁定）',
    d3.designTitle && d3.checkboxCount === 12 && d3.genderDisabled === false && d3.titleDisabled === false && d3.nameChecked === true && d3.nameDisabled === true,
    JSON.stringify(d3),
  );

  // 勾选称谓+性别 → 预览（顺带验证 subject 模式下 core 修复仍生效）
  await page.locator('label:has(input[type="checkbox"])', { hasText: '称谓' }).first().click();
  await sleep(300);
  await page.locator('label:has(input[type="checkbox"])', { hasText: '性别' }).first().click();
  await sleep(600);
  const pv = await page.evaluate(() => {
    const span = Array.from(document.querySelectorAll('span')).find((s) => (s.textContent ?? '').trim() === '实时预览');
    if (!span) return null;
    const container = span.closest('div')?.parentElement;
    const grids = Array.from(container.querySelectorAll('div')).filter((d) => getComputedStyle(d).display === 'grid');
    const grid = grids[grids.length - 1];
    return Array.from(grid.children).map((b) => b.textContent?.replace(/\s+/g, ' ').trim() ?? '');
  });
  const titlePv = (pv ?? []).find((t) => t.includes('称谓'));
  rec(
    'B4b 超级管理员模式称谓预览 = 先生/女士（按性别自动填充）',
    !!titlePv && titlePv.includes('先生 / 女士（按性别自动填充）'),
    `预览块="${titlePv}"`,
  );
  await page.screenshot({ path: `${SHOT}/R2-B6b_supermode_preview.png`, fullPage: true });

  // B5: 提交（POST body 带 subject）→ 跳详情
  await page.locator('input[placeholder="如：王家婚礼亲友团"]').fill(`QA回归-BUG2-supermode-${Date.now()}`);
  await sleep(300);
  const confirmBtn = page.getByRole('button', { name: '确认' }).first();
  const confirmEnabled = await confirmBtn.isEnabled();
  rec('B4c 超级管理员模式确认按钮可点', confirmEnabled, `enabled=${confirmEnabled}`);
  await confirmBtn.click();
  await page.waitForURL(/\/user\/social-circles\/[^/]+$/, { timeout: 15000 }).catch(() => {});
  await sleep(2000);
  const detailUrl = page.url();
  const onDetail = /\/user\/social-circles\/[^/]+$/.test(detailUrl);

  const body = postBodies.find((b) => b && b.includes('collectFieldDefs'));
  let subjectInBody = null;
  let autoFromOk = false;
  if (body) {
    try {
      const j = JSON.parse(body);
      subjectInBody = j.subject ?? null;
      const t = (j.collectFieldDefs ?? []).find((x) => x.key === 'guest_title');
      autoFromOk = t && t.autoFrom === 'gender';
    } catch { /* ignore */ }
  }
  rec(
    'B5 超级管理员模式提交成功跳详情（body 带 subject）',
    onDetail && !!subjectInBody && autoFromOk,
    `URL=${detailUrl}；subject=${subjectInBody}；guest_title.autoFrom=gender:${autoFromOk}`,
  );
  await page.screenshot({ path: `${SHOT}/R2-B7_supermode_detail.png`, fullPage: true });

  // 详情页活动设计回显
  const echo = await page.evaluate(() => {
    const h = Array.from(document.querySelectorAll('h3')).find((x) => x.textContent?.trim() === '活动设计');
    if (!h) return { ok: false };
    const box = h.closest('div')?.parentElement;
    return { ok: true, text: box?.textContent?.replace(/\s+/g, ' ').trim()?.slice(0, 200) };
  });
  rec(
    'B5b 详情页活动设计回显含称谓',
    echo.ok && echo.text.includes('称谓') && echo.text.includes('姓名'),
    `回显="${echo.text}"`,
  );

  const circleId = detailUrl.match(/\/user\/social-circles\/([^/]+)$/)?.[1] ?? '';
  console.log(`\n[B 组清理提示] 新建圈 id=${circleId}（subject 模式下创建，归 13900001001）`);
  console.log(`QA_CLEANUP_ID=${circleId}`);

  await browser.close();
  const fail = results.filter((r) => !r.pass).length;
  console.log(`\n== B 组回归结果：${results.length - fail}/${results.length} 通过 ==`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常：', e); process.exit(1); });
