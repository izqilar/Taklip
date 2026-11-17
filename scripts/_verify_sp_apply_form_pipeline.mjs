#!/usr/bin/env node
/**
 * 第十一轮验收：服务商「资格申请」新建管线 = 页内表单 → 独立表单页
 *
 * 覆盖：
 *  S  静态 —— 详情页移除页内表单、页头按钮深链、编辑重提链路零改动、新路由注册；
 *             新表单页按类型分区 / 三板块 / 材料字段 / 提交契约 / 回跳与 ?edit= 守卫；
 *             web 端与运营端用户视角表单零改动。
 *  U1 服务商独立工作台（SP 自助登录）→ 新建业务申请 → JOIN / SETTLE 两种布局 + 校验 + 截图
 *  U2 运营端服务商视角（ADMIN 切视角 + 对象检索）→ 新建业务申请带 userId → 布局 + 截图
 *  U3 真实提交链路：JOIN 选团队 + 填说明 → 提交 → 回列表出回执 → DB 落库 → finally 清理临时单
 *
 * 🔴 数据安全：U3 只用固定 reason 标记的临时 JOIN 单，finally 幂等清理（含镜像工单 /
 *    流转留痕 / 参与方），真实业务单 JA-20261028-73LT 全程只读。
 * 🔴 try/finally + SIGINT/SIGTERM；不用 process.exit()（否则 finally 不执行）。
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
const SP_PHONE = '13909999999';
const SP_PWD = 'dev123456';
const ADMIN_PHONE = '13800000002';
const ADMIN_PWD = 'dev123456';
const E2E_REASON = 'E2E 服务商新建表单管线验证';
const TARGET_TEAM = '巴图';
const TARGET_ORG_ID = 'e2e_agent_bazhou';

const results = [];
const ok = (name, cond, detail = '') => {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  :: ' + detail : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (p) => (existsSync(`${ROOT}/${p}`) ? readFileSync(`${ROOT}/${p}`, 'utf8') : '');

const prisma = new PrismaClient();

/** 幂等清理：镜像工单子表 → 工单 → JOIN 流转留痕 → 临时申请单 */
async function cleanup() {
  const rows = await prisma.teamJoinApplication.findMany({
    where: { reason: E2E_REASON },
    select: { id: true },
  });
  for (const { id } of rows) {
    try {
      const tickets = await prisma.flowTicket.findMany({ where: { bizId: id }, select: { id: true } });
      for (const t of tickets) {
        await prisma.flowAttachment.deleteMany({ where: { ticketId: t.id } });
        await prisma.flowSignRecord.deleteMany({ where: { ticketId: t.id } });
        await prisma.flowParticipant.deleteMany({ where: { ticketId: t.id } });
        await prisma.flowTransition.deleteMany({ where: { ticketId: t.id } });
        await prisma.flowTicket.deleteMany({ where: { id: t.id } });
      }
      await prisma.teamJoinTransition.deleteMany({ where: { applicationId: id } });
      await prisma.teamJoinApplication.deleteMany({ where: { id } });
    } catch (e) {
      console.log(`  [cleanup warn] ${id}: ${e.message.slice(0, 160)}`);
    }
  }
  return rows.length;
}

/** 运营端对象视角检索（antd Select 的 placeholder 是独立 span，不在 input 上） */
const selectSubject = async (page, keyword) => {
  const handle = await page.evaluateHandle(() => {
    const ph = [...document.querySelectorAll('.ant-select-selection-placeholder')].find((s) =>
      (s.textContent ?? '').includes('后点'),
    );
    return ph ? ph.closest('.ant-select')?.querySelector('input') ?? null : null;
  });
  const el = handle.asElement();
  if (!el) return { ok: false, why: '未找到对象检索栏' };
  await el.evaluate((node, kw) => {
    node.focus();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(node, kw);
    node.dispatchEvent(new Event('input', { bubbles: true }));
  }, keyword);
  await wait(350);
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => /检\s*索/.test((b.innerText || '').trim()));
    btn?.click();
  });
  try {
    await page.waitForSelector('.ant-select-item-option', { timeout: 15000 });
  } catch {
    return { ok: false, why: '检索下拉未出现选项' };
  }
  let picked = null;
  for (const o of await page.$$('.ant-select-item-option')) {
    const text = (await o.evaluate((n) => n.innerText.trim())) || '';
    if (text.includes(keyword)) {
      await o.evaluate((n) => { n.scrollIntoView({ block: 'center' }); n.click(); });
      picked = text;
      break;
    }
  }
  if (!picked) return { ok: false, why: '下拉中未找到匹配项' };
  await wait(2400);
  return { ok: true, label: picked };
};

/** 真实登录（统一走 POST /api/auth/login 之外的浏览器表单，避免注入登录态） */
async function loginAs(page, account, password) {
  await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle2', timeout: 60000 });
  await wait(800);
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
  }, account, password);
  await page.evaluate(() => document.querySelector('button[type="submit"]')?.click());
  await wait(3300);
  return !/\/login/.test(page.url());
}

/** 框架无关的独立表单页快照 */
const readForm = (page) => page.evaluate(() => {
  const q = (s) => document.querySelector(s);
  const txt = (el) => (el?.innerText || '').replace(/\s+/g, ' ').trim();
  const typePanel = q('[data-testid="panel-apply-type"]');
  return {
    url: location.pathname + location.search,
    headTitle: txt(q('h2')),
    typeHeader: txt(typePanel?.querySelector('header')),
    radios: [...document.querySelectorAll('[role="radio"]')].map((r) => ({
      id: r.getAttribute('data-testid'),
      checked: r.getAttribute('aria-checked') === 'true',
      text: txt(r),
      dot: !!r.querySelector('[data-testid$="-dot"]'),
    })),
    tip: txt(q('[data-testid="apply-operation-tip"]')),
    hasTarget: !!q('[data-testid="sp-apply-target-block"]'),
    hasRegion: !!q('[data-testid="sp-apply-region-block"]'),
    // 排除外层区块自身（testid 也以 sp-apply-region- 开头），只数三个联动 Select
    regionSelects: [...document.querySelectorAll('[data-testid^="sp-apply-region-"]')]
      .filter((x) => x.getAttribute('data-testid') !== 'sp-apply-region-block').length,
    targetCount: txt(q('[data-testid="sp-apply-target-count"]')),
    material: !!q('[data-testid="panel-identity-material"]'),
    materialFields: [...document.querySelectorAll('[data-testid^="material-"]')]
      .map((x) => x.getAttribute('data-testid'))
      .filter((x) => !x.startsWith('material-cert-')).sort(),
    certBoxes: document.querySelectorAll('[data-side]').length,
    headers: [...document.querySelectorAll('section > header')].map(txt),
    hasTextarea: !!q('textarea'),
    submit: txt(q('[data-testid="apply-submit-btn"]')),
    submitDisabled: !!q('[data-testid="apply-submit-btn"]')?.disabled,
    error: txt(q('[data-testid="sp-apply-error"]')),
    body: document.body.innerText || '',
  };
});

const expectFields = [
  'material-gender', 'material-idCard', 'material-idCardAddress', 'material-idCardExpire',
  'material-idCardLongTerm', 'material-nation', 'material-realName',
].sort();

let browser;
let cleaned = false;
async function closeBrowser() {
  if (cleaned) return;
  cleaned = true;
  try { if (browser) await browser.close(); } catch { /* ignore */ }
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { closeBrowser().finally(() => { process.exitCode = 130; }); });
}

try {
  // ───────── S 静态断言 ─────────
  console.log('===== S 静态断言 =====');
  const sp = read('apps/admin/src/pages/provider/SpQualificationApply.tsx');
  const sf = read('apps/admin/src/pages/provider/SpApplyForm.tsx');
  const app = read('apps/admin/src/App.tsx');
  const ua = read('apps/admin/src/pages/user/UserApply.tsx');
  const uf = read('apps/admin/src/pages/user/UserApplyForm.tsx');
  const webA = read('apps/web/src/user/Apply.tsx');
  const webF = read('apps/web/src/user/ApplyForm.tsx');

  ok('S1 详情页新增「新建业务申请」按钮 + /sp/apply-form 深链（path 模板拼接 + from=sp）',
    /data-testid="apply-new-btn"/.test(sp) && /const path = isAgent \? '\/user\/apply-form' : '\/sp\/apply-form'/.test(sp) &&
    /from = isAgent \? 'agent' : 'sp'/.test(sp) && /newApply/.test(sp));
  ok('S2 页内表单整体移除（无新建申请 Panel / 申请说明 textarea / submit 函数 / 区域状态）',
    !/spWayTitle/.test(sp) && !/<Input\.TextArea/.test(sp) && !/async function submit\(/.test(sp) &&
    !/setProvinceId/.test(sp) && !/jsonHeaders/.test(sp));
  ok('S3 详情页保留身份卡 / 我的申请 / 提交回执',
    /identityTitle/.test(sp) && /myTitle/.test(sp) && /data-testid="apply-notice"/.test(sp));
  ok('S4 第十轮编辑重提链路零改动（/user/apply-form?edit= + from=sp + userId）',
    /\/user\/apply-form\?edit=/.test(sp) && /from=sp/.test(sp) && /userId=/.test(sp) && /encodeURIComponent/.test(sp));
  ok('S5 详情页 uid 支持 ?userId= URL 兜底（刷新不丢视察对象）',
    /useSearchParams/.test(sp) && /params\.get\('userId'\)/.test(sp));
  ok('S6 App.tsx 注册独立表单页路由 + 懒加载',
    /path="\/sp\/apply-form"/.test(app) && /import\('\.\/pages\/provider\/SpApplyForm'\)/.test(app));
  ok('S7 表单页按业务类型分区（JOIN 目标代理商 / JOIN_CONSOLE 管理总台说明 / SETTLE 代理辖区，同一条件分流）',
    /sp-apply-target-block/.test(sf) && /sp-apply-region-block/.test(sf) && /sp-apply-console-block/.test(sf) &&
    /\{isConsoleJoin \? \(/.test(sf) && /\) : isJoin \? \(/.test(sf) &&
    (sf.match(/sp-apply-target-block/g) ?? []).length === 1);
  ok('S8 表单页三板块：业务申请表单 / 主体资质材料 / 申请说明',
    /A\('formTitle', '业务申请表单'\)/.test(sf) && /panel-identity-material/.test(sf) &&
    /A\('reasonTitle', '申请说明'\)/.test(sf) && /panel-apply-type/.test(sf));
  ok('S9 三张单选卡（加入代理商团队 / 加入管理总台团队 / 成为代理商），无申请层次卡',
    /role="radio"/.test(sf) && /apply-radio-JOIN/.test(sf) && /apply-radio-SETTLE/.test(sf) &&
    /apply-radio-JOIN_CONSOLE/.test(sf) &&
    !/apply-radio-PROVIDER/.test(sf) && !/apply-radio-AGENT/.test(sf) &&
    /mode\.joinAgent/.test(sf) && /mode\.joinConsole/.test(sf) && /mode\.settleAgent/.test(sf));
  ok('S10 操作提示三行文案与效果图逐字一致',
    /apply-operation-tip/.test(sf) &&
    ['由辖区代理商审核，审批通过后获得团队员工身份', '由管理总台审核',
      '成为代理商除了提交身份认证资料外，还需要营业执照等主体资质'].every((s) => sf.includes(s)));
  ok('S11 目标代理商：检索 + 匹配团队数 + 团队下拉，候选恒 AGENT 层',
    /spTargetSearch/.test(sf) && /sp-apply-target-count/.test(sf) &&
    /user\/join-targets\?orgType=AGENT/.test(sf));
  ok('S12 代理辖区：三级联动 + 深度 ≥3 校验',
    /sp-apply-region-province/.test(sf) && /sp-apply-region-city/.test(sf) &&
    /sp-apply-region-district/.test(sf) && /regionDepth < 3/.test(sf));
  ok('S13 主体资质材料：dashboard.profile 回填 + 9 字段 + 共享证件框 + 附件',
    /readIdentityMaterial\(profile\)/.test(sf) && /toIdentityMaterialInput/.test(sf) &&
    expectFields.every((f) => sf.includes(f)) && /CertPhotoBox/.test(sf) && /attachments/.test(sf));
  const settleIdx = sf.indexOf("kind: 'agent'");
  const identityIdx = sf.indexOf('identity: toIdentityMaterialInput(identity)');
  ok('S14 提交契约：JOIN 不传 identity；SETTLE 传 identity + attachments + kind=agent',
    /isConsoleJoin \? 'CONSOLE' : 'AGENT'/.test(sf) && settleIdx > 0 && identityIdx > settleIdx &&
    (sf.match(/identity: toIdentityMaterialInput\(identity\)/g) ?? []).length === 1 &&
    /attachments,/.test(sf) && /serviceScopes: \[\] as string\[\]/.test(sf),
    `settleIdx=${settleIdx} identityIdx=${identityIdx}`);
  ok('S15 回跳 /sp/qualification-apply + state.toast + ?edit= 转回第十轮编辑页',
    /const returnTo = '\/sp\/qualification-apply'/.test(sf) && /state: \{ toast:/.test(sf) &&
    /params\.get\('edit'\)/.test(sf) && /\/user\/apply-form\$\{location\.search\}/.test(sf));
  ok('S16 web 端与运营端用户视角表单基准零改动（材料面板显示条件仅新增代理商新建守卫）',
    /navigate\('\/user\/apply-form'\)/.test(ua) && /navigate\(`\/user\/apply-form\?edit=/.test(webA) &&
    /showMaterialPanel = !isAgentNewApply && \(!isJoin/.test(uf) && /showMaterialPanel = !isJoin/.test(webF) &&
    /<Panel title=\{A\('material\.title', '主体资质材料'\)\} testId="apply-material-panel">/.test(uf));
  ok('S17 三端「加入管理总台」契约：CONSOLE 虚拟团队 + 专属文案 + 代理商新建收敛',
    // web：申请层次 CONSOLE 单选 + orgType=CONSOLE + 操作提示含管理总台
    /apply-radio-CONSOLE/.test(webF) && /isConsoleJoin \? 'CONSOLE' : layer/.test(webF) &&
    /服务商 \/ 代理商 \/ 管理总台团队/.test(webF) &&
    // 服务商视角：JOIN_CONSOLE 卡 + spTipConsole + 无团队字段
    /JOIN_CONSOLE/.test(sf) && /spTipConsole/.test(sf) && /sp-apply-console-block/.test(sf) &&
    // 代理商视角：isAgentNewApply 收敛为唯一加入管理总台卡 + 专属提示
    /isAgentNewApply/.test(uf) && /apply-radio-JOIN_CONSOLE/.test(uf) && /agentConsoleTip/.test(uf));

  // ───────── U1 服务商独立工作台 ─────────
  console.log('\n===== U1 服务商独立工作台（SP 自助） =====');
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none'],
  });
  const ctxSp = await browser.createBrowserContext();
  const pageSp = await ctxSp.newPage();
  await pageSp.setViewport({ width: 1440, height: 1000 });
  const errorsSp = [];
  pageSp.on('pageerror', (e) => errorsSp.push(e.message.slice(0, 200)));
  ok('U1-1 SP 阿迪力登录运营端成功', await loginAs(pageSp, SP_PHONE, SP_PWD), pageSp.url());

  await pageSp.goto(`${ADMIN}/sp/qualification-apply`, { waitUntil: 'networkidle2', timeout: 60000 });
  await wait(2200);
  const detailState = await pageSp.evaluate(() => ({
    btn: document.querySelector('[data-testid="apply-new-btn"]')?.innerText.trim() || '',
    body: document.body.innerText || '',
  }));
  // 「我的申请」表格表头本身有「申请类型」列，故只断言表单专属字段 / 提交按钮不出现在详情页
  ok('U1-2 详情页页头为「新建业务申请」且不再有页内表单',
    detailState.btn === '新建业务申请' && !/目标代理商|代理辖区|提交申请|申请方式/.test(detailState.body),
    `btn=${detailState.btn}`);
  await pageSp.evaluate(() => document.querySelector('[data-testid="apply-new-btn"]')?.click());
  await pageSp.waitForFunction(() => location.pathname === '/sp/apply-form', { timeout: 20000 });
  await pageSp.waitForSelector('[data-testid="panel-identity-material"]', { timeout: 20000 });
  await wait(1200);
  let s = await readForm(pageSp);
  ok('U1-3 落到独立表单页且带 from=sp', /\/sp\/apply-form\?from=sp/.test(s.url), s.url);
  ok('U1-4 三板块与效果图一致（业务申请表单 / 主体资质材料 / 申请说明）',
    s.typeHeader === '业务申请表单' && s.headers.includes('主体资质材料') && s.headers.includes('申请说明') &&
    s.hasTextarea && s.submit === '提交申请',
    `headers=${JSON.stringify(s.headers)} submit=${s.submit}`);
  ok('U1-5 默认「加入代理商团队」：目标代理商区可见、代理辖区区隐藏',
    s.radios.find((r) => r.id === 'apply-radio-JOIN')?.checked === true &&
    s.radios.find((r) => r.id === 'apply-radio-SETTLE')?.checked === false &&
    s.hasTarget && !s.hasRegion && s.regionSelects === 0 && /匹配团队/.test(s.targetCount),
    `radios=${JSON.stringify(s.radios.map((r) => [r.id, r.checked]))} target=${s.hasTarget} region=${s.hasRegion}`);
  ok('U1-6 操作提示三行 + 主体资质材料 7 字段 + 双证件框',
    /操作提示/.test(s.tip) && /加入代理商团队/.test(s.tip) && /营业执照/.test(s.tip) &&
    s.material && JSON.stringify(s.materialFields) === JSON.stringify(expectFields) && s.certBoxes === 2,
    `fields=${s.materialFields.join(',')} cert=${s.certBoxes}`);
  await pageSp.screenshot({ path: `${ROOT}/shots/sp-apply-form-join-sp.png`, fullPage: true });
  ok('U1-7 截图 shots/sp-apply-form-join-sp.png 已生成', existsSync(`${ROOT}/shots/sp-apply-form-join-sp.png`));

  await pageSp.evaluate(() => document.querySelector('[data-testid="apply-radio-SETTLE"]')?.click());
  await wait(600);
  s = await readForm(pageSp);
  ok('U1-8 切「成为代理商」：代理辖区三级联动出现、目标代理商区隐藏、材料/说明仍在',
    s.radios.find((r) => r.id === 'apply-radio-SETTLE')?.checked === true &&
    s.hasRegion && !s.hasTarget && s.regionSelects === 3 && s.material && s.hasTextarea,
    `region=${s.hasRegion} selects=${s.regionSelects} target=${s.hasTarget}`);
  await pageSp.screenshot({ path: `${ROOT}/shots/sp-apply-form-settle-sp.png`, fullPage: true });
  ok('U1-9 截图 shots/sp-apply-form-settle-sp.png 已生成', existsSync(`${ROOT}/shots/sp-apply-form-settle-sp.png`));

  // 空表单提交 → 校验汇总（验证交互；不写入 DB）
  await pageSp.evaluate(() => document.querySelector('[data-testid="apply-submit-btn"]')?.click());
  await wait(700);
  s = await readForm(pageSp);
  ok('U1-10 空表单提交触发逐字段校验汇总（未产生提交）',
    /必填内容未填写/.test(s.error) && /\/sp\/apply-form/.test(s.url), `error=${s.error.slice(0, 60)}`);
  // 取消返回 → 回详情页
  await pageSp.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => /取消返回/.test(x.innerText || ''));
    b?.click();
  });
  await wait(1600);
  ok('U1-11 「取消返回」回到服务商资格申请详情页', /\/sp\/qualification-apply/.test(pageSp.url()), pageSp.url());
  ok('U1-12 SP 相位无页面脚本错误', errorsSp.length === 0, errorsSp.join(' | ').slice(0, 160));

  // ───────── U2 运营端服务商视角（ADMIN 切视角 + 对象检索） ─────────
  console.log('\n===== U2 运营端服务商视角（超级管理员） =====');
  const ctxAdm = await browser.createBrowserContext();
  const pageAdm = await ctxAdm.newPage();
  await pageAdm.setViewport({ width: 1440, height: 1000 });
  const errorsAdm = [];
  pageAdm.on('pageerror', (e) => errorsAdm.push(e.message.slice(0, 200)));
  ok('U2-1 超级管理员登录运营端成功', await loginAs(pageAdm, ADMIN_PHONE, ADMIN_PWD), pageAdm.url());
  const switched = await pageAdm.evaluate(() => {
    const b = [...document.querySelectorAll('header button')].find((x) => x.innerText.trim() === '服务商视角');
    if (!b) return false;
    b.click();
    return true;
  });
  await wait(2400);
  ok('U2-2 已切到服务商视角', switched);
  const pick = await selectSubject(pageAdm, SP_PHONE);
  ok('U2-3 对象视角选中阿迪力（13909999999）', pick.ok, pick.label || pick.why);
  // 🔴 必须 SPA 内点菜单，不能 goto 整页刷新（objectScope 只存在 React state，刷新即丢失）
  const entered = await pageAdm.evaluate(() => {
    const item = document.querySelector('[data-menu="sp/qualification-apply"]');
    if (!item) return false;
    item.click();
    return true;
  });
  ok('U2-3b 侧栏进入服务商视角「资格申请」', entered);
  await wait(3200);
  const adminDetail = await pageAdm.evaluate(() => ({
    btn: !!document.querySelector('[data-testid="apply-new-btn"]'),
    body: document.body.innerText || '',
  }));
  ok('U2-4 服务商视角详情页同为「新建业务申请」入口（无页内表单）',
    adminDetail.btn && !/目标代理商|代理辖区|提交申请|申请方式/.test(adminDetail.body));
  await pageAdm.evaluate(() => document.querySelector('[data-testid="apply-new-btn"]')?.click());
  await pageAdm.waitForFunction(() => location.pathname === '/sp/apply-form', { timeout: 20000 });
  await pageAdm.waitForSelector('[data-testid="panel-identity-material"]', { timeout: 20000 });
  await wait(1200);
  const sa = await readForm(pageAdm);
  ok('U2-5 深链固化视察对象 userId 与来源 from=sp',
    /from=sp/.test(sa.url) && sa.url.includes('cmuyzp8ib000288l58diz5i0k'), sa.url);
  ok('U2-6 服务商视角表单与独立工作台同布局（JOIN 默认 + 三板块 + 材料字段）',
    sa.typeHeader === '业务申请表单' && sa.hasTarget && !sa.hasRegion &&
    sa.headers.includes('主体资质材料') && sa.headers.includes('申请说明') &&
    JSON.stringify(sa.materialFields) === JSON.stringify(expectFields) && sa.certBoxes === 2,
    `target=${sa.hasTarget} region=${sa.hasRegion} fields=${sa.materialFields.length}`);
  await pageAdm.screenshot({ path: `${ROOT}/shots/sp-apply-form-join-admin.png`, fullPage: true });
  ok('U2-7 截图 shots/sp-apply-form-join-admin.png 已生成', existsSync(`${ROOT}/shots/sp-apply-form-join-admin.png`));
  await pageAdm.evaluate(() => document.querySelector('[data-testid="apply-radio-SETTLE"]')?.click());
  await wait(600);
  const sa2 = await readForm(pageAdm);
  ok('U2-8 服务商视角切「成为代理商」同样显示代理辖区三级联动',
    sa2.hasRegion && !sa2.hasTarget && sa2.regionSelects === 3,
    `region=${sa2.hasRegion} selects=${sa2.regionSelects}`);
  await pageAdm.screenshot({ path: `${ROOT}/shots/sp-apply-form-settle-admin.png`, fullPage: true });
  ok('U2-9 截图 shots/sp-apply-form-settle-admin.png 已生成', existsSync(`${ROOT}/shots/sp-apply-form-settle-admin.png`));
  ok('U2-10 ADMIN 相位无页面脚本错误', errorsAdm.length === 0, errorsAdm.join(' | ').slice(0, 160));

  // ───────── U3 真实提交链路（临时单，finally 清理） ─────────
  console.log('\n===== U3 真实提交链路（JOIN 临时单） =====');
  const clearedBefore = await cleanup();
  console.log(`  [cleanup] 提交前清理历史临时单 ${clearedBefore} 张`);
  await pageSp.goto(`${ADMIN}/sp/apply-form?from=sp`, { waitUntil: 'networkidle2', timeout: 60000 });
  await pageSp.waitForSelector('[data-testid="sp-apply-target-select"]', { timeout: 20000 });
  await wait(900);
  // 展开团队下拉并选中真实 AGENT 团队（数据来自 /user/join-targets）
  const pickedTeam = await (async () => {
    // rc-select 靠 mousedown 展开：必须用 Puppeteer 真实鼠标事件，DOM .click() 不生效
    await pageSp.click('[data-testid="sp-apply-target-select"] .ant-select-selector');
    try {
      await pageSp.waitForSelector('.ant-select-item-option', { timeout: 15000 });
    } catch {
      return { ok: false, why: '候选下拉未出现' };
    }
    const opts = await pageSp.$$('.ant-select-item-option');
    const labels = [];
    for (const o of opts) labels.push((await o.evaluate((n) => n.innerText.trim())) || '');
    if (!labels.length) return { ok: false, why: '候选为空' };
    const hit = labels.findIndex((x) => x.includes(TARGET_TEAM));
    const chosen = hit >= 0 ? hit : 0;
    await opts[chosen].evaluate((n) => { n.scrollIntoView({ block: 'center' }); n.click(); });
    return { ok: true, label: labels[chosen], all: labels.slice(0, 5) };
  })();
  ok('U3-1 目标代理商下拉可选中真实 AGENT 团队', pickedTeam.ok,
    `${pickedTeam.label || pickedTeam.why} | 候选样例=${JSON.stringify(pickedTeam.all ?? [])}`);
  await pageSp.evaluate((text) => {
    const ta = document.querySelector('textarea');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, text);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }, E2E_REASON);
  await wait(300);
  await pageSp.evaluate(() => document.querySelector('[data-testid="apply-submit-btn"]')?.click());
  try {
    await pageSp.waitForFunction(() => location.pathname === '/sp/qualification-apply', { timeout: 25000 });
  } catch { /* 下面用 URL + 错误文本如实断言 */ }
  await wait(1200);
  const after = await pageSp.evaluate(() => ({
    url: location.href,
    notice: document.querySelector('[data-testid="apply-notice"]')?.innerText.trim() || '',
    error: document.querySelector('[data-testid="sp-apply-error"]')?.innerText.trim() || '',
    body: document.body.innerText || '',
  }));
  ok('U3-2 提交成功回到「资格申请」详情页并出内联回执',
    /\/sp\/qualification-apply/.test(after.url) && /申请已提交|等待审批/.test(after.notice),
    `url=${after.url} notice=${after.notice.slice(0, 60)} err=${after.error.slice(0, 80)}`);
  const created = await prisma.teamJoinApplication.findFirst({
    where: { reason: E2E_REASON },
    orderBy: { createdAt: 'desc' },
    select: { id: true, orgType: true, orgId: true, status: true, userId: true },
  });
  const orgRow = created
    ? await prisma.user.findFirst({ where: { id: created.orgId }, select: { id: true, role: true, status: true } })
    : null;
  ok('U3-3 真实写库：JOIN 单落在 AGENT 层 / 真实代理商团队 / PENDING',
    !!created && created.orgType === 'AGENT' && created.status === 'PENDING' && orgRow?.role === 'AGENT',
    `${JSON.stringify(created)} org=${JSON.stringify(orgRow)}`);
  await pageSp.screenshot({ path: `${ROOT}/shots/sp-apply-form-submitted.png`, fullPage: true });
  ok('U3-4 截图 shots/sp-apply-form-submitted.png 已生成', existsSync(`${ROOT}/shots/sp-apply-form-submitted.png`));
} catch (e) {
  console.log('VERIFY EXCEPTION:', e?.stack || e?.message || e);
  ok('X 脚本执行无异常', false, e?.message || '');
} finally {
  await closeBrowser();
  console.log('\n===== 清理临时数据 =====');
  const n = await cleanup();
  const leftovers = await prisma.teamJoinApplication.count({ where: { reason: E2E_REASON } });
  ok('C1 临时 JOIN 申请单与镜像工单已全部清理', leftovers === 0, `cleaned=${n} left=${leftovers}`);
  const real = await prisma.teamJoinApplication.findUnique({ where: { id: 'cmvsa18as002ewjfwnh0x73lt' } });
  ok('C2 真实业务单 JA-20261028-73LT 状态未被改动', real?.status === 'WITHDRAWN', `status=${real?.status}`);
  await prisma.$disconnect();
}

const passed = results.filter((r) => r.pass).length;
const total = results.length;
console.log(`\n===== ${passed}/${total} PASS =====`);
process.exitCode = passed === total ? 0 : 1;
