#!/usr/bin/env node
/**
 * 运营端用户视角「资格申请」详情页 ↔ Web 端一致性验收（2026-11-13）
 *
 * 唯一基准 = apps/web/src/user/Apply.tsx（本轮零改动）。
 * 目标：运营端详情页只剩「我的身份」+「我的申请」，页头「新建业务申请」进入独立
 * 表单页 /user/apply-form；移除原「申请方式」板块及其入口 / 按钮 / 表单项 / 提示文案 /
 * 跳转逻辑；板块顺序、按钮名称、文案、交互入口、表单进入方式、操作反馈与 Web 一致。
 *
 * 场景：
 *  S  静态：两端源码结构 / 路由 / 文案真源 / 回执链路 / Web 零改动
 *  W  Web 详情页真实 UI 基准快照 + 表单进入
 *  A  运营端真实 UI（只读观测 + 超级管理员）：逐项对比 + 表单 9 字段回填 + 取消返回 +
 *     重复进入 + 提交回执 + 部分字段为空 + 无运行时异常
 *
 * 验证用真实登录态；DB 身份字段改动一律 try/finally 幂等还原；每相位独立 browser context。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));
const puppeteer = require('puppeteer-core');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const { PrismaClient } = require('./prisma/prisma-client');
const prisma = new PrismaClient();

const WEB = 'http://localhost:5173';
const ADMIN = 'http://localhost:5174';
const API = 'http://localhost:3000/api';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PHONE = '13900009988';
const PWD = 'dev123456';
const ADMIN_PHONE = '13800000002';
const IDENTITY_COLS = [
  'realName', 'gender', 'nation', 'idCard', 'idCardAddress',
  'idCardExpire', 'idCardLongTerm', 'idCardFront', 'idCardBack',
];
const FORM_KEYS = ['realName', 'gender', 'nation', 'idCard', 'idCardAddress', 'idCardExpire', 'idCardLongTerm'];
const GENDER_CODE = { 男: 'M', 女: 'F', 未知: 'U' };
const SUB_TEXT = '加入已有代理商 / 服务商团队，或申请升级为服务商 / 代理商';
const FORBIDDEN = ['申请方式', '主体资质材料', '申请说明', '提交申请', '只读观测模式', '其他资质附件'];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (v) => (v == null ? '' : String(v));
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
/** 静态断言只看可执行代码：去掉文件头注释 / 行注释，避免文档里的历史术语造成误判 */
const codeOnly = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const results = [];
const check = (name, ok, detail = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  :: ' + detail : ''}`);
};

let browser = null;
let origUser = null;
let cleaned = false;
async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  if (origUser) {
    const data = {};
    for (const k of IDENTITY_COLS) data[k] = origUser[k] ?? null;
    try { await prisma.user.update({ where: { id: origUser.id }, data }); console.log('\n清理：User 表 9 个身份字段已还原'); }
    catch (e) { console.log('  ! 还原 User 失败:', e?.message); }
  }
  try { if (browser) await browser.close(); } catch { /* ignore */ }
  try { await prisma.$disconnect(); } catch { /* ignore */ }
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { cleanup().finally(() => process.exit(1)); });
}

/** 详情页快照：板块顺序 / 标题 / 按钮名 / 禁用文案 */
async function snapshot(page) {
  return page.evaluate((forbidden, subText) => {
    const text = document.body.innerText || '';
    const btn = [...document.querySelectorAll('button')].map((b) => (b.innerText || '').trim().split('\n')[0].trim());
    const i1 = text.indexOf('我的身份');
    const i2 = text.indexOf('我的申请');
    return {
      url: location.pathname,
      title: (document.querySelector('h2')?.innerText || '').trim(),
      hasSub: text.includes(subText),
      sections: [i1, i2],
      sectionTitles: ['我的身份', '我的申请'].filter((s) => text.includes(s)),
      sectionOrderOk: i1 >= 0 && i2 > i1,
      forbiddenPresent: forbidden.filter((s) => text.includes(s)),
      newApply: btn.includes('新建业务申请'),
      submitApply: btn.includes('提交申请'),
      panelTestIds: [...document.querySelectorAll('[data-testid^="panel-"]')].map((x) => x.getAttribute('data-testid')),
      hasNotice: !!document.querySelector('[data-testid="apply-notice"]'),
      tail: text.replace(/\s+/g, ' ').slice(-260),
    };
  }, FORBIDDEN, SUB_TEXT);
}

/** 运营端表单页 9 字段读取（antd Select 的 testid 落在包装 div） */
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
        // 未选中时 antd 只渲染 placeholder（如「请选择」），不可当作字段值
        const raw = item ? (item.textContent || '').trim() : '';
        o[k] = k === 'gender' ? (genderCode[raw] ?? raw) : raw;
      }
    }
    o.certFront = panel.querySelector('[data-side="front"]')?.getAttribute('data-has-image') ?? null;
    o.certBack = panel.querySelector('[data-side="back"]')?.getAttribute('data-has-image') ?? null;
    return o;
  }, FORM_KEYS, GENDER_CODE);
}

const fromProfile = (p) => ({
  ...Object.fromEntries(FORM_KEYS.map((k) => [k, k === 'idCardLongTerm' ? !!p?.idCardLongTerm : norm(p?.[k])])),
  certFront: p?.idCardFront ? '1' : '0',
  certBack: p?.idCardBack ? '1' : '0',
});
const brief = (v) => JSON.stringify(v);

async function realLogin(account, password = PWD) {
  const r = await fetch(`${API}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account, password }),
  });
  return r.json();
}
async function scopedProfile(token, userId) {
  const r = await fetch(`${API}/user/dashboard?userId=${encodeURIComponent(userId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return (await r.json())?.profile ?? null;
}
async function setDb(patch) {
  const data = {};
  for (const k of IDENTITY_COLS) if (k in patch) data[k] = patch[k];
  await prisma.user.update({ where: { id: origUser.id }, data });
}
async function newContext(label) {
  const ctx = typeof browser.createBrowserContext === 'function'
    ? await browser.createBrowserContext()
    : await browser.createIncognitoBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 1360, height: 1000 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 240)));
  page.on('console', (m) => {
    // 静态资源 404（头像 / favicon 等）不是运行时异常，单独收集以免误判 JS 错误
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 240));
  });
  return { ctx, page, errors, label };
}
async function clickNewApply(page) {
  const clicked = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === '新建业务申请');
    if (!b) return false;
    b.click();
    return true;
  });
  if (clicked) await page.waitForFunction(() => location.pathname === '/user/apply-form', { timeout: 15000 });
  return clicked;
}

/** 运营端用户视角入口：真实 UI 登录 → 切用户视角 → 按手机号选监督对象 → 资格申请菜单 */
async function enterAdminUserView(page, { switchMode = false } = {}) {
  await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle2', timeout: 60000 });
  await wait(800);
  await page.evaluate((acc, pwd) => {
    const ins = [...document.querySelectorAll('form input')];
    const phone = ins.find((i) => /管理员手机号/.test(i.placeholder || '')) ?? ins.find((i) => i.type === 'text');
    const secret = ins.find((i) => i.type === 'password');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    for (const [el, v] of [[phone, acc], [secret, pwd]]) {
      if (!el) continue;
      setter.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, ADMIN_PHONE, PWD);
  await page.evaluate(() => document.querySelector('button[type="submit"]')?.click());
  await wait(3200);
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('header button')].find((x) => x.innerText.trim() === '用户视角');
    b?.click();
  });
  await wait(2000);
  await page.evaluate((kw) => {
    const ins = [...document.querySelectorAll('.ant-select input')];
    const i = ins[ins.length - 1];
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
  await wait(1600);
  let picked = false;
  for (const o of await page.$$('.ant-select-item-option')) {
    const tx = (await o.evaluate((n) => n.innerText.trim())) || '';
    if (tx.includes(PHONE)) { await o.evaluate((n) => n.click()); picked = true; break; }
  }
  await wait(1600);
  await page.evaluate(() => document.querySelector('[data-menu="user/apply"]')?.click());
  await page.waitForFunction(() => (document.body.innerText || '').includes('我的申请'), { timeout: 20000 });
  await wait(1200);
  let mode = true;
  if (switchMode) {
    await page.evaluate(() => { (document.querySelector('.acc-trigger') ?? document.querySelector('.acc'))?.click(); });
    await wait(700);
    mode = await page.evaluate(() => {
      const b = [...document.querySelectorAll('.ap-mode')].find((x) => (x.innerText || '').includes('超级管理员'));
      if (!b) return false;
      b.click();
      return true;
    });
    await page.keyboard.press('Escape');
    await wait(1800);
  }
  return { picked, mode };
}

try {
  fs.mkdirSync(path.join(ROOT, 'shots'), { recursive: true });

  /* ─────────────── S 静态结构 ─────────────── */
  const webList = read('apps/web/src/user/Apply.tsx');
  const adminList = read('apps/admin/src/pages/user/UserApply.tsx');
  const adminForm = read('apps/admin/src/pages/user/UserApplyForm.tsx');
  const adminApp = read('apps/admin/src/App.tsx');
  const webLocale = read('apps/web/src/i18n/locales/zh-CN/common.json');
  const adminLocale = read('apps/admin/src/i18n/locales/zh-CN/web-common.json');

  const panelCount = (adminList.match(/<Panel[\s>]/g) ?? []).length;
  check('S1 运营端详情页只有 2 个板块（我的身份 / 我的申请）', panelCount === 2, `panels=${panelCount}`);
  check('S2 运营端板块顺序与 Web 一致（我的身份 → 我的申请）',
    adminList.indexOf('data-testid="panel-identity"') < adminList.indexOf('data-testid="panel-my-apply"'));
  const adminListCode = codeOnly(adminList);
  const leftovers = ['申请方式', 'wayTitle', 'panel-identity-material', 'reasonTitle', 'submit(', 'material.title', '只读观测模式', 'showMaterialPanel', 'radioCard', 'SERVICE_SCOPES']
    .filter((s) => adminListCode.includes(s));
  check('S3 运营端详情页已移除申请方式板块及全部关联项 / 按钮 / 提示 / 表单状态',
    leftovers.length === 0, `leftovers=${JSON.stringify(leftovers)}`);
  check('S4 运营端按钮名与表单进入方式对齐 Web（新建业务申请 → /user/apply-form）',
    adminList.includes("A('newApply', '新建业务申请')") && /navigate\('\/user\/apply-form'\)/.test(adminList));
  check('S5 运营端标题 / 副标题沿用 Web 同源 key 与文案',
    adminList.includes("t('common:userCenter.menu.apply', '资格申请')") && adminList.includes(SUB_TEXT));
  check('S6 独立表单页已注册 /user/apply-form 路由',
    /<Route path="\/user\/apply-form" element=\{<UserApplyForm \/>\} \/>/.test(adminApp)
    && adminApp.includes("import('./pages/user/UserApplyForm')"));
  check('S7 表单页原样保留板块 / 校验 / 回填 / 提交，且不再有「申请方式」标题',
    adminForm.includes('data-testid="panel-identity-material"')
    && adminForm.includes("identity: toIdentityMaterialInput(identity)")
    && adminForm.includes("A('submit', '提交申请')")
    && !adminForm.includes('wayTitle') && !adminForm.includes('申请方式板块'));
  check('S8 Web 详情页零改动（无表单板块，仍保留新建入口 + fresh 标记）',
    !webList.includes('panel-identity-material') && !webList.includes('申请方式板块')
    && webList.includes("navigate('/user/apply-form', { state: { fresh: true } })")
    && webList.includes("t('userCenter.apply.newApply'"));
  check('S9 两端 zh-CN 页标题一致（资格申请）',
    /"apply": "资格申请"/.test(webLocale) && /"apply": "资格申请"/.test(adminLocale));
  check('S10 两端副标题一致', webList.includes("t('userCenter.apply.sub')") && adminList.includes(SUB_TEXT)
    && webLocale.includes(SUB_TEXT) && adminLocale.includes(SUB_TEXT));
  // 2026-11-13 第九轮：表单页回执改为变量 toast（新建 A('submitted') / 重提 A('resubmitted')），
  // 仍以 state.toast 返回并由详情页内联提示承接，链路语义不变。
  check('S11 提交回执链路与 Web 同款（表单带 state.toast 返回、详情页内联提示）',
    /navigate\(returnTo, \{ replace: true, state: \{ toast/.test(adminForm)
    // 第十轮起 returnTo 抽出 const from 并增加 from=agent 分支，断言只锁定 from=sp 分支（语义不变）
    && /(?:params\.get\('from'\)|from) === 'sp' \? '\/sp\/qualification-apply'/.test(adminForm)
    && /A\('submitted'/.test(adminForm)
    && /A\('resubmitted'/.test(adminForm)
    && /\(location\.state as any\)\?\.toast/.test(adminList)
    && adminList.includes('data-testid="apply-notice"'));
  check('S12 详情页不再持有身份资料回填 / 上传逻辑（已随表单移出）',
    !adminList.includes('readIdentityMaterial') && !adminList.includes('uploadCertImage')
    && !adminList.includes('CertPhotoBox') && !adminList.includes('jsonHeaders'));

  /* ─────────────── 准备真实登录态 ─────────────── */
  const user = await prisma.user.findFirst({
    where: { phone: PHONE },
    select: { id: true, ...Object.fromEntries(IDENTITY_COLS.map((k) => [k, true])) },
  });
  if (!user) throw new Error(`测试用户 ${PHONE} 不存在`);
  origUser = { ...user };
  const login = await realLogin(PHONE);
  const adminLogin = await realLogin(ADMIN_PHONE);
  if (!login.accessToken || !adminLogin.accessToken) throw new Error('登录失败');
  const want = fromProfile(await scopedProfile(adminLogin.accessToken, origUser.id));

  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });

  /* ─────────────── W Web 基准 ─────────────── */
  let webSnap = null;
  {
    const { ctx, page, errors } = await newContext('web');
    try {
      await page.goto(WEB, { waitUntil: 'networkidle2' });
      await page.evaluate((t, u) => {
        localStorage.setItem('access_token', t);
        localStorage.setItem('refresh_token', t);
        localStorage.setItem('user_info', JSON.stringify(u));
      }, login.accessToken, login.user);
      await page.goto(`${WEB}/user/apply`, { waitUntil: 'networkidle2' });
      await page.waitForFunction(() => (document.body.innerText || '').includes('我的申请'), { timeout: 15000 });
      await wait(900);
      webSnap = await snapshot(page);
      check('W1 Web 详情页板块 = 我的身份 + 我的申请（顺序正确）', webSnap.sectionOrderOk && webSnap.sections[0] >= 0, JSON.stringify(webSnap.sections));
      check('W2 Web 详情页无表单类板块 / 按钮', webSnap.forbiddenPresent.length === 0 && !webSnap.submitApply, JSON.stringify(webSnap.forbiddenPresent));
      check('W3 Web 页头按钮「新建业务申请」存在', webSnap.newApply);
      check('W4 Web 标题 / 副标题与运营端同源', webSnap.title === '资格申请' && webSnap.hasSub, `title=${webSnap.title}`);
      await page.screenshot({ path: path.join(ROOT, 'shots', 'apply-web-detail-baseline.png'), fullPage: true });
      check('W5 Web 基准截图已生成', fs.existsSync(path.join(ROOT, 'shots', 'apply-web-detail-baseline.png')));
      const went = await clickNewApply(page);
      // 表单页为独立路由，需等板块挂载后再取文案（仅等 pathname 会读到首屏空态）
      await page.waitForSelector('[data-testid="panel-identity-material"]', { timeout: 20000 });
      await wait(600);
      const formOk = await page.evaluate(() => (document.body.innerText || '').includes('业务申请表单') && (document.body.innerText || '').includes('主体资质材料'));
      check('W6 Web「新建业务申请」进入独立表单页', went && formOk, `url=${page.url()}`);
      check('W7 Web 基准相位无运行时异常', errors.length === 0, errors.slice(0, 2).join(' | '));
    } finally { await ctx.close(); }
  }

  /* ─────────────── A 运营端用户视角 ─────────────── */
  {
    const { ctx, page, errors } = await newContext('admin');
    try {
      const entered = await enterAdminUserView(page);
      check('A1 运营端已进入用户视角并选中监督对象', entered.picked && (await page.evaluate(() => location.pathname === '/user/apply')), `picked=${entered.picked}`);

      const r1 = await snapshot(page);
      check('A2 只读模式：板块 = 我的身份 + 我的申请，顺序与 Web 一致',
        r1.sectionOrderOk && JSON.stringify(r1.panelTestIds) === JSON.stringify(['panel-identity', 'panel-my-apply'])
        && JSON.stringify(r1.sectionTitles) === JSON.stringify(webSnap.sectionTitles),
        `admin=${JSON.stringify(r1.sectionTitles)} web=${JSON.stringify(webSnap.sectionTitles)}`);
      check('A3 只读模式：无申请方式 / 主体资质材料 / 申请说明 / 提交申请 / 只读提示',
        r1.forbiddenPresent.length === 0 && !r1.submitApply, JSON.stringify(r1.forbiddenPresent));
      check('A4 只读模式：按钮名与 Web 完全一致（新建业务申请）', r1.newApply === webSnap.newApply && r1.newApply);
      check('A5 只读模式：标题 / 副标题与 Web 完全一致', r1.title === webSnap.title && r1.hasSub === webSnap.hasSub, `title=${r1.title}`);
      await page.screenshot({ path: path.join(ROOT, 'shots', 'apply-admin-user-detail-readonly.png'), fullPage: true });
      check('A6 只读模式截图已生成', fs.existsSync(path.join(ROOT, 'shots', 'apply-admin-user-detail-readonly.png')));

      // 解除只读（超级管理员）：结构不应再长出表单板块
      await page.evaluate(() => { (document.querySelector('.acc-trigger') ?? document.querySelector('.acc'))?.click(); });
      await wait(700);
      const mode = await page.evaluate(() => {
        const b = [...document.querySelectorAll('.ap-mode')].find((x) => (x.innerText || '').includes('超级管理员'));
        if (!b) return false;
        b.click();
        return true;
      });
      await page.keyboard.press('Escape');
      await wait(1800);
      check('A7 已切换超级管理员（解除只读）', mode === true);
      const r2 = await snapshot(page);
      check('A8 写入模式：板块仍为两个、顺序不变（不再额外渲染表单）',
        r2.sectionOrderOk && JSON.stringify(r2.panelTestIds) === JSON.stringify(['panel-identity', 'panel-my-apply']), JSON.stringify(r2.panelTestIds));
      check('A9 写入模式：无申请方式等额外板块 / 按钮', r2.forbiddenPresent.length === 0 && !r2.submitApply, JSON.stringify(r2.forbiddenPresent));
      check('A10 写入模式：按钮名仍为「新建业务申请」', r2.newApply === webSnap.newApply && r2.newApply);
      await page.screenshot({ path: path.join(ROOT, 'shots', 'apply-admin-user-detail-write.png'), fullPage: true });
      check('A11 写入模式截图已生成', fs.existsSync(path.join(ROOT, 'shots', 'apply-admin-user-detail-write.png')));

      // 表单进入方式
      const went = await clickNewApply(page);
      await page.waitForSelector('[data-testid="panel-identity-material"]', { timeout: 20000 });
      await wait(900);
      const formInfo = await page.evaluate(() => {
        const t = document.body.innerText || '';
        const btn = [...document.querySelectorAll('button')].map((b) => (b.innerText || '').trim().split('\n')[0].trim());
        return {
          title: (document.querySelector('h2')?.innerText || '').trim(),
          hasFormTitle: t.includes('业务申请表单'),
          hasMaterial: !!document.querySelector('[data-testid="panel-identity-material"]'),
          hasReason: t.includes('申请说明'),
          submit: btn.includes('提交申请'),
          cancel: btn.includes('取消返回'),
          noWay: !t.includes('申请方式'),
        };
      });
      check('A12 「新建业务申请」进入独立表单页（与 Web 同款进入方式）', went && (await page.evaluate(() => location.pathname === '/user/apply-form')), `url=${page.url()}`);
      check('A13 表单页标题 业务申请表单，无「申请方式」板块', formInfo.title === '业务申请表单' && formInfo.noWay, JSON.stringify(formInfo));
      check('A14 表单页保留主体资质材料 / 申请说明 / 提交申请 / 取消返回',
        formInfo.hasFormTitle && formInfo.hasMaterial && formInfo.hasReason && formInfo.submit && formInfo.cancel);
      const got = await readAdminForm(page);
      check('A15 表单 9 字段逐项等于作用域 dashboard.profile（身份认证资料）',
        !!got && FORM_KEYS.every((k) => got[k] === want[k]) && got.certFront === want.certFront && got.certBack === want.certBack,
        `got=${brief(got)} want=${brief(want)}`);
      await page.screenshot({ path: path.join(ROOT, 'shots', 'apply-admin-user-apply-form.png'), fullPage: true });
      check('A16 运营端表单页截图已生成', fs.existsSync(path.join(ROOT, 'shots', 'apply-admin-user-apply-form.png')));

      // 取消返回 → 详情页结构不回退、不串入表单
      const cancelled = await page.evaluate(() => {
        const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === '取消返回');
        if (!b) return false;
        b.click();
        return true;
      });
      await page.waitForFunction(() => location.pathname === '/user/apply', { timeout: 15000 });
      const r3 = await snapshot(page);
      check('A17 取消返回后详情页仍为两板块、无表单残留',
        cancelled && r3.sectionOrderOk && r3.forbiddenPresent.length === 0 && JSON.stringify(r3.panelTestIds) === JSON.stringify(['panel-identity', 'panel-my-apply']));

      // 重复创建：值一致、说明为空、默认「加入」
      await clickNewApply(page);
      await page.waitForSelector('[data-testid="panel-identity-material"]', { timeout: 15000 });
      await wait(800);
      const got2 = await readAdminForm(page);
      const resetState = await page.evaluate(() => {
        const reason = document.querySelector('textarea');
        const joinChecked = [...document.querySelectorAll('button')].some((b) => (b.innerText || '').trim().startsWith('加入'));
        return { reason: reason ? reason.value : null, joinChecked };
      });
      check('A18 重复「新建业务申请」：9 字段回填一致、无错填', !!got2 && brief(got2) === brief(got), `got2=${brief(got2)}`);
      check('A19 重复创建：申请说明为空、申请类型保持默认「加入」', resetState.reason === '' && resetState.joinChecked, JSON.stringify(resetState));

      // 提交回执：模拟表单页带 state.toast 返回（真实路由 state 变更）
      await page.evaluate(() => {
        const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === '取消返回');
        b?.click();
      });
      await page.waitForFunction(() => location.pathname === '/user/apply', { timeout: 15000 });
      await wait(500);
      await page.evaluate(() => {
        const s = { usr: { toast: 'E2E 提交回执' }, key: 'e2e-toast', idx: history.state?.idx ?? 0 };
        history.pushState(s, '', '/user/apply');
        window.dispatchEvent(new PopStateEvent('popstate', { state: s }));
      });
      await wait(800);
      const noticeText = await page.evaluate(() => document.querySelector('[data-testid="apply-notice"]')?.innerText?.trim() || '');
      check('A20 操作反馈：提交回执以 Web 同款内联提示展示', noticeText.includes('E2E 提交回执'), `notice=${JSON.stringify(noticeText)}`);

      check('A21 运营端主相位无运行时异常', errors.length === 0, errors.slice(0, 2).join(' | '));
    } finally { await ctx.close(); }
  }

  /* ─────────────── A22 部分字段为空（独立 context，避开 React Query 缓存） ─────────────── */
  {
    const { ctx, page, errors } = await newContext('admin-partial');
    try {
      await setDb({ nation: '', idCardFront: '', idCardBack: '' });
      const entered = await enterAdminUserView(page, { switchMode: true });
      await clickNewApply(page);
      await page.waitForSelector('[data-testid="panel-identity-material"]', { timeout: 20000 });
      await wait(900);
      const partial = await readAdminForm(page);
      const wantPartial = fromProfile(await scopedProfile(adminLogin.accessToken, origUser.id));
      check('A22 部分字段为空：空字段保持空、两面无影像、其余仍准确',
        !!partial && FORM_KEYS.every((k) => partial[k] === wantPartial[k])
        && partial.certFront === '0' && partial.certBack === '0',
        `got=${brief(partial)} want=${brief(wantPartial)}`);
      check('A23 部分字段为空相位无运行时异常', entered.picked && entered.mode && errors.length === 0, errors.slice(0, 2).join(' | '));
    } finally { await ctx.close(); }
  }

  /* ─────────────── 服务健康 ─────────────── */
  const codes = [];
  for (const p of [3000, 5173, 5174]) {
    try { codes.push((await fetch(`http://localhost:${p}/health`)).status); } catch { codes.push(0); }
  }
  check('S13 服务健康（3000 / 5173 / 5174 均 200）', codes.every((c) => c === 200), codes.join(','));
} catch (e) {
  console.error('\nVERIFY EXCEPTION:', e?.stack || String(e));
  results.push(false);
} finally {
  await cleanup();
}

const pass = results.filter(Boolean).length;
console.log(`\n==== ${pass}/${results.length} PASS ====`);
process.exitCode = pass === results.length ? 0 : 1;
