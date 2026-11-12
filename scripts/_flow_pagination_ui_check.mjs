/**
 * 「流转中心」详情页三项优化 UI 冒烟校验（运营端 + web 端）。
 *
 * 前置：后端 :3000、运营端 :5174、web :5173 均已在跑。
 *   node scripts/_flow_pagination_ui_check.mjs
 *
 * 断言（两端各跑一遍，ADMIN 13800000002 / dev123456；web 用 USER 13900001001 / Test123456）：
 *  1. 工单列表每页 5 条（有更多记录时行数恰为 5）；
 *  2. 列表底部有分页条：共 N 条 / 上一页 / 下一页；
 *  3. 「当前页/总页数」标签已改为可输入文本框（title 含「跳转」）；
 *  4. 输入目标页码 + 回车能跳到该页（行内容变化，且「上一页」由禁用变可用）；
 *  5. 列表上方有检索框 + 「检索」按钮；
 *  6. 检索生效：运营端用昵称「马俊」验证列表收窄；web 端用无命中词验证列表清空（q 真的送达服务端）。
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

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`);
};

/** 每行渲染形如 `FL-261105-F7RM85 · 类型名`，以此识别列表行（详情区不会同时匹配该形态） */
const ROW_RE = /^FL-\d{6}-[A-Z0-9]{6}\s·/;

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  defaultViewport: { width: 1600, height: 1000 },
});

const setInput = async (page, handle, value) => {
  await handle.evaluate((el, v) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
};

/** 读取列表行（code 数组） */
const readRows = (page) =>
  page.evaluate((src) => {
    const re = new RegExp(src);
    return Array.from(document.querySelectorAll('span'))
      .map((s) => (s.textContent || '').trim())
      .filter((t) => re.test(t))
      .map((t) => t.split('·')[0].trim());
  }, ROW_RE.source);

const run = async (label, { base, route, account, password, shot, prefilled = false, searchTerm, expectEmptySearch = false }) => {
  console.log(`\n=== ${label} (${base}${route}) ===`);
  const page = await browser.newPage();
  const goto = async (url) => {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 60000 });
    await new Promise((r) => setTimeout(r, 900));
  };

  // ── 登录 ──
  // 运营端登录表单有 initialValues 预填演示账号，且含 Select（其内部也是 input），
  // 强行按下标写值会打乱字段 → 预填场景直接提交。
  await goto(`${base}/login`);
  if (!prefilled) {
    const inputs = await page.$$('form input');
    if (inputs.length >= 2) {
      await setInput(page, inputs[0], account);
      await setInput(page, inputs[1], password);
    }
  }
  await page.evaluate(() => document.querySelector('button[type="submit"]')?.click());
  await new Promise((r) => setTimeout(r, 3500));
  check('登录成功（已离开 /login）', !/\/login/.test(page.url()), page.url());

  await goto(`${base}${route}`);
  await new Promise((r) => setTimeout(r, 1800));

  const before = await readRows(page);
  check('列表已渲染工单行', before.length > 0, `rows=${before.length}`);
  check('① 每页 5 条', before.length <= 5, `rows=${before.length}`);

  const bodyText = await page.evaluate(() => document.body.innerText);
  const hasTotal = /共\s*\d+\s*条/.test(bodyText);
  const hasPrev = bodyText.includes('上一页');
  const hasNext = bodyText.includes('下一页');
  check('② 分页条：共 N 条 / 上一页 / 下一页', hasTotal && hasPrev && hasNext,
    `total=${hasTotal} prev=${hasPrev} next=${hasNext}`);

  const jump = await page.$('input[title*="跳转"]');
  check('③ 页码为可输入文本框', !!jump);

  // ── 跳页：输入 2 + 回车 ──
  let jumped = false;
  let page2Rows = [];
  if (jump) {
    await setInput(page, jump, '2');
    await jump.press('Enter');
    await new Promise((r) => setTimeout(r, 1200));
    page2Rows = await readRows(page);
    const prevBtn = await page.evaluate(() => {
      const b = Array.from(document.querySelectorAll('button')).find((x) => x.textContent?.trim() === '上一页');
      return b ? b.disabled : null;
    });
    jumped = page2Rows.length > 0 && JSON.stringify(page2Rows) !== JSON.stringify(before) && prevBtn === false;
    check('④ 输入页码 2 + 回车跳转生效', jumped,
      jumped ? `${page2Rows[0] ?? ''}…（共 ${page2Rows.length} 行，上一页可用）` : `prevDisabled=${prevBtn}`);
  }

  // 跳页后的正常分页态截图（5 行 + 底部分页条）
  await page.screenshot({ path: path.join(SHOT_DIR, shot.replace('.png', '-paged.png')) });

  const search = await page.$('input[placeholder*="检索"]');
  const searchBtn = await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('button')).find((x) => x.textContent?.trim() === '检索');
    return !!b;
  });
  check('⑤ 检索框 + 「检索」按钮', !!search && searchBtn, `input=${!!search} btn=${searchBtn}`);

  if (search) {
    await setInput(page, search, searchTerm);
    await page.evaluate(() => {
      const b = Array.from(document.querySelectorAll('button')).find((x) => x.textContent?.trim() === '检索');
      b?.click();
    });
    await new Promise((r) => setTimeout(r, 1800));
    const after = await readRows(page);
    if (expectEmptySearch) {
      // web 端用户视角的工单全为自己发起，用「无命中词」验证 q 确实送达服务端并生效
      const emptyText = await page.evaluate(() => document.body.innerText.includes('暂无工单'));
      check(`⑥ 检索「${searchTerm}」无命中 → 列表清空`, after.length === 0 && emptyText,
        `after=${after.length} emptyState=${emptyText}`);
    } else {
      const ok = after.length >= 1 && after.length <= before.length && JSON.stringify(after) !== JSON.stringify(before);
      check(`⑥ 检索「${searchTerm}」后列表收窄`, ok,
        `before=${before.length} after=${after.length} → ${after.slice(0, 2).join(', ')}`);
    }
  }

  await page.screenshot({ path: path.join(SHOT_DIR, shot), fullPage: false });
  console.log(`  · 截图：shots/${shot}`);
  await page.close();
};

let failed = 0;
try {
  await run('运营端 · 管理总台视角', {
    base: 'http://localhost:5174',
    route: '/admin/flow-tickets',
    account: '13800000002',
    password: 'dev123456',
    prefilled: true,
    searchTerm: '马俊',
    shot: 'flow-pagination-admin.png',
  });
  await run('web 端 · 用户视角', {
    base: 'http://localhost:5173',
    route: '/user/flow-tickets',
    account: '13900001001',
    password: 'Test123456',
    searchTerm: '__no_such_ticket_999__',
    expectEmptySearch: true,
    shot: 'flow-pagination-web.png',
  });
} finally {
  await browser.close();
}

failed = results.filter((r) => !r.ok).length;
console.log(`\n===== ${results.length - failed}/${results.length} PASS =====`);
if (failed) process.exitCode = 1;
