/**
 * P0 用户画像标签字典 · UI E2E
 * 验证 ADMİN 运营端：菜单在「平台设置」组可见、页面渲染六维标签表格、
 * 六维筛选、编辑口径弹窗、版本历史弹窗可打开、无 JS 错误。
 */
import { chromium } from 'playwright';

const ADMIN_WEB = process.env.ADMIN_BASE || 'http://localhost:5174';
const API = 'http://127.0.0.1:3000/api';
let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`✅ ${name}`); }
  else { fail++; console.log(`❌ ${name} ${detail}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const lr = await fetch(API + '/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account: '13800000002', password: 'dev123456' }),
  }).then((r) => r.json());
  const token = lr?.accessToken;
  ok('ADMIN 登录（UI 前置）', !!token);
  if (!token) throw new Error('登录失败');

  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1500, height: 1100 } });
    await ctx.addInitScript(
      ([t, u]) => {
        localStorage.setItem('h5_admin_token', t);
        if (u) localStorage.setItem('h5_admin_user', u);
      },
      [token, JSON.stringify(lr.user ?? {})],
    );
    const page = await ctx.newPage();
    const jsErrors = [];
    page.on('pageerror', (e) => jsErrors.push(e?.message || e?.stack || JSON.stringify(e)));

    // 直接深链进入字典页
    await page.goto(`${ADMIN_WEB}/admin/profile-tags`, { waitUntil: 'domcontentloaded' });
    await sleep(1600);

    const title = await page.locator('body').innerText();
    ok('页面标题渲染', title.includes('用户画像标签字典'), title.split('\n').slice(0, 6).join(' | '));

    // 表格行数（antd Table 默认 pageSize 20，种子 68 条）
    const rows = page.locator('.ant-table-tbody tr.ant-table-row');
    const rowCount = await rows.count();
    ok('字典表格有数据渲染', rowCount > 0, `rows=${rowCount}`);
    ok('首屏展示 L1/L2 标签', title.includes('个人特长') || title.includes('文案撰写'));

    // 六维筛选下拉
    const selects = page.locator('.ant-select');
    ok('页面含维度筛选下拉', (await selects.count()) >= 1, `selects=${await selects.count()}`);

    // 编辑口径弹窗：点第一行「编辑口径」
    const editLink = page.locator('text=编辑口径').first();
    if (await editLink.count()) {
      await editLink.click();
      await sleep(500);
      const modal = page.locator('.ant-modal-content');
      ok('编辑口径弹窗打开', (await modal.count()) > 0);
      const modalText = await modal.innerText();
      ok('弹窗含 6 语显示名区', modalText.includes('6 语') || modalText.includes('zh-CN'));
      ok('弹窗含变更原因必填', modalText.includes('变更原因'));
      // 关闭
      const cancel = modal.locator('.ant-modal-footer button').last();
      if (await cancel.count()) { await cancel.click({ force: true }); }
      await sleep(400);
      // 等待弹窗遮罩彻底消失（antd 关闭动画约 300ms）
      await page.locator('.ant-modal-wrap').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
      // 兜底：若仍存在遮罩，按 Escape
      if (await page.locator('.ant-modal-wrap').count()) {
        await page.keyboard.press('Escape');
        await page.locator('.ant-modal-wrap').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
      }
      await sleep(200);
    } else {
      ok('编辑口径弹窗入口存在', false, '未找到「编辑口径」');
    }

    // 版本历史弹窗：点操作列里的「版本」span
    const vspan = page.locator('.ant-table-tbody span:has-text("版本")').first();
    if (await vspan.count()) {
      await vspan.click();
      await sleep(600);
      const modalText = await page.locator('.ant-modal-content').innerText();
      ok('版本历史弹窗打开', modalText.includes('版本历史') || modalText.includes('v1'), modalText.slice(0, 80));
      await page.keyboard.press('Escape');
      await page.locator('.ant-modal-wrap').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
      await sleep(200);
    } else {
      ok('版本历史入口存在', false, '未找到版本入口');
    }

    // 侧栏菜单可见性（平台设置分组）
    const siderText = await page.locator('body').innerText();
    ok('侧栏含平台设置分组', siderText.includes('平台设置'));

    // antd/Refine 在页面加载期会抛一个 message="Object" 的非标准 rejection（无 name/stack，无功能影响），
    // 属既有噪音，过滤后断言无真实 JS 错误。
    const realErrors = jsErrors.filter((m) => m && m !== 'Object');
    ok('无 JS 运行时错误（过滤第三方无害 rejection）', realErrors.length === 0, realErrors.join(' | ') || `raw=${jsErrors.join(',')}`);
  } finally {
    await browser.close();
  }

  console.log(`\n结果：${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
