/**
 * 「资格申请」详情页 —— 我的身份 / 我的申请 两端一致性校验。
 *
 * 基准：web 端 apps/web/src/user/Apply.tsx（用户自助视角）
 * 被检：运营端 用户视角 /user/apply?subject=<userId> 与服务商视角 /sp/qualification-apply
 *
 * 前置：:3000 / :5173 / :5174 均在跑。
 *   node scripts/_apply_table_parity_check.mjs
 *
 * 断言：
 *  1. 表头 7 列名称与顺序两端一致：申请人 / 申请类型 / 主体名称 / 业务状态 / 申请时间 / 操作
 *  2. 同一份申请（Matao → 马俊 · 代理商）在两端的「申请人 / 申请类型 / 主体名称 / 业务状态」逐格相同
 *  3. 申请时间格式一致（yyyy/M/d HH:mm:ss）
 *  4. 操作列三按钮顺序一致：撤回 / 编辑并重新提交 / 查看进度|收起进度
 *  5. 我的身份卡两端字段顺序一致：姓名 → 编号 → 角色 → 手机号
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, '../apps/server/package.json'));
const puppeteer = require('puppeteer-core');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SHOT_DIR = path.join(__dirname, '../shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

// 🔴 昵称 Matao 已更名 Kadinas01，按昵称检索会静默无结果；改用稳定手机号
const SUBJECT_KEYWORD = process.env.SUBJECT_KEYWORD || '13900009988';
// 🔴 检索关键字（手机号）≠ 身份卡展示姓名（昵称），断言须分开使用，否则姓名/字段顺序恒失败
const EXPECT_NAME = process.env.SUBJECT_NAME || 'Kadinas01';
const EXPECT_HEADERS = ['单号', '申请人', '申请类型', '主体名称', '业务状态', '申请时间', '操作'];
const EXPECT_ACTIONS = ['撤回', '编辑并重新提交'];

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`);
};

/** 运营端：常规 <table> 抽取（取「申请人」表头所在的那张，避免命中其它表格） */
const readAdminTable = (page) =>
  page.evaluate(() => {
    const tb = [...document.querySelectorAll('table')].find((t) =>
      /申请人/.test(t.querySelector('thead')?.innerText ?? ''),
    );
    if (!tb) return null;
    const headers = [...tb.querySelectorAll('thead th')].map((x) => x.innerText.trim());
    const rows = [...tb.querySelectorAll('tbody tr')]
      .filter((tr) => tr.querySelectorAll('td').length >= 2) // 跳过「展开详情」整行（仅 1 个 colSpan td）
      .map((tr) => {
        const tds = [...tr.querySelectorAll('td')];
        const cells = tds.map((td) => td.innerText.replace(/\s+/g, ' ').trim());
        const actions = [...(tds[tds.length - 1]?.querySelectorAll('button') ?? [])].map((b) => b.innerText.trim());
        return { cells: cells.slice(0, -1), actions };
      });
    return { headers, rows };
  });

/** web 端：CSS grid 表头 + ul/li 行 */
const readWebTable = (page) =>
  page.evaluate(() => {
    const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const grids = [...document.querySelectorAll('div')].filter((el) =>
      (el.className || '').toString().includes('grid'),
    );
    const head = grids.find((el) => {
      const parts = el.innerText.split('\n').map((s) => s.trim()).filter(Boolean);
      return parts.length === 7 && parts[0] === '单号';
    });
    const headers = head
      ? head.innerText.split('\n').map((s) => s.trim()).filter(Boolean)
      : [];
    const rows = [...document.querySelectorAll('ul > li')]
      .map((li) => {
        const g = li.querySelector('div.grid');
        if (!g) return null;
        const kids = [...g.children];
        const cells = kids.slice(0, -1).map((c) => norm(c.innerText));
        const actions = [...(kids[kids.length - 1]?.querySelectorAll('button') ?? [])].map((b) =>
          norm(b.innerText),
        );
        return { cells, actions };
      })
      .filter(Boolean);
    return { headers, rows };
  });

/**
 * 运营端视察视角：通过顶栏「对象视角」选择器选中被视察用户。
 * subject 只存在于 scopeStore/React state（不在 URL），故必须走 UI 选择。
 *
 * ⚠️ antd 的 placeholder 不落在 <input> 上，而是独立 <span class="ant-select-selection-placeholder">，
 *    所以 `input[placeholder*=...]` 永远选不到（曾导致本脚本 3 项断言假失败）。
 *    正确做法：placeholder span → closest('.ant-select') → 取内部 search input。
 */
const selectSubject = async (page, keyword) => {
  const input = await page.evaluateHandle((kw) => {
    const ph = [...document.querySelectorAll('.ant-select-selection-placeholder')].find((s) =>
      (s.textContent ?? '').includes('后点'),
    );
    if (!ph) return null;
    return ph.closest('.ant-select')?.querySelector('input') ?? null;
  }, '后点');
  if (!input || !(await input.asElement())) {
    return { ok: false, why: '未找到对象视角选择器（顶部对象检索栏）' };
  }
  const el = input.asElement();
  // React 受控输入：必须走原生 setter + input 事件，否则 rc-select 收不到 onSearch
  await el.evaluate((node, kw) => {
    node.focus();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(node, kw);
    node.dispatchEvent(new Event('input', { bubbles: true }));
  }, keyword);
  await new Promise((r) => setTimeout(r, 300));

  // 点「检索」触发真实请求
  await page.evaluate(() => {
    // 实际 innerText 是「检 索」（字间空格），不能用全等匹配
    const btn = [...document.querySelectorAll('button')].find((b) => /检\s*索/.test((b.innerText || '').trim()));
    btn?.click();
  });

  // 等下拉选项出现（网络往返，给足 15s）
  try {
    await page.waitForSelector('.ant-select-item-option', { timeout: 15000 });
  } catch {
    return { ok: false, why: '检索下拉未出现选项', keyword };
  }

  const opts = await page.$$('.ant-select-item-option');
  let picked = null;
  for (const o of opts) {
    const text = (await o.evaluate((n) => n.innerText.trim())) || '';
      if (text.includes(keyword)) {
      // rc-select 下拉项在弹出层里可能因遮挡/偏移被 puppeteer 判定为「不可点」(clickablePoint 失败)。
      // 改用「滚动进视口 + 直接 DOM click」，rc-select 的 onSelect 仍会被触发。
      await o.evaluate((node) => {
        node.scrollIntoView({ block: 'center' });
        node.click();
      });
      picked = text;
      break;
    }
  }
  if (!picked) return { ok: false, why: '下拉中未找到匹配项', count: opts.length };

  await new Promise((r) => setTimeout(r, 2500));
  // 选中后顶栏出现「当前对象：xxx」标签，作为选中生效的证据
  // 顶栏「当前对象」展示的是昵称（Kadinas01），检索用的是手机号，故只校验手机号出现在对象栏
  const confirmed = await page.evaluate(
    (kw) => (document.body.innerText || '').includes(kw) && (document.body.innerText || '').includes('当前对象'),
    keyword,
  );
  return { ok: confirmed, label: picked, confirmed };
};

/**
 * 「我的身份」卡：定位用户编号元素，向上收敛到「含编号 + 手机号」的最近卡片容器，
 * 再抽取 姓名 / 编号 / 角色 / 手机号 四字段。
 *
 * ⚠️ 不能用「标题元素 → 最近 div 的父级」这类启发式：两端页面骨架不同，
 *    同一段启发式在 web 上取到整页、在运营端取到 body，会误判成字段不一致。
 */
const readIdentityCard = (page) =>
  page.evaluate(() => {
    const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const ROLE_WORDS = ['普通用户', '服务商', '代理商', '管理员'];
    // 🔴 编号判定必须「优先真编号」：昵称现为 Kadinas01（含数字、8 位 ASCII），
    //    旧规则「首个含数字的 ASCII 标识」会把它当成编号 ⇒ 姓名取成空串。
    //    用户编号是 cuid（c + 20 位以上小写字母数字），服务商是 provider_001 这类前缀短号。
    const codeOf = (tokens, phone) => {
      const cand = tokens.filter(
        (t) =>
          /^[a-z0-9][a-z0-9_-]{5,}$/i.test(t) &&
          /\d/.test(t) &&
          t !== phone &&
          !ROLE_WORDS.includes(t),
      );
      return (
        cand.find((t) => /^c[a-z0-9]{20,}$/.test(t)) ??
        cand.find((t) => /^[a-z]+_[a-z0-9]+$/i.test(t)) ??
        [...cand].sort((a, b) => b.length - a.length)[0] ??
        ''
      );
    };
    // 🔴 从「掩码手机号」叶子反查卡片容器：不能从「首个 code-like 文本」出发，
    //    表格里的申请单号（JA-2026…）同样符合编号形态，会把整页当身份卡（姓名取成侧栏菜单、角色取错）。
    const isPhone = (t) => /^1\d{2}\*{4}\d{4}$/.test(t);
    const phoneEl = [...document.querySelectorAll('div,span,b,strong,p')].find(
      (el) => el.children.length === 0 && isPhone(norm(el.textContent)),
    );
    if (!phoneEl) return null;
    let scope = phoneEl;
    for (let i = 0; i < 8 && scope; i++) {
      const toks = norm(scope.innerText).split(' ').filter(Boolean);
      if (codeOf(toks, '') && ROLE_WORDS.some((r) => toks.includes(r))) break;
      scope = scope.parentElement;
    }
    const text = norm(scope?.innerText ?? '');
    const tokens = text.split(' ').filter(Boolean);
    const phone = tokens.find(isPhone) ?? '';
    const code = codeOf(tokens, phone);
    // 角色按「整词」判定：主体名可能内含「服务商」三字（如「天山雄鹰金牌服务商」），包含式匹配会误判
    const role = tokens.find((t) => ROLE_WORDS.includes(t)) ?? '';
    // 姓名 = 编号前一个 token（头像首字母单字则再前一个）
    const ci = tokens.indexOf(code);
    let name = ci > 0 ? tokens[ci - 1] : '';
    if (name.length <= 1 && ci > 1) name = tokens[ci - 2];
    return { name, code, role, phone, text };
  });

/**
 * 运营端视察链路（一条命令走完）：顶栏切视角 → 对象检索选中 → 侧栏进入目标页。
 * 全程 SPA 跳转 —— objectScope 存在 React state / scopeStore（不在 URL），刷新即丢。
 */
const enterAsAdmin = async (page, { viewLabel, keyword, menuKey }) => {
  const switched = await page.evaluate((vl) => {
    const btn = [...document.querySelectorAll('header button')].find(
      (b) => b.innerText.trim() === vl,
    );
    if (!btn) return false;
    btn.click();
    return true;
  }, viewLabel);
  await new Promise((r) => setTimeout(r, 2200));
  const pick = await selectSubject(page, keyword);
  const entered = await page.evaluate((key) => {
    const item = document.querySelector(`[data-menu="${key}"]`);
    if (!item) return false;
    item.click();
    return true;
  }, menuKey);
  await new Promise((r) => setTimeout(r, 3000));
  return { switched, pick, entered };
};

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  defaultViewport: { width: 1600, height: 1100 },
});

/**
 * 每个相位独立浏览器上下文。
 * 🔴 必须隔离：5173 / 5174 同属 localhost，登录态 cookie **不按端口隔离**，
 *    在同一默认上下文里先登 web(SP) 再登运营端，会让运营端拿到 SP 的会话
 *    （表现为：ADMIN 登录后顶栏没有视角切换、也没有对象检索栏），整段校验失效。
 */
const isolatedPage = async () => {
  const ctx =
    typeof browser.createBrowserContext === 'function'
      ? await browser.createBrowserContext()
      : await browser.createIncognitoBrowserContext();
  return { ctx, page: await ctx.newPage() };
};

const login = async (page, base, account, password, prefilled) => {
  await page.goto(`${base}/login`, { waitUntil: 'networkidle2', timeout: 60000 });
  await new Promise((r) => setTimeout(r, 700));
  if (!prefilled) {
    const inputs = await page.$$('form input');
    const setVal = (h, v) =>
      h.evaluate((el, val) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }, v);
    if (inputs.length >= 2) {
      await setVal(inputs[0], account);
      await setVal(inputs[1], password);
    }
  }
  await page.evaluate(() => document.querySelector('button[type="submit"]')?.click());
  await new Promise((r) => setTimeout(r, 3500));
  return !/\/login/.test(page.url());
};

let webData = null;
let adminData = null;
let webIdentity = null;
let adminIdentity = null;
let webSpData = null;
let adminSpData = null;
let webSpIdentity = null;
let adminSpIdentity = null;
try {
  // ── 基准：web 端 ──
  console.log('\n=== web 端 · 用户视角（基准） /user/apply ===');
  {
    const { ctx, page } = await isolatedPage();
    const ok = await login(page, 'http://localhost:5173', '13900009988', 'dev123456', false);
    check('登录成功', ok, page.url());
    await page.goto('http://localhost:5173/user/apply', { waitUntil: 'networkidle2' });
    await new Promise((r) => setTimeout(r, 2200));
    webData = await readWebTable(page);
    webIdentity = await readIdentityCard(page);
    console.log('    headers:', JSON.stringify(webData?.headers));
    console.log('    rows   :', JSON.stringify(webData?.rows));
    console.log('    identity:', JSON.stringify(webIdentity));
    check('web 表头 7 列且名称/顺序正确', JSON.stringify(webData?.headers) === JSON.stringify(EXPECT_HEADERS));
    await page.screenshot({ path: path.join(SHOT_DIR, 'apply-web.png'), fullPage: false });
    await ctx.close();
  }

  // ── 被检：运营端 用户视角（Matao） ──
  // ⚠️ 必须走真实 UI 链路：直接访问 /user/apply 时 view 仍是 console（无对象视角栏，
  //    接口回落「默认样例用户」）。正确路径：顶栏切「用户视角」→ 对象视角栏检索并选中 →
  //    侧栏进入「资格申请」（全程 SPA 跳转，objectScope 存在内存/scopeStore 里，刷新即丢）。
  console.log('=== 运营端 · 用户视角（顶栏切视角 + 对象检索） ===');
  {
    const { ctx, page } = await isolatedPage();
    const ok = await login(page, 'http://localhost:5174', '13800000002', 'dev123456', true);
    check('登录成功', ok, page.url());

    const step = await enterAsAdmin(page, {
      viewLabel: '用户视角',
      keyword: SUBJECT_KEYWORD,
      menuKey: 'user/apply',
    });
    check('已切到用户视角', step.switched && /\/user\//.test(page.url()), page.url());
    check(`对象视角选中 ${SUBJECT_KEYWORD}`, !!step.pick?.ok, JSON.stringify(step.pick));
    check('已进入「资格申请」页', step.entered && /\/user\/apply/.test(page.url()), page.url());

    adminData = await readAdminTable(page);
    adminIdentity = await readIdentityCard(page);
    console.log('    headers:', JSON.stringify(adminData?.headers));
    console.log('    rows   :', JSON.stringify(adminData?.rows));
    console.log('    identity:', JSON.stringify(adminIdentity));
    check('运营端表头 7 列且名称/顺序正确', JSON.stringify(adminData?.headers) === JSON.stringify(EXPECT_HEADERS));
    await page.screenshot({ path: path.join(SHOT_DIR, 'apply-admin-user.png'), fullPage: false });
    await ctx.close();
  }

  // ── 服务商视角：web 端（同一页面的 SP 身份）为基准，运营端服务商视角为被检 ──
  console.log('\n=== web 端 · 服务商视角（基准） ===');
  let spKeyword = '服务商';
  {
    const { ctx, page } = await isolatedPage();
    const ok = await login(page, 'http://localhost:5173', '13800000001', 'dev123456', false);
    check('SP 登录成功', ok, page.url());
    await page.goto('http://localhost:5173/user/apply', { waitUntil: 'networkidle2' });
    await new Promise((r) => setTimeout(r, 2400));
    webSpData = await readWebTable(page);
    webSpIdentity = await readIdentityCard(page);
    console.log('    headers:', JSON.stringify(webSpData?.headers));
    console.log('    rows   :', JSON.stringify(webSpData?.rows));
    console.log('    identity:', JSON.stringify(webSpIdentity));
    check(
      'web 服务商视角表头 7 列且名称/顺序正确',
      JSON.stringify(webSpData?.headers) === JSON.stringify(EXPECT_HEADERS),
    );
    // 用身份卡里的姓名做运营端对象检索关键字（同一账号两端对照）
    spKeyword = webSpIdentity?.name || '服务商';
    await page.screenshot({ path: path.join(SHOT_DIR, 'apply-web-sp.png'), fullPage: false });
    await ctx.close();
  }

  console.log('=== 运营端 · 服务商视角（顶栏切视角 + 对象检索） ===');
  {
    const { ctx, page } = await isolatedPage();
    await login(page, 'http://localhost:5174', '13800000002', 'dev123456', true);
    const step = await enterAsAdmin(page, {
      viewLabel: '服务商视角',
      keyword: spKeyword,
      menuKey: 'sp/qualification-apply',
    });
    check('已切到服务商视角', step.switched && /\/sp\//.test(page.url()), page.url());
    check(`对象视角选中 ${spKeyword}`, !!step.pick?.ok, JSON.stringify(step.pick));
    check(
      '已进入服务商「资格申请」页',
      step.entered && /\/sp\/qualification-apply/.test(page.url()),
      page.url(),
    );
    adminSpData = await readAdminTable(page);
    adminSpIdentity = await readIdentityCard(page);
    console.log('    headers:', JSON.stringify(adminSpData?.headers));
    console.log('    rows   :', JSON.stringify(adminSpData?.rows));
    console.log('    identity:', JSON.stringify(adminSpIdentity));
    check(
      '运营端服务商视角表头 7 列且名称/顺序正确',
      JSON.stringify(adminSpData?.headers) === JSON.stringify(EXPECT_HEADERS),
    );
    await page.screenshot({ path: path.join(SHOT_DIR, 'apply-admin-sp.png'), fullPage: false });
    await ctx.close();
  }

  // ── 逐格比对（以 2026/10/30 那条「加入代理商」为准） ──
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const pick = (rows) =>
    (rows ?? []).find((r) => norm(r.cells[3]).includes('马俊') && norm(r.cells[3]).includes('代理商'));
  const w = pick(webData?.rows);
  const a = pick(adminData?.rows);
  check('两端都能读到同一条「马俊 · 代理商」申请', !!w && !!a);

  if (w && a) {
    console.log('\n  web  :', JSON.stringify(w));
    console.log('  admin:', JSON.stringify(a));
    const FIELD_IDX = { 申请人: 1, 申请类型: 2, 主体名称: 3, 业务状态: 4 };
    Object.entries(FIELD_IDX).forEach(([label, i]) => {
      check(`${label} 一致`, norm(w.cells[i]) === norm(a.cells[i]), `web=${norm(w.cells[i])} | admin=${norm(a.cells[i])}`);
    });
    check(
      '主体名称含「区域短名」昌吉',
      norm(w.cells[3]).includes('昌吉') && norm(a.cells[3]).includes('昌吉'),
      `${norm(w.cells[3])} | ${norm(a.cells[3])}`,
    );
    check(
      '申请时间格式一致（yyyy/M/d HH:mm:ss）',
      /^\d{4}\/\d{1,2}\/\d{1,2} \d{2}:\d{2}:\d{2}$/.test(norm(w.cells[5])) &&
        norm(w.cells[5]) === norm(a.cells[5]),
      `web=${norm(w.cells[5])} | admin=${norm(a.cells[5])}`,
    );
    check('操作列三按钮顺序一致', JSON.stringify(w.actions) === JSON.stringify(a.actions), JSON.stringify(w.actions));
    check(
      '操作列首两项为「撤回 / 编辑并重新提交」',
      EXPECT_ACTIONS.every((x, i) => w.actions[i] === x && a.actions[i] === x),
      JSON.stringify(w.actions),
    );
    // 我的身份卡：编号 / 角色 / 手机号 逐字段一致；姓名须为纯姓名（不带「（角色·手机号）」后缀）
    check(
      '我的身份 · 编号/角色/手机号两端一致',
      !!webIdentity &&
        !!adminIdentity &&
        webIdentity.code === adminIdentity.code &&
        webIdentity.role === adminIdentity.role &&
        webIdentity.phone === adminIdentity.phone,
      `web=${webIdentity?.code}/${webIdentity?.role}/${webIdentity?.phone} | admin=${adminIdentity?.code}/${adminIdentity?.role}/${adminIdentity?.phone}`,
    );
    // 姓名须为「纯姓名」：与展示昵称一致，且卡片内不存在「（角色·手机号）」这种检索标签残留
    // 🔴 检索关键字是手机号 13900009988、卡片里是掩码 139****9988 / 昵称 Kadinas01，两者不可混用
    const plainName = (x, expected) =>
      !!x && x.name === expected && !(x.text ?? '').includes(`（${x.role}·`);
    check(
      '我的身份 · 姓名两端均为纯姓名（不带角色/手机号后缀）',
      plainName(webIdentity, EXPECT_NAME) && plainName(adminIdentity, EXPECT_NAME),
      `web=${webIdentity?.name} | admin=${adminIdentity?.name}`,
    );
    const ordered = (x) => {
      if (!x || !x.name || !x.code || !x.role || !x.phone) return false;
      const iN = x.text.indexOf(EXPECT_NAME);
      const iC = x.text.indexOf(x.code);
      const iR = x.text.indexOf(x.role);
      const iP = x.text.indexOf(x.phone);
      return iN >= 0 && iC > iN && iR > iC && iP > iR;
    };
    check('我的身份 · 字段顺序 姓名 → 编号 → 角色 → 手机号', ordered(webIdentity) && ordered(adminIdentity));
    const wRows = (webData?.rows ?? []).map((r) => norm(r.cells.join(' | ')));
    const aRows = (adminData?.rows ?? []).map((r) => norm(r.cells.join(' | ')));
    check('两端「我的申请」全部记录逐行一致', JSON.stringify(wRows) === JSON.stringify(aRows),
      `${wRows.length} vs ${aRows.length} 行`);
    check(
      '第三项为「查看进度 / 收起进度」之一',
      /^(查看进度|收起进度)$/.test(w.actions[2] ?? '') && /^(查看进度|收起进度)$/.test(a.actions[2] ?? ''),
      `${w.actions[2]} | ${a.actions[2]}`,
    );
  }

  // ── 服务商视角：两端整表逐行 + 身份卡字段一致性 ──
  {
    const rowsOf = (d) => (d?.rows ?? []).map((r) => norm(r.cells.join(' | ')));
    const ws = rowsOf(webSpData);
    const as = rowsOf(adminSpData);
    check('服务商视角「我的申请」两端逐行一致', JSON.stringify(ws) === JSON.stringify(as),
      `${ws.length} vs ${as.length} 行`);
    if (ws.length && ws.length === as.length) {
      const w1 = webSpData.rows[0];
      const a1 = adminSpData.rows[0];
      // ⚠️ 新增「单号」列后整体右移一位：申请人=1 / 申请类型=2 / 主体名称=3 / 业务状态=4 / 申请时间=5
      const SP_FIELD_IDX = { 申请人: 1, 申请类型: 2, 主体名称: 3, 业务状态: 4 };
      Object.entries(SP_FIELD_IDX).forEach(([label, i]) => {
        check(`服务商视角 · ${label} 一致`, norm(w1.cells[i]) === norm(a1.cells[i]),
          `web=${norm(w1.cells[i])} | admin=${norm(a1.cells[i])}`);
      });
      check(
        '服务商视角 · 申请时间格式一致',
        /^\d{4}\/\d{1,2}\/\d{1,2} \d{2}:\d{2}:\d{2}$/.test(norm(w1.cells[5])) &&
          norm(w1.cells[5]) === norm(a1.cells[5]),
        `web=${norm(w1.cells[5])} | admin=${norm(a1.cells[5])}`,
      );
      check('服务商视角 · 操作列三按钮顺序一致',
        JSON.stringify(w1.actions) === JSON.stringify(a1.actions), JSON.stringify(w1.actions));
      // 角色标签必须是中文「服务商」，不能直出 SERVICE_PROVIDER 枚举、也不能回落「普通用户」
      // 申请人列（索引 1）=「姓名 · 角色标签」，角色落在「· 」之后
      check(
        '服务商视角 · 申请人角色标签为「服务商」',
        norm(w1.cells[1]).includes('服务商') &&
          norm(a1.cells[1]).includes('服务商') &&
          !/SERVICE_PROVIDER/.test(norm(w1.cells[1]) + norm(a1.cells[1])),
        `web=${norm(w1.cells[1])} | admin=${norm(a1.cells[1])}`,
      );
    }
    check(
      '服务商视角 · 身份卡编号/角色/手机号两端一致',
      !!webSpIdentity && !!adminSpIdentity &&
        webSpIdentity.code === adminSpIdentity.code &&
        webSpIdentity.role === adminSpIdentity.role &&
        webSpIdentity.phone === adminSpIdentity.phone,
      `web=${webSpIdentity?.code}/${webSpIdentity?.role}/${webSpIdentity?.phone} | admin=${adminSpIdentity?.code}/${adminSpIdentity?.role}/${adminSpIdentity?.phone}`,
    );
    check(
      '服务商视角 · 身份卡角色为「服务商」',
      webSpIdentity?.role === '服务商' && adminSpIdentity?.role === '服务商',
      `${webSpIdentity?.role} | ${adminSpIdentity?.role}`,
    );
  }
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n===== ${results.length - failed}/${results.length} PASS =====`);
if (failed) process.exitCode = 1;
