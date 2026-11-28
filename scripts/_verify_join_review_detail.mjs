/**
 * 第十五轮验收：「申请员工消息队列 · 去处理」详情页统一改造。
 *
 * 覆盖：三视角（管理总台 / 服务商 / 代理商）列表入口统一为「去处理」，
 * 三板块（申请内容 / 资质信息·身份认证资料 / 处理意见）与校验（驳回原因必填、接受前核对确认），
 * 真实状态更新（驳回 → REJECTED + reviewNote；接受 → APPROVED + OrgStaff），无遗留弹窗入口。
 *
 * 🔴 只在临时申请单上写库，finally 幂等清理；真实业务单全程只读。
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
const REAL_CONSOLE_ID = 'cmwlz2znz000611ya6c6upinw';
const REAL_CONSOLE_CODE = 'JA-20261118-PINW';
const SP_ORG = 'dev_provider_001';
const AGENT_ORG = 'e2e_agent_changji';

const results = [];
const ok = (name, cond, detail = '') => {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  :: ' + detail : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (p) => (existsSync(`${ROOT}/${p}`) ? readFileSync(`${ROOT}/${p}`, 'utf8') : '');
const codeOf = (id, createdAt) => {
  const d = new Date(createdAt);
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `JA-${ymd}-${id.slice(-4).toUpperCase()}`;
};

let browser;
const prisma = new PrismaClient();
const createdIds = [];
const startAt = new Date(Date.now() - 60_000);
let staffExistedBefore = false;
let consoleStaffExistedBefore = false;
// 入团审批新增「申请方资料完整性」校验：临时补全 carol 资料，finally 恢复原值（幂等、不污染存量）
let carolBackup = null;

const IDENTITY_FULL = {
  realName: 'E2E申请人', nickname: 'E2E carol', idCard: '650103199001011234', gender: 'M',
  nation: '汉族', idCardAddress: '乌鲁木齐市沙依巴克区测试路1号', idCardExpire: null,
  idCardLongTerm: true, idCardFront: '/uploads/e2e-front.jpg', idCardBack: '/uploads/e2e-back.jpg',
};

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
    const rows = await prisma.teamJoinApplication.findMany({ where: { id: { in: createdIds } }, select: { userId: true } });
    const users = rows.map((r) => r.userId);
    if (!staffExistedBefore && users.length) {
      await prisma.orgStaff.deleteMany({ where: { orgId: SP_ORG, userId: { in: users } } }).catch(() => {});
    }
    if (!consoleStaffExistedBefore && users.length) {
      await prisma.orgStaff.deleteMany({ where: { orgId: 'console', userId: { in: users } } }).catch(() => {});
    }
    if (users.length) {
      await prisma.message.deleteMany({
        where: {
          recipientId: { in: users }, createdAt: { gte: startAt },
          title: { in: ['加入团队申请已通过', '加入团队申请未通过'] },
        },
      }).catch(() => {});
    }
    await prisma.teamJoinApplication.deleteMany({ where: { id: { in: createdIds } } }).catch(() => {});
    console.log(`[cleanup] 临时申请 ${createdIds.length} 条已删除`);
  }
  if (carolBackup) {
    await prisma.user.update({ where: { id: 'test_user_carol' }, data: carolBackup }).catch(() => {});
    console.log('[cleanup] carol 身份资料已恢复');
  }
}

async function loginUI(page, phone, pwd) {
  await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle2', timeout: 60000 });
  await wait(700);
  await page.evaluate((acc, secret) => {
    const ins = [...document.querySelectorAll('form input')];
    const phoneEl = ins.find((i) => /手机号|管理员/.test(i.placeholder || '')) ?? ins.find((i) => i.type === 'text');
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
  const adminQueue = read('apps/admin/src/pages/adminTeamManage.tsx');
  const spQueue = read('apps/admin/src/pages/teamManage.tsx');
  const detail = read('apps/admin/src/pages/teamJoinDetail.tsx');
  const app = read('apps/admin/src/App.tsx');
  const staff = read('apps/server/src/console/staff.service.ts');

  ok('S1 两个队列操作列只剩「去处理」',
    /t\('team\.goReview', '去处理'\)/.test(adminQueue) && /t\('team\.goReview', '去处理'\)/.test(spQueue) &&
    !/action\.view|team\.confirmAccept|setRejectOpen|JoinViewModal|RejectModal/.test(adminQueue) &&
    !/action\.view|team\.confirmAccept|setRejectOpen|JoinViewModal|RejectModal/.test(spQueue));
  ok('S2 队列不再引用 antd Modal.confirm 处理弹窗',
    !/Modal\.confirm|from 'antd'[\s\S]{0,200}Modal/.test(adminQueue) && !/Modal\.confirm|from 'antd'[\s\S]{0,200}Modal/.test(spQueue));
  ok('S3 三视角共用同一详情页路由',
    /path="\/admin\/team\/join\/:id"/.test(app) &&
    /path="\/agent\/team\/join\/:id"/.test(app) &&
    /path="\/sp\/team\/join\/:id"/.test(app));
  ok('S4 详情页含申请内容 / 资质信息 / 处理意见三板块',
    /ApplyContentPanel/.test(detail) && /buildApplyContentFields/.test(detail) &&
    /panelTitle=\{t\('team\.qualificationTitle', '资质信息'\)\}/.test(detail) &&
    /IdentityMaterialPanel/.test(detail) && /t\('team\.opinionTitle', '处理意见'\)/.test(detail));
  ok('S5 申请内容字段覆盖审计十项',
    /field\('code', '申请编号'/.test(detail) && /byKey\('mode'\)/.test(detail) &&
    /byKey\('layer'\)/.test(detail) && /field\('target', '目标组织'/.test(detail) &&
    /field\('applicant', '申请人'/.test(detail) && /field\('phone', '手机号'/.test(detail) &&
    /byKey\('region'\)/.test(detail) && /field\('createdAt', '提交时间'/.test(detail) &&
    /field\('status', '状态'/.test(detail) && /byKey\('reason'\)/.test(detail));
  ok('S6 驳回原因必填 + 接受前核对确认双重校验',
    /if \(!reason\.trim\(\)\).*setReasonError\(true\)/s.test(detail) &&
    /if \(!ack\).*setAckError\(true\)/s.test(detail) &&
    /data-testid="join-review-reason"/.test(detail) && /data-testid="join-review-ack"/.test(detail));
  ok('S7 沿用原接收/拒绝端点，不改服务端契约',
    /\/accept\$/.test(detail) === false && /action === 'accept' \? \(staffRole/.test(detail) &&
    /reviewNote: reason\.trim\(\)/.test(detail));
  ok('S8 详情端点下发 User 身份资料（单一数据源）',
    (staff.match(/idCardBirthDate: true/g) || []).length >= 2 &&
    (staff.match(/idCardLongTerm: true/g) || []).length >= 2);

  console.log('===== A 真实 API 断言 =====');
  const adm = await fetch(`${API}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account: '13800000002', password: 'dev123456', type: 'phone' }),
  }).then((r) => r.json());
  ok('A1 超级管理员真实登录', !!adm.accessToken);
  const AH = { Authorization: `Bearer ${adm.accessToken}` };
  const dres = await fetch(`${API}/admin/team/join-applications/${REAL_CONSOLE_ID}`, { headers: AH });
  const djson = await dres.json();
  ok('A2 总台详情返回申请编号 + 身份资料',
    dres.status === 200 && djson.code === REAL_CONSOLE_CODE &&
    ['idCard', 'idCardFront', 'idCardBack', 'idCardLongTerm'].every((k) => k in (djson.user || {})),
    `${dres.status} ${djson.code} userKeys=${Object.keys(djson.user || {}).length}`);

  const sp = await fetch(`${API}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account: '13800000001', password: 'dev123456', type: 'phone' }),
  }).then((r) => r.json());
  const SH = { Authorization: `Bearer ${sp.accessToken}` };
  ok('A3 服务商真实登录', !!sp.accessToken);

  const realBefore = await prisma.teamJoinApplication.findUnique({ where: { id: REAL_CONSOLE_ID } });
  staffExistedBefore = !!(await prisma.orgStaff.findFirst({ where: { orgId: SP_ORG, userId: 'test_user_carol' } }));

  const mk = async (userId, reason) => {
    const row = await prisma.teamJoinApplication.create({
      data: {
        userId, orgType: 'PROVIDER', orgId: SP_ORG,
        regionPath: '/650000/650100/650103', regionLabel: '新疆维吾尔自治区 / 乌鲁木齐市 / 沙依巴克区',
        reason, status: 'PENDING', applicantRoleAtSubmission: 'USER',
      },
    });
    createdIds.push(row.id);
    return row;
  };
  const rejectRow = await mk('test_user_bob', `E2E 临时驳回单 ${Date.now()}`);
  // 总台接收单：入团审批新增「申请方资料完整性」校验，先把 carol 资料补全，finally 恢复。
  const carol = await prisma.user.findUnique({
    where: { id: 'test_user_carol' },
    select: Object.keys(IDENTITY_FULL).reduce((a, k) => (a[k] = true, a), {}),
  });
  carolBackup = { ...carol };
  await prisma.user.update({ where: { id: 'test_user_carol' }, data: IDENTITY_FULL });
  const acceptRow = await prisma.teamJoinApplication.create({
    data: {
      userId: 'test_user_carol', orgType: 'CONSOLE', orgId: 'console',
      regionPath: '/650000/650100/650103', regionLabel: '新疆维吾尔自治区 / 乌鲁木齐市 / 沙依巴克区',
      reason: `E2E 临时接收单 ${Date.now()}`, status: 'PENDING', applicantRoleAtSubmission: 'USER',
    },
  });
  createdIds.push(acceptRow.id);
  consoleStaffExistedBefore = !!(await prisma.orgStaff.findFirst({ where: { orgId: 'console', userId: 'test_user_carol' } }));
  const agentRow = await prisma.teamJoinApplication.create({
    data: {
      userId: 'test_user_alice', orgType: 'AGENT', orgId: AGENT_ORG,
      regionPath: '/650000/652300/652301', regionLabel: '新疆维吾尔自治区 / 昌吉回族自治州 / 昌吉市',
      reason: `E2E 临时代理商只读单 ${Date.now()}`, status: 'PENDING', applicantRoleAtSubmission: 'USER',
    },
  });
  createdIds.push(agentRow.id);
  ok('A4 已创建 3 条临时申请（总台×1 + 服务商×1 + 代理商×1）', createdIds.length === 3, createdIds.join(','));

  const spDetail = await fetch(`${API}/provider/team/join-applications/${rejectRow.id}`, { headers: SH }).then((r) => r.json());
  ok('A5 服务商详情端点可读临时单且带身份字段',
    spDetail.id === rejectRow.id && 'idCard' in (spDetail.user || {}),
    `userKeys=${Object.keys(spDetail.user || {}).length}`);

  console.log('===== U1 管理总台 =====');
  browser = await puppeteer.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  let ctx = await browser.createBrowserContext();
  let page = await ctx.newPage();
  await loginUI(page, '13800000002', 'dev123456');
  const menuOk = await page.evaluate(() => {
    const el = document.querySelector('[data-menu="admin/team"]');
    if (!el) return false;
    el.click(); return true;
  });
  await wait(2200);
  const queueText = await bodyText(page);
  ok('U1-1 侧边栏进入总台团队管理，操作列统一「去处理」',
    menuOk && /申请员工消息队列/.test(queueText) && queueText.includes(REAL_CONSOLE_CODE) &&
    !!await page.$(`[data-testid="join-review-${REAL_CONSOLE_CODE}"]`));
  ok('U1-2 队列不再出现「查看 / 接收 / 拒绝」旧按钮文案',
    !/确认接收该申请|拒绝详情/.test(queueText));
  ok('U1-3 点击「去处理」进入申请详情页',
    await clickTestId(page, `join-review-${REAL_CONSOLE_CODE}`) && (await wait(2400), /\/admin\/team\/join\//.test(page.url())),
    page.url());
  const detailText = await bodyText(page);
  // 第十六轮：管理总台是全球唯一全域管理员，不依赖辖区 ⇒ 申请内容板块不再出现「所属区域」
  // （与业务申请表单隐藏该字段同源）；非 CONSOLE 单仍保留该字段（共享真源按层次过滤）。
  // 注意页头提示语里也有「申请内容与资质信息」，不能靠 indexOf('资质信息') 切板块。
  ok('U1-4 详情页三板块与申请内容齐全（管理总台无所属区域）',
    ['申请内容', '资质信息', '身份认证资料', '处理意见', '申请编号', '申请类型', '申请层次',
      '目标组织', '申请人', '手机号', '提交时间', '状态', '申请说明'].every((s) => detailText.includes(s))
    && /申请层次:\s*管理总台/.test(detailText) && !detailText.includes('所属区域'),
    detailText.slice(0, 260).replace(/\n/g, ' '));
  ok('U1-5 无遗留弹窗入口',
    !(await page.$('.ant-modal')) && !/加入申请详情/.test(detailText));
  await page.screenshot({ path: `${ROOT}/shots/join-review-console-detail.png`, fullPage: true });
  ok('U1-6 总台详情页截图已生成', existsSync(`${ROOT}/shots/join-review-console-detail.png`));
  await ctx.close();

  console.log('===== U2 服务商 · 驳回校验与写库 =====');
  ctx = await browser.createBrowserContext();
  page = await ctx.newPage();
  await loginUI(page, '13800000001', 'dev123456');
  await page.goto(`${ADMIN}/sp/team`, { waitUntil: 'networkidle2', timeout: 60000 });
  await wait(2200);
  const rejectCode = codeOf(rejectRow.id, rejectRow.createdAt);
  const acceptCode = codeOf(acceptRow.id, acceptRow.createdAt);
  ok('U2-1 服务商队列展示临时单的「去处理」',
    !!await page.$(`[data-testid="join-review-${rejectCode}"]`), rejectCode);
  await clickTestId(page, `join-review-${rejectCode}`);
  await wait(2400);
  ok('U2-2 落到服务商申请详情页', /\/sp\/team\/join\//.test(page.url()), page.url());
  await page.screenshot({ path: `${ROOT}/shots/join-review-provider-detail.png`, fullPage: true });
  ok('U2-2b 服务商详情页截图已生成', existsSync(`${ROOT}/shots/join-review-provider-detail.png`));
  await clickTestId(page, 'join-review-reject');
  await wait(500);
  const rejectErr = await bodyText(page);
  ok('U2-3 驳回原因空值被校验拦截',
    /请填写驳回原因|请填写拒绝详情/.test(rejectErr) &&
    (await prisma.teamJoinApplication.findUnique({ where: { id: rejectRow.id } }))?.status === 'PENDING');
  await page.evaluate((v) => {
    const ta = document.querySelector('[data-testid="join-review-reason"] textarea') ||
      document.querySelector('textarea');
    if (!ta) return;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, v);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }, 'E2E 自动验收：资料与岗位不匹配，请补充后再申请');
  await wait(400);
  await clickTestId(page, 'join-review-reject');
  await wait(2200);
  const rejectAfter = await prisma.teamJoinApplication.findUnique({ where: { id: rejectRow.id } });
  ok('U2-4 填写原因后驳回写库并回跳队列',
    rejectAfter?.status === 'REJECTED' && /E2E 自动验收/.test(rejectAfter?.reviewNote || '') &&
    /\/sp\/team$/.test(page.url()), `${rejectAfter?.status} ${page.url()}`);

  await ctx.close();

  console.log('===== U2b 管理总台 · 接受校验与写库 =====');
  ctx = await browser.createBrowserContext();
  page = await ctx.newPage();
  await loginUI(page, '13800000002', 'dev123456');
  await page.goto(`${ADMIN}/admin/team/join/${acceptRow.id}`, { waitUntil: 'networkidle2', timeout: 60000 });
  await wait(2400);
  ok('U2b-1 总台临时单详情页可直达', /\/admin\/team\/join\//.test(page.url()) && (await bodyText(page)).includes(acceptCode));
  await clickTestId(page, 'join-review-accept');
  await wait(500);
  const ackErr = await bodyText(page);
  ok('U2b-2 未勾选「已核对」时接受被拦截',
    /接受前必须确认已核对申请内容与资质信息/.test(ackErr) &&
    (await prisma.teamJoinApplication.findUnique({ where: { id: acceptRow.id } }))?.status === 'PENDING');
  await clickTestId(page, 'join-review-ack');
  await wait(300);
  await clickTestId(page, 'join-review-accept');
  await wait(2400);
  const acceptAfter = await prisma.teamJoinApplication.findUnique({ where: { id: acceptRow.id } });
  const staffAfter = await prisma.orgStaff.findFirst({ where: { orgId: 'console', userId: 'test_user_carol' } });
  ok('U2b-3 勾选后接受写库并生成团队成员',
    acceptAfter?.status === 'APPROVED' && !!acceptAfter?.staffId && !!staffAfter,
    `${acceptAfter?.status} staff=${!!staffAfter}`);
  await ctx.close();

  console.log('===== U3 代理商 · 只读入口 =====');
  ctx = await browser.createBrowserContext();
  page = await ctx.newPage();
  await loginUI(page, '13900003004', 'Test123456');
  await page.goto(`${ADMIN}/agent/team`, { waitUntil: 'networkidle2', timeout: 60000 });
  await wait(2200);
  const agentCode = codeOf(agentRow.id, agentRow.createdAt);
  ok('U3-1 代理商队列「去处理」入口可见',
    !!await page.$(`[data-testid="join-review-${agentCode}"]`), agentCode);
  await clickTestId(page, `join-review-${agentCode}`);
  await wait(2400);
  const agentText = await bodyText(page);
  ok('U3-2 代理商详情页三板块齐全且无弹窗',
    /\/agent\/team\/join\//.test(page.url()) &&
    ['申请内容', '资质信息', '处理意见'].every((s) => agentText.includes(s)) &&
    [/返\s*回/, /驳\s*回/, /接\s*收/].every((re) => re.test(agentText)) &&
    !(await page.$('.ant-modal')));
  ok('U3-3 真实业务单全程只读',
    (await prisma.teamJoinApplication.findUnique({ where: { id: REAL_CONSOLE_ID } }))?.status === realBefore?.status,
    realBefore?.status);
  await ctx.close();
} catch (e) {
  ok('EXCEPTION 验收脚本异常', false, (e?.stack || String(e)).slice(0, 500));
} finally {
  if (browser) await browser.close().catch(() => {});
  await cleanup().catch((e) => console.error('[cleanup] 失败', e.message));
  await prisma.$disconnect().catch(() => {});
  finish();
}
