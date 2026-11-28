/**
 * web 登录页「普通用户 / 管理员」身份单选 → 按成员层级直达对应独立工作台 E2E（2026-11-19 修订）。
 *
 * 前置：:3000(最新 dist)、web :5173 vite dev、admin :5174 vite dev 均在线。
 *   node scripts/_verify_login_as_ui.mjs
 *
 * 🔴 核心契约（用户拍板 2026-11-19）：
 *   入团 USER 选「管理员」→ 绝不默认 /admin/dashboard，按其团队成员 orgType 精确落点：
 *     PROVIDER(服务商层) → /sp/studio
 *     AGENT(代理商层)    → /agent/dashboard
 *     CONSOLE(总台层)    → /admin/dashboard
 *
 * 判定矩阵：
 *  ① UI 两个单选存在、默认选中「普通用户」
 *  ② 纯 USER(13900001002) + 管理员 → 拦截（error、留在 /login、不落会话）
 *  ③ 纯 USER + 普通用户 → web（落 :5173 /user/*）
 *  ④ 入团 USER(18963818841) 三层 orgType 切换 + 管理员 → 分别直达各自工作台
 *  ⑤ 入团 USER + 普通用户 → web（单选互不混淆：同账号不同单选落不同端）
 *  ⑥ SP(13800000001) + 普通用户 → 直达 /sp/studio（阻止穿越 web）
 *  ⑦ ADMIN(13800000002) + 普通用户 → 直达 /admin/dashboard（阻止穿越 web）
 *
 * 防泄漏：每用例独立 context（cookie/localStorage 隔离）；try/finally 关浏览器+恢复 DB 成员层级；
 *        process.exitCode 移出 finally。
 */
import { chromium } from 'playwright';
import { PrismaClient } from '../apps/server/prisma/prisma-client/index.js';

const DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
process.env.DATABASE_URL = DATABASE_URL;

const WEB = process.env.WEB_BASE || 'http://localhost:5173';
const ADMIN = process.env.ADMIN_BASE || 'http://localhost:5174';
const PW = 'dev123456';
const MEMBER_PHONE = '18963818841'; // 唯一入团 USER 测试号

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log('  ✅', name); }
  else { fail++; console.log('  ❌', name, detail ? '| ' + detail : ''); }
};

const browser = await chromium.launch({ headless: true });
const prisma = new PrismaClient();
async function freshContext() {
  return await browser.newContext({ viewport: { width: 1100, height: 900 } });
}

/**
 * 登录一次，跟踪跨端跳转链，返回最终 URL 与落地会话。
 * 用 waitForURL 覆盖 web→admin 的 location.href + 票据兑换后的 history.replaceState。
 */
async function doLogin(phone, loginAs) {
  const ctx = await freshContext();
  try {
    const page = await ctx.newPage();
    await page.goto(`${WEB}/login`, { waitUntil: 'domcontentloaded' });
    await page.locator('input[type="tel"], input[type="text"]').first().fill(phone);
    await page.locator('input[type="password"]').first().fill(PW);
    if (loginAs === 'admin') {
      await page.locator('[data-testid="login-as-admin"] input[type="radio"]').check();
    }
    await page.locator('button[type="submit"]').first().click();
    await page.waitForTimeout(2200); // 等待登录 + 票据申请 + 跨端兑换 + 路由落地
    const url = page.url();
    const err = page.locator('.bg-red-900\\/40');
    const errorVisible = await err.isVisible().catch(() => false);
    const errorText = errorVisible ? (await err.textContent())?.trim() : '';
    return { url, errorVisible, errorText };
  } finally {
    await ctx.close();
  }
}

/** 规范化 URL → origin + pathname（去 query/hash） */
function loc(u) {
  try { const x = new URL(u); return `${x.origin}${x.pathname}`; }
  catch { return u; }
}

try {
  console.log('\n=== ① UI 默认态 ===');
  {
    const ctx = await freshContext();
    const page = await ctx.newPage();
    await page.goto(`${WEB}/login`, { waitUntil: 'domcontentloaded' });
    const userRadio = page.locator('[data-testid="login-as-user"] input[type="radio"]');
    const adminRadio = page.locator('[data-testid="login-as-admin"] input[type="radio"]');
    ok('普通用户单选存在', await userRadio.count() === 1);
    ok('管理员单选存在', await adminRadio.count() === 1);
    ok('默认选中普通用户', await userRadio.isChecked());
    ok('默认未选中管理员', !(await adminRadio.isChecked()));
    // 单选互斥：选管理员后普通用户自动取消
    await adminRadio.check();
    ok('单选互斥：选管理员后普通用户取消', !(await userRadio.isChecked()) && await adminRadio.isChecked());
    await ctx.close();
  }

  console.log('\n=== ② 纯 USER + 管理员 → 拦截 ===');
  {
    const r = await doLogin('13900001002', 'admin');
    ok('留在 web 登录页（未穿越运营端）', loc(r.url).includes('5173') && loc(r.url).includes('/login'), r.url);
    ok('显示拦截错误文案', r.errorVisible && /不是任何团队|member|administrator/i.test(r.errorText || ''), r.errorText);
  }

  console.log('\n=== ③ 纯 USER + 普通用户 → web ===');
  {
    const r = await doLogin('13900001002', 'user');
    ok('进入 web 端（非 5174）', !loc(r.url).includes('5174'), r.url);
    ok('落到 /user/* 工作台', loc(r.url).includes('/user'), r.url);
  }

  // —— ④ 三层 orgType 切换 + 管理员 → 各自工作台（证明非默认 admin）——
  const memberRow = await prisma.orgStaff.findFirst({ where: { phone: MEMBER_PHONE } });
  if (!memberRow) {
    fail++;
    console.log('  ❌ 找不到入团测试账号成员记录', MEMBER_PHONE);
  } else {
    const origOrgType = memberRow.orgType;
    const origOrgId = memberRow.orgId;
    const layers = [
      { orgType: 'CONSOLE', orgId: 'console', expect: '/admin/dashboard', label: '总台层' },
      { orgType: 'AGENT', expect: '/agent/dashboard', label: '代理商层' },
      { orgType: 'PROVIDER', expect: '/sp/studio', label: '服务商层' },
    ];
    try {
      for (const layer of layers) {
        console.log(`\n=== ④ ${layer.label}(${layer.orgType}) + 管理员 → ${layer.expect} ===`);
        await prisma.orgStaff.update({
          where: { id: memberRow.id },
          data: { orgType: layer.orgType, orgId: layer.orgId ?? origOrgId },
        });
        const r = await doLogin(MEMBER_PHONE, 'admin');
        ok('直达运营端', loc(r.url).includes('5174'), r.url);
        ok(`落到对应工作台 ${layer.expect}`, loc(r.url).endsWith(layer.expect), r.url);
        ok('URL 无残留 ticket', !r.url.includes('ticket='), r.url);
      }
    } finally {
      // 严格恢复，避免污染其他测试
      await prisma.orgStaff.update({
        where: { id: memberRow.id },
        data: { orgType: origOrgType, orgId: origOrgId },
      });
      console.log(`\n  已恢复成员层级: ${origOrgType} / ${origOrgId}`);
    }
  }

  console.log('\n=== ⑤ 入团 USER + 普通用户 → web（单选互不混淆）===');
  {
    const r = await doLogin(MEMBER_PHONE, 'user');
    ok('选普通用户进入 web 端（非 5174）', !loc(r.url).includes('5174'), r.url);
    ok('同一入团账号：选普通用户≠选管理员落点', !loc(r.url).endsWith('/admin/dashboard'), r.url);
  }

  console.log('\n=== ⑥ SP + 普通用户 → 直达 /sp/studio（阻止穿越 web）===');
  {
    const r = await doLogin('13800000001', 'user');
    ok('直达运营端', loc(r.url).includes('5174'), r.url);
    ok('落到服务商工作台 /sp/studio', loc(r.url).endsWith('/sp/studio'), r.url);
  }

  console.log('\n=== ⑦ ADMIN + 普通用户 → 直达 /admin/dashboard（阻止穿越 web）===');
  {
    const r = await doLogin('13800000002', 'user');
    ok('直达运营端', loc(r.url).includes('5174'), r.url);
    ok('落到管理总台工作台 /admin/dashboard', loc(r.url).endsWith('/admin/dashboard'), r.url);
  }
} catch (e) {
  fail++;
  console.error('E2E ERROR', e);
} finally {
  await browser.close();
  await prisma.$disconnect();
}

console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`);
process.exitCode = fail ? 1 : 0;
