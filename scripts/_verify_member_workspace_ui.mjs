/**
 * 入团用户身份改造 v2.1.0 · 成员工作台 UI 冒烟（运营端 :5174）
 *
 * 检查：入团 USER 登录运营端 → 落 /admin/member（成员工作台，不是经营总览）、
 * 面包屑/账号胶囊显示「团队成员」、模块按岗位权限投影、等待授权页可渲染、无控制台报错。
 *
 * 依赖：server :3000 与 admin dev :5174 已启动；测试账号 18963818841（CONSOLE 成员）。
 */
import { chromium } from 'playwright';

const ADMIN = 'http://localhost:5174';
const ACCOUNT = '18963818841';
const PASSWORD = 'dev123456';

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) {
    pass += 1;
    console.log('  ✅', name);
  } else {
    fail += 1;
    console.log('  ❌', name, detail ? `| ${detail}` : '');
  }
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e?.message ?? e)));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});

try {
  await page.goto(`${ADMIN}/login`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel(/账号|account/i).fill(ACCOUNT).catch(async () => {
    await page.locator('input').nth(1).fill(ACCOUNT);
  });
  await page.getByLabel(/密码|password/i).fill(PASSWORD).catch(async () => {
    await page.locator('input[type="password"]').fill(PASSWORD);
  });
  await page.getByRole('button', { name: /登\s*录|sign\s*in/i }).click();

  await page.waitForTimeout(5000);
  console.log('    [debug] url=', page.url());
  const dbg = await page.locator('body').innerText();
  console.log('    [debug] body=', dbg.replace(/\s+/g, ' ').slice(0, 300));
  // 落点：成员工作台（容忍前端路由先跳转再重定向）
  await page.waitForURL(/\/admin\/member|\/member\/waiting/, { timeout: 30_000 }).catch(() => {});
  const url = new URL(page.url());
  ok('入团 USER 登录后落成员工作台', url.pathname === '/admin/member', url.pathname);

  await page.waitForSelector('[data-testid="member-workspace"], [data-testid="member-waiting"]', { timeout: 20_000 });
  const hasWorkspace = await page.locator('[data-testid="member-workspace"]').count();
  const hasWaiting = await page.locator('[data-testid="member-waiting"]').count();
  ok('成员工作台骨架渲染', hasWorkspace > 0, `workspace=${hasWorkspace} waiting=${hasWaiting}`);
  ok('未误落等待授权页（该成员已授权）', hasWaiting === 0);

  const crumbs = (await page.locator('header, .top').first().innerText().catch(() => '')) || (await page.locator('body').innerText());
  ok('面包屑含「团队成员」（M-15）', crumbs.includes('团队成员'), crumbs.slice(0, 120));

  const body = await page.locator('body').innerText();
  ok('身份卡展示岗位（客服/工单）', body.includes('客服/工单'), '');
  ok('不出现「用户视角」回落', !body.includes('用户视角'));
  const modules = await page.locator('[data-testid^="member-module-"]').count();
  ok('模块按权限投影（>0）', modules > 0, `modules=${modules}`);
  // 菜单投影（M-16）：成员侧栏不得出现拥有者经营总览 / 平台级设置
  const menuText = (await page.locator('[data-menu]').allInnerTexts()).join(' | ');
  ok('侧栏不含「经营总览」', !menuText.includes('经营总览'), menuText.slice(0, 160));
  ok('侧栏不含「角色与权限」', !menuText.includes('角色与权限'));
  ok('侧栏不含「系统设置」', !menuText.includes('系统设置'));
  ok('侧栏仅保留已授权模块', menuText.includes('流转中心') && !menuText.includes('钱包总览'), menuText.slice(0, 160));

  // 等待授权页：只渲染等待壳，不出现业务菜单与资格升格入口（P1/P2）。
  await page.goto(`${ADMIN}/member/waiting`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="member-waiting"]', { timeout: 20_000 });
  ok('等待授权页渲染', (await page.locator('[data-testid="member-waiting"]').count()) > 0);
  const waitingMenus = await page.locator('[data-menu]').count();
  ok('等待授权页无业务菜单', waitingMenus === 0, `menus=${waitingMenus}`);
  const waitingBody = await page.locator('body').innerText();
  ok('等待授权页无升格入口', !waitingBody.includes('成为代理商') && !waitingBody.includes('成为服务商'));
  ok('成员工作台无升格入口', !body.includes('成为代理商') && !body.includes('成为服务商'));

  const fatal = errors.filter((e) => !/Failed to load resource|favicon|ResizeObserver|antd v5 support React/i.test(e));
  ok('无控制台致命报错', fatal.length === 0, fatal.slice(0, 3).join(' | '));
} catch (e) {
  fail += 1;
  console.error('  ❌ UI 冒烟中断：', e?.message ?? e);
} finally {
  await browser.close();
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail === 0 ? 0 : 1;
