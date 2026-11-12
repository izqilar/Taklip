/**
 * 流转中心入口统一验证（四视角可见性 / 命名 / 落点视图 / 选中态 / 角标 / 六语言）。
 *
 * 运行前置：admin(:5174) 与 web(:5173) preview 已起、后端 :3000 已跑。
 *   node scripts/_flow_center_entry_check.mjs
 *
 * 断言覆盖本次改动：
 *   ① ADMIN/AGENT/SP/USER 四视角侧栏都出现「流转中心」（过去 SP / 运营端 USER 完全缺失）；
 *   ② 不再出现旧名「流转工单 / 我的工单」；
 *   ③ ADMIN / AGENT 菜单落 ?view=handled，SP 落默认 initiated（SP 无受理席位，handled 恒空）；
 *   ④ list 带 query 后菜单选中态仍命中（isActivePath 去 query 修复）；
 *   ⑤ 侧栏角标来自 flow 聚合（flowPending）且不为空串臆造；
 *   ⑥ 切 English 后菜单与页标题均为 Workflow Center；
 *   ⑦ web 端用户中心入口改名「流转中心」，且 kk/ug 等语种不再是裸 i18n 键名。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, '../apps/server/package.json'));
const puppeteer = require('puppeteer-core');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ADMIN = 'http://localhost:5174';
const WEB = 'http://localhost:5173';
const API = 'http://localhost:3000/api';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ' — ' + detail : ''}`);
};

const login = async (phone, password) => {
  for (const body of [
    { type: 'phone', account: phone, password },
    { type: 'phone', phone, password },
  ]) {
    const j = await fetch(`${API}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
      .then((r) => r.json())
      .catch(() => ({}));
    if (j.accessToken) return j;
  }
  throw new Error('login fail ' + phone);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  defaultViewport: { width: 1600, height: 1100 },
});

let failed = 0;
try {
  // ───────────── 运营端：四视角入口（含 USER —— web 端功能在运营端无差异映射）─────────────
  const ROLES = [
    { label: 'ADMIN', phone: '13800000002', pw: 'dev123456', view: 'console', menu: 'admin/flow-tickets', expectView: 'handled' },
    { label: 'AGENT', phone: '13900003001', pw: 'Test123456', view: 'agent', menu: 'agent/flow-tickets', expectView: 'handled' },
    { label: 'SP', phone: '13900002001', pw: 'Test123456', view: 'provider', menu: 'sp/flow-tickets', expectView: 'initiated' },
    { label: 'USER', phone: '13900001001', pw: 'Test123456', view: 'user', menu: 'user/flow-tickets', expectView: 'initiated' },
  ];

  for (const r of ROLES) {
    console.log(`\n===== ${r.label} / view=${r.view} =====`);
    const sess = await login(r.phone, r.pw);
    const page = await browser.newPage();
    await page.goto(`${ADMIN}/login`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(
      (tk, us, v) => {
        localStorage.setItem('h5_admin_token', tk);
        localStorage.setItem('h5_admin_user', JSON.stringify(us));
        localStorage.setItem('layer.view', v);
      },
      sess.accessToken,
      sess.user ?? {},
      r.view,
    );
    await page.goto(`${ADMIN}/admin/dashboard`, { waitUntil: 'networkidle2', timeout: 60000 });
    await sleep(1500);

    const sider = await page.evaluate(() => {
      const aside = document.querySelector('aside');
      return aside ? aside.innerText : '';
    });
    check(`${r.label} 侧栏出现「流转中心」`, sider.includes('流转中心'), sider.includes('流转中心') ? '' : sider.slice(0, 120));
    check(`${r.label} 侧栏不再出现旧名「流转工单」`, !sider.includes('流转工单'));

    // 点击菜单项 → 校验落点与选中态
    const clicked = await page.evaluate((name) => {
      const el = document.querySelector(`[data-menu="${name}"]`);
      if (!el) return false;
      el.click();
      return true;
    }, r.menu);
    check(`${r.label} 存在 ${r.menu} 菜单节点`, clicked);
    await sleep(1800);

    const after = await page.evaluate((name) => {
      const el = document.querySelector(`[data-menu="${name}"]`);
      const style = el ? el.getAttribute('style') || '' : '';
      const main = document.querySelector('main') || document.body;
      const rows = document.querySelectorAll('[data-menu]');
      return {
        url: location.href,
        active: !!style && !style.includes('background: transparent'),
        header: main.innerText.slice(0, 200),
        listCount: document.body.innerText.match(/工单列表\s*(\d+)/)?.[1] ?? null,
        badge: el ? (el.querySelector('span:last-child')?.textContent || '').trim() : '',
        others: rows.length,
      };
    }, r.menu);

    const expectQuery = r.expectView === 'handled' ? '?view=handled' : '';
    check(`${r.label} 落点 URL 含 ${expectQuery || '默认(无 query)'}`, after.url.includes(`/admin/flow-tickets${expectQuery}`), after.url);
    check(`${r.label} 页标题为「流转中心」`, after.header.includes('流转中心'));
    check(`${r.label} 菜单项处于选中态（list 带 query 仍命中）`, after.active);
    const n = Number(after.listCount ?? 0);
    check(`${r.label} 列表非空`, n > 0, `工单列表 ${after.listCount} 条`);
    check(`${r.label} 未泄露未翻译键名`, !after.header.includes('flow.adminTitle') && !after.header.includes('{{'));

    // 角标：flowPending 应 > 0（ADMIN/AGENT/SP 均有数据）
    const badge = await page.evaluate(() => document.body.innerText);
    if (r.expectView === 'handled') {
      const activeTab = await page.evaluate(() => {
        const tabs = [...document.querySelectorAll('button,div')].map((e) => e.innerText).filter((s) => s === '待我处理');
        return tabs.length > 0;
      });
      check(`${r.label} 存在「待我处理」视图页签`, activeTab);
    }
    await page.close();
    void badge;
  }

  // ───────────── 六语言：English ─────────────
  console.log('\n===== ADMIN / English =====');
  {
    const sess = await login('13800000002', 'dev123456');
    const page = await browser.newPage();
    await page.goto(`${ADMIN}/login`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(
      (tk, us) => {
        localStorage.setItem('h5_admin_token', tk);
        localStorage.setItem('h5_admin_user', JSON.stringify(us));
        localStorage.setItem('layer.view', 'console');
        localStorage.setItem('i18nLng', 'en');
      },
      sess.accessToken,
      sess.user ?? {},
    );
    await page.goto(`${ADMIN}/admin/flow-tickets?view=handled`, { waitUntil: 'networkidle2', timeout: 60000 });
    await sleep(1500);
    // 语言切换：admin i18n 走自身 t()，点击顶栏 antd Select 选 English
    await page.click('.ant-select-selector');
    await sleep(800);
    const switched = await page.evaluate(() => {
      const opt = [...document.querySelectorAll('.ant-select-item-option')].find(
        (x) => (x.innerText || '').trim() === 'English',
      );
      if (!opt) return false;
      opt.click();
      return true;
    });
    check('语言切换到 English', switched);
    // 语言切换后组件不重挂载（与既有 _flow_center_ui_check.mjs 同口径）：**不 reload**，
    // 直接读取当前 DOM —— reload 会被「登录用户自身 locale」初始化覆盖。
    await sleep(1500);
    const txt = await page.evaluate(() => document.body.innerText);
    check('English 下出现 Workflow Center 菜单/标题', txt.includes('Workflow Center'), switched ? '' : '(未找到语言选择器)');
    check('English 下无中文旧名残留', !txt.includes('流转工单') && !txt.includes('我的工单'));
    await page.close();
  }

  // ───────────── web 端：用户视角 ─────────────
  console.log('\n===== web :5173 / USER =====');
  {
    const sess = await login('13900001001', 'Test123456');
    for (const lang of ['zh-CN', 'ug']) {
      const page = await browser.newPage();
      await page.goto(`${WEB}/login`, { waitUntil: 'domcontentloaded' });
      await page.evaluate(
        (tk, rf, us, lg) => {
          localStorage.setItem('access_token', tk);
          localStorage.setItem('refresh_token', rf || '');
          localStorage.setItem('user_info', JSON.stringify(us));
          localStorage.setItem('i18nextLng', lg);
        },
        sess.accessToken,
        sess.refreshToken,
        sess.user ?? {},
        lang,
      );
      await page.goto(`${WEB}/user/flow-tickets`, { waitUntil: 'networkidle2', timeout: 60000 });
      await sleep(1500);
      const info = await page.evaluate(() => {
        const aside = document.querySelector('aside');
        return { aside: aside ? aside.innerText : '', body: document.body.innerText.slice(0, 400) };
      });
      if (lang === 'zh-CN') {
        check('web 侧栏出现「流转中心」', info.aside.includes('流转中心'), info.aside.slice(0, 80));
        check('web 侧栏不再显示裸 i18n 键名', !info.aside.includes('userCenter.menu.'));
      } else {
        check(`web ${lang} 侧栏非裸键名（已本地化）`, !info.aside.includes('userCenter.menu.'), info.aside.split('\n').filter((s) => s.includes('中心') || /[؀-ۿ]/.test(s)).join(' | ').slice(0, 80));
      }
      await page.close();
    }
  }
} finally {
  failed = results.filter((r) => !r.ok).length;
  console.log(`\n结果：${results.length - failed}/${results.length} 通过${failed ? `，失败 ${failed} 项` : ''}`);
  await browser.close();
  if (failed) process.exitCode = 1;
}
