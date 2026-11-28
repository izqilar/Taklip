/**
 * 入团审批「申请方身份资料校验」误拦截修复验收。
 *
 * 覆盖：
 *  A. 后端策略：ACCEPT_ORDER 不再命中入团审批端点（对账脚本已覆盖，此处 API 复核）；
 *  B. 申请方资料齐全（Kadinas01 口径）→ 服务商审批通过（不再被审批方验真状态误拦）；
 *  C. 申请方资料不全 → 403 APPLICANT_IDENTITY_INCOMPLETE + missing 明细；
 *  D. UI：资料不全时弹「高风险操作」简单弹窗（红字、仅关闭按钮、无「前往账户详情」、无功能标识），
 *     关闭回到详情页；驳回原因「填入补充资料回执」按钮可用。
 *
 * 🔴 只在临时申请单上写库，finally 幂等清理；真实 Kadinas01 申请单全程只读（用临时单指向其 userId）。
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
const SP_PHONE = '13800000001';
const SP_PWD = 'dev123456';
const SP_ORG = 'dev_provider_001';

const results = [];
const ok = (name, cond, detail = '') => {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  :: ' + detail : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (p) => (existsSync(`${ROOT}/${p}`) ? readFileSync(`${ROOT}/${p}`, 'utf8') : '');

let browser;
const prisma = new PrismaClient();
const createdIds = [];
const createdStaffIds = [];
const startAt = new Date(Date.now() - 60_000);
let spId = '';
let token = '';

const finish = () => {
  const pass = results.filter((r) => r.pass).length;
  console.log(`\n===== 汇总 ${pass}/${results.length} =====`);
  if (pass !== results.length) console.log('FAILED:', results.filter((r) => !r.pass).map((r) => r.name).join(' | '));
  process.exitCode = pass === results.length ? 0 : 1;
};
process.on('SIGINT', finish);
process.on('SIGTERM', finish);

async function cleanup() {
  if (createdIds.length) {
    await prisma.teamJoinTransition.deleteMany({ where: { applicationId: { in: createdIds } } }).catch(() => {});
    if (createdStaffIds.length) {
      await prisma.orgStaff.deleteMany({ where: { id: { in: createdStaffIds } } }).catch(() => {});
    }
    const users = (await prisma.teamJoinApplication.findMany({
      where: { id: { in: createdIds } }, select: { userId: true },
    })).map((r) => r.userId);
    if (users.length) {
      await prisma.message.deleteMany({
        where: {
          recipientId: { in: users }, createdAt: { gte: startAt },
          title: { in: ['加入团队申请已通过', '加入团队申请未通过'] },
        },
      }).catch(() => {});
    }
    await prisma.teamJoinApplication.deleteMany({ where: { id: { in: createdIds } } }).catch(() => {});
    console.log(`[cleanup] 临时申请 ${createdIds.length} 条 + 成员 ${createdStaffIds.length} 条已删除`);
  }
}

async function api(pathname, opts = {}) {
  const res = await fetch(`${API}${pathname}`, {
    method: opts.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts.headers || {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let body = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
  return { status: res.status, body };
}

async function loginUI(page, phone, pwd) {
  await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle2', timeout: 60000 });
  await wait(700);
  await page.evaluate((acc, secret) => {
    const ins = [...document.querySelectorAll('form input')];
    const phoneEl = ins.find((i) => /手机号|管理员|账号/.test(i.placeholder || '')) ?? ins.find((i) => i.type === 'text');
    const pwdEl = ins.find((i) => i.type === 'password');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    if (phoneEl) { setter.call(phoneEl, acc); phoneEl.dispatchEvent(new Event('input', { bubbles: true })); }
    if (pwdEl) { setter.call(pwdEl, secret); pwdEl.dispatchEvent(new Event('input', { bubbles: true })); }
  }, phone, pwd);
  await page.evaluate(() => document.querySelector('button[type="submit"]')?.click());
  await wait(3000);
}
const bodyText = (page) => page.evaluate(() => document.body.innerText || '');
const clickTestId = (page, id) => page.evaluate((v) => {
  const el = document.querySelector(`[data-testid="${v}"]`);
  if (!el) return false;
  el.scrollIntoView({ block: 'center' });
  el.click();
  return true;
}, id);

try {
  console.log('===== S 静态断言 =====');
  const constants = read('apps/server/src/policy/member-state.constants.ts');
  const staff = read('apps/server/src/console/staff.service.ts');
  const notice = read('apps/admin/src/components/auth/MemberPolicyNotice.tsx');
  const dp = read('apps/admin/src/providers/dataProvider.ts');
  const detail = read('apps/admin/src/pages/teamJoinDetail.tsx');

  const acceptBlock = constants.slice(constants.indexOf("key: 'ACCEPT_ORDER'"), constants.indexOf("key: 'ACCEPT_ORDER'") + 400);
  const patternLine = acceptBlock.split('\n').find((l) => l.includes('pattern:')) || '';
  ok('S1 ACCEPT_ORDER 命中真正接单端点而非入团审批',
    /orders\\\//.test(patternLine) && /action/.test(patternLine) && !/join-applications/.test(patternLine),
    patternLine.trim());
  ok('S2 服务端有申请方资料完整性校验与新错误码',
    /missingIdentityMaterial\(applicant\)/.test(staff) &&
    /code: 'APPLICANT_IDENTITY_INCOMPLETE'/.test(staff) &&
    /APPLICANT_IDENTITY_INCOMPLETE_MESSAGE/.test(staff));
  ok('S3 dataProvider 派发新策略码',
    /'APPLICANT_IDENTITY_INCOMPLETE'/.test(dp));
  ok('S4 简单弹窗：标题映射 + 无引导审批方 + 仅关闭按钮',
    /APPLICANT_IDENTITY_INCOMPLETE: '高风险操作'/.test(notice) &&
    /isApplicantIncomplete\(detail\) \? \(/.test(notice) &&
    /admin-applicant-identity-close/.test(notice) &&
    /!isApplicantIncomplete\(detail\) && detail\?\.feature/.test(notice) &&
    /!isApplicantIncomplete\(detail\) && \([\s\S]{0,300}adminBridgeHint/.test(notice));
  ok('S5 驳回原因有补充资料回执模板按钮',
    /join-review-supplement-template/.test(detail) &&
    /SUPPLEMENT_RECEIPT_TEMPLATE/.test(detail) &&
    /身份证正反面/.test(detail));

  console.log('\n===== A 后端 API 验证 =====');
  const login = await api('/auth/login', { method: 'POST', body: { account: SP_PHONE, password: SP_PWD, type: 'phone' } });
  ok('A1 服务商登录成功', login.status === 200 && !!login.body.accessToken, `status=${login.status}`);
  token = login.body.accessToken;
  spId = login.body.user?.id;
  ok('A2 登录者身份为服务商', login.body.user?.role === 'SERVICE_PROVIDER', login.body.user?.role);

  const sp = await prisma.user.findUnique({ where: { id: SP_ORG }, select: { id: true, identityMaterialVerified: true } });
  ok('A3 审批方服务商未验真（旧逻辑会误拦的触发条件）', sp?.identityMaterialVerified === false,
    `审批方 idVerified=${sp?.identityMaterialVerified}`);

  const kadinas = await prisma.user.findUnique({ where: { phone: '13900009988' }, select: { id: true } });
  const bob = await prisma.user.findUnique({ where: { id: 'test_user_bob' }, select: { id: true } });
  ok('A4 申请方样本就绪（资料齐全 Kadinas01 / 资料不全 bob）', !!kadinas && !!bob);

  // 临时单 1：资料齐全的 Kadinas01 → 本服务商（验证不再被审批方验真状态误拦）
  const fullRow = await prisma.teamJoinApplication.create({
    data: {
      userId: kadinas.id, orgType: 'PROVIDER', orgId: SP_ORG,
      regionPath: '/650000/650100/650103', regionLabel: '新疆 / 乌鲁木齐 / 沙依巴克区',
      reason: `E2E 资料齐全审批 ${Date.now()}`, status: 'PENDING', applicantRoleAtSubmission: 'USER',
    },
  });
  createdIds.push(fullRow.id);
  // 临时单 2：资料不全的 bob → 本服务商（验证拦截 + 新错误码）
  const incompleteRow = await prisma.teamJoinApplication.create({
    data: {
      userId: bob.id, orgType: 'PROVIDER', orgId: SP_ORG,
      regionPath: '/650000/650100/650103', regionLabel: '新疆 / 乌鲁木齐 / 沙依巴克区',
      reason: `E2E 资料不全审批 ${Date.now()}`, status: 'PENDING', applicantRoleAtSubmission: 'USER',
    },
  });
  createdIds.push(incompleteRow.id);
  ok('A5 两条临时申请单已建（齐全/不全各一）', createdIds.length === 2, createdIds.join(','));

  // B：资料齐全 → 接受成功
  const acceptFull = await api(`/provider/team/join-applications/${fullRow.id}/accept`,
    { method: 'POST', body: { staffRole: '执行专员' } });
  ok('B1 资料齐全申请方可被服务商正常审批（误拦截已修复）',
    acceptFull.status === 201 || acceptFull.status === 200,
    `status=${acceptFull.status} ${JSON.stringify(acceptFull.body).slice(0, 160)}`);
  const fullAfter = await prisma.teamJoinApplication.findUnique({ where: { id: fullRow.id } });
  ok('B2 申请状态落 APPROVED', fullAfter?.status === 'APPROVED', fullAfter?.status);
  if (fullAfter?.staffId) createdStaffIds.push(fullAfter.staffId);

  // C：资料不全 → 403 + 新错误码 + missing
  const acceptIncomplete = await api(`/provider/team/join-applications/${incompleteRow.id}/accept`,
    { method: 'POST', body: { staffRole: '执行专员' } });
  ok('C1 资料不全申请方被拦截（403）', acceptIncomplete.status === 403, `status=${acceptIncomplete.status}`);
  ok('C2 错误码为 APPLICANT_IDENTITY_INCOMPLETE',
    acceptIncomplete.body?.code === 'APPLICANT_IDENTITY_INCOMPLETE', acceptIncomplete.body?.code);
  ok('C3 提示文案为申请方资料不全（非引导审批方验真）',
    /申请方身份认证资料不全/.test(acceptIncomplete.body?.message || ''), acceptIncomplete.body?.message);
  ok('C4 回带缺失字段明细', Array.isArray(acceptIncomplete.body?.missing) && acceptIncomplete.body.missing.length > 0,
    JSON.stringify(acceptIncomplete.body?.missing));
  const incompleteAfter = await prisma.teamJoinApplication.findUnique({ where: { id: incompleteRow.id } });
  ok('C5 被拦截后申请仍 PENDING（未误接收）', incompleteAfter?.status === 'PENDING', incompleteAfter?.status);

  console.log('\n===== D UI 弹窗验证 =====');
  browser = await puppeteer.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--window-size=1440,900'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await loginUI(page, SP_PHONE, SP_PWD);
  ok('D1 服务商 UI 登录成功进入运营端', /:5174/.test(page.url()) && !/\/login/.test(page.url()), page.url());

  await page.goto(`${ADMIN}/sp/team/join/${incompleteRow.id}`, { waitUntil: 'networkidle2', timeout: 60000 });
  await wait(1200);
  const detailText = await bodyText(page);
  ok('D2 资料不全申请详情页可打开', detailText.includes('申请详情') || !!(await page.$('[data-testid="join-detail-page"]')));

  const hasTplBtn = await clickTestId(page, 'join-review-supplement-template');
  ok('D3 有「填入补充资料回执」按钮', hasTplBtn);
  const reasonVal = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="join-review-reason"]');
    return el ? (el.value ?? el.textContent ?? '') : '';
  });
  ok('D4 点击后驳回原因填入补充资料模板', /身份证正反面/.test(String(reasonVal)), String(reasonVal).slice(0, 40));

  // 先清空 reason，避免遮挡；点接受触发简单弹窗
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="join-review-reason"]');
    if (el) { const s = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set; s.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); }
    const ack = document.querySelector('[data-testid="join-review-ack"]');
    if (ack && !ack.checked) ack.click();
  });
  await clickTestId(page, 'join-review-accept');
  await wait(1200);

  const modalInfo = await page.evaluate(() => {
    const notice = document.querySelector('[data-testid="admin-policy-denied-notice"]');
    const wrap = notice?.closest('.ant-modal-wrap');
    const modal = notice?.closest('.ant-modal');
    const modalText = modal?.innerText || '';
    const color = notice ? getComputedStyle(notice).color : '';
    return {
      visible: !!wrap && getComputedStyle(wrap).display !== 'none',
      text: modalText,
      color,
      hasGoAccount: /前往账户详情/.test(modalText),
      hasFeature: /功能标识|ACCEPT_ORDER/.test(modalText),
      hasBridgeHint: /新标签页|回到本页重试/.test(modalText),
      hasClose: !!(document.querySelector('[data-testid="admin-applicant-identity-close"]')),
      title: modal?.querySelector('.ant-modal-title')?.textContent || '',
    };
  });
  ok('D5 弹出简单弹窗（可见）', modalInfo.visible, JSON.stringify(modalInfo).slice(0, 200));
  ok('D6 弹窗标题为「高风险操作」', /高风险操作/.test(modalInfo.title), modalInfo.title);
  ok('D7 文案为申请方身份认证资料不全', /申请方身份认证资料不全/.test(modalInfo.text));
  ok('D8 文案红字显示', /rgb\(207,\s*19,\s*34\)/.test(modalInfo.color), modalInfo.color);
  ok('D9 无「前往账户详情」按钮', !modalInfo.hasGoAccount);
  ok('D10 无功能标识 / ACCEPT_ORDER', !modalInfo.hasFeature);
  ok('D11 无「新标签页打开 / 回本页重试」引导', !modalInfo.hasBridgeHint);
  ok('D12 只有「关闭」按钮', modalInfo.hasClose);

  await clickTestId(page, 'admin-applicant-identity-close');
  await wait(500);
  ok('D13 关闭后回到申请详情页', /\/sp\/team\/join\//.test(page.url()), page.url());

} catch (e) {
  console.error('E2E 异常:', e);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  await cleanup().catch((e) => console.error('cleanup 异常:', e));
  await prisma.$disconnect().catch(() => {});
  finish();
}
