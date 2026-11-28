#!/usr/bin/env node
/**
 * 「业务申请表单」双端交叉对齐验收（2026-11-13 第六轮）
 *
 * 两条互不依赖的改动，各自独立可验：
 *  ① Web `ApplyForm.tsx`：「主体资质材料」从「申请类型」板块内拆出，成为其下方独立 Panel
 *     （标题栏 + 浅米底字段区），组件 / 字段 / 布局对齐运营端同名 Panel（效果图附件2）。
 *  ② 运营端 `UserApplyForm.tsx`：「申请类型」板块对齐 Web —— 申请类型 / 申请层次补单选圆圈，
 *     第三列补「操作提示」卡；四条链路字段规则按附件3/4/5 呈现。
 *
 * 场景：
 *  S  静态：两端源码结构（板块拆分 / 单份 JSX / 单选卡 / 操作提示 / 字段规则 / 服务胶囊）
 *  W  Web 真实 UI：4 条链路（加入×服务商/代理商、入驻×服务商/代理商）逐项读取 + 截图
 *  A  运营端真实 UI：同样 4 条链路逐项读取 + 截图
 *  X  交叉比对：操作提示文案 / 单选卡文案 / 服务类型文案 / 字段标记 / 材料板块结构 / 字段集
 *
 * 只读验收（不提交申请、不改 DB）；真实登录态；每相位独立 browser context；try/finally 清理。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));
const puppeteer = require('puppeteer-core');

const WEB = 'http://localhost:5173';
const ADMIN = 'http://localhost:5174';
const API = 'http://localhost:3000/api';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PHONE = '13900009988';
const PWD = 'dev123456';
const ADMIN_PHONE = '13800000002';
const SHOTS = path.join(ROOT, 'shots');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const TIP_EXPECT = [
  '操作提示',
  '想加入已有的服务商 / 代理商 / 管理总台团队，请选择「加入」，通过后获得团队员工身份。',
  '想成为独立的服务商 / 代理商主体，请选择「入驻」，由辖区代理商一审、管理总台终审。',
  '申请层次决定资质要求：服务商需选择服务类型，代理商需将辖区选到区县。',
];
const SCOPE_EXPECT = ['婚礼设计', '摄影跟拍', '宴会场地', '花艺布置', '婚庆主持', '演出表演'];
const RADIO_EXPECT = {
  'apply-radio-JOIN': { label: '加入', desc: '加入已有的服务商 / 代理商团队，身份仍为普通用户' },
  'apply-radio-SETTLE': { label: '入驻', desc: '资格升级成为服务商 / 代理商主体，由总台审批' },
  'apply-radio-PROVIDER': { label: '服务商', desc: '提供婚礼服务，管理作品与模板' },
  'apply-radio-AGENT': { label: '代理商', desc: '管辖指定辖区（省 / 市 / 区县）' },
  // 第十六轮：运营端用户视角按 web 补齐「管理总台」（仅「加入」隧道出现）
  'apply-radio-CONSOLE': { label: '管理总台', desc: '加入平台管理总台员工团队，由平台管理员审核' },
};
const COMBOS = [
  { id: 'join-provider', mode: 'JOIN', layer: 'PROVIDER', region: '所属区域（选填）', target: '归属团队*', scope: '', scopes: 0 },
  { id: 'join-agent', mode: 'JOIN', layer: 'AGENT', region: '所属区域（选填）', target: '归属团队*', scope: '', scopes: 0 },
  { id: 'settle-provider', mode: 'SETTLE', layer: 'PROVIDER', region: '所属区域*', target: '', scope: '服务类型*', scopes: 6 },
  { id: 'settle-agent', mode: 'SETTLE', layer: 'AGENT', region: '所属区域*', target: '', scope: '', scopes: 0 },
];

const results = [];
const check = (name, ok, detail = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  :: ' + detail : ''}`);
};

let browser = null;
let cleaned = false;
async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try { if (browser) await browser.close(); } catch { /* ignore */ }
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { cleanup().finally(() => { process.exitCode = 130; }); });
}
async function newPage(width = 1360, height = 1000) {
  const ctx = typeof browser.createBrowserContext === 'function'
    ? await browser.createBrowserContext()
    : await browser.createIncognitoBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width, height });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 240)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 240));
  });
  return { ctx, page, errors };
}
async function realLogin(account, password = PWD) {
  const r = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account, password }),
  });
  const b = await r.json();
  if (r.status !== 200 || !b.accessToken) throw new Error(`真实登录失败 ${account}: ${r.status} ${JSON.stringify(b).slice(0, 160)}`);
  return b;
}

/** 框架无关的页面快照：两端用同一套选择器读取，便于逐字段交叉比对 */
const readFormState = (page) => page.evaluate(() => {
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const lines = (el) => (el?.innerText || '').split('\n').map(clean).filter(Boolean);

  const radios = {};
  document.querySelectorAll('[role="radio"]').forEach((el) => {
    const id = el.getAttribute('data-testid');
    if (!id) return;
    const parts = lines(el);
    radios[id] = {
      checked: el.getAttribute('aria-checked') === 'true',
      label: parts[0] || '',
      desc: parts.slice(1).join(' '),
      dot: !!el.querySelector('[data-testid$="-dot"]'),
    };
  });

  const tipEl = document.querySelector('[data-testid="apply-operation-tip"]');
  const tip = lines(tipEl);

  /** 字段标签：完整 textContent 恰好等于「名称」/「名称*」/「名称（选填）」的最小 div */
  const findLabel = (name) => {
    const want = [name, `${name}*`, `${name}（选填）`];
    const hits = [...document.querySelectorAll('div')].filter((d) => want.includes(clean(d.textContent)));
    return hits.length ? clean(hits[hits.length - 1].textContent) : '';
  };

  const scopes = [...document.querySelectorAll('[data-testid^="apply-scope-"]')].map((el) => clean(el.innerText));
  /**
   * 板块单元归一化：
   *  - web：testid 在「包裹 div」上，其直接子元素是 Panel 的 <section> → 取包裹 div 为板块；
   *  - admin：testid 在 Panel 内部的 body div 上 → 取最近的 <section> 为板块。
   * 两者都能拿到「标题栏 + 字段区」的完整板块，且父节点同为主内容容器，故可比较兄弟关系。
   */
  const blockOf = (el) => {
    if (!el) return null;
    if (el.tagName !== 'SECTION' && el.querySelector(':scope > section')) return el;
    return el.closest('section') || el;
  };
  const typePanel = document.querySelector('[data-testid="panel-apply-type"]');
  const mat = document.querySelector('[data-testid="panel-identity-material"]');
  const typeBlock = blockOf(typePanel);
  const matBlock = blockOf(mat);
  const siblings = !!matBlock && !!typeBlock
    && matBlock !== typeBlock
    && !typeBlock.contains(matBlock)
    && matBlock.parentElement === typeBlock.parentElement;

  return {
    path: location.pathname,
    radios,
    radioCount: Object.keys(radios).length,
    tip,
    labels: {
      region: findLabel('所属区域'),
      target: findLabel('归属团队'),
      scope: findLabel('服务类型'),
    },
    scopes,
    material: {
      exists: !!mat,
      header: clean(matBlock?.querySelector('header')?.innerText),
      standalone: siblings,
      belowTypePanel: !!matBlock && !!typeBlock
        && matBlock.getBoundingClientRect().top > typeBlock.getBoundingClientRect().top,
      insideTypePanel: !!typeBlock && !!mat && typeBlock.contains(mat),
      nextHeader: clean(matBlock?.nextElementSibling?.querySelector('header')?.innerText),
      fields: [...(matBlock?.querySelectorAll('[data-testid^="material-"]') ?? [])]
        .map((el) => el.getAttribute('data-testid'))
        .filter((id) => !id.startsWith('material-cert-')).sort(),
      certBoxes: matBlock?.querySelectorAll('[data-side]').length ?? 0,
      hasTitle: (matBlock?.innerText || '').includes('主体资质材料'),
    },
  };
});

async function setCombo(page, mode, layer) {
  await page.evaluate((m) => document.querySelector(`[data-testid="apply-radio-${m}"]`)?.click(), mode);
  await wait(320);
  await page.evaluate((l) => document.querySelector(`[data-testid="apply-radio-${l}"]`)?.click(), layer);
  await wait(480);
}

/** 运营端用户视角入口：真实 UI 登录 → 切视角 → 按手机号选对象 → 解除只读 → 新建业务申请 */
async function enterAdminForm(page) {
  await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle2', timeout: 60000 });
  await wait(800);
  await page.evaluate((acc, pwd) => {
    const ins = [...document.querySelectorAll('form input')];
    const phone = ins.find((i) => /管理员手机号|手机号/.test(i.placeholder || '')) ?? ins.find((i) => i.type === 'text');
    const secret = ins.find((i) => i.type === 'password');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    for (const [el, v] of [[phone, acc], [secret, pwd]]) {
      if (!el) continue;
      setter.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, ADMIN_PHONE, PWD);
  await page.evaluate(() => document.querySelector('button[type="submit"]')?.click());
  await wait(3300);
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('header button')].find((x) => x.innerText.trim() === '用户视角');
    b?.click();
  });
  await wait(2200);
  await page.evaluate((kw) => {
    const all = [...document.querySelectorAll('.ant-select input')];
    const i = all[all.length - 1];
    if (!i) return;
    i.focus();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(i, kw);
    i.dispatchEvent(new Event('input', { bubbles: true }));
  }, PHONE);
  await wait(400);
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => /检\s*索/.test((x.innerText || '').trim()));
    b?.click();
  });
  await page.waitForSelector('.ant-select-item-option', { timeout: 15000 });
  let picked = false;
  for (const o of await page.$$('.ant-select-item-option')) {
    const tx = (await o.evaluate((n) => n.innerText.trim())) || '';
    if (tx.includes(PHONE)) { await o.evaluate((n) => { n.scrollIntoView({ block: 'center' }); n.click(); }); picked = true; break; }
  }
  await wait(1800);
  await page.evaluate(() => document.querySelector('[data-menu="user/apply"]')?.click());
  await page.waitForFunction(() => (document.body.innerText || '').includes('我的申请'), { timeout: 20000 });
  await wait(1200);
  await page.evaluate(() => { (document.querySelector('.acc-trigger') ?? document.querySelector('.acc'))?.click(); });
  await wait(700);
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('.ap-mode')].find((x) => (x.innerText || '').includes('超级管理员'));
    b?.click();
  });
  await page.keyboard.press('Escape');
  await wait(1200);
  const entered = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === '新建业务申请');
    if (!b) return false;
    b.click();
    return true;
  });
  if (!entered) throw new Error('未找到「新建业务申请」按钮');
  await page.waitForFunction(() => location.pathname === '/user/apply-form', { timeout: 15000 });
  await page.waitForSelector('[data-testid="panel-identity-material"]', { timeout: 20000 });
  await wait(1000);
  return { picked };
}

/** 逐链路断言：结构 / 文案 / 字段规则 / 截图 */
async function runCombos(page, tag, prefix, errors) {
  const out = {};
  for (const c of COMBOS) {
    await setCombo(page, c.mode, c.layer);
    const s = await readFormState(page);
    out[c.id] = s;
    // 第十六轮：两端「加入」隧道都有第三张层次卡「管理总台」(apply-radio-CONSOLE) ⇒ JOIN=5 / 入驻=4
    const expectRadioCount = c.mode === 'JOIN' ? 5 : 4;
    check(`${prefix} ${c.id} 单选状态正确（申请类型 + 申请层次各恰好一项）`,
      s.radioCount === expectRadioCount && s.radios[`apply-radio-${c.mode}`]?.checked && s.radios[`apply-radio-${c.layer}`]?.checked
      && !s.radios[`apply-radio-${c.mode === 'JOIN' ? 'SETTLE' : 'JOIN'}`]?.checked
      && !s.radios[`apply-radio-${c.layer === 'PROVIDER' ? 'AGENT' : 'PROVIDER'}`]?.checked
      && (c.mode !== 'JOIN' || s.radios['apply-radio-CONSOLE']?.checked === false),
      JSON.stringify(Object.fromEntries(Object.entries(s.radios).map(([k, v]) => [k, v.checked]))));
    check(`${prefix} ${c.id} 字段规则与效果图一致（所属区域 / 归属团队 / 服务类型）`,
      s.labels.region === c.region && s.labels.target === c.target && s.labels.scope === c.scope
      && s.scopes.length === c.scopes,
      `labels=${JSON.stringify(s.labels)} scopes=${s.scopes.length}`);
    check(`${prefix} ${c.id} 主体资质材料为独立板块（不在申请类型板块内、位于其下方）`,
      s.material.exists && s.material.standalone && s.material.belowTypePanel && !s.material.insideTypePanel
      && s.material.header === '主体资质材料' && s.material.hasTitle,
      JSON.stringify({ header: s.material.header, standalone: s.material.standalone, below: s.material.belowTypePanel, inside: s.material.insideTypePanel }));
    check(`${prefix} ${c.id} 材料板块 7 字段 + 双证件框不丢失`,
      s.material.fields.length === 7 && s.material.certBoxes === 2,
      `fields=${s.material.fields.length} boxes=${s.material.certBoxes}`);
    const shot = path.join(SHOTS, `apply-form-${tag}-${c.id}.png`);
    await page.screenshot({ path: shot, fullPage: true });
    check(`${prefix} ${c.id} 截图已生成`, fs.existsSync(shot));
  }
  check(`${prefix} 四条链路无运行时异常`, errors.length === 0, errors.slice(0, 2).join(' | '));
  return out;
}

try {
  fs.mkdirSync(SHOTS, { recursive: true });

  /* ─────────────── S 静态结构 ─────────────── */
  const web = read('apps/web/src/user/ApplyForm.tsx');
  const admin = read('apps/admin/src/pages/user/UserApplyForm.tsx');
  const webPanel = read('apps/web/src/user/shared.tsx');
  const adminPanel = read('apps/admin/src/components/ui/Panel.tsx');
  const certUpload = read('apps/web/src/user/CertUpload.tsx');

  check('S1 Web「主体资质材料」确为独立 Panel（第一个 Panel 之后、申请说明之前）',
    web.indexOf('data-testid="panel-identity-material"') > web.indexOf('data-testid="panel-apply-type"')
    && web.indexOf('</Panel>') < web.indexOf('data-testid="panel-identity-material"')
    && web.indexOf('data-testid="panel-identity-material"') < web.indexOf('userCenter.apply.reasonTitle')
    && /<Panel title=\{t\('userCenter\.apply\.material\.title'/.test(web));
  check('S2 Web 材料板块单份 JSX + 显示条件覆盖四条链路',
    /\{showMaterialPanel && \(/.test(web)
    && /const showMaterialPanel = !isJoin \|\| layer === 'PROVIDER' \|\| layer === 'AGENT'/.test(web)
    && (web.match(/data-testid="panel-identity-material"/g) ?? []).length === 1);
  check('S3 Web 材料板块浅米底 + 不再内嵌小标题 Label',
    /<div className="bg-\[#faf7f1\] px-4 py-4">/.test(web)
    && !/rounded-\[10px\] border border-\[rgba\(74,60,42,0\.10\)\] bg-\[#faf7f1\] p-3/.test(web));
  check('S4 Web 附件上传框与运营端同款（无图标 / #f4f1ec 底）',
    /showIcon=\{false\}/.test(web) && /boxBg="#f4f1ec"/.test(web)
    && /showIcon\?: boolean/.test(certUpload) && /boxBg\?: string/.test(certUpload));
  check('S5 Web 申请类型 / 层次为单选卡（role=radio + 稳定 testid + 圆圈）',
    /role="radio"/.test(web) && /aria-checked=\{checked\}/.test(web)
    && /apply-radio-JOIN/.test(web) && /apply-radio-AGENT/.test(web)
    && /\$\{testId\}-dot/.test(web));
  check('S6 Web 操作提示卡存在且文案为真源',
    /data-testid="apply-operation-tip"/.test(web)
    && TIP_EXPECT.every((s) => web.includes(s)));
  check('S7 Web 字段规则与效果图一致（加入选填、入驻必填、服务类型仅入驻服务商）',
    /required=\{!isJoin\}/.test(web) && /!isJoin && layer === 'PROVIDER'/.test(web)
    && /apply-scope-/.test(web));

  check('S8 运营端申请类型 / 层次已补单选圆圈 + role/aria/testid',
    /role="radio"/.test(admin) && /aria-checked=\{checked\}/.test(admin)
    && Object.keys(RADIO_EXPECT).every((k) => admin.includes(k))
    && /\$\{testId\}-dot/.test(admin));
  check('S9 运营端操作提示卡存在且文案与 Web 逐字相同',
    /data-testid="apply-operation-tip"/.test(admin)
    && TIP_EXPECT.every((s) => admin.includes(s)));
  check('S10 运营端三栏布局（申请类型 / 申请层次 / 操作提示）',
    /gridTemplateColumns: 'repeat\(3, minmax\(0, 1fr\)\)'/.test(admin));
  check('S11 运营端字段规则与 Web 同口径',
    /fieldLabel\(A\('region\.label', '所属区域'\), \{ required: !isJoin, optional: isJoin \}\)/.test(admin)
    && /fieldLabel\(A\('target\.label', '归属团队'\), \{ required: true \}\)/.test(admin)
    && /fieldLabel\(A\('scope\.label', '服务类型'\), \{ required: true \}\)/.test(admin));
  check('S12 运营端服务类型改为胶囊多选（不再用 antd Checkbox.Group）',
    !/Checkbox\.Group/.test(admin) && /aria-pressed=\{on\}/.test(admin)
    && SCOPE_EXPECT.every((s) => admin.includes(s)));
  check('S13 运营端「主体资质材料」仍是独立 Panel（本轮零改动基准）',
    /<Panel title=\{A\('material\.title', '主体资质材料'\)\} testId="apply-material-panel">/.test(admin)
    && /\{showMaterialPanel && \(/.test(admin));
  check('S14 两端 Panel 组件均支持板块级 testId',
    /testId\?: string/.test(adminPanel) && /data-testid=\{testId\}/.test(adminPanel)
    && /export function Panel\(/.test(webPanel));

  /* ─────────────── 真实登录态 ─────────────── */
  const login = await realLogin(PHONE);
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none'],
  });

  /* ─────────────── W Web ─────────────── */
  let webStates = null;
  {
    const { ctx, page, errors } = await newPage();
    try {
      await page.goto(WEB, { waitUntil: 'networkidle2', timeout: 60000 });
      await page.evaluate((t, u) => {
        localStorage.setItem('access_token', t);
        localStorage.setItem('refresh_token', t);
        localStorage.setItem('user_info', JSON.stringify(u));
      }, login.accessToken, login.user);
      await page.goto(`${WEB}/user/apply`, { waitUntil: 'networkidle2', timeout: 60000 });
      await page.waitForFunction(() => (document.body.innerText || '').includes('我的申请'), { timeout: 20000 });
      await wait(800);
      const entered = await page.evaluate(() => {
        const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === '新建业务申请');
        if (!b) return false;
        b.click();
        return true;
      });
      await page.waitForFunction(() => location.pathname === '/user/apply-form', { timeout: 15000 });
      await page.waitForSelector('[data-testid="panel-identity-material"]', { timeout: 20000 });
      await wait(1100);
      check('W0 由「资格申请」详情页「新建业务申请」进入独立表单页', entered && (await page.evaluate(() => location.pathname === '/user/apply-form')));
      const first = await readFormState(page);
      check('W0 材料板块位于申请类型板块与申请说明板块之间',
        first.material.nextHeader === '申请说明', `next=${first.material.nextHeader}`);
      check('W0 操作提示文案 4 行与真源一致', JSON.stringify(first.tip) === JSON.stringify(TIP_EXPECT), JSON.stringify(first.tip));
      webStates = await runCombos(page, 'web', 'W', errors);
      const matShot = path.join(SHOTS, 'apply-form-web-material-panel.png');
      const el = await page.$('[data-testid="panel-identity-material"]');
      await el.screenshot({ path: matShot });
      check('W 材料板块特写截图已生成（对齐附件2）', fs.existsSync(matShot));
    } finally { await ctx.close(); }
  }

  /* ─────────────── A 运营端 ─────────────── */
  let adminStates = null;
  {
    const { ctx, page, errors } = await newPage();
    try {
      const entered = await enterAdminForm(page);
      check('A0 运营端用户视角已选中监督对象并进入表单页', entered.picked && (await page.evaluate(() => location.pathname === '/user/apply-form')));
      const first = await readFormState(page);
      check('A0 操作提示文案 4 行与 Web 真源一致', JSON.stringify(first.tip) === JSON.stringify(TIP_EXPECT), JSON.stringify(first.tip));
      adminStates = await runCombos(page, 'admin', 'A', errors);
    } finally { await ctx.close(); }
  }

  /* ─────────────── X 交叉比对 ─────────────── */
  if (webStates && adminStates) {
    for (const c of COMBOS) {
      const w = webStates[c.id];
      const a = adminStates[c.id];
      // 管理总台卡仅在「加入」隧道出现，入驻链路不参与比对
      const expectRadios = Object.entries(RADIO_EXPECT)
        .filter(([k]) => c.mode === 'JOIN' || k !== 'apply-radio-CONSOLE');
      check(`X ${c.id} 操作提示文案 / 单选卡文案 / 服务类型文案两端逐字一致`,
        JSON.stringify(w.tip) === JSON.stringify(a.tip)
        && expectRadios.every(([k, v]) =>
          w.radios[k]?.label === a.radios[k]?.label && w.radios[k]?.desc === a.radios[k]?.desc
          && w.radios[k]?.label === v.label && w.radios[k]?.desc === v.desc)
        && JSON.stringify(w.scopes) === JSON.stringify(a.scopes)
        && (c.scopes === 0 || JSON.stringify(w.scopes) === JSON.stringify(SCOPE_EXPECT)),
        `tip=${w.tip.length}/${a.tip.length} scopes=${w.scopes.length}/${a.scopes.length}`);
      // 第十六轮：两端都含 CONSOLE 卡，不再剔除，逐项比较选中态
      const checkedMap = (st) => JSON.stringify(
        Object.fromEntries(Object.entries(st.radios).map(([k, v]) => [k, v.checked])),
      );
      check(`X ${c.id} 字段标记 / 单选状态 / 材料板块结构两端一致`,
        JSON.stringify(w.labels) === JSON.stringify(a.labels)
        && checkedMap(w) === checkedMap(a)
        && w.material.header === a.material.header
        && w.material.standalone === a.material.standalone
        && JSON.stringify(w.material.fields) === JSON.stringify(a.material.fields)
        && w.material.certBoxes === a.material.certBoxes,
        `web=${JSON.stringify(w.labels)} admin=${JSON.stringify(a.labels)}`);
      check(`X ${c.id} 两端单选圆圈均存在`,
        Object.values(w.radios).every((r) => r.dot) && Object.values(a.radios).every((r) => r.dot));
    }
  }

  const codes = [];
  for (const p of [3000, 5173, 5174]) {
    try { codes.push((await fetch(`http://localhost:${p}/health`)).status); } catch { codes.push(0); }
  }
  check('S15 服务健康（3000 / 5173 / 5174 均 200）', codes.every((c) => c === 200), codes.join(','));
} catch (e) {
  console.error('\nVERIFY EXCEPTION:', e?.stack || String(e));
  results.push(false);
} finally {
  await cleanup();
}

const pass = results.filter(Boolean).length;
console.log(`\n==== ${pass}/${results.length} PASS ====`);
process.exitCode = pass === results.length ? 0 : 1;
