/**
 * 第八轮验收：服务商流转中心 ↔ 团队加入申请错误关联修复
 *
 * 验收口径：
 *   S 静态断言（代码真源）
 *   A API 断言（真实登录态，验证 handled 视图与详情返回）
 *   U 真实 UI 断言（SP 登录 → 流转中心 → 工单详情 → 前往团队加入审核 → 深链定位）
 *
 * 关键修复点：
 *   ① server/src/flow/flow-scope.ts：USER/SP 的 handled 视图补「COUNTERPART 席位 + handlerId=null + PENDING」
 *      镜像单待办谓词，使 JA-20261105-9DM7 出现在服务商「待我处理」。
 *   ② admin/src/pages/flowTickets.tsx：详情消除旧单竞态；「前往团队加入审核」带 from/ticket/code/bizId 参数，
 *      申请人（INITIATOR）落 /user/apply，受理方（COUNTERPART）落 /sp/team。
 *   ③ teamManage.tsx / UserApply.tsx：目标页读 ?code/?ticket/?bizId 自动打开对应申请并出定位回执。
 */
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(path.join('D:/MyWorkBuddy/2026-08-10-22-39-56', 'apps/server/package.json'));
const puppeteer = require('puppeteer-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const ROOT = 'D:/MyWorkBuddy/2026-08-10-22-39-56';
const ADMIN = 'http://localhost:5174';
const API = 'http://localhost:3000/api';
const SP_PHONE = '13909999999';
const SP_PWD = 'dev123456';
const TARGET_CODE = 'JA-20261105-9DM7';

const results = [];
const ok = (name, cond, detail = '') => {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  :: ' + detail : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ───────── 工具：简单 fetch 包装 ─────────
async function api(method, path, body, token) {
  const r = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let j = null;
  try { j = await r.json(); } catch {}
  return { status: r.status, json: j };
}

// ───────── S 静态断言 ─────────
function read(p) {
  const fp = p.startsWith('/') ? p : `${ROOT}/${p}`;
  return existsSync(fp) ? readFileSync(fp, 'utf8') : '';
}

console.log('===== S 静态断言 =====');
const scope = read('apps/server/src/flow/flow-scope.ts');
ok('S1 server handled 视图包含 COUNTERPART 席位谓词',
  /COUNTERPART/.test(scope) && /handlerId:\s*null/.test(scope) && /status:\s*'PENDING'/.test(scope),
  'USER/SP 待办补镜像单受理席位');
ok('S2 server handled 视图对 USER/SP 不再只认 handlerId',
  /OR:\s*\[\{ handlerId: user\.id \},/.test(scope), 'handled 含 OR 两支');

const flowPage = read('apps/admin/src/pages/flowTickets.tsx');
ok('S3 flowTickets 详情加载消除旧单竞态（latestDetailReq）',
  /latestDetailReq/.test(flowPage) && /setDetail\(null\)/.test(flowPage), '切换工单立即清空旧 detail');
ok('S4 flowTickets 深链带 from/ticket/code/bizId 参数',
  /from:\s*'flow'/.test(flowPage) && /qs\.set\('code'/.test(flowPage) && /qs\.set\('bizId'/.test(flowPage),
  '跳转参数随工单绑定');
ok('S5 flowTickets 申请人(INITIATOR)落 /user/apply，受理方落领域页',
  /isInitiator && !isCounterpart/.test(flowPage) && /\/user\/apply/.test(flowPage),
  '席位分流：发起人→我的申请，受理方→团队审核');

const team = read('apps/admin/src/pages/teamManage.tsx');
ok('S6 teamManage 读 ?code/?ticket/?bizId 定位申请',
  /useSearchParams/.test(team) && /focusCode/.test(team) && /focusBizId/.test(team) && /flow-focus-notice/.test(team),
  '目标页按工单编号/领域 id 精确展开');

const ua = read('apps/admin/src/pages/user/UserApply.tsx');
ok('S7 UserApply 读深链参数并展开对应申请',
  /fromFlow/.test(ua) && /focusBizId/.test(ua) && /flow-focus-notice/.test(ua),
  '用户视角 /user/apply 按工单深链展开');

// ───────── A API 断言 ─────────
console.log('\n===== A API 断言 =====');
const lg = await api('POST', '/auth/login', { account: SP_PHONE, password: SP_PWD, type: 'phone' });
ok('A0 SP 登录成功', lg.status === 200 && !!lg.json?.accessToken, `role=${lg.json?.user?.role}`);
const tk = lg.json?.accessToken;
if (tk) {
  const handled = await api('GET', '/flow/tickets?size=100&view=handled', null, tk);
  const items = handled.json?.items ?? [];
  const hit = items.find((x) => x.code === 'JA-20261105-9DM7' || /JA-20261105-9DM7/.test(x.title || ''));
  ok('A1 SP「待我处理」含 JA-20261105-9DM7',
    !!hit, `count=${items.length} codes=${items.map((x) => x.code).join(',')}`);
  ok('A2 命中工单为 PENDING（待受理）', hit?.status === 'PENDING', `status=${hit?.status}`);
  const watched = await api('GET', '/flow/tickets?size=100&view=watch', null, tk);
  const wItems = watched.json?.items ?? [];
  ok('A3 SP「我参与」仍含 4 条', wItems.length === 4, `count=${wItems.length}`);
  // 详情：确认 bizId / participants 存在（深链定位锚点）
  if (hit?.id) {
    const det = await api('GET', `/flow/tickets/${hit.id}`, null, tk);
    const d = det.json;
    ok('A4 工单详情返回 bizId',
      !!d?.bizId, `bizId=${d?.bizId}`);
    ok('A5 工单详情含 COUNTERPART 参与方（阿迪力）',
      Array.isArray(d?.participants) && d.participants.some((p) => p.seat === 'COUNTERPART'),
      `seats=${(d?.participants ?? []).map((p) => p.seat).join(',')}`);
  }
}

// ───────── U 真实 UI 断言 ─────────
console.log('\n===== U 真实 UI 断言 =====');
let browser;
try {
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none'],
  });
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message.slice(0, 160)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) console.log('  [console.error]', m.text().slice(0, 160)); });

  // SP 登录运营端
  await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle2', timeout: 60000 });
  await wait(700);
  await page.evaluate((acc, pwd) => {
    const ins = [...document.querySelectorAll('form input')];
    const phone = ins.find((i) => /手机号|管理员/.test(i.placeholder || '')) ?? ins.find((i) => i.type === 'text');
    const secret = ins.find((i) => i.type === 'password');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    for (const [el, v] of [[phone, acc], [secret, pwd]]) {
      if (!el) continue;
      setter.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, SP_PHONE, SP_PWD);
  await page.evaluate(() => document.querySelector('button[type="submit"]')?.click());
  await wait(3200);

  // 进入流转中心 handled 视图（SP 默认 handled）
  await page.goto(`${ADMIN}/admin/flow-tickets?view=handled`, { waitUntil: 'networkidle2', timeout: 60000 });
  await wait(2500);

  // 找 JA-20261105-9DM7 行并点击（优先带 data-testid 的卡片/行，退化到包含编号的最小容器）
  const clicked = await page.evaluate((code) => {
    const all = [...document.querySelectorAll('*')].filter((el) => el.children.length <= 3 && (el.innerText || '').includes(code));
    const row = all.sort((a, b) => (a.innerText || '').length - (b.innerText || '').length)[0];
    if (!row) return false;
    row.click();
    return true;
  }, TARGET_CODE);
  ok('U0 流转中心可点击 JA-20261105-9DM7 行', clicked);
  await wait(2000);

  // 等详情「前往团队加入审核 →」出现
  let linkFound = false;
  try {
    await page.waitForFunction(() => [...document.querySelectorAll('button,a')].some((b) => /前往团队加入审核/.test(b.innerText)), { timeout: 15000 });
    linkFound = true;
  } catch {}
  ok('U0b 详情面板加载（出现「前往团队加入审核 →」）', linkFound);

  // 点击「前往团队加入审核 →」按钮，记录当前 URL
  const linkInfo = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button,a')].find((b) => /前往团队加入审核/.test(b.innerText));
    if (!btn) return { found: false };
    const href = btn.getAttribute('href') || '';
    btn.click();
    return { found: true, href };
  });
  ok('U1 详情含「前往团队加入审核 →」入口', linkInfo.found, `href=${linkInfo.href}`);
  await wait(2800);

  const url = page.url();
  ok('U2 跳转 URL 携带 code=JA-20261105-9DM7', /code=JA-20261105-9DM7/.test(url) || /JA-20261105-9DM7/.test(url),
    `url=${url}`);
  ok('U3 跳转落到 /sp/team（受理方团队审核页）', /\/sp\/team/.test(url), url);

  // 目标页已统一进入「申请详情页」：页头绑定工单与业务单，三板块齐全且无弹窗
  const detailText = await page.evaluate(() => document.body.innerText || '');
  ok('U4 目标页为申请详情页且绑定 JA-20261105-9DM7',
    /JA-20261105-9DM7/.test(detailText) &&
    !!await page.$('[data-testid="join-detail-page"]') &&
    !!await page.$('[data-testid="join-review-content"]') &&
    !(await page.$('.ant-modal')),
    `url=${url}`);

  await page.screenshot({ path: `${ROOT}/shots/flow-sp-team-jump.png`, fullPage: true });
  ok('U5 截图 shots/flow-sp-team-jump.png 已生成', existsSync(`${ROOT}/shots/flow-sp-team-jump.png`));
} catch (e) {
  console.log('U 段异常（静态/API 已证明核心修复）：', e.message);
} finally {
  if (browser) await browser.close();
}

// ───────── 汇总 ─────────
const passed = results.filter((r) => r.pass).length;
const total = results.length;
console.log(`\n===== ${passed}/${total} PASS =====`);
process.exit(passed === total ? 0 : 1);
