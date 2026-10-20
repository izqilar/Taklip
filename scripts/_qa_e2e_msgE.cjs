/* 消息E · 「④ 购买请柬币」预填逻辑 三场景 × 三视图 真浏览器 E2E（只读验证） */
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const SHOTS = path.resolve(process.cwd(), 'scripts/_qa_e2e_shots');
fs.mkdirSync(SHOTS, { recursive: true });

const WEB = 'http://localhost:5173';
const ADMIN = 'http://localhost:5174';

// 项目（USER 名下，API 已核实）
const A = { code: 'cmv20261012002343', name: 'A(DRAFT,3行全pending)', expectNoCheck: 3 };
const B = { code: 'cmv20261012000922', name: 'B(LOCKED,甲ok/1 乙ok/5 丙pending)', expectNoCheck: 2 };
const C = { code: 'cmv20261012002035', name: 'C(PAID,甲ok/2 乙ok/5 丙ok/5)', expectNoCheck: 2 };

const results = [];
const rec = (id, name, pass, detail) => { results.push({ id, name, pass, detail }); console.log(`[${pass ? 'PASS' : 'FAIL'}] ${id} ${name} :: ${detail}`); };
const shot = async (page, name) => { const p = path.join(SHOTS, name); await page.screenshot({ path: p }); console.log('  shot:', p); return p; };

/* ── web 视图辅助 ── */
const webSelect = async (page, code) => {
  await page.locator(`label:has(input[name="invitation-pair-record"]):has-text("${code}") input`).check();
  await page.waitForSelector('table tbody tr', { timeout: 15000 });
  await page.waitForTimeout(1200);
};
const webBuyBtn = (page) => page.locator('button:has-text("④ 购买请柬币")');
const webReadPrefill = async (page) => {
  await webBuyBtn(page).click();
  const modal = page.locator('.fixed').filter({ has: page.locator('h3:has-text("购买请柬币")') });
  await modal.waitFor({ timeout: 10000 });
  await page.waitForTimeout(500);
  const v = await modal.locator('input[type=number]').inputValue();
  return { modal, v };
};
const webCloseBuy = async (page) => {
  const modal = page.locator('.fixed').filter({ has: page.locator('h3:has-text("购买请柬币")') });
  await modal.locator('button:has-text("取消")').click();
  await page.waitForTimeout(400);
};
const webBtnText = async (page) => (await webBuyBtn(page).textContent()).trim();

/* ── admin 视图辅助 ── */
const admSelect = async (page, code) => {
  await page.locator(`label:has(input[name="pairing-project"]):has-text("${code}") input`).check();
  await page.waitForSelector('table tbody tr', { timeout: 15000 });
  await page.waitForTimeout(1500);
};
const admBuyBtn = (page) => page.locator('button:has-text("④ 购买请柬币")');
const admReadPrefill = async (page) => {
  await admBuyBtn(page).click();
  const modal = page.locator('.ant-modal').filter({ has: page.locator('.ant-modal-title:has-text("购买请柬币")') });
  await modal.waitFor({ timeout: 10000 });
  await page.waitForTimeout(500);
  const v = await modal.locator('input[type=number]').inputValue();
  return { modal, v };
};
const admCloseBuy = async (page) => {
  await page.locator('.ant-modal-close').first().click();
  await page.waitForTimeout(400);
};
const admBtnText = async (page) => (await admBuyBtn(page).textContent()).trim();

(async () => {
  const browser = await chromium.launch({ headless: true });

  /* ═══════════ 视图 1：web USER ═══════════ */
  try {
    const ctx = await browser.newContext({ viewport: { width: 1600, height: 1100 } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(20000);
    await page.goto(`${WEB}/login`, { waitUntil: 'networkidle' });
    await page.getByPlaceholder('13800138000').fill('13900001001');
    await page.getByPlaceholder('******').fill('Test123456');
    await page.locator('button[type=submit]').click();
    await page.waitForURL((u) => !u.pathname.endsWith('/login'), { timeout: 15000 });
    await page.goto(`${WEB}/user/invitations/jobs`, { waitUntil: 'networkidle' });
    await page.waitForSelector('input[name="invitation-pair-record"]', { timeout: 15000 });
    await page.waitForTimeout(1200);

    // 场景一：A 不勾选 → 3
    await webSelect(page, A.code);
    const s1 = await webReadPrefill(page);
    rec('E-S1-web', `场景一·web：A(${A.name}) 不勾选点④ → 预填`, s1.v === String(A.expectNoCheck), `实际=${s1.v} 预期=${A.expectNoCheck} 按钮="${await webBtnText(page)}"`);
    await shot(page, 'e2e_msgE_s1_web.png');
    await webCloseBuy(page);

    // 场景二：B 不勾选 → 2
    await webSelect(page, B.code);
    const s2 = await webReadPrefill(page);
    rec('E-S2-web', `场景二·web：B(${B.name}) 不勾选点④ → 预填`, s2.v === String(B.expectNoCheck), `实际=${s2.v} 预期=${B.expectNoCheck} 按钮="${await webBtnText(page)}"`);
    await shot(page, 'e2e_msgE_s2_web.png');
    await webCloseBuy(page);
    // 加分 b1：勾乙女士(5/0 达上限) → 1
    const rowLimit = page.locator('table tbody tr').filter({ hasText: '5/0' }).first();
    await rowLimit.locator('input[type=checkbox]').check();
    await page.waitForTimeout(400);
    const s2b = await webReadPrefill(page);
    rec('E-S2b-web', '场景二加分·web：B 只勾乙女士(达上限行) → 预填', s2b.v === '1', `实际=${s2b.v} 预期=1`);
    await webCloseBuy(page);
    // 加分 b2：勾甲先生(1/4 未满) → countNeeding=0 走兜底 unlockCount=4
    await rowLimit.locator('input[type=checkbox]').uncheck();
    const rowJia = page.locator('table tbody tr').filter({ hasText: '1/4' }).first();
    await rowJia.locator('input[type=checkbox]').check();
    await page.waitForTimeout(400);
    const s2c = await webReadPrefill(page);
    rec('E-S2c-web', '场景二加分·web：B 只勾甲先生(不计行) → 兜底 unlockCount', s2c.v === '4', `实际=${s2c.v} 预期=4(兜底,按钮后缀"需解锁 4 人")`);
    await shot(page, 'e2e_msgE_s2c_web.png');
    await webCloseBuy(page);
    await rowJia.locator('input[type=checkbox]').uncheck();

    // 场景三：C 不勾选 → 2；行内生成(达上限行) → 1
    await webSelect(page, C.code);
    const s3 = await webReadPrefill(page);
    rec('E-S3-web', `场景三·web：C(${C.name}) 不勾选点④ → 预填`, s3.v === String(C.expectNoCheck), `实际=${s3.v} 预期=${C.expectNoCheck} 按钮="${await webBtnText(page)}"`);
    await shot(page, 'e2e_msgE_s3_web.png');
    await webCloseBuy(page);
    const rowC = page.locator('table tbody tr').filter({ hasText: '5/0' }).first();
    await rowC.locator('button').filter({ hasText: /^生成$/ }).click();
    const modalC = page.locator('.fixed').filter({ has: page.locator('h3:has-text("购买请柬币")') });
    await modalC.waitFor({ timeout: 10000 });
    await page.waitForTimeout(500);
    const s3b = await modalC.locator('input[type=number]').inputValue();
    rec('E-S3b-web', '场景三·web：C 点达上限行(乙女士)行内「生成」→ 预填', s3b === '1', `实际=${s3b} 预期=1`);
    await shot(page, 'e2e_msgE_s3b_web.png');
    await webCloseBuy(page);
    await ctx.close();
  } catch (e) {
    console.error('VIEW1 SCRIPT ERROR:', e);
    rec('E-web', '视图1 脚本异常', false, e.message);
    try { await shot(page, 'e2e_msgE_web_ERROR.png'); } catch {}
  }

  /* ═══════════ 视图 2：admin 用户视角（ADMIN + subject=test_user_alice） ═══════════ */
  try {
    const ctx = await browser.newContext({ viewport: { width: 1600, height: 1100 } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(20000);
    await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle' });
    await page.fill('#account', '13800000002');
    await page.fill('#password', 'dev123456');
    await page.locator('button.ant-btn-primary').click();
    await page.waitForURL((u) => !u.pathname.endsWith('/login'), { timeout: 20000 });
    await page.locator('button:has-text("用户视角")').click();
    await page.waitForTimeout(1200);
    await page.locator('[data-testid="objscope-search"] input').fill('13900001001');
    await page.waitForTimeout(2000);
    await page.locator('.ant-select-item-option:has-text("13900001001")').first().click();
    await page.waitForTimeout(1200);
    await page.locator('div[data-menu]').filter({ hasText: '请柬批量生成' }).first().click();
    await page.waitForSelector('input[name="pairing-project"]', { timeout: 20000 });
    await page.waitForTimeout(1500);

    // 场景一（只读态）：A 不勾选 → 3
    await admSelect(page, A.code);
    const a1 = await admReadPrefill(page);
    rec('E-S1-admin', `场景一·admin用户视角：A 不勾选点④(只读态可读预填) → 预填`, a1.v === String(A.expectNoCheck), `实际=${a1.v} 预期=${A.expectNoCheck} 按钮="${await admBtnText(page)}"`);
    await shot(page, 'e2e_msgE_s1_admin.png');
    await admCloseBuy(page);

    // 场景二（只读态）：B 不勾选 → 2
    await admSelect(page, B.code);
    const a2 = await admReadPrefill(page);
    rec('E-S2-admin', `场景二·admin用户视角：B 不勾选点④ → 预填`, a2.v === String(B.expectNoCheck), `实际=${a2.v} 预期=${B.expectNoCheck} 按钮="${await admBtnText(page)}"`);
    await shot(page, 'e2e_msgE_s2_admin.png');
    await admCloseBuy(page);
    // 加分 b1：勾乙女士(5/0) → 1
    const rowLimit = page.locator('table tbody tr').filter({ hasText: '5/0' }).first();
    await rowLimit.locator('input[type=checkbox]').check();
    await page.waitForTimeout(500);
    const a2b = await admReadPrefill(page);
    rec('E-S2b-admin', '场景二加分·admin：B 只勾乙女士(达上限行) → 预填', a2b.v === '1', `实际=${a2b.v} 预期=1`);
    await admCloseBuy(page);
    // 加分 b2：勾甲先生(1/4) → 兜底 4
    await rowLimit.locator('input[type=checkbox]').uncheck();
    const rowJia = page.locator('table tbody tr').filter({ hasText: '1/4' }).first();
    await rowJia.locator('input[type=checkbox]').check();
    await page.waitForTimeout(500);
    const a2c = await admReadPrefill(page);
    rec('E-S2c-admin', '场景二加分·admin：B 只勾甲先生(不计行) → 兜底 unlockCount', a2c.v === '4', `实际=${a2c.v} 预期=4(兜底)`);
    await shot(page, 'e2e_msgE_s2c_admin.png');
    await admCloseBuy(page);
    await rowJia.locator('input[type=checkbox]').uncheck();

    // 场景三：C。只读态先验 at-limit 行状态格「购买请柬币」按钮(不受 canWrite 限) → 1
    await admSelect(page, C.code);
    const a3 = await admReadPrefill(page);
    rec('E-S3-admin', `场景三·admin：C 不勾选点④ → 预填`, a3.v === String(C.expectNoCheck), `实际=${a3.v} 预期=${C.expectNoCheck} 按钮="${await admBtnText(page)}"`);
    await shot(page, 'e2e_msgE_s3_admin.png');
    await admCloseBuy(page);
    const rowC = page.locator('table tbody tr').filter({ hasText: '5/0' }).first();
    await rowC.locator('button').filter({ hasText: /^购买请柬币$/ }).click();
    const modalC = page.locator('.ant-modal').filter({ has: page.locator('.ant-modal-title:has-text("购买请柬币")') });
    await modalC.waitFor({ timeout: 10000 });
    await page.waitForTimeout(500);
    const a3b = await modalC.locator('input[type=number]').inputValue();
    rec('E-S3b-admin', '场景三·admin：C 达上限行状态格「购买请柬币」(只读态可点) → 预填', a3b === '1', `实际=${a3b} 预期=1`);
    await shot(page, 'e2e_msgE_s3b_admin.png');
    await admCloseBuy(page);
    // 切超级管理员，验行内「生成」按钮（只读态下该按钮禁用，属正确只读语义）
    await page.locator('.acc-trigger').click();
    await page.waitForTimeout(700);
    await page.locator('.ap-mode:has-text("超级管理员")').click();
    await page.waitForTimeout(700);
    await page.locator('h2:has-text("请柬批量生成")').click().catch(() => {});
    await page.waitForTimeout(1200);
    const genDisabledBefore = await rowC.locator('button').filter({ hasText: /^生成$/ }).isDisabled();
    await rowC.locator('button').filter({ hasText: /^生成$/ }).click();
    const modalD = page.locator('.ant-modal').filter({ has: page.locator('.ant-modal-title:has-text("购买请柬币")') });
    await modalD.waitFor({ timeout: 10000 });
    await page.waitForTimeout(500);
    const a3c = await modalD.locator('input[type=number]').inputValue();
    rec('E-S3c-admin', '场景三·admin：切超级管理员后 C 达上限行行内「生成」→ 预填', a3c === '1', `实际=${a3c} 预期=1(切换前禁用=${genDisabledBefore})`);
    await shot(page, 'e2e_msgE_s3c_admin.png');
    await admCloseBuy(page);
    await ctx.close();
  } catch (e) {
    console.error('VIEW2 SCRIPT ERROR:', e);
    rec('E-admin', '视图2 脚本异常', false, e.message);
    try { await shot(page, 'e2e_msgE_admin_ERROR.png'); } catch {}
  }

  /* ═══════════ 视图 3：admin 服务商视角（SP） ═══════════ */
  try {
    const ctx = await browser.newContext({ viewport: { width: 1600, height: 1100 } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(20000);
    await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle' });
    await page.fill('#account', '13800000001');
    await page.fill('#password', 'dev123456');
    await page.locator('button.ant-btn-primary').click();
    await page.waitForURL((u) => !u.pathname.endsWith('/login'), { timeout: 20000 });
    await page.locator('div[data-menu]').filter({ hasText: '请柬批量生成' }).first().click();
    await page.waitForTimeout(2500);
    if (!page.url().includes('/sp/invitations/generate')) {
      await page.goto(`${ADMIN}/sp/invitations/generate`, { waitUntil: 'networkidle' });
    }
    await page.waitForSelector('input[name="pairing-project"]', { timeout: 20000 });
    await page.waitForTimeout(1500);
    await shot(page, 'e2e_msgE_sp_page.png');

    // SP 三个项目（数据已漂移：原 DRAFT 的 cmv5156xm… 已被付费渲染为 PAID）
    // 当前三项目均 14 行全 ok 且未达上限 → countNeeding=0、unlockCount=0 → 兜底预填 1
    const spProjects = [
      { code: 'cmv20261017104132', label: '新娘风采(PAID,14 ok)' },
      { code: 'cmv20261017102310', label: '吐鲁番·葡萄节(PAID,14 ok)' },
      { code: 'cmv20261012170835', label: '银婚之喜/原D(PAID,14 ok)' },
    ];
    for (const sp of spProjects) {
      await admSelect(page, sp.code);
      const r = await admReadPrefill(page);
      const btn = await admBtnText(page);
      rec(`E-S1-sp-${sp.code.slice(-4)}`, `场景一·SP视图：${sp.label} 不勾选点④ → 预填(现数据应为兜底1)`, r.v === '1', `实际=${r.v} 预期=1(countNeeding=0 且 unlockCount=0 的兜底) 按钮="${btn}"`);
      await shot(page, `e2e_msgE_s1_sp_${sp.code.slice(-4)}.png`);
      await admCloseBuy(page);
    }
    await ctx.close();
  } catch (e) {
    console.error('VIEW3 SCRIPT ERROR:', e);
    rec('E-sp', '视图3 脚本异常', false, e.message);
    try { await shot(page, 'e2e_msgE_sp_ERROR.png'); } catch {}
  }

  await browser.close();
  console.log('\n════ SUMMARY ════\n' + results.map((r) => `${r.pass ? 'PASS' : 'FAIL'} ${r.id} ${r.name}`).join('\n'));
  fs.writeFileSync(path.join(SHOTS, 'e2e_msgE-results.json'), JSON.stringify(results, null, 2));
})();
