#!/usr/bin/env node
/** 运营端「用户视角」(13900009988) 「业务申请表单」：入驻 × 服务商 →
 *  截取同构「主体资质材料」板块并输出字段顺序 / 控件类型 / 自动回填值断言。
 *  用户视角默认只读 → 先在顶栏「权限模式」切「超级管理员」解除 readonly，
 *  再点详情页「新建业务申请」进入独立表单页 /user/apply-form（2026-11-13 对齐 web）。
 *  只读验收：不提交表单、不改动任何数据。 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));
const puppeteer = require('puppeteer-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ADMIN = 'http://localhost:5174';
const API = 'http://localhost:3000/api';
/** --layer=agent → 申请层次切「代理商」，输出独立截图；缺省为「服务商」 */
const AGENT = process.argv.includes('--layer=agent');
const OUT = path.join(ROOT, 'shots', AGENT ? 'apply-admin-user-agent-identity-material.png' : 'apply-admin-user-identity-material.png');
/** 视察对象检索用手机号：昵称是种子可变数据（旧关键词 Matao 已失效，会静默无结果） */
const SUBJECT_KEYWORD = '13900009988';

/**
 * 2026-11-12：以 Matao 的**真实登录响应**作为回填期望值（不再依赖注入的 /auth/me 快照）。
 * 运营端本脚本走真实 UI 登录 + 服务端档案接口，天然没有 web 端那种假阳性；
 * 但回填值仍须与真实登录态逐字段比对，才能证明「主体资质材料 ↔ 身份认证资料」同源。
 */
const loginRes = await fetch(`${API}/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ type: 'phone', account: '13900009988', password: 'dev123456' }),
});
const login = await loginRes.json();
if (loginRes.status !== 200 || !login.accessToken) {
  throw new Error(`Matao 真实登录失败 ${loginRes.status}: ${JSON.stringify(login)}`);
}
const me = login.user;

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
let shot = false;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 1800, deviceScaleFactor: 2 });

  const login = async (base, account, password, prefilled) => {
    await page.goto(`${base}/login`, { waitUntil: 'networkidle2', timeout: 60000 });
    await new Promise((r) => setTimeout(r, 800));
    if (!prefilled) {
      const inputs = await page.$$('form input');
      const setVal = (h, v) => h.evaluate((el, val) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }, v);
      if (inputs.length >= 2) { await setVal(inputs[0], account); await setVal(inputs[1], password); }
    }
    await page.evaluate(() => document.querySelector('button[type="submit"]')?.click());
    await new Promise((r) => setTimeout(r, 3500));
    return !/\/login/.test(page.url());
  };

  const selectSubject = async (keyword) => {
    const input = await page.evaluateHandle(() => {
      const set = [...document.querySelectorAll('.ant-select')];
      for (const s of set) {
        const ph = s.querySelector('input[placeholder]');
        if (ph && /检索|对象|用户/.test(ph.placeholder)) return ph;
      }
      const all = document.querySelectorAll('.ant-select input');
      return all[all.length - 1] ?? null;
    });
    const el = input.asElement();
    if (!el) return { ok: false, why: 'no subject input' };
    await el.evaluate((node, kw) => {
      node.focus();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(node, kw);
      node.dispatchEvent(new Event('input', { bubbles: true }));
    }, keyword);
    await new Promise((r) => setTimeout(r, 300));
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => /检\s*索/.test((b.innerText || '').trim()));
      btn?.click();
    });
    try { await page.waitForSelector('.ant-select-item-option', { timeout: 15000 }); } catch { return { ok: false, why: 'no options' }; }
    const opts = await page.$$('.ant-select-item-option');
    for (const o of opts) {
      const text = (await o.evaluate((n) => n.innerText.trim())) || '';
      if (text.includes(keyword)) {
        await o.evaluate((node) => { node.scrollIntoView({ block: 'center' }); node.click(); });
        await new Promise((r) => setTimeout(r, 2500));
        // 顶栏现在只展示对象 label（如「Kadinas01（普通用户·13900009988）」），不再有「当前对象：」前缀
        const confirmed = await page.evaluate((kw) => (document.body.innerText || '').includes(kw), keyword);
        return { ok: confirmed, label: text };
      }
    }
    return { ok: false, why: 'no match', count: opts.length };
  };

  const enterAsAdmin = async ({ viewLabel, keyword, menuKey }) => {
    const switched = await page.evaluate((vl) => {
      const btn = [...document.querySelectorAll('header button')].find((b) => b.innerText.trim() === vl);
      if (!btn) return false;
      btn.click();
      return true;
    }, viewLabel);
    await new Promise((r) => setTimeout(r, 2200));
    const pick = await selectSubject(keyword);
    const entered = await page.evaluate((key) => {
      const item = document.querySelector(`[data-menu="${key}"]`);
      if (!item) return false;
      item.click();
      return true;
    }, menuKey);
    await new Promise((r) => setTimeout(r, 3000));
    return { switched, pick, entered };
  };

  console.log('admin login:', await login(ADMIN, '13800000002', 'dev123456', true));
  console.log('enter user view:', JSON.stringify(await enterAsAdmin({ viewLabel: '用户视角', keyword: SUBJECT_KEYWORD, menuKey: 'user/apply' })));

  // ── 解除只读：顶栏账号胶囊 → 权限模式 → 超级管理员（readonly=false）──
  const opened = await page.evaluate(() => {
    const acc = document.querySelector('.acc-trigger') ?? document.querySelector('.acc');
    if (!acc) return false;
    acc.click();
    return true;
  });
  await new Promise((r) => setTimeout(r, 700));
  const mode = await page.evaluate(() => {
    const all = [...document.querySelectorAll('.ap-mode')];
    const target = all.find((x) => (x.innerText || '').includes('超级管理员'));
    if (!target) return { ok: false, items: all.map((x) => (x.innerText || '').trim()) };
    target.click();
    return { ok: true, items: all.map((x) => (x.innerText || '').trim()) };
  });
  await page.keyboard.press('Escape');
  console.log('switch super admin:', JSON.stringify({ opened, mode }));
  if (!mode.ok) throw new Error('未找到「超级管理员」权限模式');
  await new Promise((r) => setTimeout(r, 1200));
  // 2026-11-13：详情页已对齐 web（仅「我的身份 / 我的申请」），
  // 表单须经页头「新建业务申请」进入独立页 /user/apply-form 后才挂载。
  const enteredForm = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === '新建业务申请');
    if (!b) return false;
    b.click();
    return true;
  });
  console.log('click 新建业务申请:', enteredForm);
  if (!enteredForm) throw new Error('未找到「新建业务申请」按钮');
  await page.waitForFunction(() => location.pathname === '/user/apply-form', { timeout: 15000 });
  await page.waitForSelector('[data-testid="panel-identity-material"]', { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 700));

  // 申请类型：默认「加入」→ 切「入驻」（申请层次默认「服务商」）
  const picked = await page.evaluate(() => {
    const btns = [...document.querySelectorAll('button')];
    const first = (x) => (x.innerText || '').trim().split('\n')[0].trim();
    const b = btns.find((x) => first(x) === '入驻');
    if (!b) return { ok: false, candidates: btns.map(first).filter(Boolean).slice(0, 40) };
    b.click();
    return { ok: true, text: (b.innerText || '').trim() };
  });
  console.log('click 入驻:', JSON.stringify(picked));
  if (!picked.ok) throw new Error('未找到「入驻」单选按钮');

  if (AGENT) {
    const layerPicked = await page.evaluate(() => {
      const btns = [...document.querySelectorAll('button')];
      const first = (x) => (x.innerText || '').trim().split('\n')[0].trim();
      const b = btns.find((x) => first(x) === '代理商');
      if (!b) return { ok: false, candidates: btns.map(first).filter(Boolean).slice(0, 40) };
      b.click();
      return { ok: true, text: (b.innerText || '').trim() };
    });
    console.log('click 代理商:', JSON.stringify(layerPicked));
    if (!layerPicked.ok) throw new Error('未找到「代理商」单选按钮');
    await new Promise((r) => setTimeout(r, 700));
  }

  await page.waitForSelector('[data-testid="panel-identity-material"]', { timeout: 15000 });
  await new Promise((r) => setTimeout(r, 900));

  const info = await page.evaluate(() => {
    const panel = document.querySelector('[data-testid="panel-identity-material"]');
    const leaves = [...panel.querySelectorAll('*')]
      .filter((e) => e.children.length === 0)
      .map((e) => (e.textContent || '').trim())
      .filter(Boolean);
    const vals = {};
    for (const k of ['realName', 'gender', 'nation', 'idCard', 'idCardAddress', 'idCardExpire', 'idCardLongTerm']) {
      const el = panel.querySelector(`[data-testid="material-${k}"]`);
      vals[k] = el ? { tag: el.tagName, type: el.getAttribute('type'), value: el.value ?? '', checked: el.checked ?? null } : null;
    }
    // antd Select 的 data-testid 落在包装 div 上，值在 .ant-select-selection-item；
    // 原生 input / checkbox / select 各自取值，统一归一后再与真实登录态比对。
    const resolved = {};
    for (const k of ['realName', 'gender', 'nation', 'idCard', 'idCardAddress', 'idCardExpire', 'idCardLongTerm']) {
      const el = panel.querySelector(`[data-testid="material-${k}"]`);
      if (!el) { resolved[k] = null; continue; }
      if (k === 'idCardLongTerm') {
        const box = el.tagName === 'INPUT' ? el : el.querySelector('input[type="checkbox"]');
        resolved[k] = !!box?.checked;
        continue;
      }
      if (el.tagName === 'INPUT') { resolved[k] = el.value ?? ''; continue; }
      if (el.tagName === 'SELECT') { resolved[k] = el.value; continue; }
      const item = el.querySelector('.ant-select-selection-item');
      resolved[k] = item ? (item.textContent || '').trim() : (el.innerText || '').trim();
    }
    return {
      text: panel.innerText,
      leaves: leaves.slice(0, 50),
      vals,
      resolved,
      inputs: [...panel.querySelectorAll('input')].map((i) => ({ type: i.type, testid: i.getAttribute('data-testid'), value: i.value })),
      selects: [...panel.querySelectorAll('select')].map((s) => ({ testid: s.getAttribute('data-testid'), value: s.value })),
      imgs: [...panel.querySelectorAll('img')].map((i) => i.getAttribute('src')),
      fileInputs: panel.querySelectorAll('input[type=file]').length,
      rect: { w: Math.round(panel.getBoundingClientRect().width), h: Math.round(panel.getBoundingClientRect().height) },
    };
  });
  console.log('PANEL:', JSON.stringify(info, null, 2));

  /* ── 真实登录态逐字段回填断言（运营端用户视角）── */
  const GENDER_LABEL = { M: '男', F: '女', U: '未知' };
  const FIELDS = ['realName', 'gender', 'nation', 'idCard', 'idCardAddress', 'idCardExpire', 'idCardLongTerm'];
  const expect = {
    realName: me.realName ?? '',
    gender: GENDER_LABEL[me.gender] ?? me.gender ?? '',
    nation: me.nation ?? '',
    idCard: me.idCard ?? '',
    idCardAddress: me.idCardAddress ?? '',
    idCardExpire: me.idCardExpire ?? '',
    idCardLongTerm: !!me.idCardLongTerm,
  };
  const mismatch = FIELDS.filter((k) => info.resolved[k] !== expect[k]);
  console.log('BACKFILL expect:', JSON.stringify(expect));
  console.log('BACKFILL got   :', JSON.stringify(info.resolved));
  if (mismatch.length) throw new Error(`真实登录态未回填 / 不一致字段: ${mismatch.join(', ')} → ${JSON.stringify(info.resolved)}`);
  console.log(`BACKFILL ${FIELDS.length}/${FIELDS.length} PASS`);

  /* ── 16:10 证件框 + hover 三按钮 ── */
  const boxes = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="panel-identity-material"] [data-side]')].map((el) => ({
      side: el.getAttribute('data-side'),
      ratio: el.getAttribute('data-ratio'),
      hasImage: el.getAttribute('data-has-image'),
    })),
  );
  console.log('CERT BOXES:', JSON.stringify(boxes));
  if (boxes.length !== 2 || boxes.some((b) => b.ratio !== '16 / 10')) throw new Error('证件框不是 16:10');
  await page.hover('[data-testid="panel-identity-material"] [data-side="front"]');
  const actions = await page.$$eval('[data-testid="cert-actions-front"] button', (bs) => bs.map((b) => (b.textContent || '').trim()));
  console.log('HOVER ACTIONS:', JSON.stringify(actions));
  if (!['预览', '替换', '删除'].every((x) => actions.includes(x))) throw new Error('hover 三按钮缺失');
  console.log('CERT PHOTO 16:10 + hover 3 actions PASS');

  const el = await page.$('[data-testid="panel-identity-material"]');
  await el.screenshot({ path: OUT });
  shot = true;
  console.log('screenshot saved:', OUT);
} finally {
  await browser.close();
}
process.exit(shot ? 0 : 2);
