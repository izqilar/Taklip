/**
 * 超级管理员（dev_admin_001）四视角「全内容可编辑」· 运行时验收（2026-11-10）
 *
 * 前置：:3000 已启动（含本轮新增 admin/users/:id/profile 与 reset-password 路由）、
 *      admin 运营端 :5174 vite dev 已启动。
 * 用法：node scripts/_superadmin_four_view_edit_e2e.mjs
 * 产出：shots/_superadmin_view_*.png
 *
 * 覆盖：
 *  A. 服务端写入通道：超管可代管改档案（昵称/简介/手机号/身份证号/会员等级），
 *     空理由 400、目标为 ADMIN 403、AGENT 调用 403、证件变更撤销材料校验结论、审计落库；
 *  B. 密码代管重置：重置成功 → 新密码可登录 → 原哈希还原；
 *  C. 四视角 UI：管理总台 / 代理商 / 服务商 / 用户 均可进入编辑态；
 *     脱敏字段（手机号、身份证号）在超管查看态可切明文、编辑态直接明文可改；
 *  D. 用户视角真实代管保存一条（走「填写编辑理由」弹窗），DB 二次校验。
 *
 * 防泄漏：try/finally + SIGINT/SIGTERM；finally 还原所有被改字段、还原密码哈希、
 *        删除本次产生的 AuditLog 与 Asset 行。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const localRequire = createRequire(import.meta.url);
process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const { PrismaClient } = localRequire('../apps/server/prisma/prisma-client/index.js');
// bcrypt 装在 apps/server，按包解析（相对脚本 require 找不到）
const serverRequire = createRequire(path.join(__dirname, '../apps/server/package.json'));
const bcrypt = serverRequire('bcrypt');
const prisma = new PrismaClient();

const API = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const ADMIN_WEB = process.env.ADMIN_BASE || 'http://localhost:5174';
const SHOT = path.join(__dirname, '../shots');
if (!fs.existsSync(SHOT)) fs.mkdirSync(SHOT, { recursive: true });

const SUPER = { type: 'phone', account: '13800000002', password: 'dev123456' };
const AGENT = { type: 'phone', account: '13800000001', password: 'dev123456' };

/** 受测对象（均取种子/测试账号，改完必还原） */
const T = {
  user: { id: 'test_user_alice', phone: '13900001001' },
  provider: { id: 'test_provider_design', phone: '13900002001' },
  agent: { id: 'test_agent_x', phone: '13900003001' },
};

let pass = 0;
const fails = [];
const ok = (name, cond, extra) => {
  if (cond) {
    pass += 1;
    console.log(`  ✅ ${name}`);
  } else {
    fails.push(name);
    console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + extra : ''}`);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, p, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty */
  }
  return { status: res.status, data };
}

/** 身份证校验位（与前后端同算法），用于生成一个「合法但不同」的测试号 */
function makeIdCard(base17) {
  const w = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const c = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'];
  let s = 0;
  for (let i = 0; i < 17; i += 1) s += Number(base17[i]) * w[i];
  return base17 + c[s % 11];
}

let browser = null;
let stopped = false;
/** 还原清单：字段 → 原值 */
const restore = {};
let createdAuditIds = [];
let origHash = null;

async function cleanup() {
  if (browser) {
    try {
      await browser.close();
    } catch {
      /* ignore */
    }
    browser = null;
  }
  try {
    if (Object.keys(restore).length) {
      await prisma.user.update({ where: { id: restore.id }, data: restore.data });
    }
  } catch (e) {
    console.log('  ⚠️ 数据还原失败：' + e.message);
  }
  try {
    if (origHash) await prisma.user.update({ where: { id: T.user.id }, data: { password: origHash } });
  } catch (e) {
    console.log('  ⚠️ 密码还原失败：' + e.message);
  }
  // 删除本次产生的审计（含 UI 保存后才新增、未被 A12 枚举到的记录）
  try {
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { id: { in: createdAuditIds } },
          {
            targetId: { in: [T.user.id, T.agent.id] },
            action: { in: ['ACCOUNT_PROFILE_EDIT', 'ACCOUNT_PASSWORD_RESET'] },
            reason: { startsWith: 'E2E' },
          },
        ],
      },
    });
  } catch (e) {
    console.log('  ⚠️ 审计清理失败：' + e.message);
  }
  await prisma.$disconnect().catch(() => {});
}

function onStop() {
  if (stopped) return;
  stopped = true;
  cleanup().finally(() => process.exit(130));
}
process.on('SIGINT', onStop);
process.on('SIGTERM', onStop);

/** 读取指定视角：写入 layer.view 后重新进入账户详情（先导航取得 origin，才能访问 localStorage） */
async function openView(page, view) {
  await page.goto(`${ADMIN_WEB}/account/profile`, { waitUntil: 'domcontentloaded' });
  await page.evaluate((v) => localStorage.setItem('layer.view', v), view);
  await page.goto(`${ADMIN_WEB}/account/profile`, { waitUntil: 'domcontentloaded' });
  if (view === 'console') {
    // 自身视角直接展示档案
    await page.waitForSelector('.profile-hero', { timeout: 25000 });
  } else {
    // 视察视角未选对象时是「请先检索」空态，此时没有 .profile-hero，只能等检索条
    await page.waitForSelector('[data-testid="objscope-search"]', { timeout: 25000 });
  }
  await sleep(800);
}

/** 在对象检索条中选第一个匹配项 */
async function pickObject(page, keyword) {
  const box = page.locator('[data-testid="objscope-search"] input, input[data-testid="objscope-search"]').first();
  await box.click();
  await box.fill(keyword);
  await page.waitForSelector('.ant-select-item-option', { timeout: 15000 });
  await page.locator('.ant-select-item-option').first().click();
  await sleep(1200);
  await page.waitForSelector('.profile-hero', { timeout: 20000 });
}

async function main() {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });

  const adminLogin = await api('POST', '/auth/login', { body: SUPER });
  if (!adminLogin.data?.accessToken) throw new Error('超管登录失败: ' + JSON.stringify(adminLogin.data));
  const token = adminLogin.data.accessToken;
  ok('A0 超级管理员 dev_admin_001 登录成功（role=ADMIN）', adminLogin.data.user?.role === 'ADMIN', adminLogin.data.user?.role);

  /* 记录原值 */
  const u0 = await prisma.user.findUnique({
    where: { id: T.user.id },
    select: {
      id: true, nickname: true, bio: true, phone: true, idCard: true, vipLevel: true,
      regionId: true, identityMaterialVerified: true, identityMaterialCheckStatus: true,
      identityMaterialVerifiedAt: true, password: true, email: true, realName: true,
    },
  });
  origHash = u0.password;
  restore.id = u0.id;
  restore.data = {
    nickname: u0.nickname, bio: u0.bio, phone: u0.phone, idCard: u0.idCard, vipLevel: u0.vipLevel,
    regionId: u0.regionId, email: u0.email, realName: u0.realName,
    identityMaterialVerified: u0.identityMaterialVerified,
    identityMaterialCheckStatus: u0.identityMaterialCheckStatus,
    identityMaterialVerifiedAt: u0.identityMaterialVerifiedAt,
  };
  const a0 = await prisma.user.findUnique({
    where: { id: T.agent.id },
    select: { idCard: true, identityMaterialVerified: true, identityMaterialCheckStatus: true, nickname: true },
  });

  console.log('\n=== A. 服务端：超管代管写入通道 ===');

  // A1 改昵称 + 简介
  const nick = `${u0.nickname ?? '用户'}#超管验收`;
  const r1 = await api('PATCH', `/admin/users/${T.user.id}/profile`, {
    token,
    body: { nickname: nick, bio: '超管代管编辑验收', reason: 'E2E：超管四视角编辑验收' },
  });
  ok('A1 超管改昵称+简介返回 200', r1.status === 200 || r1.status === 201, `${r1.status} ${JSON.stringify(r1.data?.message ?? '')}`);
  const u1 = await prisma.user.findUnique({ where: { id: T.user.id }, select: { nickname: true, bio: true } });
  ok('A2 DB 昵称/简介已真实变更', u1.nickname === nick && u1.bio === '超管代管编辑验收', JSON.stringify(u1));

  // A3 空理由 → 400
  const r2 = await api('PATCH', `/admin/users/${T.user.id}/profile`, { token, body: { bio: 'x', reason: '  ' } });
  ok('A3 空理由被拒（400）', r2.status === 400, String(r2.status));

  // A4 目标为 ADMIN → 403
  const r3 = await api('PATCH', `/admin/users/dev_admin_001/profile`, {
    token,
    body: { nickname: 'x', reason: 'E2E' },
  });
  ok('A4 目标为管理员账号被拒（403）', r3.status === 403, String(r3.status));

  // A5 非 ADMIN（真 AGENT）调用 → 403：作用域 ≠ 编辑权
  // 说明：种子里的 13800000001 实际是 SERVICE_PROVIDER，不能代表 AGENT；
  // 这里给受测 AGENT 临时设密码以取得 AGENT 令牌，测完立即还原原哈希。
  const agRec = await prisma.user.findUnique({ where: { id: T.agent.id }, select: { password: true } });
  const agOrigHash = agRec?.password ?? null;
  let agentToken = null;
  try {
    await prisma.user.update({
      where: { id: T.agent.id },
      data: { password: await bcrypt.hash('AgentTmp_123', 10) },
    });
    const agLogin = await api('POST', '/auth/login', {
      body: { type: 'phone', account: T.agent.phone, password: 'AgentTmp_123' },
    });
    agentToken = agLogin.data?.accessToken ?? null;
    if (agentToken) {
      const r4 = await api('PATCH', `/admin/users/${T.user.id}/profile`, {
        token: agentToken,
        body: { bio: 'x', reason: 'E2E' },
      });
      ok('A5 代理商（AGENT）调用代管接口被拒（403）', r4.status === 403, String(r4.status));
    } else {
      ok('A5 代理商（AGENT）调用代管接口被拒（403）', false, 'AGENT 登录失败：' + JSON.stringify(agLogin.data?.message ?? ''));
    }
  } finally {
    await prisma.user.update({ where: { id: T.agent.id }, data: { password: agOrigHash } });
  }

  // A6 手机号（脱敏项）可改
  const newPhone = '13900001999';
  const r5 = await api('PATCH', `/admin/users/${T.user.id}/profile`, {
    token,
    body: { phone: newPhone, reason: 'E2E：超管改手机号' },
  });
  const u2 = await prisma.user.findUnique({ where: { id: T.user.id }, select: { phone: true } });
  ok('A6 超管可改脱敏字段「手机号」并落库', (r5.status === 200 || r5.status === 201) && u2.phone === newPhone, `${r5.status} ${u2.phone}`);
  await api('PATCH', `/admin/users/${T.user.id}/profile`, { token, body: { phone: T.user.phone, reason: 'E2E：还原手机号' } });

  // A7 身份证号（脱敏项）可改 + 撤销材料校验结论
  const newId = makeIdCard('65010219951212001');
  const r6 = await api('PATCH', `/admin/users/${T.agent.id}/profile`, {
    token,
    body: { idCard: newId, reason: 'E2E：超管改证件号' },
  });
  const ag1 = await prisma.user.findUnique({
    where: { id: T.agent.id },
    select: { idCard: true, identityMaterialVerified: true, identityMaterialCheckStatus: true },
  });
  ok('A7 超管可改脱敏字段「身份证号」并落库', (r6.status === 200 || r6.status === 201) && ag1.idCard === newId, `${r6.status} ${ag1.idCard}`);
  ok('A8 证件值变化 → 撤销 identityMaterialVerified', ag1.identityMaterialVerified === false, String(ag1.identityMaterialVerified));
  await prisma.user.update({
    where: { id: T.agent.id },
    data: {
      idCard: a0.idCard,
      identityMaterialVerified: a0.identityMaterialVerified,
      identityMaterialCheckStatus: a0.identityMaterialCheckStatus,
    },
  });

  // A9 会员等级可调档
  const r7 = await api('PATCH', `/admin/users/${T.user.id}/profile`, {
    token,
    body: { vipLevel: 3, reason: 'E2E：超管调档' },
  });
  const u3 = await prisma.user.findUnique({ where: { id: T.user.id }, select: { vipLevel: true } });
  ok('A9 超管可调会员等级（vipLevel）', (r7.status === 200 || r7.status === 201) && u3.vipLevel === 3, `${r7.status} ${u3.vipLevel}`);
  await api('PATCH', `/admin/users/${T.user.id}/profile`, { token, body: { vipLevel: u0.vipLevel, reason: 'E2E：还原档位' } });

  // A10 视察详情对超管返回证件号明文
  const detail = await api('GET', `/admin/users/${T.agent.id}`, { token });
  ok('A10 超管读取他人详情返回身份证号明文（可编辑前提）', /^\d{17}[\dX]$/.test(detail.data?.idCard ?? ''), detail.data?.idCard);
  if (agentToken) {
    const detail2 = await api('GET', `/admin/users/${T.agent.id}`, { token: agentToken });
    ok('A11 代理商读取同一详情仍为掩码（脱敏不随超管放开）', String(detail2.data?.idCard ?? '').includes('*'), detail2.data?.idCard);
  } else {
    ok('A11 代理商读取同一详情仍为掩码（脱敏不随超管放开）', false, '无 AGENT 令牌');
  }

  // A12 审计留痕
  const audits = await prisma.auditLog.findMany({
    where: { targetId: { in: [T.user.id, T.agent.id] }, action: 'ACCOUNT_PROFILE_EDIT' },
    orderBy: { createdAt: 'desc' },
    take: 10,
  });
  createdAuditIds.push(...audits.map((a) => a.id));
  ok('A12 代管编辑写入审计（ACCOUNT_PROFILE_EDIT）', audits.length > 0, String(audits.length));
  ok('A13 审计含理由与变更字段清单', !!audits[0]?.reason && JSON.stringify(audits[0]?.after ?? {}).includes('changedFields'));

  console.log('\n=== B. 密码代管重置 ===');
  const r8 = await api('POST', `/admin/users/${T.user.id}/reset-password`, {
    token,
    body: { newPassword: 'SuperReset_123', reason: 'E2E：超管重置密码' },
  });
  ok('B1 超管重置他人密码成功', r8.status === 200 || r8.status === 201, `${r8.status} ${JSON.stringify(r8.data?.message ?? '')}`);
  const loginNew = await api('POST', '/auth/login', { body: { type: 'phone', account: T.user.phone, password: 'SuperReset_123' } });
  ok('B2 新密码可登录（重置真实生效）', !!loginNew.data?.accessToken, `${loginNew.status} ${JSON.stringify(loginNew.data?.message ?? '')}`);
  if (origHash) await prisma.user.update({ where: { id: T.user.id }, data: { password: origHash } });
  const r9 = await api('POST', `/admin/users/dev_admin_001/reset-password`, {
    token,
    body: { newPassword: 'Whatever_123', reason: 'E2E' },
  });
  ok('B3 不允许重置管理员密码（403）', r9.status === 403, String(r9.status));
  const pwdAudit = await prisma.auditLog.findFirst({
    where: { targetId: T.user.id, action: 'ACCOUNT_PASSWORD_RESET' },
    orderBy: { createdAt: 'desc' },
  });
  if (pwdAudit) createdAuditIds.push(pwdAudit.id);
  ok('B4 重置密码留痕（不含密码内容）', !!pwdAudit && !JSON.stringify(pwdAudit).includes('SuperReset_123'));

  console.log('\n=== C. 四视角 UI：编辑入口 + 脱敏明文 ===');
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 1100 } });
  await ctx.addInitScript(
    ([t, u]) => {
      localStorage.setItem('h5_admin_token', t);
      if (u) localStorage.setItem('h5_admin_user', u);
    },
    [token, JSON.stringify(adminLogin.data.user ?? {})],
  );
  const page = await ctx.newPage();
  const jsErrors = [];
  page.on('pageerror', (e) => jsErrors.push(e.message));

  // C1 管理总台（自身视角）：可编辑 + 脱敏可切明文
  await openView(page, 'console');
  ok('C1 管理总台：存在「编辑」入口', (await page.locator('button:has-text("编辑")').count()) > 0);
  await page.locator('[data-testid="toggle-reveal-pii"]').first().click();
  await sleep(400);
  const heroText = await page.locator('.profile-hero').innerText();
  ok('C2 总台：点「显示完整信息」后手机号变明文', heroText.includes('13800000002') && !heroText.includes('138****0002'), heroText.split('\n').slice(0, 4).join(' | '));
  await page.screenshot({ path: path.join(SHOT, '_superadmin_view_console.png') });

  // C3 用户视角：检索 alice → 代管编辑 → 编辑态明文
  await openView(page, 'user');
  await pickObject(page, '13900001001');
  ok('C3 用户视角：出现「代管编辑」入口', (await page.locator('button:has-text("代管编辑")').count()) > 0);
  await page.locator('button:has-text("代管编辑")').first().click();
  await sleep(500);
  const userPhoneCell = await page.locator('.pfield').filter({ hasText: '手机号' }).first().innerText();
  ok('C4 用户视角：编辑态手机号显示明文（脱敏项可核对再改）', userPhoneCell.includes('13900001001'), userPhoneCell.replace(/\n/g, ' '));
  const phoneInputExists = (await page.locator('[data-testid="edit-phone"]').count()) > 0;
  ok('C5 用户视角：手机号「修改」入口可用', phoneInputExists);
  await page.screenshot({ path: path.join(SHOT, '_superadmin_view_user_edit.png') });
  await page.locator('button:has-text("取消")').first().click();
  await sleep(400);

  // C6 用户视角：真实代管保存（走理由弹窗）
  await page.locator('button:has-text("代管编辑")').first().click();
  await sleep(400);
  const nickField = page.locator('.pfield').filter({ hasText: '昵称' }).locator('input').first();
  const newNick = `${nick}·UI`;
  await nickField.fill(newNick);
  await page.locator('button:has-text("保存")').first().click();
  await page.waitForSelector('[data-testid="edit-reason"]', { timeout: 10000 });
  ok('C6 保存弹出「填写编辑理由（审计留痕）」', true);
  await page.locator('.ant-modal-content').locator('textarea').first().fill('E2E：用户视角代管保存');
  await page.locator('.ant-modal-content button:has-text("确认保存")').first().click();
  await sleep(2000);
  const u4 = await prisma.user.findUnique({ where: { id: T.user.id }, select: { nickname: true } });
  ok('C7 用户视角代管保存已落库', u4.nickname === newNick, `${u4.nickname} vs ${newNick}`);

  // C8 代理商视角：检索 AGENT（有证件号）→ 编辑态身份证明文
  await openView(page, 'agent');
  await pickObject(page, '13900003001');
  ok('C8 代理商视角：出现「代管编辑」入口', (await page.locator('button:has-text("代管编辑")').count()) > 0);
  await page.locator('button:has-text("代管编辑")').first().click();
  await sleep(600);
  const idInput = page
    .locator('.pfield')
    .filter({ hasText: '身份证号' })
    .locator('input')
    .first();
  const idVal = await idInput.inputValue().catch(() => '');
  ok('C9 代理商视角：编辑态身份证号为明文 18 位（脱敏项可改）', /^\d{17}[\dX]$/.test(idVal), idVal);
  await page.screenshot({ path: path.join(SHOT, '_superadmin_view_agent_edit.png') });
  await page.locator('button:has-text("取消")').first().click();
  await sleep(300);

  // C10 服务商视角
  await openView(page, 'provider');
  await pickObject(page, '13900002001');
  ok('C10 服务商视角：出现「代管编辑」入口', (await page.locator('button:has-text("代管编辑")').count()) > 0);
  await page.locator('button:has-text("代管编辑")').first().click();
  await sleep(500);
  const provPhoneCell = await page.locator('.pfield').filter({ hasText: '手机号' }).first().innerText();
  ok('C11 服务商视角：编辑态手机号明文', provPhoneCell.includes('13900002001'), provPhoneCell.replace(/\n/g, ' '));
  await page.screenshot({ path: path.join(SHOT, '_superadmin_view_provider_edit.png') });
  await page.locator('button:has-text("取消")').first().click();

  ok('C12 四视角操作全程无 JS 异常', jsErrors.length === 0, jsErrors.slice(0, 2).join(' | '));

  console.log(`\n${pass}/${pass + fails.length} 通过`);
  if (fails.length) console.log('失败项：\n - ' + fails.join('\n - '));
}

try {
  await main();
} finally {
  await cleanup();
}
process.exit(fails.length ? 1 : 0);
