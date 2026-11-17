/**
 * 第九轮验收：运营端服务商工作台「资格申请」→「编辑并重新提交」缺陷修复。
 *
 * 验证场景：服务商 阿迪力（13909999999 / dev123456）名下 JA-20261028-73LT（WITHDRAWN）。
 * 修复前：按钮只弹「编辑并重新提交请在 web 端「资格申请」页操作」；且纵深看，
 *   后端 JOIN resubmit 的「当前角色须为 USER」门槛、SETTLE resubmit 的 @Roles 漏
 *   SERVICE_PROVIDER，会让运营端侧账号即便进了表单也被 400 / 403 挡住。
 *
 * 三段验证：
 *   S 静态断言 —— 两端 + 后端四处改动落地，且 web 端原有契约零改动。
 *   A 真实 API  —— SP 登录复现；两条 resubmit 端点角色守卫放行；
 *                  用临时 WITHDRAWN 单做一次完整就地重提，验证沿用单号、状态回 PENDING。
 *   U 真实 UI  —— SP 登录运营端 → /user/apply → 点 JA-20261028-73LT 的
 *                  「编辑并重新提交」→ 不再出现 web 提示 → 落表单页并逐字段回填；
 *                  再用另一张临时单走完「重新提交」提交链路，验证回执。
 *
 * 🔴 数据安全：真实业务单 JA-20261028-73LT 只读不写；所有会改状态的提交都用临时单，
 *    脚本在 finally 中按 bizId 清理镜像单（含参与方 / 流转记录）与临时申请单，幂等可重跑。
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
const TARGET_CODE = 'JA-20261028-73LT';
const ORG_ID = 'e2e_sp_wlmq_photo'; // 真实存在的 SERVICE_PROVIDER / ACTIVE 目标团队
const REGION_PATH = '65/6501/650103';
const REGION_LABEL = '新疆维吾尔自治区 / 乌鲁木齐市 / 沙依巴克区';

const results = [];
const ok = (name, cond, detail = '') => {
  results.push({ name, pass: !!cond, detail });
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

const prisma = new PrismaClient();
/** 待清理队列；A 段临时单用完后会提前清空，避免它停在 PENDING 触发 UI 临时单的去重 */
const tempIds = [];
/** 全程创建过的临时单（供收尾核验无残留） */
const allTempIds = [];

/** 造一张临时 WITHDRAWN 加入申请（不改真实单） */
async function makeTemp(userId, tag) {
  const row = await prisma.teamJoinApplication.create({
    data: {
      userId,
      orgType: 'PROVIDER',
      orgId: ORG_ID,
      regionPath: REGION_PATH,
      regionLabel: REGION_LABEL,
      reason: `E2E 重提验证 ${tag}`,
      status: 'WITHDRAWN',
      applicantRoleAtSubmission: 'USER',
    },
  });
  tempIds.push(row.id);
  allTempIds.push(row.id);
  return row;
}

/** 幂等清理：镜像单子表 → 镜像单 → 流转留痕 → 临时申请单 */
async function cleanup() {
  for (const id of tempIds.splice(0, tempIds.length)) {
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
}

let browser;
try {
  // ───────── S 静态断言 ─────────
  console.log('===== S 静态断言 =====');
  const ua = read('apps/admin/src/pages/user/UserApply.tsx');
  ok('S1 详情页不再弹跨端引导提示（旧占位实现已移除）',
    !/editResubmitHint|编辑并重新提交请在/.test(ua) && !/message\.info\(A\('editResubmitHint'/.test(ua));
  ok('S2 详情页按钮改为 ?edit=&kind= 深链',
    /user\/apply-form\?edit=/.test(ua) && /kind=/.test(ua) && /row\.kind/.test(ua));

  const uf = read('apps/admin/src/pages/user/UserApplyForm.tsx');
  ok('S3 表单页读 ?edit/&kind 且含可编辑状态守卫',
    /useSearchParams/.test(uf) && /params\.get\('edit'\)/.test(uf) && /EDITABLE_STATUSES/.test(uf));
  ok('S4 表单页提交走原单 /resubmit（不新建申请）',
    /\$\{base\}\/\$\{editingId\}\/resubmit/.test(uf));
  ok('S5 编辑重提保留原区域 / 原团队兜底 / 区域反查',
    /fallbackRegion/.test(uf) && /targetFallback/.test(uf) && /resolveRegionByPath/.test(uf));
  ok('S6 编辑期锁定申请类型且回显原单号 / 切换按钮文案',
    /apply-radio-JOIN'\,\s*!!editingId/.test(uf) && /apply-edit-notice/.test(uf) && /A\('resubmit', '重新提交'\)/.test(uf));

  const ctl = read('apps/server/src/console/user-console.controller.ts');
  const settleBlock = ctl.slice(ctl.indexOf("@Post('qualifications/:id/resubmit')"), ctl.indexOf("@Post('qualifications/:id/resubmit')") + 260);
  ok('S7 SETTLE resubmit 的 @Roles 补 SERVICE_PROVIDER',
    /@Roles\('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER'\)/.test(settleBlock));
  const joinBlock = ctl.slice(ctl.indexOf("async resubmitJoinApplication("), ctl.indexOf("async resubmitJoinApplication(") + 900);
  ok('S8 JOIN resubmit 不再用当前角色拦截就地重提',
    !/target\.role\s*!==\s*'USER'/.test(joinBlock) && /await this\.resolveTarget\(uid, req\.user\)/.test(joinBlock));

  const webApply = read('apps/web/src/user/Apply.tsx');
  const webForm = read('apps/web/src/user/ApplyForm.tsx');
  ok('S9 web 端按钮跳转逻辑零改动（原有逻辑不受影响）',
    /navigate\(`\/user\/apply-form\?edit=/.test(webApply));
  ok('S10 web 端表单仍走 /resubmit 契约',
    /\/api\/user\/join-applications\/\$\{editingId\}\/resubmit/.test(webForm) &&
    /\/api\/user\/qualifications\/\$\{editingId\}\/resubmit/.test(webForm));

  // ───────── A 真实 API ─────────
  console.log('\n===== A 真实 API 断言 =====');
  const login = await api('POST', '/auth/login', { account: SP_PHONE, password: SP_PWD, type: 'phone' });
  const token = login.json?.accessToken;
  const spId = login.json?.user?.id;
  ok('A1 服务商阿迪力登录运营端成功', login.status === 200 && !!token && login.json?.user?.role === 'SERVICE_PROVIDER',
    `role=${login.json?.user?.role}`);
  if (!token) throw new Error('SP 登录失败，后续 API 断言无法执行');

  const list = await api('GET', '/user/join-applications', null, token);
  const target = (list.json || []).find((x) => x.code === TARGET_CODE);
  ok('A2 我的申请含 JA-20261028-73LT 且为 WITHDRAWN（可编辑重提）',
    !!target && target.status === 'WITHDRAWN', `status=${target?.status}`);

  const detail = await api('GET', `/user/join-applications/${target?.id}`, null, token);
  ok('A3 原单详情可加载且带团队名 / 区域（回填数据源可用）',
    detail.status === 200 && !!detail.json?.orgName && !!detail.json?.regionPath,
    `orgName=${detail.json?.orgName} regionPath=${detail.json?.regionPath}`);

  // 角色守卫探测：故意用不存在的 id / orgId，只看是否被 403 / 「当前身份不支持」挡住（不改 DB）
  const qualProbe = await api('POST', '/user/qualifications/__e2e_nonexistent__/resubmit', { userId: spId, reason: 'x' }, token);
  ok('A4 SETTLE resubmit 对 SP 不再 403（已放行到业务校验）',
    qualProbe.status !== 403 && qualProbe.status !== 401, `status=${qualProbe.status} msg=${qualProbe.json?.message}`);
  const joinProbe = await api('POST', `/user/join-applications/${target?.id}/resubmit`,
    { userId: spId, orgType: 'PROVIDER', orgId: '__e2e_nonexistent__', reason: target?.reason }, token);
  ok('A5 JOIN resubmit 对 SP 不再报「当前身份不支持加入团队」',
    joinProbe.status !== 403 && !/当前身份不支持加入团队/.test(joinProbe.json?.message || ''),
    `status=${joinProbe.status} msg=${joinProbe.json?.message}`);

  // 完整就地重提：用临时单，验证「沿用单号 + 状态回 PENDING」
  const tempApi = await makeTemp(spId, 'API');
  const resubmit = await api('POST', `/user/join-applications/${tempApi.id}/resubmit`,
    {
      userId: spId,
      orgType: 'PROVIDER',
      orgId: ORG_ID,
      regionPath: REGION_PATH,
      regionLabel: REGION_LABEL,
      reason: 'E2E 重提验证 API（已修改）',
    }, token);
  const afterApi = await prisma.teamJoinApplication.findUnique({ where: { id: tempApi.id } });
  ok('A6 临时单就地重提成功（200/201，状态回 PENDING）',
    (resubmit.status === 200 || resubmit.status === 201) && afterApi?.status === 'PENDING',
    `status=${resubmit.status} dbStatus=${afterApi?.status}`);
  ok('A7 重提沿用原单（不新建、单号按原 id 推导）',
    resubmit.json?.id === tempApi.id && !resubmit.json?.duplicated,
    `id=${resubmit.json?.id} duplicated=${resubmit.json?.duplicated}`);
  ok('A8 修改后的申请说明已落库', afterApi?.reason === 'E2E 重提验证 API（已修改）', `reason=${afterApi?.reason}`);

  // 🔴 A 段临时单使命完成：立即清理。若让它停在 PENDING，U 段临时单因同 userId/同 orgId
  //    会命中后端「同一团队已有在途申请」幂等去重（decorateJoin.dup），被误判为重复提交。
  await cleanup();
  const tempUi = await makeTemp(spId, 'UI');
  console.log(`  [temp] API=${tempApi.id}（已清理） UI=${tempUi.id}`);

  // ───────── U 真实 UI ─────────
  console.log('\n===== U 真实 UI 断言 =====');
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none'],
  });
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 1440, height: 960 });
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message.slice(0, 160)));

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

  await page.goto(`${ADMIN}/user/apply`, { waitUntil: 'networkidle2', timeout: 60000 });
  await wait(2200);
  const listText = await page.evaluate(() => document.body.innerText || '');
  ok('U1 运营端服务商「资格申请」列表含 JA-20261028-73LT', listText.includes(TARGET_CODE));

  const clickInfo = await page.evaluate((code) => {
    const tr = [...document.querySelectorAll('tr')].find((r) => (r.innerText || '').includes(code));
    if (!tr) return { ok: false, why: 'row not found' };
    const btn = [...tr.querySelectorAll('button')].find((b) => /编辑并重新提交/.test(b.innerText || ''));
    if (!btn) return { ok: false, why: 'button not found' };
    const disabled = !!btn.disabled;
    if (!disabled) btn.click();
    return { ok: !disabled, why: disabled ? 'button disabled' : '' };
  }, TARGET_CODE);
  ok('U2 该记录的「编辑并重新提交」按钮可点击', clickInfo.ok, clickInfo.why);
  await wait(2600);

  const urlAfter = page.url();
  ok('U3 点击进入运营端表单页并带 edit/kind 参数',
    /\/user\/apply-form\?edit=/.test(urlAfter) && /kind=JOIN/.test(urlAfter), urlAfter);

  const bodyText = await page.evaluate(() => document.body.innerText || '');
  ok('U4 不再触发「请在 web 端「资格申请」页操作」提示',
    !/请在 web 端|编辑并重新提交请在/.test(bodyText));

  const formState = await page.evaluate(() => {
    const notice = document.querySelector('[data-testid="apply-edit-notice-text"]');
    const ta = document.querySelector('textarea');
    const radios = [...document.querySelectorAll('[role="radio"]')].map((r) => ({
      id: r.getAttribute('data-testid'),
      checked: r.getAttribute('aria-checked'),
      disabled: !!r.disabled,
    }));
    const submitBtn = document.querySelector('[data-testid="apply-submit-btn"]');
    // 归属团队是第 4 个 antd Select（前三个为省 / 市 / 区县）；合并全部选中项文本便于断言
    const teamText = [...document.querySelectorAll('[data-testid="panel-apply-type"] .ant-select-selection-item')]
      .map((x) => x.innerText || '').join(' | ');
    const err = document.querySelector('[data-testid="apply-edit-error"]');
    return {
      notice: notice ? notice.innerText : '',
      reason: ta ? ta.value : '',
      radios,
      submitText: submitBtn ? submitBtn.innerText : '',
      submitDisabled: submitBtn ? !!submitBtn.disabled : null,
      teamText,
      error: err ? err.innerText : '',
      body: document.body.innerText || '',
    };
  });
  ok('U5 表单显示「沿用原单号、不新建」提示条且绑定 JA-20261028-73LT',
    formState.notice.includes(TARGET_CODE) && /不新建申请/.test(formState.notice),
    formState.notice.slice(0, 120));
  ok('U6 申请说明按原单回填「新房布置」', formState.reason === '新房布置', `reason=${formState.reason}`);
  ok('U7 申请类型回填为「加入」且编辑期锁定',
    formState.radios.find((r) => r.id === 'apply-radio-JOIN')?.checked === 'true' &&
    formState.radios.filter((r) => /apply-radio-(JOIN|SETTLE)/.test(r.id || '')).every((r) => r.disabled),
    JSON.stringify(formState.radios));
  ok('U8 归属团队回填原团队（下拉含古丽娜尔·艾山）',
    /古丽娜尔/.test(formState.teamText), `select=${formState.teamText}`);
  ok('U9 原单加载无错误且提交按钮显示「重新提交」并可用',
    !formState.error && /重新提交/.test(formState.submitText) && formState.submitDisabled === false,
    `text=${formState.submitText} disabled=${formState.submitDisabled} err=${formState.error}`);

  await page.screenshot({ path: `${ROOT}/shots/admin-sp-resubmit-form.png`, fullPage: true });
  ok('U10 截图 shots/admin-sp-resubmit-form.png 已生成', existsSync(`${ROOT}/shots/admin-sp-resubmit-form.png`));

  // 完整提交链路：用临时单在真实 UI 点「重新提交」，验证回到列表并出回执
  await page.goto(`${ADMIN}/user/apply-form?edit=${tempUi.id}&kind=JOIN`, { waitUntil: 'networkidle2', timeout: 60000 });
  await wait(2400);
  const uiSubmit = await page.evaluate(() => {
    const btn = document.querySelector('[data-testid="apply-submit-btn"]');
    if (!btn || btn.disabled) return { ok: false, why: btn ? 'disabled' : 'not found' };
    btn.click();
    return { ok: true };
  });
  ok('U11 临时单在运营端表单可直接点击「重新提交」', uiSubmit.ok, uiSubmit.why || '');
  await wait(3200);
  const afterSubmitUrl = page.url();
  const afterSubmitText = await page.evaluate(() => document.body.innerText || '');
  const tempUiRow = await prisma.teamJoinApplication.findUnique({ where: { id: tempUi.id } });
  ok('U12 提交后回到「我的申请」列表并出重提回执',
    /\/user\/apply$/.test(afterSubmitUrl) && /已重新提交|等待审核/.test(afterSubmitText),
    `url=${afterSubmitUrl} toast=${(afterSubmitText.match(/已重新提交[^\n]*/) || [''])[0].slice(0, 60)}`);
  ok('U13 运营端提交真实写库（临时单状态回 PENDING）', tempUiRow?.status === 'PENDING',
    `dbStatus=${tempUiRow?.status}`);
  await page.screenshot({ path: `${ROOT}/shots/admin-sp-resubmit-success.png`, fullPage: true });
  ok('U14 截图 shots/admin-sp-resubmit-success.png 已生成', existsSync(`${ROOT}/shots/admin-sp-resubmit-success.png`));
} catch (e) {
  console.log('VERIFY EXCEPTION:', e?.stack || e?.message || e);
  ok('X 脚本执行无异常', false, e?.message || '');
} finally {
  if (browser) { try { await browser.close(); } catch {} }
  console.log('\n===== 清理临时数据 =====');
  await cleanup();
  const leftovers = [];
  for (const id of allTempIds) {
    const a = await prisma.teamJoinApplication.findUnique({ where: { id } });
    const t = await prisma.flowTicket.findMany({ where: { bizId: id }, select: { id: true } });
    if (a || t.length) leftovers.push(id);
  }
  ok('C1 临时申请单与镜像单已全部清理', leftovers.length === 0, `left=${leftovers.join(',')}`);
  // 真实业务单保持不变（只读验证，不允许被本脚本改写）
  const real = await prisma.teamJoinApplication.findUnique({ where: { id: 'cmvsa18as002ewjfwnh0x73lt' } });
  ok('C2 真实业务单 JA-20261028-73LT 状态未被改动', real?.status === 'WITHDRAWN', `status=${real?.status}`);
  await prisma.$disconnect();
}

const passed = results.filter((r) => r.pass).length;
const total = results.length;
console.log(`\n===== ${passed}/${total} PASS =====`);
process.exit(passed === total ? 0 : 1);
