/**
 * 「长文本标准化 + AI 润色」浏览器端到端验收（web 采纳/撤回 + admin 配置页）
 *
 * 前置：:3000 后端、:5173 web dev、:5174 admin dev 均已启动。
 * 用法：node scripts/_verify_long_text_adopt_revert_e2e.mjs
 * 产出：shots/_ai_polish_*.png
 *
 * 自带 mock OpenAI 兼容上游（127.0.0.1:4199），不依赖外部大模型。
 *
 * 覆盖：
 *  A. web「我的反馈」弹窗内的 LongTextInput：
 *     - 计数角标（`n / maxLength`）随输入实时变化；
 *     - AI 按钮存在（globalEnabled=true 时）且 aria-label 来自 i18n；
 *     - 点击 → 请求真实 /api/ai/polish → **自动采纳**（textarea 值被替换）；
 *     - 采纳后按钮变「撤回润色」→ 点击 → **还原原文**；
 *     - 截图留证。
 *  B. admin「AI接入」页：菜单可达 + 列表真实拉取（校验 accessControlProvider 门控修复）。
 *  C. 全局开关门控：关闭/删除全部启用项后 globalEnabled=false → 刷新页面 AI 按钮**消失**（存在未启用 provider 亦然）。
 *  D. 清理：仅删除本脚本创建的 provider / role。
 */
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const API = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const WEB = process.env.WEB_BASE || 'http://localhost:5173';
const ADMIN_WEB = process.env.ADMIN_BASE || 'http://localhost:5174';
const MOCK_PORT = Number(process.env.MOCK_PORT || 4199);
const SHOT = path.join(__dirname, '../shots');
if (!fs.existsSync(SHOT)) fs.mkdirSync(SHOT, { recursive: true });

const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };
const USER = { type: 'phone', account: '13900001001', password: 'Test123456' };

let pass = 0;
const fails = [];
const ok = (name, cond, extra) => {
  if (cond) {
    pass += 1;
    console.log(`  ✅ ${name}`);
  } else {
    fails.push(name);
    console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + JSON.stringify(extra) : ''}`);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ───────── mock 上游（chat + models） ───────── */
const MOCK_MODELS = ['mock-polish-1', 'mock-polish-2', 'mock-embed-1'];
const mock = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url.startsWith('/v1/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        object: 'list',
        data: MOCK_MODELS.map((id) => ({ id, object: 'model', owned_by: 'mock' })),
      }),
    );
    return;
  }
  if (req.method !== 'POST' || !req.url.startsWith('/v1/chat/completions')) {
    res.writeHead(404).end('{}');
    return;
  }
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    let body = {};
    try {
      body = JSON.parse(raw);
    } catch {
      /* ignore */
    }
    const usr = body.messages?.find((m) => m.role === 'user')?.content ?? '';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [{ index: 0, message: { role: 'assistant', content: `【AI润色】${usr}` } }],
        usage: { total_tokens: 33 },
      }),
    );
  });
});

async function api(method, p, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  for (let i = 0; i < 4; i += 1) {
    const res = await fetch(API + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (res.status === 429) {
      await sleep(1200 * (i + 1));
      continue;
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* empty */
    }
    return { status: res.status, data };
  }
  throw new Error('rate limited: ' + p);
}

async function login(acc) {
  const { status, data } = await api('POST', '/auth/login', { body: acc });
  if (status !== 200 || !data?.accessToken) throw new Error(`login failed ${status}: ${JSON.stringify(data)}`);
  return data;
}

/** 读取弹窗内 textarea 的状态（值 / 计数角标 / AI 按钮 aria） */
const READ_TA = () => {
  const dlg = document.querySelector('[role="dialog"]');
  const ta = dlg?.querySelector('textarea') ?? document.querySelector('textarea');
  if (!ta) return null;
  const wrap = ta.parentElement;
  const btn = wrap?.querySelector('button');
  return {
    value: ta.value,
    maxLength: ta.getAttribute('maxlength'),
    count: wrap?.querySelector('span')?.textContent?.trim() ?? '',
    aria: btn?.getAttribute('aria-label') ?? null,
    title: btn?.getAttribute('title') ?? null,
    hasButton: !!btn,
  };
};

/** 读取 AI 按钮 svg 的 path 集合（用于校验图标已换成 pencil-sparkles / undo-2） */
const READ_ICON = () => {
  const dlg = document.querySelector('[role="dialog"]');
  const ta = dlg?.querySelector('textarea') ?? document.querySelector('textarea');
  const svg = ta?.parentElement?.querySelector('button')?.querySelector('svg');
  return svg ? [...svg.querySelectorAll('path')].map((p) => p.getAttribute('d')).join('|') : '';
};

const CLICK_AI = () => {
  const dlg = document.querySelector('[role="dialog"]');
  const ta = dlg?.querySelector('textarea') ?? document.querySelector('textarea');
  const btn = ta?.parentElement?.querySelector('button');
  if (!btn) return false;
  btn.click();
  return true;
};

let browser = null;
const created = { providerId: null, uiProviderId: null, roleId: null, restoreDefaultId: null };
const ctxDir = process.env.TEMP || '/tmp';

async function main() {
  await new Promise((r, j) => mock.listen(MOCK_PORT, '127.0.0.1', r).on('error', j));
  console.log(`\n▶ mock 上游已就绪 http://127.0.0.1:${MOCK_PORT}/v1`);

  const adminData = await login(ADMIN);
  const adminToken = adminData.accessToken;
  const userData = await login(USER);

  // 记录基线默认项：本脚本创建的 isDefault=true provider 会顶掉它，cleanup 必须恢复
  const baselineProvs = await api('GET', '/admin/ai-providers', { token: adminToken });
  created.restoreDefaultId = (baselineProvs.data ?? []).find((p) => p.isDefault)?.id ?? null;

  // 建 mock provider（默认项）
  const prov = await api('POST', '/admin/ai-providers', {
    token: adminToken,
    body: {
      name: 'E2E Mock 上游',
      vendor: 'custom',
      baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
      apiKey: 'sk-e2e-abcd1234',
      model: 'mock-polish-1',
      isDefault: true,
    },
  });
  created.providerId = prov.data?.id ?? null;
  if (!created.providerId) throw new Error('provider 创建失败: ' + JSON.stringify(prov.data));

  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });

  /* ═════════ A. web 采纳 / 撤回 ═════════ */
  console.log('\n=== A. web「我的反馈」→ AI 润色采纳 / 撤回 ===');
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(
    ([t, r, u]) => {
      localStorage.setItem('access_token', t);
      if (r) localStorage.setItem('refresh_token', r);
      if (u) localStorage.setItem('user_info', u);
    },
    [userData.accessToken, userData.refreshToken ?? '', JSON.stringify(userData.user ?? {})],
  );
  const page = await ctx.newPage();
  const jsErrors = [];
  const polishCalls = [];
  page.on('pageerror', (e) => jsErrors.push(e.message));
  page.on('response', async (res) => {
    if (res.url().includes('/api/ai/polish')) polishCalls.push(res.status());
  });

  await page.goto(`${WEB}/user/feedback`, { waitUntil: 'domcontentloaded' });
  ok('web 会话有效（未被踢回登录页）', !page.url().includes('/login'), page.url());

  // 打开「＋ 提交反馈」弹窗
  const createBtn = page.locator('button', { hasText: '＋' }).first();
  await createBtn.waitFor({ state: 'visible', timeout: 20000 });
  await createBtn.click();
  await page.waitForSelector('[role="dialog"] textarea', { timeout: 15000 });
  await sleep(300);
  ok('反馈弹窗内渲染 LongTextInput（textarea）', true);

  const MAX = 500;
  const ORIGINAL = '我想反馈一个问题，关于模板审核时间太长了。';
  const taSel = '[role="dialog"] textarea';
  await page.fill(taSel, ORIGINAL);
  await sleep(150);
  const s0 = await page.evaluate(READ_TA);
  ok(`计数角标随输入实时更新（${ORIGINAL.length} / ${MAX}）`, s0.count === `${ORIGINAL.length} / ${MAX}`, s0.count);
  ok('textarea 原生 maxLength 已设置（硬截断上限一致）', s0.maxLength === String(MAX), s0.maxLength);
  ok('AI 按钮已渲染（globalEnabled=true）', s0.hasButton === true, s0);
  ok('AI 按钮文案来自 i18n（AI 润色）', s0.aria === 'AI 润色', s0.aria);
  const iconIdle = await page.evaluate(READ_ICON);
  ok(
    'AI 按钮图标 = pencil-sparkles（线性描边 8 path）',
    iconIdle.includes('M10 3H8') && iconIdle.includes('M9 2v2') && iconIdle.split('|').length === 8,
    iconIdle.slice(0, 80),
  );

  await page.screenshot({ path: path.join(SHOT, '_ai_polish_web_idle.png') });

  // 点击 AI → 真实走 /api/ai/polish → 自动采纳
  ok('点击 AI 按钮成功', await page.evaluate(CLICK_AI));
  await page.waitForFunction(
    () => {
      const dlg = document.querySelector('[role="dialog"]');
      const ta = dlg?.querySelector('textarea');
      return !!ta && ta.value.startsWith('【AI润色】');
    },
    { timeout: 20000 },
  );
  const s1 = await page.evaluate(READ_TA);
  ok('润色结果已自动采纳（textarea 值被替换）', s1.value === `【AI润色】${ORIGINAL}`, s1.value);
  ok('采纳后计数角标同步更新', s1.count === `${s1.value.length} / ${MAX}`, s1.count);
  ok('按钮切换为「撤回润色」', s1.aria === '撤回润色', s1.aria);
  const iconPolished = await page.evaluate(READ_ICON);
  ok(
    '撤回按钮图标 = undo-2（双 path，含 10.5 圆角回弯）',
    iconPolished.includes('M9 14 4 9l5-5') && iconPolished.includes('10.5') && iconPolished.split('|').length === 2,
    iconPolished.slice(0, 80),
  );
  ok('前端确实发出 1 次 /api/ai/polish 且 2xx', polishCalls.length === 1 && polishCalls[0] < 300, polishCalls);
  await page.screenshot({ path: path.join(SHOT, '_ai_polish_web_polished.png') });

  // 撤回 → 还原原文
  ok('点击撤回按钮成功', await page.evaluate(CLICK_AI));
  await page.waitForFunction(
    (orig) => {
      const dlg = document.querySelector('[role="dialog"]');
      const ta = dlg?.querySelector('textarea');
      return !!ta && ta.value === orig;
    },
    ORIGINAL,
    { timeout: 10000 },
  );
  const s2 = await page.evaluate(READ_TA);
  ok('撤回后还原为原文', s2.value === ORIGINAL, s2.value);
  ok('撤回后按钮回到「AI 润色」（可再次润色）', s2.aria === 'AI 润色', s2.aria);
  ok('web 页面无 JS 运行时错误', jsErrors.length === 0, jsErrors.slice(0, 3));

  /* ═════════ A2. 🔴 人工编辑 → 撤回态必须立即失效 ═════════ */
  console.log('\n=== A2. 润色后人工修改文本 → 按钮立即切回「AI 润色」 ===');
  // 再次润色，重新进入撤回态
  ok('再次点击 AI 进入撤回态', await page.evaluate(CLICK_AI));
  await page.waitForFunction(
    () => {
      const dlg = document.querySelector('[role="dialog"]');
      const ta = dlg?.querySelector('textarea');
      return !!ta && ta.parentElement?.querySelector('button')?.getAttribute('aria-label') === '撤回润色';
    },
    { timeout: 20000 },
  );
  const beforeEdit = await page.evaluate(READ_TA);
  const callsBeforeEdit = polishCalls.length;
  ok('确认当前按钮为「撤回润色」（等待人工编辑）', beforeEdit.aria === '撤回润色', beforeEdit.aria);

  // ① 模拟人工编辑（整段改写）
  await page.fill(taSel, `${beforeEdit.value}（人工补充）`);
  await sleep(180);
  const afterEdit = await page.evaluate(READ_TA);
  ok('人工修改后文本确实变更', afterEdit.value === `${beforeEdit.value}（人工补充）`, afterEdit.value);
  ok('🔴 人工修改后按钮立即切回「AI 润色」（不再停留撤回态）', afterEdit.aria === 'AI 润色', afterEdit.aria);
  ok('人工修改未触发额外润色请求', polishCalls.length === callsBeforeEdit, polishCalls);
  ok('人工修改后计数角标同步', afterEdit.count === `${afterEdit.value.length} / ${MAX}`, afterEdit.count);
  const iconAfterEdit = await page.evaluate(READ_ICON);
  ok('人工修改后图标切回 pencil-sparkles', iconAfterEdit.includes('M10 3H8') && iconAfterEdit.split('|').length === 8, iconAfterEdit.slice(0, 80));
  await page.screenshot({ path: path.join(SHOT, '_ai_polish_web_manual_edit.png') });

  // ② 真实键盘逐字输入同样生效
  ok('人工编辑后可再次润色', await page.evaluate(CLICK_AI));
  await page.waitForFunction(
    () => {
      const dlg = document.querySelector('[role="dialog"]');
      const ta = dlg?.querySelector('textarea');
      return !!ta && ta.parentElement?.querySelector('button')?.getAttribute('aria-label') === '撤回润色';
    },
    { timeout: 20000 },
  );
  const beforeKey = await page.evaluate(READ_TA);
  await page.locator(taSel).click();
  await page.keyboard.press('End');
  await page.keyboard.type('Z');
  await sleep(180);
  const afterKey = await page.evaluate(READ_TA);
  ok('真实键盘敲 1 个字后文本变更', afterKey.value === `${beforeKey.value}Z`, afterKey.value);
  ok('🔴 真实键盘输入同样令按钮切回「AI 润色」', afterKey.aria === 'AI 润色', afterKey.aria);

  // ③ 人工编辑后再润色 → 撤回仍可用，且还原的是「人工编辑后的文本」
  ok('人工编辑后第三次润色', await page.evaluate(CLICK_AI));
  await page.waitForFunction(
    () => {
      const dlg = document.querySelector('[role="dialog"]');
      const ta = dlg?.querySelector('textarea');
      return !!ta && ta.parentElement?.querySelector('button')?.getAttribute('aria-label') === '撤回润色';
    },
    { timeout: 20000 },
  );
  const beforeLastRevert = await page.evaluate(READ_TA);
  ok('点击撤回成功', await page.evaluate(CLICK_AI));
  await page.waitForFunction(
    (v) => {
      const dlg = document.querySelector('[role="dialog"]');
      const ta = dlg?.querySelector('textarea');
      return !!ta && ta.value === v;
    },
    afterKey.value,
    { timeout: 10000 },
  );
  const afterLastRevert = await page.evaluate(READ_TA);
  ok('撤回还原的是人工编辑后的文本（旧快照未残留）', afterLastRevert.value === afterKey.value, {
    got: afterLastRevert.value,
    expected: afterKey.value,
    beforeRevert: beforeLastRevert.value,
  });
  ok('撤回后按钮回到「AI 润色」', afterLastRevert.aria === 'AI 润色', afterLastRevert.aria);
  ok('手工编辑场景无 JS 运行时错误', jsErrors.length === 0, jsErrors.slice(0, 3));

  await ctx.close();

  /* ═════════ B. admin「AI接入」页 ═════════ */
  console.log('\n=== B. admin「AI接入」页（菜单门控 + 真实拉取）===');
  const admCtx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  await admCtx.addInitScript(
    ([t, u]) => {
      localStorage.setItem('h5_admin_token', t);
      if (u) localStorage.setItem('h5_admin_user', u);
    },
    [adminToken, JSON.stringify(adminData.user ?? {})],
  );
  const ap = await admCtx.newPage();
  const admErrors = [];
  ap.on('pageerror', (e) => admErrors.push(e.message));
  await ap.goto(`${ADMIN_WEB}/admin/ai-providers`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  const bodyText = await ap.evaluate(() => document.body.innerText);
  ok('运营端侧边栏出现「AI接入」（accessControlProvider 门控已放开 ADMIN）', bodyText.includes('AI接入'), bodyText.slice(0, 120));
  ok('页面真实拉取到 provider（显示 E2E Mock 上游）', bodyText.includes('E2E Mock 上游'), bodyText.slice(0, 300));
  ok('双页签「渲染角色」可见', bodyText.includes('渲染角色'), '');
  await ap.screenshot({ path: path.join(SHOT, '_ai_polish_admin_page.png'), fullPage: true });
  ok('admin 页面无 JS 运行时错误', admErrors.length === 0, admErrors.slice(0, 3));

  /* ═════════ B2. 运营端无条件接入：标准模块在真实 UI 生效 ═════════ */
  console.log('\n=== B2. 运营端无条件接入（渲染角色配置页 persona / constraints）===');
  await ap.getByRole('tab', { name: /渲染角色设置/ }).click();
  await sleep(250);
  await ap.getByRole('button', { name: /新\s*增\s*角\s*色/ }).click();
  const roleDrawer = ap.locator('.ant-drawer-content').last();
  await roleDrawer.waitFor({ state: 'visible', timeout: 10000 });
  await sleep(350);
  const std = await roleDrawer.evaluate((n) =>
    [...n.querySelectorAll('textarea')].map((ta) => {
      const wrap = ta.parentElement;
      return {
        counter: wrap?.querySelector('span')?.textContent?.trim() ?? '',
        aria: wrap?.querySelector('button')?.getAttribute('aria-label') ?? null,
      };
    }),
  );
  ok('运营端角色配置页 2 个长文本框已改为标准模块', std.length === 2, std);
  ok('2 个文本框均带标准化计数角标', std.length === 2 && std.every((s) => /^\d+ \/ \d+$/.test(s.counter)), std);
  ok('2 个文本框均带 AI 润色按钮（无条件接入，无 aiEnabled=false 排除）', std.length === 2 && std.every((s) => s.aria === 'AI 润色'), std);

  // 🔴 运营端 LongTextArea 同样遵循「人工编辑 → 撤回态立即失效」
  const persona = roleDrawer.locator('textarea').first();
  await persona.fill('你是一名严谨的申请文书润色师。');
  await sleep(150);
  const readPersona = () =>
    roleDrawer.evaluate((n) => {
      const ta = n.querySelectorAll('textarea')[0];
      const b = ta?.parentElement?.querySelector('button');
      return { value: ta?.value ?? '', aria: b?.getAttribute('aria-label') ?? null, disabled: !!b?.disabled };
    });
  const clickPersonaAi = () =>
    roleDrawer.evaluate((n) => {
      const ta = n.querySelectorAll('textarea')[0];
      const b = ta?.parentElement?.querySelector('button');
      if (!b) return false;
      b.click();
      return true;
    });
  ok('运营端 AI 按钮可点击（Form.Item 注入了 onChange）', (await readPersona()).disabled === false, await readPersona());
  ok('点击运营端 AI 润色按钮', await clickPersonaAi());
  await ap.waitForFunction(
    () => {
      const d = document.querySelectorAll('.ant-drawer-content');
      const n = d[d.length - 1];
      const ta = n?.querySelectorAll('textarea')[0];
      return ta?.parentElement?.querySelector('button')?.getAttribute('aria-label') === '撤回润色';
    },
    { timeout: 20000 },
  );
  const admPolished = await readPersona();
  ok('运营端润色结果已回填，按钮为「撤回润色」', admPolished.aria === '撤回润色' && admPolished.value.startsWith('【AI润色】'), admPolished);
  await persona.fill(`${admPolished.value}（人工修订）`);
  await sleep(180);
  const admEdited = await readPersona();
  ok('🔴 运营端人工修改后按钮立即切回「AI 润色」', admEdited.aria === 'AI 润色', admEdited.aria);
  await ap.screenshot({ path: path.join(SHOT, '_ai_polish_admin_unconditional.png') });
  await roleDrawer.locator('.ant-drawer-close').click();
  await sleep(250);
  await ap.getByRole('tab', { name: /模型接入/ }).click();
  await sleep(250);

  /* ═════════ D. admin UI：新增接入 → 测试连接 → 保存 ═════════ */
  console.log('\n=== D. admin UI 新增接入（复验 API_URL 拼接修复）===');
  await ap.getByRole('button', { name: '新增接入' }).click();
  const drawer = ap.locator('.ant-drawer-content').last();
  await drawer.waitFor({ state: 'visible', timeout: 10000 });
  await sleep(300);
  ok('「新增接入」抽屉已打开', (await drawer.locator('form').count()) > 0);

  const UI_NAME = 'E2E UI 接入';
  await drawer.getByPlaceholder('如：生产-OpenAI').fill(UI_NAME);
  await drawer.getByPlaceholder('https://.../v1').fill(`http://127.0.0.1:${MOCK_PORT}/v1`);
  await drawer.getByPlaceholder('留空表示不填（本地/中转可空）').fill('sk-ui-abcd1234');
  // 模型名控件 = AutoComplete（input#model，可自由输入 + 下拉候选）
  const modelInput = drawer.locator('input#model');
  const readModel = () =>
    drawer.evaluate((n) => {
      const input = n.querySelector('input#model');
      const sel = input?.closest('.ant-select');
      const item = sel?.querySelector('.ant-select-selection-item')?.textContent?.trim();
      return (item || input?.value || '').trim();
    });
  ok('「模型名」为可人工输入的 AutoComplete（初始为空）', (await readModel()) === '', await readModel());

  // ── 获取模型：从当前接入动态拉取 → 自动回填首个 + 下拉可选 ──
  await drawer.getByRole('button', { name: /获取模型/ }).click();
  await ap
    .waitForFunction(
      () => {
        const el = document.querySelector('.ant-drawer-content input#model');
        const sel = el?.closest('.ant-select');
        const item = sel?.querySelector('.ant-select-selection-item')?.textContent?.trim();
        return (item || el?.value || '').trim() === 'mock-polish-1';
      },
      { timeout: 20000 },
    )
    .catch(() => {});
  ok('「获取模型」拉取成功并自动回填首个模型（mock-polish-1）', (await readModel()) === 'mock-polish-1', await readModel());
  const afterFetch = await drawer.evaluate((n) => n.innerText);
  ok('提示「已获取 3 个模型」', /已获取\s*3\s*个模型/.test(afterFetch), afterFetch.slice(-120));

  // 下拉点选：先清空输入（AutoComplete 会按当前值过滤，留值只剩 1 项），确认 3 项都在再选第二个
  await modelInput.fill('');
  await sleep(150);
  await modelInput.click();
  const optList = ap.locator('.ant-select-dropdown:visible .ant-select-item-option');
  await optList.first().waitFor({ timeout: 10000 });
  const optCount = await optList.count();
  ok('下拉列出全部 3 个动态模型', optCount === 3, optCount);
  const opt = optList.filter({ hasText: 'mock-polish-2' }).first();
  await opt.waitFor({ timeout: 10000 });
  await opt.click();
  await sleep(250);
  ok('下拉点选后「模型名」= mock-polish-2', (await readModel()) === 'mock-polish-2', await readModel());

  // 人工自由输入必须真正落表单（AutoComplete 默认不写值 → 已用 onSearch 同步）
  await modelInput.fill('my-custom-model');
  await sleep(250);
  ok('手动输入被接受并写入表单（人工输入 + 下拉选择并存）', (await readModel()) === 'my-custom-model', await readModel());

  // 回到可连通的值做连接测试
  await modelInput.fill('mock-polish-1');
  await sleep(200);

  // ── 测试连接（未落库 test 端点）：antd 给两字按钮自动插空格 → 正则容忍 ──
  await drawer.getByRole('button', { name: /测\s*试/ }).click();
  await drawer
    .locator('text=/连接成功|连接失败/')
    .first()
    .waitFor({ timeout: 20000 })
    .catch(() => {});
  const testMsg = await drawer.evaluate((n) => n.innerText);
  ok('UI「测试连接」→ 连接成功（真实打到 mock 上游）', testMsg.includes('连接成功') && testMsg.includes('mock-polish-1'), testMsg.slice(-160));
  ok('测试结果文案含延迟毫秒数', /\d+ms/.test(testMsg), testMsg.slice(-160));

  // 保存 → 列表出现
  await drawer.getByRole('button', { name: /保\s*存/ }).click();
  await ap.waitForFunction(
    (nm) => document.body.innerText.includes(nm),
    UI_NAME,
    { timeout: 20000 },
  );
  const afterSave = await ap.evaluate(() => document.body.innerText);
  ok('保存后列表出现新接入（UI 写入链路可用）', afterSave.includes(UI_NAME), '');
  await ap.screenshot({ path: path.join(SHOT, '_ai_polish_admin_created.png'), fullPage: true });

  const uiProv = await api('GET', '/admin/ai-providers', { token: adminToken });
  const uiRow = (uiProv.data ?? []).find((p) => p.name === UI_NAME);
  created.uiProviderId = uiRow?.id ?? null;
  ok('落库校验：新接入已持久化', !!created.uiProviderId, (uiProv.data ?? []).map((p) => p.name));
  ok('落库校验：apiKey 仍为脱敏视图', uiRow?.apiKey?.endsWith('1234') && !uiRow?.apiKey?.includes('sk-ui-'), uiRow?.apiKey);
  await admCtx.close();

  /* ═════════ C. 全局开关门控 ═════════ */
  console.log('\n=== C. 全局开关：删除 provider → AI 按钮隐藏 ===');
  // 删除前记录基线（除本脚本外可能还有他人配置 → 若仍有 provider 则跳过该断言）
  const left = await api('GET', '/admin/ai-providers', { token: adminToken });
  const others = (left.data ?? []).filter((p) => p.id !== created.providerId && p.id !== created.uiProviderId);
  await api('DELETE', `/admin/ai-providers/${created.providerId}`, { token: adminToken });
  created.providerId = null;
  if (created.uiProviderId) {
    await api('DELETE', `/admin/ai-providers/${created.uiProviderId}`, { token: adminToken });
    created.uiProviderId = null;
  }

  const cfg = await api('GET', '/ai/config', { token: adminToken });
  // 🔴 新语义：globalEnabled 取决于是否仍有「启用」（isDefault=true）记录，而非 provider 总数。
  //    本脚本的 mock provider 创建时 isDefault=true 会顶掉基线默认项，删除后需看 others 里有没有启用项。
  const otherEnabled = others.some((p) => p.isDefault);
  ok(
    otherEnabled
      ? 'globalEnabled 仍为 true（其他 provider 中有启用项，符合预期）'
      : 'globalEnabled 变为 false（无启用项，即使仍有未启用 provider）',
    cfg.data?.globalEnabled === otherEnabled,
    cfg.data,
  );

  if (!otherEnabled) {
    const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx2.addInitScript(
      ([t, r, u]) => {
        localStorage.setItem('access_token', t);
        if (r) localStorage.setItem('refresh_token', r);
        if (u) localStorage.setItem('user_info', u);
      },
      [userData.accessToken, userData.refreshToken ?? '', JSON.stringify(userData.user ?? {})],
    );
    const p2 = await ctx2.newPage();
    await p2.goto(`${WEB}/user/feedback`, { waitUntil: 'domcontentloaded' });
    const c2 = p2.locator('button', { hasText: '＋' }).first();
    await c2.waitFor({ state: 'visible', timeout: 20000 });
    await c2.click();
    await p2.waitForSelector('[role="dialog"] textarea', { timeout: 15000 });
    await sleep(500);
    const s3 = await p2.evaluate(READ_TA);
    ok('globalEnabled=false 时 AI 按钮不渲染（仅保留计数）', s3.hasButton === false, s3);
    ok('无 provider 时计数角标仍在（标准化外壳不受影响）', s3.count === `0 / ${MAX}`, s3.count);
    await p2.screenshot({ path: path.join(SHOT, '_ai_polish_web_disabled.png') });
    await ctx2.close();
  }
}

async function cleanup() {
  try {
    const { accessToken } = await login(ADMIN);
    if (created.providerId) await api('DELETE', `/admin/ai-providers/${created.providerId}`, { token: accessToken });
    if (created.uiProviderId) await api('DELETE', `/admin/ai-providers/${created.uiProviderId}`, { token: accessToken });
    if (created.roleId) await api('DELETE', `/admin/ai-roles/${created.roleId}`, { token: accessToken });
    // 恢复基线默认项（否则用户的 Ollama 被顶成 false，新语义下会导致全平台 AI 按钮隐藏）
    if (created.restoreDefaultId) {
      await api('PATCH', `/admin/ai-providers/${created.restoreDefaultId}`, { token: accessToken, body: { isDefault: true } });
    }
    const provLeft = await api('GET', '/admin/ai-providers', { token: accessToken });
    console.log('\n── 清理 ──');
    ok(
      '本脚本 provider 已全部删除',
      !(provLeft.data ?? []).some((p) => p.name === 'E2E Mock 上游' || p.name === 'E2E UI 接入'),
      (provLeft.data ?? []).map((p) => p.name),
    );
  } catch (e) {
    console.log('  ⚠️ 清理异常：', e instanceof Error ? e.message : e);
  } finally {
    if (browser) await browser.close().catch(() => {});
    mock.close();
  }
}

const onSignal = async (sig) => {
  console.log(`\n⚠️ 收到 ${sig}，执行清理…`);
  await cleanup();
  process.exit(1);
};
process.on('SIGINT', () => void onSignal('SIGINT'));
process.on('SIGTERM', () => void onSignal('SIGTERM'));

main()
  .catch((e) => {
    fails.push('脚本异常');
    console.error('\n💥 脚本异常：', e instanceof Error ? e.stack || e.message : e);
  })
  .finally(async () => {
    await cleanup();
    console.log(`\n════════ 结果：PASS ${pass} / FAIL ${fails.length} ════════`);
    if (fails.length) console.log('失败项：', fails.join(' / '));
    console.log('');
    process.exit(fails.length === 0 ? 0 : 1);
  });
