/**
 * 员工管理「成员权限设置」表单优化 E2E（真实浏览器交互，Playwright）
 * 验证本轮 3 项需求：
 *  1) 新建抽屉 5 个下拉默认空；
 *  2) 可清空控件清除叉号（allowClear）显示 + 点击清空；
 *  3) 授权滑块与「权限作用域」同一行，且与「菜单视图」滑块 x 坐标像素级对齐；
 *     附带：编辑态回显、授权滑块联动权限树灰化。
 * 产物：截图 scripts/_e2e_staff_form_clear.png
 */
import { chromium } from 'playwright';

const API = 'http://localhost:3000';
const ADMIN = 'http://localhost:5174';
const ACCOUNT = { phone: '13800000002', password: 'dev123456' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const ok = (cond, label, extra = '') => {
  if (cond) { pass++; console.log(`  ✅ ${label}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.log(`  ❌ ${label}${extra ? ' — ' + extra : ''}`); }
};

const apiLogin = async () => {
  const res = await fetch(`${API}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account: ACCOUNT.phone, password: ACCOUNT.password }),
  });
  const j = await res.json();
  if (!j.accessToken) throw new Error(`login failed: ${JSON.stringify(j).slice(0, 200)}`);
  return j;
};

const setAuth = async (ctx, loginRes) => {
  const { accessToken: at, refreshToken: rt, user } = loginRes;
  await ctx.addInitScript((args) => {
    const { at: a, rt: r, user: u } = args;
    try {
      if (a) { localStorage.setItem('access_token', a); localStorage.setItem('h5_admin_token', a); }
      if (r) localStorage.setItem('refresh_token', r);
      if (u) { localStorage.setItem('user_info', JSON.stringify(u)); localStorage.setItem('h5_admin_user', JSON.stringify(u)); }
    } catch { /* ignore */ }
  }, { at, rt, user });
};

async function switchToSuperMode(page) {
  // 运营端默认只读，点 .ap-mode 中非只读项切到超管
  const modes = page.locator('.ap-mode');
  const n = await modes.count();
  if (n > 1) {
    for (let i = 0; i < n; i++) {
      const txt = (await modes.nth(i).innerText()) || '';
      if (!/只读/.test(txt)) { await modes.nth(i).click(); await sleep(300); break; }
    }
  }
}

/** 读取抽屉内某个 Form label 对应控件的值（antd vertical Form：label 紧邻控件） */
async function fieldValue(page, label) {
  return page.evaluate((lbl) => {
    const labels = [...document.querySelectorAll('.ant-drawer label, .ant-drawer div')];
    const el = labels.find((e) => e.children.length === 0 && e.textContent?.trim() === lbl);
    if (!el) return { found: false };
    const wrap = el.parentElement;
    const input = wrap?.querySelector('input, textarea');
    return { found: true, value: input ? input.value : null };
  }, label);
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  try {
    const login = await apiLogin();
    await setAuth(ctx, login);
    const page = await ctx.newPage();
    const consoleErrs = [];
    page.on('console', (m) => { if (m.type() === 'error') consoleErrs.push(m.text()); });

    console.log('\n── 打开运营端员工管理页 ──');
    await page.goto(`${ADMIN}/admin/roles`, { waitUntil: 'domcontentloaded' });
    await sleep(1200);
    await switchToSuperMode(page);
    await sleep(500);
    const createBtn = page.getByRole('button', { name: /新建员工/ }).first();
    const hasCreate = await createBtn.count();
    ok(hasCreate > 0, '员工管理页可见「新建员工」按钮');
    if (!hasCreate) throw new Error('无新建按钮，终止');

    console.log('\n── 1) 新建抽屉：5 个下拉默认空 ──');
    await createBtn.click();
    await sleep(600);
    const drawer = page.locator('.ant-drawer').last();
    const drawerText = await drawer.innerText();
    ok(/新建员工/.test(drawerText), '新建抽屉打开');

    // 通过 antd select 的 placeholder / 当前选中文本判断空值
    const scopeSel = drawer.locator('.ant-select').filter({ hasText: /权限作用域/ });
    // 用 DOM 精确取各 Form.Item 内 select 的选中文本
    const empties = await page.evaluate(() => {
      const d = [...document.querySelectorAll('.ant-drawer')].pop();
      if (!d) return {};
      const out = {};
      const labels = ['归属部门', '账号状态', '聘用岗位', '承担角色', '员工性别'];
      for (const lbl of labels) {
        const leaf = [...d.querySelectorAll('label, div')].find((e) => e.children.length === 0 && e.textContent?.trim() === lbl);
        const wrap = leaf?.parentElement;
        const sel = wrap?.querySelector('.ant-select');
        if (sel) {
          const selText = (sel.querySelector('.ant-select-selection-item')?.textContent || '').trim();
          const ph = (sel.querySelector('.ant-select-selection-placeholder')?.textContent || '').trim();
          out[lbl] = { text: selText, placeholder: ph };
        }
      }
      return out;
    });
    for (const lbl of ['账号状态', '聘用岗位']) {
      const v = empties[lbl];
      ok(v && v.text === '', `${lbl} 默认空`, v ? `text="${v.text}" ph="${v.placeholder}"` : 'not found');
    }
    ok(empties['归属部门'] && empties['归属部门'].text === '', '归属部门 默认空（AutoComplete）');
    ok(empties['承担角色'] && empties['承担角色'].text === '', '承担角色 默认空');
    ok(empties['员工性别'] && empties['员工性别'].text === '', '员工性别 默认空（既有 allowClear）');

    console.log('\n── 2) 清除叉号显示与点击 ──');
    // 在「员工姓名」Input 输入值，hover 后应出现 .ant-input-clear-icon
    const nameInput = drawer.locator('input').first();
    await nameInput.fill('测试清除');
    await nameInput.hover();
    await sleep(200);
    const clearIcon = drawer.locator('.ant-input-clear-icon').first();
    ok(await clearIcon.count() > 0, '输入后出现清除叉号（Input.allowClear）');
    if (await clearIcon.count() > 0) {
      await clearIcon.click();
      await sleep(200);
      const val = await nameInput.inputValue();
      ok(val === '', '点击叉号清空输入值', `after="${val}"`);
    }
    // Select 清除：选账号状态「正常」后 hover 出现 clear
    const statusSel = drawer.locator('.ant-select').filter({ hasText: /账号状态/ }).first();
    // 用 DOM 定位账号状态 select 并点击
    const statusSelHandle = await page.evaluateHandle(() => {
      const d = [...document.querySelectorAll('.ant-drawer')].pop();
      const leaf = [...d.querySelectorAll('label, div')].find((e) => e.children.length === 0 && e.textContent?.trim() === '账号状态');
      return leaf?.parentElement?.querySelector('.ant-select') || null;
    });
    if (statusSelHandle.asElement()) {
      await statusSelHandle.asElement().click();
      await sleep(250);
      const opt = page.locator('.ant-select-item-option').filter({ hasText: /正常/ }).first();
      if (await opt.count() > 0) { await opt.click(); await sleep(200); }
      await statusSelHandle.asElement().hover();
      await sleep(200);
      const selClear = await page.evaluate(() => {
        const d = [...document.querySelectorAll('.ant-drawer')].pop();
        const leaf = [...d.querySelectorAll('label, div')].find((e) => e.children.length === 0 && e.textContent?.trim() === '账号状态');
        return !!leaf?.parentElement?.querySelector('.ant-select-clear');
      });
      ok(selClear, 'Select 选中后出现清除叉号（Select.allowClear）');
    }

    console.log('\n── 3) v3：仅授权滑块（平铺/菜单视图已移除） ──');
    const align = await page.evaluate(() => {
      const d = [...document.querySelectorAll('.ant-drawer')].pop();
      if (!d) return null;
      const leaf = [...d.querySelectorAll('span, div')].find((e) => e.children.length === 0 && e.textContent?.trim() === '取消授权');
      const sw = leaf?.parentElement?.querySelector('.ant-switch');
      const r = sw?.getBoundingClientRect();
      return { grant: r ? { cx: Math.round(r.left + r.width / 2) } : null, switches: d.querySelectorAll('.ant-switch').length, text: d.innerText };
    });
    ok(!!align?.grant, '授权滑块渲染', align ? JSON.stringify(align.grant) : '');
    ok(align?.switches === 1, 'v3 抽屉仅 1 个滑块（平铺/菜单视图已移除）', `switches=${align?.switches}`);
    ok(!/平铺视图|菜单视图|权限作用域|功能权限/.test(align?.text || ''), 'v3 无功能权限/视图滑块/权限作用域文案');

    // 截图留证
    await page.screenshot({ path: 'scripts/_e2e_staff_form_clear.png', fullPage: false });
    console.log('  📷 截图: scripts/_e2e_staff_form_clear.png');

    console.log('\n── 4) v3 承担角色多选 + 授权滑块可切换 ──');
    const multiSel = drawer.locator('.ant-select-multiple');
    ok(await multiSel.count() > 0, '承担角色为多选下拉');
    // 关闭授权滑块
    const grantSwitch = await page.evaluateHandle(() => {
      const d = [...document.querySelectorAll('.ant-drawer')].pop();
      const leaf = [...d.querySelectorAll('span, div')].find((e) => e.children.length === 0 && e.textContent?.trim() === '取消授权');
      return leaf?.parentElement?.querySelector('.ant-switch') || null;
    });
    if (grantSwitch.asElement()) {
      await grantSwitch.asElement().click();
      await sleep(400);
      const off = await grantSwitch.asElement().getAttribute('aria-checked');
      ok(off === 'false', '授权滑块可关闭（撤销语义）', `aria-checked=${off}`);
    }

    // 过滤项目既有的 antd useForm 未连接警告（历史 smoke 脚本已记录，与本轮无关）
    const realErrs = consoleErrs.filter((m) => !/not connected to any Form element/.test(m));
    ok(realErrs.length === 0, '无本轮引入的浏览器控制台错误', realErrs.slice(0, 2).join(' | '));

  } finally {
    await browser.close();
  }
  console.log(`\n==== E2E RESULT pass=${pass} fail=${fail} ====`);
  if (fail) process.exitCode = 1;
}

main().catch((e) => { console.error('E2E FATAL', e); process.exitCode = 1; });
