#!/usr/bin/env node
/**
 * 「加入 × 服务商 / 代理商」业务申请表单「主体资质材料」板块验收（2026-11-12 第四轮）
 *
 * 基准：效果图「我的申请（加入）.png」 + 「入驻申请」业务管线既有板块实现。
 * 验收两端：web /user/apply-form、运营端用户视角 /user/apply-form（均由「资格申请 → 新建业务申请」进入）。
 *
 * 场景：
 *  W1 加入×服务商：板块可见、字段 / 文案 / 布局 / 控件类型与「入驻」板块一致，9 字段逐项等于
 *     /api/user/dashboard.profile（账户详情「身份认证资料」单一数据源）。
 *  W2 切「代理商」→ 板块仍在、回填值不丢失；W3 切「入驻」→ 板块仍在（不回归）；W4 切回「加入」。
 *  W5 连续两次「新建业务申请」→ 两次值一致且等于 DB。
 *  W6 部分字段为空 → 空字段保持空、两面无影像、其余字段仍准确、无报错。
 *  A1~A4 运营端用户视角：加入×服务商 / 加入×代理商 板块可见且逐字段回填；切入驻不回归；截图。
 *  S  静态：双端单份板块 JSX + 显示条件 + 权威取值来源 + 字段顺序。
 *
 * 只读验收（不提交申请）；finally 幂等还原 User 表 9 个身份字段。
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));
const { PrismaClient } = require('./prisma/prisma-client');
const puppeteer = require('puppeteer-core');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const WEB = 'http://localhost:5173';
const ADMIN = 'http://localhost:5174';
const API = 'http://localhost:3000/api';
const API_ORIGIN = 'http://localhost:3000';
const PHONE = '13900009988'; // Matao：web 自助 + 运营端用户视角监督对象
const PWD = 'dev123456';
const IDENTITY_COLS = [
  'realName', 'gender', 'nation', 'idCard', 'idCardAddress',
  'idCardExpire', 'idCardLongTerm', 'idCardFront', 'idCardBack',
];
const FORM_KEYS = ['realName', 'gender', 'nation', 'idCard', 'idCardAddress', 'idCardExpire', 'idCardLongTerm'];
const GENDER_LABEL = { M: '男', F: '女', U: '未知' };
const GENDER_CODE = { 男: 'M', 女: 'F', 未知: 'U' };

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const prisma = new PrismaClient();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (v) => (v == null ? '' : String(v));

const results = [];
const check = (name, ok, detail = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  :: ' + detail : ''}`);
};

async function realLogin(account, password) {
  const r = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account, password }),
  });
  const body = await r.json();
  if (r.status !== 200 || !body.accessToken) throw new Error(`真实登录失败 ${account} ${r.status}: ${JSON.stringify(body).slice(0, 200)}`);
  return body;
}

/** 权威资料：账户详情「身份认证资料」的完整 User 表投影 */
async function dbProfile(token, userId) {
  const url = userId ? `/api/user/dashboard?userId=${encodeURIComponent(userId)}` : '/api/user/dashboard';
  const r = await fetch(API_ORIGIN + url, { headers: { Authorization: `Bearer ${token}` } });
  return (await r.json())?.profile ?? null;
}
const fromProfile = (p) => ({
  ...Object.fromEntries(FORM_KEYS.map((k) => [k, k === 'idCardLongTerm' ? !!p?.idCardLongTerm : norm(p?.[k])])),
  certFront: p?.idCardFront ? '1' : '0',
  certBack: p?.idCardBack ? '1' : '0',
});
const same = (got, want) => FORM_KEYS.every((k) => got[k] === want[k]) && got.certFront === want.certFront && got.certBack === want.certBack;
const brief = (v) => JSON.stringify(v);

let origUser = null;
let browser = null;
let cleaned = false;
async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try { if (browser) await browser.close(); } catch { /* ignore */ }
  if (origUser) {
    const data = {};
    for (const k of IDENTITY_COLS) data[k] = origUser[k] ?? null;
    try { await prisma.user.update({ where: { id: origUser.id }, data }); console.log('\n清理：User 表 9 个身份字段已还原'); }
    catch (e) { console.log('  ! 还原 User 失败:', e?.message); }
  }
  try { await prisma.$disconnect(); } catch { /* ignore */ }
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => { await cleanup(); process.exitCode = 130; });
}
async function setDb(data) {
  const patch = {};
  for (const k of IDENTITY_COLS) if (k in data) patch[k] = data[k];
  await prisma.user.update({ where: { phone: PHONE }, data: patch });
}

/** 每相位独立 browser context，杜绝 localhost cookie / storage 串档 */
async function withPage(base, fn) {
  const ctx = typeof browser.createBrowserContext === 'function' ? await browser.createBrowserContext() : null;
  const page = ctx ? await ctx.newPage() : await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  await page.setViewport({ width: 1280, height: 1000 });
  try {
    await page.goto(base, { waitUntil: 'networkidle2', timeout: 60000 });
    return await fn(page, errors);
  } finally {
    try { if (ctx) await ctx.close(); else await page.close(); } catch { /* ignore */ }
  }
}

async function injectLogin(page, login) {
  await page.evaluate((t, u) => {
    localStorage.setItem('access_token', t);
    localStorage.setItem('refresh_token', t);
    localStorage.setItem('user_info', JSON.stringify(u));
  }, login.accessToken, login.user);
}
async function hideDrift(page) {
  await page.evaluate(() => {
    document.querySelectorAll('[role="alertdialog"],div.fixed.inset-0').forEach((el) => {
      if ((el.textContent || '').includes('账号资质已变更')) el.style.display = 'none';
    });
  });
}
/** 通过「资格申请」详情页的「新建业务申请」入口进表单；保持默认「加入」，不点「入驻」 */
async function clickNewApply(page) {
  await page.goto(`${WEB}/user/apply`, { waitUntil: 'networkidle2', timeout: 60000 });
  await wait(500);
  const ok = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').includes('新建业务申请'));
    if (!b) return false;
    b.click();
    return true;
  });
  if (!ok) throw new Error('未找到「新建业务申请」按钮');
  await page.waitForFunction(() => location.pathname === '/user/apply-form', { timeout: 15000 });
  // lazy 路由：等「入驻」单选项挂载，证明表单已渲染
  await page.waitForFunction(() => [...document.querySelectorAll('button')]
    .some((b) => (b.innerText || '').trim().split('\n')[0].trim() === '入驻'), { timeout: 20000 });
  await hideDrift(page);
  await page.waitForSelector('[data-testid="panel-identity-material"]', { timeout: 15000 });
  await wait(1100); // 等 /api/user/dashboard 权威投影到达
}
async function clickRadio(page, text) {
  const ok = await page.evaluate((txt) => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim().split('\n')[0].trim() === txt);
    if (!b) return false;
    b.click();
    return true;
  }, text);
  await wait(450);
  return ok;
}

/** web：读 7 个字段 + 双证件框 + 控件类型 + 板块文案 / 布局 */
async function readWebForm(page) {
  return page.evaluate((keys) => {
    const panel = document.querySelector('[data-testid="panel-identity-material"]');
    if (!panel) return null;
    const o = {};
    const ctl = {};
    for (const k of keys) {
      const el = panel.querySelector(`[data-testid="material-${k}"]`);
      if (!el) { o[k] = null; ctl[k] = null; continue; }
      o[k] = k === 'idCardLongTerm' ? !!el.checked : String(el.value ?? '');
      ctl[k] = { tag: el.tagName, type: el.getAttribute('type') || '' };
    }
    o.certFront = panel.querySelector('[data-side="front"]')?.getAttribute('data-has-image') ?? null;
    o.certBack = panel.querySelector('[data-side="back"]')?.getAttribute('data-has-image') ?? null;
    const boxes = [...panel.querySelectorAll('[data-side]')].map((el) => ({
      side: el.getAttribute('data-side'), ratio: el.getAttribute('data-ratio'), has: el.getAttribute('data-has-image'),
    }));
    const text = panel.innerText || '';
    const label = [...document.querySelectorAll('div')]
      .filter((d) => /^归属团队/.test((d.textContent || '').trim()) && (d.textContent || '').trim().length < 20)
      .pop();
    const panelTop = panel.getBoundingClientRect().top;
    const labelTop = label ? label.getBoundingClientRect().top : -1;
    return {
      vals: o, ctl, boxes, text,
      layout: { labelTop: Math.round(labelTop), panelTop: Math.round(panelTop), panelAfterTarget: labelTop >= 0 && panelTop > labelTop },
      fileInputs: panel.querySelectorAll('input[type="file"]').length,
    };
  }, FORM_KEYS);
}

/** 运营端：antd Select 的 testid 落在包装 div，值在 .ant-select-selection-item */
async function readAdminForm(page) {
  return page.evaluate((keys, genderCode) => {
    const panel = document.querySelector('[data-testid="panel-identity-material"]');
    if (!panel) return null;
    const o = {};
    for (const k of keys) {
      const el = panel.querySelector(`[data-testid="material-${k}"]`);
      if (!el) { o[k] = null; continue; }
      if (k === 'idCardLongTerm') {
        const box = el.tagName === 'INPUT' ? el : el.querySelector('input[type="checkbox"]');
        o[k] = !!box?.checked;
        continue;
      }
      if (el.tagName === 'INPUT') o[k] = el.value ?? '';
      else if (el.tagName === 'SELECT') o[k] = el.value;
      else {
        const item = el.querySelector('.ant-select-selection-item');
        const raw = item ? (item.textContent || '').trim() : (el.innerText || '').trim();
        o[k] = k === 'gender' ? (genderCode[raw] ?? raw) : raw;
      }
    }
    o.certFront = panel.querySelector('[data-side="front"]')?.getAttribute('data-has-image') ?? null;
    o.certBack = panel.querySelector('[data-side="back"]')?.getAttribute('data-has-image') ?? null;
    return {
      vals: o,
      boxes: [...panel.querySelectorAll('[data-side]')].map((el) => ({ side: el.getAttribute('data-side'), ratio: el.getAttribute('data-ratio') })),
      text: panel.innerText || '',
      // 运营端「主体资质材料」标题挂在 Panel 组件上，不在 testid 容器内
      bodyHasTitle: (document.body.innerText || '').includes('主体资质材料'),
    };
  }, FORM_KEYS, GENDER_CODE);
}

/* ───── 运营端用户视角入口：真实 UI 登录 → 切用户视角 → 选监督对象 → 解除只读 ───── */
async function enterAdminUserView(page) {
  const uiLogin = async (account, password) => {
    await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle2', timeout: 60000 });
    await wait(800);
    // 🔴 登录页 form 内第一个 input 是「搜索」框，不能按顺序填：必须按 placeholder / type 定位
    await page.evaluate((acc, pwd) => {
      const inputs = [...document.querySelectorAll('form input')];
      const phone = inputs.find((i) => /管理员手机号|手机号/.test(i.placeholder || '')) ?? inputs.find((i) => i.type === 'text');
      const secret = inputs.find((i) => i.type === 'password');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      for (const [el, v] of [[phone, acc], [secret, pwd]]) {
        if (!el) continue;
        setter.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }, account, password);
    await page.evaluate(() => document.querySelector('button[type="submit"]')?.click());
    await wait(3500);
    return !/\/login/.test(page.url());
  };
  /** 以手机号检索（昵称 / 姓名是种子可变数据，Matao 已更名为 Kadinas01 → 旧关键词会静默无结果） */
  const selectSubject = async (keyword) => {
    const handle = await page.evaluateHandle(() => {
      const set = [...document.querySelectorAll('.ant-select')];
      for (const s of set) {
        const ph = s.querySelector('input[placeholder]');
        if (ph && /检索|对象|用户/.test(ph.placeholder)) return ph;
      }
      const all = document.querySelectorAll('.ant-select input');
      return all[all.length - 1] ?? null;
    });
    const el = handle.asElement();
    if (!el) return { ok: false, why: 'no subject input' };
    await el.evaluate((node, kw) => {
      node.focus();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(node, kw);
      node.dispatchEvent(new Event('input', { bubbles: true }));
    }, keyword);
    await wait(300);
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
        await wait(2500);
        return { ok: true, label: text };
      }
    }
    return { ok: false, why: 'no match' };
  };
  const logged = await uiLogin('13800000002', 'dev123456');
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('header button')].find((b) => b.innerText.trim() === '用户视角');
    btn?.click();
  });
  await wait(2200);
  const pick = await selectSubject(PHONE);
  await page.evaluate(() => { document.querySelector('[data-menu="user/apply"]')?.click(); });
  await wait(3000);
  // 解除只读：顶栏账号胶囊 → 权限模式 → 超级管理员
  await page.evaluate(() => { (document.querySelector('.acc-trigger') ?? document.querySelector('.acc'))?.click(); });
  await wait(700);
  const mode = await page.evaluate(() => {
    const target = [...document.querySelectorAll('.ap-mode')].find((x) => (x.innerText || '').includes('超级管理员'));
    if (!target) return false;
    target.click();
    return true;
  });
  await page.keyboard.press('Escape');
  await wait(1200);
  // 2026-11-13：运营端详情页已对齐 web（仅两个板块），表单改由「新建业务申请」进入独立页
  const enteredForm = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === '新建业务申请');
    if (!b) return false;
    b.click();
    return true;
  });
  if (!enteredForm) throw new Error('未找到「新建业务申请」按钮');
  await page.waitForFunction(() => location.pathname === '/user/apply-form', { timeout: 15000 });
  // 表单页挂载后再等板块，比等某个 i18n 标题更稳
  await page.waitForSelector('[data-testid="panel-identity-material"]', { timeout: 20000 });
  await wait(700);
  return { logged, pick, mode, enteredForm };
}

try {
  /* ───── S 静态：单份板块 JSX + 显示条件 + 权威取值来源 ───── */
  fs.mkdirSync(path.join(ROOT, 'shots'), { recursive: true });
  const webSrc = fs.readFileSync(path.join(ROOT, 'apps/web/src/user/ApplyForm.tsx'), 'utf8');
  const adminSrc = fs.readFileSync(path.join(ROOT, 'apps/admin/src/pages/user/UserApplyForm.tsx'), 'utf8');
  const SCOPE = /const showMaterialPanel = !isJoin \|\| layer === 'PROVIDER' \|\| layer === 'AGENT'/;
  for (const [tag, src] of [['web', webSrc], ['运营端', adminSrc]]) {
    const panels = (src.match(/data-testid="panel-identity-material"/g) ?? []).length;
    check(`S ${tag} 双隧道共用单份板块 JSX（无第二份复制实现）`, panels === 1, `panels=${panels}`);
    check(`S ${tag} 显示条件覆盖 加入×服务商/代理商 与 入驻`, SCOPE.test(src) && /\{showMaterialPanel && \(/.test(src));
    check(`S ${tag} 回填来源为 /api/user/dashboard profile`, /readIdentityMaterial\(/.test(src) && /user\/dashboard/.test(src));
    const order = ['applicantNameLabel', 'genderLabel', 'nationLabel', 'certNoLabel', 'addressLabel', 'certExpireLabel', 'certLongTerm'];
    let last = -1; let ordered = true;
    for (const k of order) { const i = src.indexOf(`material.${k}`); if (i < last) ordered = false; last = i; }
    check(`S ${tag} 字段顺序与效果图一致（姓名/性别/民族→证件号/住址→有效期/长期）`, ordered);
    check(`S ${tag} target(归属团队) 位于板块之前`, src.indexOf('target.label') >= 0 && src.indexOf('target.label') < src.indexOf('data-testid="panel-identity-material"'));
  }

  const user = await prisma.user.findFirst({
    where: { phone: PHONE },
    select: { id: true, ...Object.fromEntries(IDENTITY_COLS.map((k) => [k, true])) },
  });
  if (!user) throw new Error(`测试用户 ${PHONE} 不存在`);
  origUser = { ...user };

  const FULL = {
    realName: '加入回填-全字段', gender: 'M', nation: '回族',
    idCard: '65010319721024321X', idCardAddress: '昌吉市亚中路 1 号',
    idCardExpire: '2032-06-30', idCardLongTerm: false,
    idCardFront: '/uploads/1794416846984-568174066.jpg', idCardBack: '/uploads/1794416853805-878218731.jpg',
  };
  await setDb(FULL);
  const login1 = await realLogin(PHONE, PWD);
  const want = fromProfile(await dbProfile(login1.accessToken));
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });

  /* ───── W1~W5：web「加入」隧道 ───── */
  await withPage(WEB, async (page, errors) => {
    await injectLogin(page, login1);
    await clickNewApply(page);
    const w1 = await readWebForm(page);
    check('W1 加入×服务商：主体资质材料板块可见', !!w1);
    check('W1 9 字段逐项等于账户详情「身份认证资料」', !!w1 && same(w1.vals, want), `got=${brief(w1?.vals)} want=${brief(want)}`);
    check('W1 板块文案与效果图一致（标题/提示/回填说明/其他资质附件）',
      !!w1 && ['主体资质材料', '材料随申请一并提交', '已根据账户资料自动回填已有信息', '其他资质附件'].every((s) => w1.text.includes(s)),
      w1?.text.replace(/\s+/g, ' ').slice(0, 180));
    check('W1 控件类型：文本输入 / 原生下拉 / date / checkbox 与入驻板块一致',
      !!w1 && w1.ctl.realName?.tag === 'INPUT' && w1.ctl.idCard?.tag === 'INPUT' && w1.ctl.idCardAddress?.tag === 'INPUT'
        && w1.ctl.gender?.tag === 'SELECT' && w1.ctl.nation?.tag === 'SELECT'
        && w1.ctl.idCardExpire?.type === 'date' && w1.ctl.idCardLongTerm?.type === 'checkbox',
      JSON.stringify(w1?.ctl));
    check('W1 身份证·人像面 / 国徽面双框（16:10）且回显已存影像',
      !!w1 && w1.boxes.length === 2 && w1.boxes.every((b) => b.ratio === '16 / 10')
        && w1.vals.certFront === '1' && w1.vals.certBack === '1', JSON.stringify(w1?.boxes));
    check('W1 其他资质附件上传区存在', !!w1 && w1.fileInputs >= 1, `fileInputs=${w1?.fileInputs}`);
    check('W1 板块位于「归属团队」之后（整体布局与效果图一致）', !!w1 && w1.layout.panelAfterTarget, JSON.stringify(w1?.layout));

    // 截图：加入 × 服务商（与效果图同状态），板块特写 + 整表上下文
    const panelEl = await page.$('[data-testid="panel-identity-material"]');
    if (panelEl) await panelEl.screenshot({ path: path.join(ROOT, 'shots', 'apply-web-join-material-panel.png') });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.setViewport({ width: 1280, height: 1500 });
    await wait(350);
    await page.screenshot({ path: path.join(ROOT, 'shots', 'apply-web-join-form-full.png') });
    await page.setViewport({ width: 1280, height: 1000 });
    check('W1 加入×服务商截图已生成',
      fs.existsSync(path.join(ROOT, 'shots', 'apply-web-join-material-panel.png'))
        && fs.existsSync(path.join(ROOT, 'shots', 'apply-web-join-form-full.png')));

    // W2 加入 × 代理商
    const agent = await clickRadio(page, '代理商');
    const w2 = await readWebForm(page);
    check('W2 切「代理商」：板块仍可见', agent && !!w2);
    check('W2 切「代理商」：回填值不丢失、不错填', !!w2 && brief(w2.vals) === brief(w1.vals), `got=${brief(w2?.vals)}`);

    // W3 入驻（既有隧道不回归）
    const settle = await clickRadio(page, '入驻');
    const w3 = await readWebForm(page);
    check('W3 切「入驻」：板块仍可见（入驻隧道不回归）', settle && !!w3);
    check('W3 切「入驻」：回填值一致', !!w3 && brief(w3.vals) === brief(w1.vals));

    // W4 切回加入
    const back = await clickRadio(page, '加入');
    const w4 = await readWebForm(page);
    check('W4 切回「加入」：板块仍可见、回填值一致', back && !!w4 && brief(w4.vals) === brief(w1.vals));

    // W5 重复创建：回到「资格申请」再新建一次
    await clickNewApply(page);
    const w5 = await readWebForm(page);
    check('W5 第 2 次「新建业务申请」：值与第 1 次一致且等于 DB', !!w5 && brief(w5.vals) === brief(w1.vals) && same(w5.vals, want), `got=${brief(w5?.vals)}`);
    check('W1~W5 全程无运行时异常', errors.length === 0, errors.slice(0, 2).join(' | '));
  });

  /* ───── W6：部分字段为空 ───── */
  const PARTIAL = {
    realName: '加入回填-部分', gender: '', nation: '',
    idCard: '65010319721024321X', idCardAddress: '',
    idCardExpire: '', idCardLongTerm: false, idCardFront: '', idCardBack: '',
  };
  await setDb(PARTIAL);
  const login2 = await realLogin(PHONE, PWD);
  const wantPartial = fromProfile(await dbProfile(login2.accessToken));
  await withPage(WEB, async (page, errors) => {
    await injectLogin(page, login2);
    await clickNewApply(page);
    const w6 = await readWebForm(page);
    check('W6 加入隧道部分字段为空：空字段保持空、无幻值，其余仍准确', !!w6 && same(w6.vals, wantPartial), `got=${brief(w6?.vals)} want=${brief(wantPartial)}`);
    check('W6 证件影像为空时两侧均无图', !!w6 && w6.vals.certFront === '0' && w6.vals.certBack === '0');
    check('W6 部分为空场景无运行时异常', errors.length === 0, errors.slice(0, 2).join(' | '));
  });

  /* ───── A1~A4：运营端用户视角 ───── */
  await setDb(FULL);
  const adminLogin = await realLogin('13800000002', 'dev123456');
  const adminWant = fromProfile(await dbProfile(adminLogin.accessToken, origUser.id));
  check('A0 运营端作用域 dashboard 与本人返回同一份 9 字段', brief(adminWant) === brief(want), `admin=${brief(adminWant)} self=${brief(want)}`);
  await withPage(ADMIN, async (page, errors) => {
    const entered = await enterAdminUserView(page);
    check('A1 前置：运营端已进入用户视角并解除只读', entered.logged && entered.pick.ok && entered.mode, JSON.stringify(entered));
    await page.waitForSelector('[data-testid="panel-identity-material"]', { timeout: 15000 });
    await wait(1200);
    const a1 = await readAdminForm(page);
    check('A1 加入×服务商：运营端板块可见', !!a1);
    check('A1 加入×服务商：9 字段逐项等于「身份认证资料」', !!a1 && same(a1.vals, adminWant), `got=${brief(a1?.vals)} want=${brief(adminWant)}`);
    check('A1 运营端同款文案（标题 / 提示 / 回填说明 / 其他资质附件）',
      !!a1 && a1.bodyHasTitle && ['材料随申请一并提交', '已根据账户资料自动回填已有信息', '其他资质附件'].every((s) => a1.text.includes(s)),
      a1?.text.replace(/\s+/g, ' ').slice(0, 150));
    check('A1 运营端身份证双框 16:10（与 web / 账户详情同款）',
      !!a1 && a1.boxes.length === 2 && a1.boxes.every((b) => b.ratio === '16 / 10'),
      JSON.stringify(a1?.boxes));

    const agent = await clickRadio(page, '代理商');
    const a2 = await readAdminForm(page);
    check('A2 切「代理商」：运营端板块仍可见、回填不丢失', agent && !!a2 && brief(a2.vals) === brief(a1.vals), `got=${brief(a2?.vals)}`);

    const settle = await clickRadio(page, '入驻');
    const a3 = await readAdminForm(page);
    check('A3 切「入驻」：运营端板块仍可见（不回归）', settle && !!a3 && brief(a3.vals) === brief(a1.vals));

    await clickRadio(page, '加入');
    const el = await page.$('[data-testid="panel-identity-material"]');
    if (el) await el.screenshot({ path: path.join(ROOT, 'shots', 'apply-admin-user-join-material-panel.png') });
    check('A4 运营端截图已生成', fs.existsSync(path.join(ROOT, 'shots', 'apply-admin-user-join-material-panel.png')));
    check('A1~A4 运营端无运行时异常', errors.length === 0, errors.slice(0, 2).join(' | '));
  });
} catch (e) {
  console.error('\nVERIFY EXCEPTION:', e?.stack || String(e));
  results.push(false);
} finally {
  await cleanup();
}

const pass = results.filter(Boolean).length;
console.log(`\n==== ${pass}/${results.length} PASS ====`);
process.exitCode = pass === results.length ? 0 : 1;
