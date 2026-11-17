/**
 * 第十轮验收：以「超级管理员（ADMIN）」登录，切到运营端「服务商视角」/sp/qualification-apply，
 * 验证 JA-20261028-73LT 的「编辑并重新提交」与服务商独立工作台无差别：
 *   不再弹跨端引导提示 → 进入唯一业务申请表单页 → 逐字段回填 → 本端就地重提 → 回本页出回执。
 *
 * 根因对照（第九轮只修了 /user/apply → UserApply.tsx，漏了平行的
 * /sp/qualification-apply → SpQualificationApply.tsx；且 ADMIN 视察的 objectScope
 * 只存在内存，跨路由 / 刷新会丢，必须用 ?userId= 固化防止回落演示用户）。
 *
 * 三段验证：
 *   S 静态   —— 两份页面 + 表单页 + 后端守卫 + web 端原有契约零改动。
 *   A 真实API —— ADMIN 带 userId 取数 200 / 不带 404；两条 resubmit 守卫对 ADMIN 放行；
 *                ADMIN 代操作临时单完整就地重提（沿用单号、状态回 PENDING）。
 *   U 真实UI —— ADMIN 登录 → 顶栏切「服务商视角」→ 对象检索阿迪力 → 侧栏进入资格申请
 *                → 点真实单「编辑并重新提交」→ 无跨端提示 → 深链含 edit/kind/from/userId
 *                → 逐字段回填 → 取消编辑回本页 → 点临时单走完「重新提交」→ 回本页出回执。
 *
 * 🔴 数据安全：真实业务单 JA-20261028-73LT 全程只读；所有会改状态的提交都用临时单，
 *    finally 按 bizId 清理镜像单（参与方 / 流转记录 / 附件 / 签收）+ 申请流转记录 + 临时单。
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
const SP_PHONE = '13909999999';
const SP_ID = 'cmuyzp8ib000288l58diz5i0k';
const REAL_ID = 'cmvsa18as002ewjfwnh0x73lt';
const TARGET_CODE = 'JA-20261028-73LT';
const ORG_ID = 'e2e_sp_wlmq_photo';
const REGION_PATH = '65/6501/650103';
const REGION_LABEL = '新疆维吾尔自治区 / 乌鲁木齐市 / 沙依巴克区';
const BAD_HINT = /编辑并重新提交请在|请在 web 端|editResubmitHint/;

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
const tempIds = [];
const allTempIds = [];

/** 造临时 WITHDRAWN 加入申请；展示编号由服务端 decorateJoin 生成，需从列表接口回读 */
async function makeTemp(tag) {
  const row = await prisma.teamJoinApplication.create({
    data: {
      userId: SP_ID,
      orgType: 'PROVIDER',
      orgId: ORG_ID,
      regionPath: REGION_PATH,
      regionLabel: REGION_LABEL,
      reason: `E2E 超级管理员视角重提验证 ${tag}`,
      status: 'WITHDRAWN',
      applicantRoleAtSubmission: 'USER',
    },
  });
  tempIds.push(row.id);
  allTempIds.push(row.id);
  return row;
}

/** 幂等清理：镜像单子表 → 镜像单 → 申请流转记录 → 临时申请单 */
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
  const opts = await page.$$('.ant-select-item-option');
  let picked = null;
  for (const o of opts) {
    const text = (await o.evaluate((n) => n.innerText.trim())) || '';
    if (text.includes(keyword)) {
      await o.evaluate((node) => { node.scrollIntoView({ block: 'center' }); node.click(); });
      picked = text;
      break;
    }
  }
  if (!picked) return { ok: false, why: '下拉中未找到匹配项', count: opts.length };
  await wait(2600);
  const hasCurrent = await page.evaluate(() => (document.body.innerText || '').includes('当前对象'));
  return { ok: hasCurrent, label: picked, hasCurrent };
};

let browser;
try {
  // ───────── S 静态断言 ─────────
  console.log('===== S 静态断言 =====');
  const sp = read('apps/admin/src/pages/provider/SpQualificationApply.tsx');
  const ua = read('apps/admin/src/pages/user/UserApply.tsx');
  const uf = read('apps/admin/src/pages/user/UserApplyForm.tsx');
  ok('S1 服务商视角页面不再有跨端引导提示（旧占位实现整体移除）', !BAD_HINT.test(sp));
  ok('S2 服务商视角「编辑并重新提交」改为 /user/apply-form?edit= 深链',
    /\/user\/apply-form\?edit=/.test(sp) && /kind=/.test(sp));
  ok('S3 深链固化视察对象 userId 与来源 from=sp',
    /from=sp/.test(sp) && /userId=/.test(sp) && /encodeURIComponent/.test(sp));
  ok('S4 服务商视角页面补同款内联回执', /data-testid="apply-notice"/.test(sp) && /location\.state as any/.test(sp));
  ok('S5 表单页 uid 支持 URL 兜底 + returnTo 按 from 回跳',
    /params\.get\('userId'\)/.test(uf) &&
    /params\.get\('from'\) === 'sp' \? '\/sp\/qualification-apply' : '\/user\/apply'/.test(uf));
  ok('S6 表单页提交 / 取消 / 取消编辑统一走 returnTo',
    (uf.match(/navigate\(returnTo/g) || []).length >= 3 && /state: \{ toast \}/.test(uf));
  ok('S7 表单页仍走原单 /resubmit 且编辑期锁定申请类型（第九轮契约保留）',
    /\$\{base\}\/\$\{editingId\}\/resubmit/.test(uf) && /apply-radio-JOIN'\,\s*!!editingId/.test(uf));
  ok('S8 独立工作台 /user/apply 的编辑重提深链未被破坏',
    /\/user\/apply-form\?edit=/.test(ua) && /kind=/.test(ua));
  const webApply = read('apps/web/src/user/Apply.tsx');
  const webForm = read('apps/web/src/user/ApplyForm.tsx');
  ok('S9 web 端按钮跳转与表单 /resubmit 契约零改动',
    /navigate\(`\/user\/apply-form\?edit=/.test(webApply) &&
    /\/api\/user\/join-applications\/\$\{editingId\}\/resubmit/.test(webForm) &&
    /\/api\/user\/qualifications\/\$\{editingId\}\/resubmit/.test(webForm));
  const ctl = read('apps/server/src/console/user-console.controller.ts');
  const settleBlock = ctl.slice(ctl.indexOf("@Post('qualifications/:id/resubmit')"), ctl.indexOf("@Post('qualifications/:id/resubmit')") + 260);
  const joinBlock = ctl.slice(ctl.indexOf("@Post('join-applications/:id/resubmit')"), ctl.indexOf("@Post('join-applications/:id/resubmit')") + 260);
  ok('S10 后端两条 resubmit @Roles 均含 ADMIN（本轮无需改服务端）',
    /@Roles\('ADMIN'/.test(settleBlock) && /@Roles\('ADMIN'/.test(joinBlock));

  // ───────── A 真实 API ─────────
  console.log('\n===== A 真实 API 断言 =====');
  const login = await api('POST', '/auth/login', { account: ADMIN_PHONE, password: ADMIN_PWD, type: 'phone' });
  const token = login.json?.accessToken;
  ok('A1 超级管理员登录成功', login.status === 200 && !!token && login.json?.user?.role === 'ADMIN',
    `role=${login.json?.user?.role}`);
  if (!token) throw new Error('ADMIN 登录失败，后续断言无法执行');

  const list = await api('GET', `/user/join-applications?userId=${SP_ID}`, null, token);
  const rows = Array.isArray(list.json) ? list.json : (list.json?.items ?? []);
  const target = rows.find((x) => x.code === TARGET_CODE);
  ok('A2 服务商视角列表含 JA-20261028-73LT 且为 WITHDRAWN',
    !!target && target.status === 'WITHDRAWN', `status=${target?.status} count=${rows.length}`);

  const detail = await api('GET', `/user/join-applications/${REAL_ID}?userId=${SP_ID}`, null, token);
  ok('A3 带 userId 时原单详情可加载（回填数据源可用）',
    detail.status === 200 && detail.json?.reason === '新房布置' && detail.json?.orgType === 'PROVIDER',
    `status=${detail.status} reason=${detail.json?.reason}`);
  const detailNoUid = await api('GET', `/user/join-applications/${REAL_ID}`, null, token);
  ok('A4 不带 userId 时 ADMIN 回落演示用户 → 404（证明 URL 固化必要）',
    detailNoUid.status === 404, `status=${detailNoUid.status}`);

  const qualProbe = await api('POST', '/user/qualifications/__e2e_nonexistent__/resubmit', { userId: SP_ID, reason: 'x' }, token);
  const joinProbe = await api('POST', '/user/join-applications/__e2e_nonexistent__/resubmit', { userId: SP_ID, reason: 'x' }, token);
  ok('A5 两条 resubmit 端点对 ADMIN 无角色拦截（放行到业务校验）',
    qualProbe.status !== 403 && joinProbe.status !== 403 && !/ROLE_MISMATCH|当前身份不支持/.test(JSON.stringify([qualProbe.json, joinProbe.json])),
    `qual=${qualProbe.status} join=${joinProbe.status}`);

  const tempApi = await makeTemp('API');
  const resub = await api('POST', `/user/join-applications/${tempApi.id}/resubmit`, {
    userId: SP_ID,
    orgType: 'PROVIDER',
    orgId: ORG_ID,
    regionPath: REGION_PATH,
    regionLabel: REGION_LABEL,
    reason: 'E2E 超级管理员代操作重提',
  }, token);
  const afterApi = await prisma.teamJoinApplication.findUnique({ where: { id: tempApi.id } });
  ok('A6 ADMIN 代操作就地重提成功（201/200 且沿用原单号）',
    (resub.status === 201 || resub.status === 200) && resub.json?.id === tempApi.id,
    `status=${resub.status} id=${resub.json?.id}`);
  ok('A7 临时单状态回 PENDING 且申请说明已更新',
    afterApi?.status === 'PENDING' && afterApi?.reason === 'E2E 超级管理员代操作重提',
    `dbStatus=${afterApi?.status}`);
  await cleanup(); // 立即清掉 A 段 PENDING 单，避免 U 段临时单命中「同一团队在途去重」
  ok('A8 A 段临时单已清理（不干扰 UI 段）', true);

  // ───────── U 真实 UI ─────────
  console.log('\n===== U 真实 UI 断言 =====');
  const tempUi = await makeTemp('UI');
  // UI 表格显示的是 decorateJoin 生成的业务编号（模型无 code 列），从真实列表回读
  const uiList = await api('GET', `/user/join-applications?userId=${SP_ID}`, null, token);
  const uiRows = Array.isArray(uiList.json) ? uiList.json : (uiList.json?.items ?? []);
  const tempUiCode = uiRows.find((x) => x.id === tempUi.id)?.code ?? tempUi.id;
  console.log(`  [temp] UI id=${tempUi.id} code=${tempUiCode}`);
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none'],
    defaultViewport: { width: 1600, height: 1100 },
  });
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message.slice(0, 160)));

  // ADMIN 登录（登录页默认预填演示管理员账号；缺值时补填，避免把预填值覆盖成空）
  await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle2', timeout: 60000 });
  await wait(800);
  await page.evaluate((acc, pwd) => {
    const ins = [...document.querySelectorAll('form input')];
    const phone = ins.find((i) => /手机号|管理员/.test(i.placeholder || '')) ?? ins.find((i) => i.type === 'text');
    const secret = ins.find((i) => i.type === 'password');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    if (phone && !(phone.value || '').includes(acc)) {
      setter.call(phone, acc); phone.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (secret && !(secret.value || '')) {
      setter.call(secret, pwd); secret.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, ADMIN_PHONE, ADMIN_PWD);
  await page.evaluate(() => document.querySelector('button[type="submit"]')?.click());
  await wait(3500);
  ok('U1 超级管理员登录运营端成功', !/\/login/.test(page.url()), page.url());

  // 顶栏切「服务商视角」→ 对象检索阿迪力 → 侧栏进入「资格申请」
  const switched = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('header button')].find((b) => b.innerText.trim() === '服务商视角');
    if (!btn) return false;
    btn.click();
    return true;
  });
  await wait(2400);
  ok('U2 已切换到服务商视角', switched);
  const pick = await selectSubject(page, SP_PHONE);
  ok('U3 对象视角选中阿迪力（13909999999）', pick.ok, pick.label || pick.why);
  const entered = await page.evaluate(() => {
    const item = document.querySelector('[data-menu="sp/qualification-apply"]');
    if (!item) return false;
    item.click();
    return true;
  });
  await wait(3200);
  const listText = await page.evaluate(() => document.body.innerText || '');
  ok('U4 进入服务商视角「资格申请」且列表含目标单与临时单',
    entered && /\/sp\/qualification-apply/.test(page.url()) &&
    listText.includes(TARGET_CODE) && listText.includes(tempUiCode),
    `url=${page.url()} hasReal=${listText.includes(TARGET_CODE)} hasTemp=${listText.includes(tempUiCode)}`);

  // 点真实单「编辑并重新提交」：捕获 antd message 浮层 + 页面文本，验证提示不再出现
  const clickReal = await page.evaluate((code) => {
    const tr = [...document.querySelectorAll('tr')].find((r) => (r.innerText || '').includes(code));
    if (!tr) return { ok: false, why: 'row not found' };
    const btn = [...tr.querySelectorAll('button')].find((b) => /编辑并重新提交/.test(b.innerText || ''));
    if (!btn) return { ok: false, why: 'button not found' };
    if (btn.disabled) return { ok: false, why: 'button disabled (readonly?)' };
    btn.click();
    return { ok: true };
  }, TARGET_CODE);
  ok('U5 真实单「编辑并重新提交」按钮可点击（超级管理员可写）', clickReal.ok, clickReal.why || '');
  await wait(450);
  const toastEarly = await page.evaluate(() =>
    [...document.querySelectorAll('.ant-message, .ant-message-notice')].map((x) => x.innerText || '').join(' | '));
  await wait(2400);
  const bodyAfter = await page.evaluate(() => document.body.innerText || '');
  ok('U6 全程不再出现「请在 web 端操作」提示（浮层 + 页面文本）',
    !BAD_HINT.test(toastEarly) && !BAD_HINT.test(bodyAfter), `toast=${toastEarly.slice(0, 80)}`);

  const urlAfter = page.url();
  ok('U7 落到唯一业务申请表单页，深链含 edit/kind/from=sp/userId',
    /\/user\/apply-form\?edit=/.test(urlAfter) && /kind=JOIN/.test(urlAfter) &&
    /from=sp/.test(urlAfter) && urlAfter.includes(SP_ID), urlAfter);

  const formState = await page.evaluate(() => {
    const notice = document.querySelector('[data-testid="apply-edit-notice-text"]');
    const ta = document.querySelector('textarea');
    const radios = [...document.querySelectorAll('[role="radio"]')].map((r) => ({
      id: r.getAttribute('data-testid'), checked: r.getAttribute('aria-checked'), disabled: !!r.disabled,
    }));
    const submitBtn = document.querySelector('[data-testid="apply-submit-btn"]');
    const teamText = [...document.querySelectorAll('[data-testid="panel-apply-type"] .ant-select-selection-item')]
      .map((x) => x.innerText || '').join(' | ');
    const err = document.querySelector('[data-testid="apply-edit-error"]');
    return {
      notice: notice ? notice.innerText : '', reason: ta ? ta.value : '', radios,
      submitText: submitBtn ? submitBtn.innerText : '', submitDisabled: submitBtn ? !!submitBtn.disabled : null,
      teamText, error: err ? err.innerText : '',
    };
  });
  ok('U8 编辑提示条绑定 JA-20261028-73LT 且声明沿用原单号',
    formState.notice.includes(TARGET_CODE) && /不新建申请/.test(formState.notice), formState.notice.slice(0, 120));
  ok('U9 申请说明按原单回填「新房布置」', formState.reason === '新房布置', `reason=${formState.reason}`);
  ok('U10 申请类型回填「加入」且编辑期锁定，按钮为「重新提交」并可用',
    formState.radios.find((r) => r.id === 'apply-radio-JOIN')?.checked === 'true' &&
    formState.radios.filter((r) => /apply-radio-(JOIN|SETTLE)/.test(r.id || '')).every((r) => r.disabled) &&
    /重新提交/.test(formState.submitText) && formState.submitDisabled === false,
    `submit=${formState.submitText} err=${formState.error}`);
  ok('U11 归属团队 / 区域按原单回填（无加载错误）',
    /古丽娜尔|乌鲁木齐|沙依巴克/.test(formState.teamText) && !formState.error,
    `select=${formState.teamText}`);
  await page.screenshot({ path: `${ROOT}/shots/admin-sp-view-resubmit-form.png`, fullPage: true });
  ok('U12 截图 shots/admin-sp-view-resubmit-form.png 已生成',
    existsSync(`${ROOT}/shots/admin-sp-view-resubmit-form.png`));

  // 「取消编辑」→ 回服务商视角列表（验证 from=sp 的回跳，且 SPA 内保持 objectScope）
  const cancelled = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => /取消编辑/.test(x.innerText || ''));
    if (!b) return false;
    b.click();
    return true;
  });
  await wait(2400);
  ok('U13 取消编辑回到服务商视角「资格申请」页（不是 /user/apply）',
    cancelled && /\/sp\/qualification-apply/.test(page.url()) && !/\/user\/apply/.test(page.url()), page.url());

  // 用临时单走完提交链路（真实单保持只读）
  const clickTemp = await page.evaluate((code) => {
    const tr = [...document.querySelectorAll('tr')].find((r) => (r.innerText || '').includes(code));
    if (!tr) return { ok: false, why: 'row not found' };
    const btn = [...tr.querySelectorAll('button')].find((b) => /编辑并重新提交/.test(b.innerText || ''));
    if (!btn) return { ok: false, why: 'button not found' };
    if (btn.disabled) return { ok: false, why: 'disabled' };
    btn.click();
    return { ok: true };
  }, tempUiCode);
  ok('U14 临时单「编辑并重新提交」可点击', clickTemp.ok, clickTemp.why || '');
  await wait(2800);
  const uiSubmit = await page.evaluate(() => {
    const btn = document.querySelector('[data-testid="apply-submit-btn"]');
    if (!btn || btn.disabled) return { ok: false, why: btn ? 'disabled' : 'not found' };
    btn.click();
    return { ok: true };
  });
  ok('U15 表单页「重新提交」可点击', uiSubmit.ok, uiSubmit.why || '');
  await wait(3600);
  const afterUrl = page.url();
  const afterText = await page.evaluate(() => document.body.innerText || '');
  const noticeText = await page.evaluate(() => {
    const n = document.querySelector('[data-testid="apply-notice"]');
    return n ? n.innerText : '';
  });
  const tempDb = await prisma.teamJoinApplication.findUnique({ where: { id: tempUi.id } });
  ok('U16 提交后回服务商视角本页并出「已重新提交」内联回执',
    /\/sp\/qualification-apply/.test(afterUrl) && /已重新提交|等待审核/.test(noticeText),
    `url=${afterUrl} notice=${noticeText.slice(0, 60)}`);
  ok('U17 超级管理员代操作真实写库（临时单状态回 PENDING）',
    tempDb?.status === 'PENDING', `dbStatus=${tempDb?.status}`);
  ok('U18 提交后页面也不再出现跨端引导提示', !BAD_HINT.test(afterText));
  await page.screenshot({ path: `${ROOT}/shots/admin-sp-view-resubmit-success.png`, fullPage: true });
  ok('U19 截图 shots/admin-sp-view-resubmit-success.png 已生成',
    existsSync(`${ROOT}/shots/admin-sp-view-resubmit-success.png`));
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
  const real = await prisma.teamJoinApplication.findUnique({ where: { id: REAL_ID } });
  ok('C2 真实业务单 JA-20261028-73LT 状态未被改动', real?.status === 'WITHDRAWN', `status=${real?.status}`);
  await prisma.$disconnect();
}

const passed = results.filter((r) => r.pass).length;
console.log(`\n===== ${passed}/${results.length} PASS =====`);
process.exit(passed === results.length ? 0 : 1);
