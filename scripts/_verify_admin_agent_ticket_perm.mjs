/**
 * 第十三轮验收：超级管理员切「代理商视角」操作流转中心 TEAM_JOIN 工单。
 *
 * 缺陷：/api/provider/* 的 InspectSubjectGuard 会把 ADMIN 的 role 改写为被视察对象
 * （视察代理商 → role=AGENT），OrgAccessGuard 再按改写后的角色判 PROVIDER 层白名单，
 * 于是「前往团队加入审核 →」落到 /sp/team 时抛 403「权限不足：你不是该组织的有效成员」。
 *
 * 修复：
 *  S 后端 —— 改写时保留 originalRole；OrgAccessGuard 见 originalRole=ADMIN 直接放行（全层全权）。
 *  S 前端 —— 流转中心深链带 ?org=<COUNTERPART.userId>，团队管理页据此把 subject 精确
 *            覆盖为「工单受理组织」（读 + 写），withSubject 对已含 subject 的 URL 幂等。
 *  N 编号 —— 顺带固化 FL-* / JA-* 双编号体系与标题生成规则的真源断言。
 *
 * 三段验证：S 静态 / A 真实 API（含普通角色负向隔离） / U 真实 UI（ADMIN 登录→切视角→检索→点单→跳转→定位）。
 * 🔴 全程只读真实业务单，不写库、不产生临时数据；不注入 JWT，一律真实登录。
 */
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const ROOT = 'D:/MyWorkBuddy/2026-08-10-22-39-56';
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));
const puppeteer = require('puppeteer-core');
const { PrismaClient } = require(path.join(ROOT, 'apps/server/prisma/prisma-client'));
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ADMIN = 'http://localhost:5174';
const API = 'http://localhost:3000/api';

const ADMIN_PHONE = '13800000002';
const ADMIN_PWD = 'dev123456';
const AGENT_ID = 'e2e_agent_changji';
const AGENT_PHONE = '13900003004';
const USER_PHONE = '13900001001';
const TEST_PWD = 'Test123456';
const ORG_ID = 'cmuyzp8ib000288l58diz5i0k'; // 该工单 COUNTERPART（服务商组织）
const TICKET_CODE = 'FL-261105-F7RM85';
const BIZ_CODE = 'JA-20261105-9DM7';
const BIZ_ID = 'cmw30oxvt002gv3dxgj1c9dm7';

const results = [];
const ok = (name, cond, detail = '') => {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  :: ' + detail : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (p) => (existsSync(`${ROOT}/${p}`) ? readFileSync(`${ROOT}/${p}`, 'utf8') : '');

async function api(method, url, body, token) {
  const r = await fetch(API + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let j = null;
  try { j = await r.json(); } catch {}
  return { status: r.status, json: j };
}

let browser;
const prisma = new PrismaClient();
const finish = (code) => {
  const pass = results.filter((r) => r.pass).length;
  console.log(`\n===== 汇总 ${pass}/${results.length} =====`);
  if (pass !== results.length) console.log('FAILED:', results.filter((r) => !r.pass).map((r) => r.name).join(' | '));
  process.exitCode = code ?? (pass === results.length ? 0 : 1);
};
process.on('SIGINT', () => finish(130));
process.on('SIGTERM', () => finish(143));

try {
  // ───────── S 静态断言 ─────────
  console.log('===== S 静态断言 =====');
  const guard = read('apps/server/src/common/guards/org-access.guard.ts');
  const inspect = read('apps/server/src/common/guards/inspect-subject.guard.ts');
  const jwtUser = read('apps/server/src/common/types/jwt-user.ts');
  const distGuard = read('apps/server/dist/common/guards/org-access.guard.js');
  const flowPage = read('apps/admin/src/pages/flowTickets.tsx');
  const teamPage = read('apps/admin/src/pages/teamManage.tsx');
  const dp = read('apps/admin/src/providers/dataProvider.ts');

  ok('S1 OrgAccessGuard 对超级管理员（含视察覆写）全层放行',
    /user\.originalRole === 'ADMIN' \|\| user\.role === 'ADMIN'/.test(guard));
  ok('S2 InspectSubjectGuard 两个改写分支均保留 originalRole',
    (inspect.match(/originalRole: u\.role/g) || []).length === 2);
  ok('S3 JwtUser 声明 originalRole 可选字段', /originalRole\?: Role/.test(jwtUser));
  ok('S4 dist 产物已同步 rebuild', /originalRole/.test(distGuard));
  ok('S5 流转中心深链带工单受理组织 org',
    /qs\.set\('org', counterpart\.userId\)/.test(flowPage));
  ok('S6 团队管理页按深链覆盖 subject（列表 + 去处理跳转两处）',
    /function flowSubjectOf/.test(teamPage) &&
    /\$\{sub \? `&\$\{sub\}` : ''\}/.test(teamPage) &&
    /if \(sub\) q\.push\(sub\)/.test(teamPage));
  ok('S7 withSubject 对显式 subject 幂等（不再拼出重复参数）',
    /if \(\/\[\?&\]subject=\/\.test\(path\)\) return path;/.test(dp));
  ok('S8 普通角色隔离白名单未被放宽',
    /PROVIDER: \['SERVICE_PROVIDER', 'ADMIN'\]/.test(guard) && /AGENT: \['AGENT', 'ADMIN'\]/.test(guard));

  // ───────── N 编号 / 标题生成规则真源 ─────────
  const joinCode = read('apps/server/src/qualification/join-app-code.ts');
  const flowCode = read('apps/server/src/flow/flow-code.ts');
  const mirror = read('apps/server/src/qualification/team-join-flow-mirror.service.ts');
  const labels = read('packages/flow-ui/src/labels.ts');
  ok('N1 JA 号 = JA-YYYYMMDD-业务单 id 末 4 位（派生展示号，非 DB 主键）',
    /JA-\$\{ymd\}-\$\{\(id \|\| ''\)\.slice\(-4\)\.toUpperCase\(\)\}/.test(joinCode) &&
    /编号只用于展示，不是数据库唯一键/.test(joinCode));
  ok('N2 FL 号 = FL-YYMMDD-6 位 Crockford base32 随机段 + P2002 重试',
    /FL-YYMMDD/.test(flowCode) && /randomBytes/.test(flowCode) && /retryFlowCode/.test(flowCode) &&
    /buildFlowCode/.test(flowCode));
  ok('N3 中文兜底标题 = joinAppTitle「团队加入申请 + JA 号」',
    /return `团队加入申请 \$\{joinAppCode\(createdAt, id\)\}`/.test(joinCode));
  ok('N4 镜像单把 JA 号写入 titleParams.code 并挂 titleKey',
    /const titleParams = \{ code \}/.test(mirror) && /joinAppTitle\(createdAt, app\.id\)/.test(mirror));
  ok('N5 前端标题唯一出口 titleLabel（titleKey 翻译 + 参数插值 + 缺键回落 title）',
    /export function titleLabel\(/.test(labels) && /ticket\.titleKey/.test(labels) && /return fallback/.test(labels));

  // ───────── A 真实 API 断言 ─────────
  console.log('\n===== A 真实 API 断言 =====');
  const login = await api('POST', '/auth/login', { account: ADMIN_PHONE, password: ADMIN_PWD, type: 'phone' });
  const token = login.json?.accessToken;
  ok('A1 超级管理员登录成功', login.status === 200 && !!token, `status=${login.status}`);
  if (!token) throw new Error('ADMIN 登录失败');

  const crossLayer = await api('GET', `/provider/team/join-applications?status=ALL&subject=${AGENT_ID}`, null, token);
  ok('A2 原缺陷端点：ADMIN 视察代理商时 provider 团队队列不再 403',
    crossLayer.status === 200 && !/权限不足/.test(JSON.stringify(crossLayer.json)),
    `status=${crossLayer.status}`);

  const crossTeam = await api('GET', `/provider/team?subject=${AGENT_ID}`, null, token);
  ok('A3 同层 /provider/team 亦放行', crossTeam.status === 200, `status=${crossTeam.status}`);

  const rightOrg = await api('GET', `/provider/team/join-applications?status=ALL&subject=${ORG_ID}`, null, token);
  const rightItems = rightOrg.json?.items ?? [];
  ok('A4 按工单受理组织取队列能命中 JA-20261105-9DM7',
    rightOrg.status === 200 && rightItems.some((x) => x.id === BIZ_ID),
    `status=${rightOrg.status} count=${rightItems.length}`);

  const one = await api('GET', `/provider/team/join-applications/${BIZ_ID}?subject=${ORG_ID}`, null, token);
  ok('A5 申请详情可打开且展示编号为 JA-20261105-9DM7',
    one.status === 200 && one.json?.code === BIZ_CODE, `status=${one.status} code=${one.json?.code}`);

  const agentQueue = await api('GET', `/agent/team/join-applications?status=ALL&subject=${AGENT_ID}`, null, token);
  ok('A6 代理商层端点未受影响', agentQueue.status === 200, `status=${agentQueue.status}`);

  const plain = await api('GET', '/provider/team/join-applications?status=ALL', null, token);
  ok('A7 ADMIN 无 subject 时仍可访问（原行为保留）', plain.status === 200, `status=${plain.status}`);

  for (const [who, phone] of [['AGENT', AGENT_PHONE], ['USER', USER_PHONE]]) {
    const l = await api('POST', '/auth/login', { account: phone, password: TEST_PWD, type: 'phone' });
    const t = l.json?.accessToken;
    if (!t) { ok(`A8/A9 ${who} 登录`, false, JSON.stringify(l.json).slice(0, 120)); continue; }
    const r = await api('GET', '/provider/team/join-applications?status=ALL', null, t);
    ok(`A8/A9 ${who} 仍被 PROVIDER 层隔离（不得因本次修复提权）`,
      r.status === 403 && /不是该组织的有效成员/.test(JSON.stringify(r.json)), `status=${r.status}`);
  }

  const detail = await api('GET', `/flow/tickets/cmw30oxzj002kv3dxbvb7y4zw?subject=${AGENT_ID}`, null, token);
  const cp = (detail.json?.participants ?? []).find((p) => p.seat === 'COUNTERPART');
  ok('A10 工单详情给出 COUNTERPART 组织 id（深链 org 的数据来源）',
    cp?.userId === ORG_ID && cp?.role === 'SERVICE_PROVIDER', `cp=${JSON.stringify(cp)}`);
  ok('A11 工单标题 / titleParams.code 与业务编号一致',
    detail.json?.title === `团队加入申请 ${BIZ_CODE}` && detail.json?.titleParams?.code === BIZ_CODE &&
    detail.json?.titleKey === 'flow.mirror.title.teamJoin', `title=${detail.json?.title}`);

  // DB 侧核对双编号
  const ticket = await prisma.flowTicket.findFirst({ where: { code: TICKET_CODE } });
  const app = await prisma.teamJoinApplication.findFirst({ where: { id: BIZ_ID } });
  ok('A12 FL 工单号符合 FL-YYMMDD-BASE32(6) 且为 FlowTicket.code 唯一键',
    !!ticket && /^FL-\d{6}-[0-9A-HJKMNP-TV-Z]{6}$/.test(ticket.code) && ticket.bizId === BIZ_ID,
    `code=${ticket?.code}`);
  ok('A13 JA 号由 createdAt + id 派生，TeamJoinApplication 无 code 列',
    !!app && !('code' in app) && (() => {
      const d = new Date(app.createdAt);
      const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
      return `JA-${ymd}-${app.id.slice(-4).toUpperCase()}` === BIZ_CODE;
    })(), `id=${app?.id}`);

  // ───────── U 真实 UI 断言 ─────────
  console.log('\n===== U 真实 UI 断言 =====');
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none'],
    defaultViewport: { width: 1600, height: 1100 },
  });
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  const apiErrors = [];
  page.on('response', (r) => {
    if (r.status() === 403 && /\/api\//.test(r.url())) apiErrors.push(`${r.status()} ${r.url()}`);
  });
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message.slice(0, 160)));

  await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle2', timeout: 60000 });
  await wait(900);
  await page.evaluate((acc, pwd) => {
    const ins = [...document.querySelectorAll('form input')];
    const phone = ins.find((i) => /手机号|管理员/.test(i.placeholder || '')) ?? ins.find((i) => i.type === 'text');
    const secret = ins.find((i) => i.type === 'password');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    if (phone && !(phone.value || '').includes(acc)) { setter.call(phone, acc); phone.dispatchEvent(new Event('input', { bubbles: true })); }
    if (secret && !(secret.value || '')) { setter.call(secret, pwd); secret.dispatchEvent(new Event('input', { bubbles: true })); }
  }, ADMIN_PHONE, ADMIN_PWD);
  await page.evaluate(() => document.querySelector('button[type="submit"]')?.click());
  await wait(3400);
  ok('U1 超级管理员登录运营端成功', !/\/login/.test(page.url()), page.url());

  const switched = await page.evaluate(() => {
    const b = [...document.querySelectorAll('header button')].find((x) => /代理商视角/.test((x.innerText || '').trim()));
    if (!b) return false;
    b.click();
    return true;
  });
  await wait(2300);
  ok('U2 切换到代理商视角', switched && /\/agent\//.test(page.url()), page.url());

  // 对象检索（antd Select 的 placeholder 是独立 span）
  const handle = await page.evaluateHandle(() => {
    const ph = [...document.querySelectorAll('.ant-select-selection-placeholder')].find((s) => (s.textContent ?? '').includes('后点'));
    return ph ? ph.closest('.ant-select')?.querySelector('input') ?? null : null;
  });
  const searchEl = handle.asElement();
  if (searchEl) {
    await searchEl.evaluate((node, phone) => {
      node.focus();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(node, phone);
      node.dispatchEvent(new Event('input', { bubbles: true }));
    }, AGENT_PHONE);
    await wait(380);
    await page.evaluate(() => {
      [...document.querySelectorAll('button')].find((b) => /检\s*索/.test((b.innerText || '').trim()))?.click();
    });
    try { await page.waitForSelector('.ant-select-item-option', { timeout: 15000 }); } catch {}
    await page.evaluate((phone) => {
      [...document.querySelectorAll('.ant-select-item-option')].find((o) => o.innerText.includes(phone))?.click();
    }, AGENT_PHONE);
  }
  await wait(2400);
  const pickedText = await page.evaluate(() => document.body.innerText || '');
  ok('U3 对象视角选中马俊·昌吉', /当前对象：马俊·昌吉/.test(pickedText), pickedText.slice(0, 60).replace(/\n/g, ' '));

  // 🔴 视察对象只在内存，必须 SPA 内点菜单，整页 goto 会清空 objectScope
  const menu = await page.evaluate(() => {
    const el = document.querySelector('[data-menu="agent/flow-tickets"]');
    if (!el) return false;
    el.click();
    return true;
  });
  await wait(2600);
  const flowText = await page.evaluate(() => document.body.innerText || '');
  ok('U4 流转中心「待我处理」含 FL-261105-F7RM85 / JA-20261105-9DM7',
    menu && /view=handled/.test(page.url()) && flowText.includes(TICKET_CODE) && flowText.includes(BIZ_CODE),
    page.url());

  const rowClicked = await page.evaluate((code) => {
    const all = [...document.querySelectorAll('*')].filter((x) => x.children.length <= 3 && (x.innerText || '').includes(code));
    const row = all.sort((a, b) => (a.innerText || '').length - (b.innerText || '').length)[0];
    if (!row) return false;
    row.click();
    return true;
  }, BIZ_CODE);
  await wait(1700);
  const hasGoto = await page.evaluate(() =>
    [...document.querySelectorAll('button,a')].some((b) => /前往团队加入审核/.test(b.innerText || '')));
  ok('U5 工单详情出现「前往团队加入审核 →」', rowClicked && hasGoto);

  await page.evaluate(() => {
    [...document.querySelectorAll('button,a')].find((b) => /前往团队加入审核/.test(b.innerText || ''))?.click();
  });
  await wait(2900);
  const finalUrl = page.url();
  ok('U6 跳转直达 /sp/team/join/:id 且带 code / bizId / subject（受理组织）',
    new RegExp(`/sp/team/join/${BIZ_ID}\\?`).test(finalUrl) && finalUrl.includes(BIZ_CODE) &&
    finalUrl.includes(BIZ_ID) && finalUrl.includes(`subject=${ORG_ID}`), finalUrl);

  const finalText = await page.evaluate(() => document.body.innerText || '');
  const toastText = await page.evaluate(() =>
    [...document.querySelectorAll('.ant-message, .ant-message-notice')].map((x) => x.innerText || '').join(' | '));
  ok('U7 全程不再出现「权限不足：你不是该组织的有效成员」（页面/浮层/403 响应）',
    !/权限不足|不是该组织的有效成员/.test(finalText + toastText) && apiErrors.length === 0,
    `api403=${apiErrors.slice(0, 2).join(' ; ')}`);

  ok('U8 申请详情页页头绑定 FL 工单与 JA 申请',
    finalText.includes(TICKET_CODE) && finalText.includes(BIZ_CODE),
    finalText.slice(0, 110).replace(/\n/g, ' '));

  ok('U9 直接进入统一申请详情页且三板块齐全、无遗留弹窗',
    !!await page.$('[data-testid="join-detail-page"]') &&
    !!await page.$('[data-testid="join-review-content"]') &&
    !!await page.$('[data-testid="join-review-identity"]') &&
    !!await page.$('[data-testid="join-review-opinion"]') &&
    !(await page.$('.ant-modal')));
  ok('U10 超级管理员在该视角可见「驳回 / 接受」编辑操作',
    [/驳\s*回/, /接\s*收/].every((re) => re.test(finalText)) && !!await page.$('[data-testid="join-review-reject"]'));

  await page.screenshot({ path: `${ROOT}/shots/admin-agent-ticket-team.png`, fullPage: true });
  ok('U11 截图 shots/admin-agent-ticket-team.png 已生成',
    existsSync(`${ROOT}/shots/admin-agent-ticket-team.png`));
} catch (e) {
  console.error('EXCEPTION', e.message, e.stack?.slice(0, 500));
  ok('执行过程无异常', false, e.message);
} finally {
  if (browser) await browser.close();
  await prisma.$disconnect().catch(() => {});
  finish();
}
