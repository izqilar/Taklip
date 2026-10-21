#!/usr/bin/env node
/**
 * P4 双端真实浏览器冒烟：宾客移除 + 重复导入去重（UI 层验证）
 *   web（13900001001 本人）：
 *     1. 圈详情 → 活动详情（生日活动，初始 0 宾客）
 *     2. 导入宾客（LIST 源，王五/赵六）→ 表 2 行、每行「移除」按钮
 *     3. 同一名单再次导入 → 提示「N 位重复宾客已跳过」、表仍 2 行（去重生效）
 *     4. 点首行「移除」→ 确认弹窗 accept → 该行消失、其他宾客不受影响
 *     5. 英文界面「Remove」按钮在
 *   admin（ADMIN 用户视角监督 13900001001）：
 *     6. 同一活动移除按钮可见（canImport && canWrite）→ 点击移除 → 确认 → 行消失
 *
 * 前置：:5173 / :5174 dev server 在跑、:3000 API 在跑（dist 含 P4）。
 * 用法：node scripts/_p4_browser_smoke.cjs
 */
const { chromium } = require('C:\\Users\\Administrator\\.workbuddy\\binaries\\node\\workspace\\node_modules\\playwright');

const API = 'http://127.0.0.1:3000/api';
const WEB = 'http://localhost:5173';
const ADMIN = 'http://localhost:5174';

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra !== undefined ? ' -> ' + JSON.stringify(extra) : ''}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(method, path, { token, body } = {}) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    if (res.status === 429) { await sleep(1500 * (attempt + 1)); continue; }
    let data = null;
    try { data = await res.json(); } catch { /* no body */ }
    return { status: res.status, data };
  }
  throw new Error(`too many 429 on ${method} ${path}`);
}

/** 轮询等待条件成立（UI 异步刷新） */
async function until(fn, timeout = 10000, label = 'condition') {
  const t0 = Date.now();
  for (;;) {
    try { if (await fn()) return true; } catch { /* retry */ }
    if (Date.now() - t0 > timeout) {
      console.log(`  (wait timeout: ${label})`);
      return false;
    }
    await sleep(400);
  }
}

/* ── 播种：圈 + 名单（王五/赵六）+ 生日活动（不预导宾客，走 UI 导入链路） ── */
async function seed() {
  const { data: login } = await req('POST', '/auth/login', { body: { type: 'phone', account: '13900001001', password: 'Test123456' } });
  const token = login.accessToken;
  const stamp = Date.now();

  const circle = await req('POST', '/social-circles', { token, body: { name: `P4圈-${stamp}`, type: 'WEDDING' } });
  const circleId = circle.data?.id;
  if (!circleId) throw new Error('seed circle failed: ' + JSON.stringify(circle.data));

  const tpl = await req('POST', '/guest-lists/templates', {
    token,
    body: { name: `P4单人模板-${stamp}`, fields: [{ key: 'guest_name', label: '姓名', type: 'string', required: true }] },
  });
  const tplId = tpl.data?.template?.id;
  const list = await req('POST', '/guest-lists', { token, body: { name: `P4名单-${stamp}`, templateId: tplId } });
  const listId = list.data?.id;
  await req('POST', `/guest-lists/${listId}/records/batch`, {
    token,
    body: { mode: 'append', records: [{ data: { guest_name: '王五' } }, { data: { guest_name: '赵六' } }] },
  });

  const act = await req('POST', '/social-activities', {
    token,
    body: {
      title: `P4生日-${stamp}`, type: 'BIRTHDAY', circleId,
      activityDate: '2027-07-01T10:00:00.000Z',
    },
  });
  const activityId = act.data?.id;
  if (!activityId) throw new Error('seed activity failed: ' + JSON.stringify(act.data));
  return { circleId, activityId, listId, tplId, stamp };
}

(async () => {
  console.log('\n== P4 双端浏览器冒烟（移除 + 去重） ==');
  const { circleId, activityId, listId } = await seed();
  console.log(`  seed: circle=${circleId} activity=${activityId} list=${listId}`);

  const browser = await chromium.launch({ headless: true });

  /* ── Web 端：导入 → 重复导入去重 → 移除 ── */
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message.slice(0, 160)));
    page.on('dialog', (d) => d.accept()); // 移除确认弹窗统一 accept

    await page.goto(`${WEB}/login`, { waitUntil: 'networkidle' });
    await page.getByPlaceholder('13800138000').first().fill('13900001001');
    await page.locator('input[type="password"]').first().fill('Test123456');
    await page.getByRole('button', { name: /^登录$/ }).last().click();
    await page.waitForURL(/\/user/, { timeout: 15000 }).catch(() => {});
    ok('[web] 登录进入个人中心', /\/user/.test(page.url()), page.url());

    await page.goto(`${WEB}/user/social-circles/${circleId}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    const detailBtn = page.getByRole('link', { name: '活动详情' }).first();
    await detailBtn.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    ok('[web] 圈详情显示「活动详情」入口', (await detailBtn.count()) > 0);
    await detailBtn.click();
    await page.waitForURL(/social-activities\//, { timeout: 10000 }).catch(() => {});
    ok('[web] 进入活动详情页', /social-activities\//.test(page.url()), page.url());
    await page.waitForTimeout(1500);

    const rows = () => page.locator('table tbody tr');
    const initText = await page.locator('body').innerText();
    ok('[web] 初始 0 宾客（空态）', /还没有宾客/.test(initText) || (await rows().count()) <= 1, await rows().count());

    /* 导入宾客（LIST 源） */
    await page.getByRole('button', { name: '导入宾客' }).first().click();
    await page.waitForTimeout(600);
    const sels = page.locator('.fixed select');
    ok('[web] 导入弹窗打开', (await sels.count()) >= 1);
    await sels.nth(0).selectOption('LIST');
    await page.waitForTimeout(300);
    await sels.nth(1).selectOption(listId);
    await page.getByRole('button', { name: '确认' }).last().click();
    const imported = await until(async () => (await rows().count()) === 2, 10000, 'rows=2');
    ok('[web] 名单导入后表 2 行（王五/赵六）', imported, await rows().count());
    ok('[web] 每行末尾有「移除」按钮（2 个）',
      (await page.getByRole('button', { name: '移除' }).count()) === 2,
      await page.getByRole('button', { name: '移除' }).count());

    /* 同一名单再次导入 → 去重提示、行数不变 */
    await page.getByRole('button', { name: '导入宾客' }).first().click();
    await page.waitForTimeout(600);
    const sels2 = page.locator('.fixed select');
    await sels2.nth(0).selectOption('LIST');
    await page.waitForTimeout(300);
    await sels2.nth(1).selectOption(listId);
    await page.getByRole('button', { name: '确认' }).last().click();
    await sleep(2500);
    const bodyText = await page.locator('body').innerText();
    ok('[web] 重复导入提示「重复宾客已跳过」', /重复宾客已跳过/.test(bodyText), bodyText.match(/.{0,40}重复宾客已跳过.{0,60}/)?.[0]);
    ok('[web] 去重生效：仍 2 行无重复', (await rows().count()) === 2, await rows().count());

    /* 移除首行（王五） */
    await rows().first().getByRole('button', { name: '移除' }).click();
    const removed = await until(async () => (await rows().count()) === 1, 8000, 'rows=1');
    ok('[web] 确认移除后该行消失（2 → 1）', removed, await rows().count());
    const afterText = await page.locator('body').innerText();
    ok('[web] 移除提示「已移除宾客」', /已移除宾客/.test(afterText), afterText.match(/.{0,20}已移除宾客.{0,40}/)?.[0]);
    // 表格文本判定（避开 notice 中出现的被移除姓名）
    const tblText = (await rows().allInnerTexts()).join('|');
    ok('[web] 被移除的是王五、赵六不受影响',
      !tblText.includes('王五') && tblText.includes('赵六'), tblText);
    ok('[web] 剩余 1 行 1 个移除按钮',
      (await page.getByRole('button', { name: '移除' }).count()) === 1);
    await page.screenshot({ path: 'scripts/_p4_web_zh.png' });

    /* 英文界面 */
    await page.evaluate(() => localStorage.setItem('i18nextLng', 'en'));
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(2000);
    ok('[web-en] 移除按钮英文「Remove」可见',
      (await page.getByRole('button', { name: 'Remove' }).count()) === 1,
      await page.getByRole('button', { name: 'Remove' }).count());
    await page.screenshot({ path: 'scripts/_p4_web_en.png' });
    ok('[web] 无页面级 JS 错误', errs.length === 0, errs);
    await ctx.close();
  }

  /* ── 运营端：ADMIN 用户视角监督同一活动（移除 + 去重提示） ── */
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message.slice(0, 160)));
    page.on('dialog', (d) => d.accept());

    await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle' });
    await page.getByPlaceholder('管理员手机号').fill('13800000002');
    await page.locator('input[type="password"]').first().fill('dev123456');
    await page.locator('button').filter({ hasText: /登\s*录/ }).last().click();
    await page.waitForTimeout(3000);
    ok('[admin] 登录进入总台', !/\/login/.test(page.url()), page.url());

    await page.getByRole('button', { name: '用户视角' }).first().click();
    await page.waitForTimeout(1500);

    const search = page.getByTestId('objscope-search').locator('input');
    await search.waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
    await search.fill('13900001001');
    await page.waitForTimeout(1500);
    const opt = page.locator('.ant-select-item').filter({ hasText: '13900001001' }).first();
    await opt.waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
    ok('[admin] 检索到监督对象', (await opt.count()) > 0);
    await opt.click();
    await page.waitForTimeout(1200);

    // SPA 导航到圈详情（保持内存态 subject）
    await page.evaluate((p) => {
      window.history.pushState({}, '', p);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, `/user/social-circles/${circleId}`);
    await page.waitForTimeout(2000);
    const actBtn = page.getByRole('button', { name: '活动详情' }).first();
    await actBtn.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    ok('[admin] 圈详情显示「活动详情」按钮', (await actBtn.count()) > 0);
    await actBtn.click();
    await page.waitForURL(/social-activities\//, { timeout: 10000 }).catch(() => {});
    ok('[admin] 进入活动详情页', /social-activities\//.test(page.url()), page.url());
    await page.waitForTimeout(2000);

    const arows = () => page.locator('table tbody tr');
    ok('[admin] 监督视图同步 web 移除结果（1 行：赵六）', (await arows().count()) === 1, await arows().count());
    // 用户视角默认只读（观测镜头口径）→ canWrite=false → 移除按钮按门控隐藏
    ok('[admin] 默认只读态移除按钮隐藏（canWrite 门控）',
      (await page.getByRole('button', { name: '移除' }).count()) === 0,
      await page.getByRole('button', { name: '移除' }).count());

    // 切权限模式 → 超级管理员（解除只读）
    await page.locator('.acc-trigger').first().click();
    await page.waitForTimeout(800);
    const superMode = page.locator('.ap-mode').filter({ hasText: '超级管理员' }).first();
    await superMode.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    ok('[admin] 账号面板显示权限模式（超级管理员/运维管理员）', (await superMode.count()) > 0);
    await superMode.click();
    await page.waitForTimeout(600);
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(500);
    const writable = await until(async () => (await page.getByRole('button', { name: '移除' }).count()) === 1, 6000, 'admin remove btn');
    ok('[admin] 超级管理员态「移除」按钮可见（canImport && canWrite）', writable,
      await page.getByRole('button', { name: '移除' }).count());

    await arows().first().getByRole('button', { name: '移除' }).click();
    // 注：admin 表格空态由 EmptyRow 渲染 1 行 tr，故以空态文本判定而非行数归零
    const agone = await until(async () => /还没有宾客/.test(await page.locator('table').innerText()), 8000, 'admin empty');
    ok('[admin] 确认移除后进入空态（赵六已移除）', agone, (await page.locator('table').innerText()).slice(0, 80));
    const abody = await page.locator('body').innerText();
    ok('[admin] 移除提示「已移除宾客」', /已移除宾客/.test(abody));
    await page.screenshot({ path: 'scripts/_p4_admin_zh.png' });
    ok('[admin] 无页面级 JS 错误', errs.length === 0, errs);
    await ctx.close();
  }

  await browser.close();
  console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
  console.log(`seed 保留：circle=${circleId} activity=${activityId}（可登录取证；清理命令见记忆日志）`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('冒烟异常：', e); process.exit(1); });
