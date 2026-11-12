/**
 * Phase 5 UI 验证：提现/招商散页「去流转中心 →」入口与流转中心深链筛选。
 *
 * 运行前置：admin 已在 5174 提供页面（vite preview 或 dev），后端 :3000 在跑。
 *   node scripts/_flow_center_ui_check.mjs
 *
 * 断言链（ADMIN 13800000002）：
 *  1. /agent/withdraw-review 页头出现「去流转中心 →」，点击后落到
 *     /admin/flow-tickets?view=handled&kind=WITHDRAWAL_REVIEW；
 *  2. 深链落地后展示「类型筛选：提现审核」+「清除筛选」，列表只含提现审核单；
 *  3. 页面不泄露原始枚举（WITHDRAWAL_REVIEW / TODO_REVIEW）与未翻译键名（flow.xxx）；
 *  4. 切到 en 后同一页面显示英文类型名（Withdrawal review），验证六语种链路真的生效；
 *  5. /admin/invest 页头同样有入口，深链 kind=BUSINESS_DEVELOPMENT。
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, '../apps/server/package.json'));
const puppeteer = require('puppeteer-core');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.env.ADMIN_BASE || 'http://localhost:5174';
const ACCOUNT = process.env.ADMIN_ACCOUNT || '13800000002';
const PASSWORD = process.env.ADMIN_PASSWORD || 'dev123456';
const SHOT_DIR = path.join(__dirname, '../shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ' — ' + detail : ''}`);
};

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  defaultViewport: { width: 1600, height: 1000 },
});

let failed = 0;
try {
  const page = await browser.newPage();
  const goto = async (url) => {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 60000 });
    await new Promise((r) => setTimeout(r, 800));
  };

  // ── 登录：登录表单内置演示账号初值（13800000002 / dev123456），直接提交 ──
  await goto(`${BASE}/login`);
  await page.evaluate(() => {
    const btn = document.querySelector('button[type="submit"]');
    if (btn) btn.click();
  });
  await new Promise((r) => setTimeout(r, 3500));
  const afterLogin = page.url();
  if (/\/login/.test(afterLogin)) {
    const err = await page.evaluate(() => document.body.innerText.slice(0, 300));
    console.log('  登录页文本：', err.replace(/\s+/g, ' ').slice(0, 200));
  }
  check('登录并进入总台', !/\/login/.test(afterLogin), afterLogin);

  // ── 1. 提现初审散页 → 流转中心入口 ──
  await goto(`${BASE}/agent/withdraw-review`);
  const withdrawText = await page.evaluate(() => document.body.innerText);
  const hasEntry = withdrawText.includes('去流转中心');
  check('提现初审页头有「去流转中心 →」', hasEntry);
  // 散页降级 R1：散页保留原生操作，但需明确「进度统一去流转中心看」
  check(
    '提现初审页标注「进度/留痕统一在流转中心查看」',
    /统一在流转中心查看/.test(withdrawText),
  );

  if (hasEntry) {
    const clicked = await page.evaluate(() => {
      const el = [...document.querySelectorAll('a,button,span')].find((n) =>
        (n.textContent || '').includes('去流转中心'),
      );
      if (!el) return false;
      el.click();
      return true;
    });
    // 备注：此处等待需覆盖「列表 + 选中项详情」两次串行请求；首屏冷加载时 1800ms 偶尔不够，
    // 会导致详情尚未渲染却已被断言（表现为只读说明缺失的假阴性），故放宽到 2600ms。
    await new Promise((r) => setTimeout(r, 2600));
    const url = page.url();
    check('点击后落到深链', /\/admin\/flow-tickets\?/.test(url) && /kind=WITHDRAWAL_REVIEW/.test(url), url);
    check('深链带待我处理视图', /view=handled/.test(url), url);

    const body = await page.evaluate(() => document.body.innerText);
    check('展示类型筛选条（提现审核）', body.includes('类型筛选') && body.includes('提现审核'));
    check('提供清除筛选', body.includes('清除筛选'));
    // 列表必须真的加载出数据（不能只是空列表“看起来没问题”）
    check('工单列表已加载（非空）', !body.includes('工单加载失败') && !/工单列表\s*0/.test(body));
    check('列表条目为提现审核单', /FL-\d{6}-[A-Z0-9]+/.test(body));
    // 镜像单不提供人工流转按钮（服务端 availableActions=[]，与 transition 的 mirrorOnly 守卫同源）
    check(
      '镜像单不渲染流转操作按钮',
      !body.includes('认领') && !body.includes('转派') && !body.includes('到期处理'),
    );
    check('不泄露 kind 原始枚举', !body.includes('WITHDRAWAL_REVIEW'));
    check('不泄露 todoKey 占位符', !body.includes('TODO_REVIEW'));
    check('不泄露未翻译键名', !/flow\.[a-zA-Z]+\./.test(body));
    // ── 散页降级 R1：镜像单只读说明 + 前往处理深链 ──
    check('镜像单展示只读说明（操作在原业务页）', body.includes('该工单由业务侧自动生成'), '');
    check('只读说明含「前往提现审核 →」入口', /前往提现审核\s*→/.test(body));
    // ── 标题多语言（Phase 6）：列表标题按当前语言渲染，且参数已插值 ──
    check(
      '中文下镜像单标题已本地化（提现审核 ¥金额）',
      /(代理商|服务商)提现审核\s*¥\d+\.\d{2}/.test(body),
    );
    check('标题无 {{}} 占位符残留', !body.includes('{{'));
    await page.screenshot({ path: path.join(SHOT_DIR, 'phase5-flow-center-deeplink.png') });

    // 点「前往提现审核 →」应落到总台提现终审页（ADMIN 角色的 cashout 领域入口）
    const beforeNav = page.url();
    const jumped = await page.evaluate(() => {
      const el = [...document.querySelectorAll('button,a,span')].find((n) =>
        /前往提现审核/.test(n.textContent || ''),
      );
      if (!el) return false;
      el.click();
      return true;
    });
    await new Promise((r) => setTimeout(r, 1600));
    check(
      '点击「前往提现审核」落到总台提现页',
      jumped === true && /\/admin\/withdrawals/.test(page.url()),
      page.url(),
    );
    // 回到流转中心继续后续（语言切换）断言
    await goto(beforeNav);
    await new Promise((r) => setTimeout(r, 1200));

    // ── 4. 切 en：类型名走英文，验证六语种链路 ──
    // 注：语言切换后页面组件不重挂载，需 reload 才能让全部 t() 重新取词（与线上行为一致）
    await page.click('.ant-select-selector');
    await new Promise((r) => setTimeout(r, 800));
    const switched = await page.evaluate(() => {
      const o = [...document.querySelectorAll('.ant-select-item-option')].find(
        (x) => (x.innerText || '').trim() === 'English',
      );
      if (!o) return false;
      o.click();
      return true;
    });
    check('语言切换到 English', switched);
    await new Promise((r) => setTimeout(r, 800));
    // 语言切换不重挂载页面：用 SPA 路由跳走再跳回（不 reload，避免 init lng 重置）
    const flowUrl = page.url();
    const spaNav = async (url) => {
      await page.evaluate((u) => {
        history.pushState({}, '', u);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }, url);
      await new Promise((r) => setTimeout(r, 1600));
    };
    await spaNav('/admin/dashboard');
    await spaNav(new URL(flowUrl).pathname + new URL(flowUrl).search);
    const enBody = await page.evaluate(() => document.body.innerText);
    check('en 下显示 Withdrawal review', enBody.includes('Withdrawal review'));
    // 标题多语言（Phase 6）：服务端 titleKey 由前端按当前语言渲染，en 下必须出现英文骨架
    check(
      'en 下镜像单标题为英文（Agent/Provider withdrawal review）',
      /(Agent|Provider) withdrawal review/.test(enBody),
    );
    check('en 下标题无 {{}} 占位符残留', !enBody.includes('{{'));
    check('en 下只读说明为英文', /generated automatically by the business module/i.test(enBody));
    check(
      'en 下界面标签无中文残留',
      !enBody.includes('类型筛选') && !enBody.includes('清除筛选') && !enBody.includes('工单列表') && !enBody.includes('工单详情'),
    );
    check('en 下类型筛选条英文', enBody.includes('Type filter') && enBody.includes('Clear filter'));
    await page.screenshot({ path: path.join(SHOT_DIR, 'phase5-flow-center-en.png') });
  }

  // ── 5. 招商页入口 ──
  await goto(`${BASE}/admin/invest`);
  const investText = await page.evaluate(() => document.body.innerText);
  check('招商页头有「去流转中心 →」', investText.includes('去流转中心'));
  const investHrefOk = await page.evaluate(() => {
    const el = [...document.querySelectorAll('a,button,span')].find((n) =>
      (n.textContent || '').includes('去流转中心'),
    );
    if (!el) return null;
    el.click();
    return true;
  });
  await new Promise((r) => setTimeout(r, 1800));
  const investUrl = page.url();
  check(
    '招商入口深链 kind=BUSINESS_DEVELOPMENT',
    investHrefOk === true && /kind=BUSINESS_DEVELOPMENT/.test(investUrl),
    investUrl,
  );
} catch (e) {
  console.error('UI 验证异常：', e?.message ?? e);
  failed = 1;
} finally {
  await browser.close();
  failed = failed || results.filter((r) => !r.ok).length;
  console.log(`\n结果：${results.filter((r) => r.ok).length}/${results.length} 通过`);
  process.exitCode = failed === 0 ? 0 : 1;
}
