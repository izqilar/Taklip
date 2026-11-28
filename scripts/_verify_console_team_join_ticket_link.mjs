/**
 * 第十四轮验收：管理总台「加入管理总台工作团队」TEAM_JOIN 工单深链。
 *
 * 缺陷：FL-261118-MTZR43 的业务单 orgType=CONSOLE / orgId='console'，镜像单受理方角色
 * 却是 SERVICE_PROVIDER；流转中心按角色把「前往团队加入审核 →」映射到 /sp/team，
 * 而该申请只存在于 /admin/team 的跨组织队列 —— 按钮进入时队列空白并提示「不在本团队队列」，
 * 侧边栏「团队管理」进入 /admin/team 却能看见。
 *
 * 修复：流转中心按固定的虚拟组织 id（orgId='console'）把落点折算为 /admin/team；
 *       ADMIN 视角不再带 org 参数。侧边栏菜单与按钮落到同一页面。
 *
 * 三段：S 静态 / A 真实 API / U 真实 UI（登录 → 菜单进流转中心 → 点单 → 按钮跳转 → 侧边栏复进）。
 * 🔴 全程只读真实业务单，不写库；不注入 JWT，一律真实登录。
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
const TICKET_ID = 'cmwlz2zr3000a11ya0k9lbnof';
const TICKET_CODE = 'FL-261118-MTZR43';
const BIZ_ID = 'cmwlz2znz000611ya6c6upinw';
const BIZ_CODE = 'JA-20261118-PINW';

const results = [];
const ok = (name, cond, detail = '') => {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  :: ' + detail : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (p) => (existsSync(`${ROOT}/${p}`) ? readFileSync(`${ROOT}/${p}`, 'utf8') : '');

let browser;
const prisma = new PrismaClient();
const finish = () => {
  const pass = results.filter((r) => r.pass).length;
  console.log(`\n===== 汇总 ${pass}/${results.length} =====`);
  if (pass !== results.length) console.log('FAILED:', results.filter((r) => !r.pass).map((r) => r.name).join(' | '));
  process.exitCode = pass === results.length ? 0 : 1;
};
process.on('SIGINT', () => finish());
process.on('SIGTERM', () => finish());

try {
  console.log('===== S 静态断言 =====');
  const flowPage = read('apps/admin/src/pages/flowTickets.tsx');
  const consoleTeam = read('apps/admin/src/pages/adminTeamManage.tsx');
  const resources = read('apps/admin/src/config/resources.tsx');

  ok('S1 team_join 落点映射含 ADMIN → /admin/team',
    /ADMIN: '\/admin\/team'/.test(flowPage));
  ok('S2 按虚拟组织 id console 折算受理方为 ADMIN',
    /isConsoleJoin = isTeamJoin && counterpart\?\.userId === 'console'/.test(flowPage));
  ok('S3 resolveDomainEntry 使用折算后的 entryRole',
    /const entryRole = isConsoleJoin \? 'ADMIN' : counterpart\?\.role \?\? role/.test(flowPage) &&
    /resolveDomainEntry\(detail\.bizDomain, entryRole\)/.test(flowPage));
  ok('S4 总台深链不带 org=console',
    /!isConsoleJoin\) qs\.set\('org', counterpart\.userId\)/.test(flowPage));
  ok('S5 总台团队管理默认只看 CONSOLE 队列且支持深链定位',
    /useState<string>\('CONSOLE'\)/.test(consoleTeam) &&
    /fromFlow \? rows\.find/.test(consoleTeam) &&
    /data-testid="flow-focus-text"/.test(consoleTeam));
  ok('S6 侧边栏团队管理菜单路由为 /admin/team',
    /name: 'admin\/team',\s*\n\s*list: '\/admin\/team'/.test(resources));

  console.log('===== A 真实 API 断言 =====');
  const login = await fetch(`${API}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account: ADMIN_PHONE, password: ADMIN_PWD, type: 'phone' }),
  }).then((r) => r.json());
  ok('A1 超级管理员真实登录成功', !!login.accessToken, JSON.stringify(login).slice(0, 100));
  const H = { Authorization: `Bearer ${login.accessToken}` };

  const ticket = await prisma.flowTicket.findUnique({ where: { id: TICKET_ID } });
  ok('A2 工单标题/编号/业务锚点正确',
    ticket?.code === TICKET_CODE && ticket?.bizId === BIZ_ID &&
    ticket?.titleParams?.code === BIZ_CODE && ticket?.bizDomain === 'team_join',
    JSON.stringify({ code: ticket?.code, bizId: ticket?.bizId, title: ticket?.title }));

  const appRow = await prisma.teamJoinApplication.findUnique({ where: { id: BIZ_ID } });
  ok('A3 业务单是「加入管理总台」虚拟团队',
    appRow?.orgType === 'CONSOLE' && appRow?.orgId === 'console' && appRow?.status === 'PENDING',
    JSON.stringify({ orgType: appRow?.orgType, orgId: appRow?.orgId, status: appRow?.status }));

  const detailRes = await fetch(`${API}/flow/tickets/${TICKET_ID}`, { headers: H });
  const detail = await detailRes.json();
  const counterpart = detail?.participants?.find((p) => p.seat === 'COUNTERPART');
  ok('A4 镜像单受理方 userId=console / role=SERVICE_PROVIDER（缺陷土壤）',
    detailRes.status === 200 && counterpart?.userId === 'console' && counterpart?.role === 'SERVICE_PROVIDER',
    JSON.stringify(counterpart));

  const consoleQ = await fetch(`${API}/admin/team/join-applications?status=ALL&orgType=CONSOLE`, { headers: H })
    .then((r) => r.json());
  const consoleItems = consoleQ?.items ?? consoleQ?.data?.items ?? [];
  ok('A5 总台跨组织队列含该申请', consoleItems.some((x) => x.id === BIZ_ID),
    `total=${consoleQ?.total}`);

  const providerQ = await fetch(`${API}/provider/team/join-applications?status=ALL`, { headers: H })
    .then((r) => r.json());
  const providerItems = providerQ?.items ?? providerQ?.data?.items ?? [];
  ok('A6 服务商组织队列不含该申请（旧落点必空）',
    !providerItems.some((x) => x.id === BIZ_ID), `total=${providerQ?.total}`);

  console.log('===== U 真实 UI 断言 =====');
  browser = await puppeteer.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  const apiErrors = [];
  page.on('response', (r) => {
    if (r.status() === 403 && /\/api\//.test(r.url())) apiErrors.push(`${r.status()} ${r.url()}`);
  });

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
  await wait(3200);
  ok('U1 超级管理员登录运营端成功', !/\/login/.test(page.url()), page.url());

  const menuFlow = await page.evaluate(() => {
    const el = document.querySelector('[data-menu="admin/flow-tickets"]');
    if (!el) return false;
    el.click();
    return true;
  });
  await wait(2600);
  const flowText = await page.evaluate(() => document.body.innerText || '');
  ok('U2 侧边栏流转中心「待我处理」含目标工单',
    menuFlow && /view=handled/.test(page.url()) && flowText.includes(TICKET_CODE) && flowText.includes(BIZ_CODE),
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
  ok('U3 工单详情出现「前往团队加入审核 →」', rowClicked && hasGoto);

  await page.evaluate(() => {
    [...document.querySelectorAll('button,a')].find((b) => /前往团队加入审核/.test(b.innerText || ''))?.click();
  });
  await wait(3000);
  const jumped = page.url();
  ok('U4 按钮跳转直达 /admin/team/join/:id 并带 FL/JA/bizId，无 org=console',
    new RegExp(`/admin/team/join/${BIZ_ID}\\?`).test(jumped) && jumped.includes(`ticket=${TICKET_CODE}`) &&
    jumped.includes(`code=${BIZ_CODE}`) && jumped.includes(`bizId=${BIZ_ID}`) && !jumped.includes('org=console'),
    jumped);

  const detailText0 = await page.evaluate(() => document.body.innerText || '');
  ok('U5 详情页页头绑定 FL 工单与 JA 申请',
    detailText0.includes(TICKET_CODE) && detailText0.includes(BIZ_CODE),
    detailText0.slice(0, 120).replace(/\n/g, ' '));
  ok('U6 不再出现「不在本团队队列」误提示且全程零 403',
    !/不在本团队队列/.test(detailText0) && apiErrors.length === 0,
    apiErrors.slice(0, 2).join(' ; '));

  ok('U7 直接进入统一申请详情页且三板块齐全、无遗留弹窗',
    !!await page.$('[data-testid="join-detail-page"]') &&
    !!await page.$('[data-testid="join-review-content"]') &&
    !!await page.$('[data-testid="join-review-identity"]') &&
    !!await page.$('[data-testid="join-review-opinion"]') &&
    !(await page.$('.ant-modal')));

  await page.screenshot({ path: `${ROOT}/shots/console-team-join-ticket-linked.png`, fullPage: true });
  ok('U9 深链落地详情页截图已生成', existsSync(`${ROOT}/shots/console-team-join-ticket-linked.png`));

  // 返回后另拍一张：队列行仍在，且与按钮入口同一路由
  await page.evaluate(() => document.querySelector('[data-testid="join-review-back"]')?.click());
  await wait(1800);
  const queueText = await page.evaluate(() => document.body.innerText || '');
  ok('U8 返回团队管理后队列仍可见该条记录',
    /\/admin\/team$/.test(page.url()) && queueText.includes(BIZ_CODE) && !queueText.includes('暂无数据'),
    page.url());
  await page.screenshot({ path: `${ROOT}/shots/console-team-join-ticket-linked-queue.png`, fullPage: true });
  ok('U9b 返回队列截图已生成', existsSync(`${ROOT}/shots/console-team-join-ticket-linked-queue.png`));

  // 侧边栏复进：与按钮落到同一路由，队列仍含同一条申请
  const menuTeam = await page.evaluate(() => {
    const el = document.querySelector('[data-menu="admin/team"]');
    if (!el) return false;
    el.click();
    return true;
  });
  await wait(2600);
  const sideUrl = page.url();
  const sideText = await page.evaluate(() => document.body.innerText || '');
  ok('U10 侧边栏「团队管理」与按钮落到同一路由 /admin/team（无深链参数）',
    menuTeam && /\/admin\/team$/.test(sideUrl), sideUrl);
  ok('U11 侧边栏进入仍能看到同一条 JA 申请且组织层为管理总台',
    sideText.includes(BIZ_CODE) && /管理总台/.test(sideText) && /团队管理/.test(sideText),
    sideText.slice(sideText.indexOf('申请员工消息队列'), sideText.indexOf('申请员工消息队列') + 120).replace(/\n/g, ' '));
  ok('U11b 侧边栏进入不残留流转中心定位回执',
    await page.evaluate(() => !document.querySelector('[data-testid="flow-focus-notice"]')));

  await page.screenshot({ path: `${ROOT}/shots/console-team-join-sidebar.png`, fullPage: true });
  ok('U12 侧边栏落地截图已生成', existsSync(`${ROOT}/shots/console-team-join-sidebar.png`));
} catch (e) {
  console.error('EXCEPTION', e.message, e.stack?.slice(0, 500));
  ok('执行过程无异常', false, e.message);
} finally {
  if (browser) await browser.close();
  await prisma.$disconnect().catch(() => {});
  finish();
}
