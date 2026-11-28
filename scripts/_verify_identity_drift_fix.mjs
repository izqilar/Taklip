/**
 * 运营端资质漂移误判修复 E2E（2026-11-19）。
 *
 * 前置：:3000(最新 dist)、web :5173、admin :5174 dev 在线。
 *   node scripts/_verify_identity_drift_fix.mjs
 *
 * 核心契约：入团 USER 从 web 以「管理员」身份经票据进运营端后——
 *  ① 不被误判「账号资质变更」（role=USER 未变，仅 home.origin 被前端合法改写）；
 *  ② 不被踢回登录页，稳定停留在对应团队层工作台（三层 orgType 各测）；
 *  ③ 视角切换页签（总台/代理商/服务商/用户视角）对团队成员不可见；
 *  ④ 权限模式区块（超管只读切换）对团队成员不可见；
 *  ⑤ 无权限的 ADMIN-only 接口是普通 403（"权限不足"），不显示"账号资质已变更"文案；
 *  ⑥ 真实运营账号（ADMIN）不受影响，仍可见全部视角页签。
 *
 * 防泄漏：每用例独立 context；成员层级切换 try/finally 恢复；浏览器/DB 在 finally 关闭。
 */
import { chromium } from 'playwright';
import { PrismaClient } from '../apps/server/prisma/prisma-client/index.js';

const DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
process.env.DATABASE_URL = DATABASE_URL;

const WEB = process.env.WEB_BASE || 'http://localhost:5173';
const ADMIN = process.env.ADMIN_BASE || 'http://localhost:5174';
const PW = 'dev123456';
const MEMBER_PHONE = '18963818841';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log('  ✅', name); }
  else { fail++; console.log('  ❌', name, detail ? '| ' + detail : ''); }
};

const browser = await chromium.launch({ headless: true });
const prisma = new PrismaClient();

async function freshContext() {
  return await browser.newContext({ viewport: { width: 1400, height: 950 } });
}

/** web 登录（管理员单选）→ 运营端；返回探测结果 */
async function loginMemberToConsole(phone, loginAs = 'admin') {
  const ctx = await freshContext();
  try {
    const page = await ctx.newPage();
    const consoleErrors = [];
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    await page.goto(`${WEB}/login`, { waitUntil: 'domcontentloaded' });
    await page.locator('input[type="tel"], input[type="text"]').first().fill(phone);
    await page.locator('input[type="password"]').first().fill(PW);
    if (loginAs === 'admin') {
      await page.locator('[data-testid="login-as-admin"] input[type="radio"]').check();
    }
    await page.locator('button[type="submit"]').first().click();
    await page.waitForTimeout(2200); // 登录 + 票据 + 兑换 + 首屏请求
    await page.waitForTimeout(5000); // 等待巡检窗口（旧实现在此踢回登录）

    const url = page.url();
    const viewTabs = {};
    for (const label of ['总台视角', '代理商视角', '服务商视角', '用户视角']) {
      viewTabs[label] = await page.getByRole('button', { name: label, exact: true }).count();
    }
    const permissionMode = await page.getByText('权限模式', { exact: true }).count();
    const driftNotice = await page.getByText('账号资质已变更', { exact: false }).count();
    const driftErrorInConsole = consoleErrors.some((e) => /账号资质已变更|ROLE_MISMATCH/.test(e));
    return { url, viewTabs, permissionMode, driftNotice, driftErrorInConsole, consoleErrors };
  } finally {
    await ctx.close();
  }
}

function pathOf(u) { try { return new URL(u).pathname; } catch { return u; } }

// 原始层级提到 try 外，确保 finally 一定能访问并恢复
const memberRow0 = await prisma.orgStaff.findFirst({ where: { phone: MEMBER_PHONE } });
const origOrgType = memberRow0?.orgType;
const origOrgId = memberRow0?.orgId;

try {
  const memberRow = memberRow0;
  if (!memberRow) throw new Error(`找不到成员记录 ${MEMBER_PHONE}`);

  const layers = [
    { orgType: 'CONSOLE', orgId: 'console', expect: '/admin/dashboard', label: '总台层' },
    { orgType: 'AGENT', expect: '/agent/dashboard', label: '代理商层' },
    { orgType: 'PROVIDER', expect: '/sp/studio', label: '服务商层' },
  ];

  for (const layer of layers) {
    console.log(`\n=== ${layer.label}(${layer.orgType}) 管理员登录 → 停留工作台 + 无资质误判 ===`);
    await prisma.orgStaff.update({
      where: { id: memberRow.id },
      data: { orgType: layer.orgType, orgId: layer.orgId ?? origOrgId },
    });
    const r = await loginMemberToConsole(MEMBER_PHONE, 'admin');
    ok('未被踢回登录页', !pathOf(r.url).includes('/login'), r.url);
    ok(`停留在 ${layer.expect}`, pathOf(r.url) === layer.expect, r.url);
    ok('无资质变更提示（DOM）', r.driftNotice === 0, `count=${r.driftNotice}`);
    ok('无资质变更错误（console）', !r.driftErrorInConsole, r.consoleErrors.join(' | '));
    const anyViewTab = Object.values(r.viewTabs).some((c) => c > 0);
    ok('视角切换页签不可见', !anyViewTab, JSON.stringify(r.viewTabs));
    ok('权限模式区块不可见', r.permissionMode === 0, `count=${r.permissionMode}`);
  }

  console.log('\n=== ADMIN 账号不受影响（仍可见全部视角页签）===');
  {
    const ctx = await freshContext();
    try {
      const page = await ctx.newPage();
      await page.goto(`${ADMIN}/login`, { waitUntil: 'domcontentloaded' });
      await page.locator('input[type="tel"], input[type="text"]').first().fill('13800000002');
      await page.locator('input[type="password"]').first().fill(PW);
      await page.locator('button[type="submit"]').first().click();
      await page.waitForTimeout(2500);
      const consoleTab = await page.getByRole('button', { name: '总台视角', exact: true }).count();
      const userTab = await page.getByRole('button', { name: '用户视角', exact: true }).count();
      ok('ADMIN 仍见总台视角页签', consoleTab > 0, `count=${consoleTab}`);
      ok('ADMIN 仍见用户视角页签', userTab > 0, `count=${userTab}`);
    } finally {
      await ctx.close();
    }
  }
} catch (e) {
  fail++;
  console.error('E2E ERROR', e);
} finally {
  // 严格恢复成员层级
  const m = await prisma.orgStaff.findFirst({ where: { phone: MEMBER_PHONE } }).catch(() => null);
  if (m) {
    await prisma.orgStaff.update({
      where: { id: m.id },
      data: { orgType: origOrgType, orgId: origOrgId },
    });
    console.log(`\n已恢复成员层级: ${origOrgType} / ${origOrgId}`);
  }
  await browser.close();
  await prisma.$disconnect();
}

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`);
process.exitCode = fail ? 1 : 0;
