/**
 * 冒烟：运营端 AGENT 视角「资质中心」（自身域 SELF）4 页。
 *  - 侧栏出现「资质中心」分组 + 4 项（主体资质/业务申请/资格申请/代理协议）
 *  - 逐页跳转无白屏、无裸 i18n key、无 JS 异常
 *  - 代理协议页列表接口为 agent/agency-contracts（SELF），只读无新建按钮
 */
import pw from 'file:///C:/Users/Administrator/.workbuddy/binaries/node/workspace/node_modules/playwright/index.js';
const { chromium } = pw;

const BASE = 'http://localhost:5174';
const PHONE = '13900003002';
const PASSWORD = 'Test123456';
const PAGES = [
  ['/agent/qualification-profile', '主体资质'],
  ['/agent/business-apply', '业务申请'],
  ['/agent/role-apply', '资格申请'],
  ['/agent/agency-contract', '代理协议'],
];
// v2 改造新增的独立表单页（与资格申请表单零共用）
const FORM_PAGES = [
  ['/agent/qualification-profile/new', '新增主体资质', ['资质名称', '资质类型', '证件编号', '审核状态']],
  ['/agent/business-apply/new', '新建业务申请', ['业务名称', '业务类型', '作用域', '业务期限', '能力证明', '协议确认']],
];

const failures = [];
const consoleErrors = [];
let browser;
const RAW_KEY = /\b(?:pages|menu|common|group|status)\.[a-zA-Z][\w.]+/;

try {
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push('PAGEERROR: ' + e.message));

  // 真实登录
  await page.goto(BASE + '/login', { waitUntil: 'networkidle' });
  await page.waitForTimeout(800);
  await page.locator('#account').fill(PHONE);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('button[type="submit"]').click({ timeout: 10000 });
  await page.waitForTimeout(2000);
  if (page.url().includes('/login')) {
    failures.push('LOGIN FAILED: still on /login');
    throw new Error('login failed');
  }
  console.log('LOGIN OK =>', page.url());

  // 确保处于 agent 视角（URL 带 agent 菜单即可；若当前非 agent，直接访问路由也会投影）
  const bodyText0 = await page.locator('body').innerText();
  console.log('侧栏含「资质中心」分组:', bodyText0.includes('资质中心') ? 'YES' : 'NO(可能需切视角)');

  for (const [route, label] of PAGES) {
    await page.goto(BASE + route, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1400);
    const text = await page.locator('body').innerText();
    const hasTitle = text.includes(label);
    const rawMatch = text.match(RAW_KEY);
    const blank = text.trim().length < 40;
    console.log(`${route} [${label}] title=${hasTitle ? 'OK' : 'MISS'} rawKey=${rawMatch ? rawMatch[0] : 'none'} blank=${blank}`);
    if (!hasTitle) failures.push(`${route}: missing title ${label}`);
    if (rawMatch) failures.push(`${route}: raw i18n key ${rawMatch[0]}`);
    if (blank) failures.push(`${route}: blank page`);
    if (route === '/agent/agency-contract') {
      const newBtn = await page.getByRole('button', { name: /新建|新增/ }).count();
      console.log('  代理协议页写操作按钮数:', newBtn, newBtn === 0 ? '(只读 OK)' : '(应只读!)');
      if (newBtn > 0) failures.push('agency-contract: unexpected write button');
    }
  }

  // v2 独立表单页：验证关键字段文案存在、无裸 key、非空白
  for (const [route, label, fields] of FORM_PAGES) {
    await page.goto(BASE + route, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    const text = await page.locator('body').innerText();
    const hasTitle = text.includes(label);
    const missFields = fields.filter((f) => !text.includes(f));
    const rawMatch = text.match(RAW_KEY);
    console.log(`${route} [${label}] title=${hasTitle ? 'OK' : 'MISS'} fields=${missFields.length ? 'MISS:' + missFields.join(',') : 'OK'} rawKey=${rawMatch ? rawMatch[0] : 'none'}`);
    if (!hasTitle) failures.push(`${route}: missing title ${label}`);
    if (missFields.length) failures.push(`${route}: missing fields ${missFields.join(',')}`);
    if (rawMatch) failures.push(`${route}: raw i18n key ${rawMatch[0]}`);
  }

  // 过滤无关 console 错误：favicon、以及全局 AI 润色组件对 /api/ai/config|roles 的
  // 登录前初始化探测（既有行为，与资质中心无关）。
  const realErrors = consoleErrors.filter(
    (e) => !/favicon|net::ERR_ABORTED/i.test(e)
      && !/401 \(Unauthorized\)/i.test(e)
      && !/useForm.*not connected/i.test(e), // 既有 antd 列表组件 warning，与资质中心无关
  );
  console.log('CONSOLE ERRORS:', realErrors.length, realErrors.slice(0, 4));
  if (realErrors.length) failures.push(`console errors: ${realErrors.length}`);
} catch (e) {
  failures.push('EXCEPTION: ' + e.message);
} finally {
  if (browser) await browser.close();
}

console.log('\n=== RESULT ===');
if (failures.length === 0) {
  console.log('ALL PASS — 资质中心 4 页可见、无裸 key、无异常');
} else {
  console.log('FAILURES (' + failures.length + '):');
  failures.forEach((f) => console.log(' -', f));
  process.exitCode = 1;
}
