#!/usr/bin/env node
/**
 * Web「资格申请 → 新建业务申请 → 业务申请表单 / 主体资质材料」字段回填验收。
 *
 * 预期行为基准 = 运营端用户视角 `UserApplyForm.tsx`：身份资料只从
 * `GET user/dashboard` 的 `profile`（User 表 9 字段完整投影）读取，
 * 用 `readIdentityMaterial` + `mergeIdentityMaterial` 逐字段合并，
 * 并按稳定 `profileKey` 在异步到达后确定性重同步。
 *
 * 场景：
 *  S1 正常：账户详情 9 字段齐全 → 表单逐字段准确回填（含两面证件影像）。
 *  S2 部分字段为空：DB 为空的字段在表单保持空 / 无影像，不出现幻值，其余字段准确。
 *  S3 陈旧登录快照：登录后改账户详情（localStorage 仍为旧值）→ 表单严格等于 DB 最新值。
 *  S4 重复创建：残留「注册即入驻」预填 + 连续两次新建 → 均等于 DB，且旧预填被清除、无报错。
 *  S5 运营端基准一致性：两端取值来源 / 映射 helper / 快照键同源；admin 作用域 dashboard 与本人同源。
 *  S6 其他流程不回归：onboarding 预填仍映射其字段；缺省 certLongTerm 不再覆盖权威资料的 true。
 *
 * 只读验收（不提交申请）；finally 幂等还原 User 表身份字段。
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
const API = 'http://localhost:3000/api';
const API_ORIGIN = 'http://localhost:3000';
const PHONE = '13900009988';
const PWD = 'dev123456';
const IDENTITY_COLS = [
  'realName', 'gender', 'nation', 'idCard', 'idCardAddress',
  'idCardExpire', 'idCardLongTerm', 'idCardFront', 'idCardBack',
];
const FORM_KEYS = ['realName', 'gender', 'nation', 'idCard', 'idCardAddress', 'idCardExpire', 'idCardLongTerm'];
const PREFILL_KEY = 'taklip:applyPrefill';

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const prisma = new PrismaClient();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const check = (name, ok, detail = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  :: ' + detail : ''}`);
};

/** 真实登录态（禁止 JWT 注入 / /auth/me 完整对象注入，避免假阳性） */
async function realLogin(account, password) {
  const r = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account, password }),
  });
  const body = await r.json();
  if (r.status !== 200 || !body.accessToken) throw new Error(`真实登录失败 ${r.status}: ${JSON.stringify(body).slice(0, 200)}`);
  return body;
}

const norm = (v) => (v == null ? '' : String(v));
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
// SIGINT / SIGTERM 也执行幂等还原；不依赖会自动跳过 finally 的裸 process.exit()
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => { await cleanup(); process.exitCode = 130; });
}

async function setDb(data) {
  const patch = {};
  for (const k of IDENTITY_COLS) if (k in data) patch[k] = data[k];
  await prisma.user.update({ where: { phone: PHONE }, data: patch });
}
async function dbProfile(token, userId) {
  const url = userId ? `/api/user/dashboard?userId=${encodeURIComponent(userId)}` : '/api/user/dashboard';
  const r = await fetch(API_ORIGIN + url, { headers: { Authorization: `Bearer ${token}` } });
  return (await r.json())?.profile ?? null;
}

/** 每相位独立 browser context，杜绝 localhost cookie / storage 跨相位串档 */
async function withPage(fn) {
  const ctx = typeof browser.createBrowserContext === 'function' ? await browser.createBrowserContext() : null;
  const page = ctx ? await ctx.newPage() : await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  await page.setViewport({ width: 1280, height: 1000 });
  try {
    await page.goto(WEB, { waitUntil: 'networkidle2', timeout: 60000 });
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
  // 表单是 lazy 路由：等「入驻」单选项真正挂载后再点，避免误判为找不到入口
  await page.waitForFunction(() => [...document.querySelectorAll('button')]
    .some((b) => (b.innerText || '').trim().split('\n')[0].trim() === '入驻'), { timeout: 20000 });
  await hideDrift(page);
  // 保留切「入驻」以覆盖入驻隧道；加入隧道的板块可见性由 _verify_join_material_panel.mjs 单独验收
  const joined = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim().split('\n')[0].trim() === '入驻');
    if (!b) return false;
    b.click();
    return true;
  });
  if (!joined) throw new Error('未找到「入驻」选项');
  await page.waitForSelector('[data-testid="panel-identity-material"]', { timeout: 15000 });
  await wait(1100); // 等 /api/user/dashboard 权威投影到达并落表
}

async function readForm(page) {
  return page.evaluate((keys) => {
    const o = {};
    for (const k of keys) {
      const el = document.querySelector(`[data-testid="material-${k}"]`);
      o[k] = el ? (k === 'idCardLongTerm' ? !!el.checked : String(el.value ?? '')) : null;
    }
    o.certFront = document.querySelector('[data-testid="panel-identity-material"] [data-side="front"]')?.getAttribute('data-has-image') ?? null;
    o.certBack = document.querySelector('[data-testid="panel-identity-material"] [data-side="back"]')?.getAttribute('data-has-image') ?? null;
    o.prefillTip = (document.body.innerText || '').includes('已从「注册即入驻」带入');
    return o;
  }, FORM_KEYS);
}

try {
  const user = await prisma.user.findFirst({
    where: { phone: PHONE },
    select: { id: true, ...Object.fromEntries(IDENTITY_COLS.map((k) => [k, true])) },
  });
  if (!user) throw new Error(`测试用户 ${PHONE} 不存在`);
  origUser = { ...user };

  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });

  /* ───── S1 正常：9 字段齐全 ───── */
  const FULL = {
    realName: '回填验收-全字段', gender: 'M', nation: '回族',
    idCard: '65010319721024321X', idCardAddress: '昌吉市亚中路 1 号',
    idCardExpire: '2032-06-30', idCardLongTerm: false,
    idCardFront: '/uploads/1794416846984-568174066.jpg', idCardBack: '/uploads/1794416853805-878218731.jpg',
  };
  await setDb(FULL);
  const login1 = await realLogin(PHONE, PWD);
  await withPage(async (page, errors) => {
    await injectLogin(page, login1);
    await clickNewApply(page);
    const got = await readForm(page);
    const want = fromProfile(await dbProfile(login1.accessToken));
    check('S1 正常填写：9 字段逐项准确回填', same(got, want), `got=${brief(got)} want=${brief(want)}`);
    check('S1 表单无运行时异常', errors.length === 0, errors.slice(0, 2).join(' | '));
  });

  /* ───── S2 部分字段为空 ───── */
  const PARTIAL = {
    realName: '回填验收-部分', gender: '', nation: '',
    idCard: '65010319721024321X', idCardAddress: '',
    idCardExpire: '', idCardLongTerm: false, idCardFront: '', idCardBack: '',
  };
  await setDb(PARTIAL);
  const login2 = await realLogin(PHONE, PWD);
  await withPage(async (page, errors) => {
    await injectLogin(page, login2);
    await clickNewApply(page);
    const got = await readForm(page);
    const want = fromProfile(await dbProfile(login2.accessToken));
    check('S2 部分为空：空字段保持空 / 无幻值，非空字段准确', same(got, want), `got=${brief(got)} want=${brief(want)}`);
    check('S2 证件影像为空时两侧均无图', got.certFront === '0' && got.certBack === '0', `front=${got.certFront} back=${got.certBack}`);
    check('S2 表单无运行时异常', errors.length === 0, errors.slice(0, 2).join(' | '));
  });

  /* ───── S3 陈旧登录快照（修复前必现错填） ───── */
  const STALE_A = {
    realName: '旧快照姓名', gender: 'F', nation: '汉族',
    idCard: '65010319721024321X', idCardAddress: '乌鲁木齐市旧地址 9 号',
    idCardExpire: '', idCardLongTerm: true,
    idCardFront: '/uploads/1794416846984-568174066.jpg', idCardBack: '/uploads/1794416853805-878218731.jpg',
  };
  await setDb(STALE_A);
  const login3 = await realLogin(PHONE, PWD); // 登录态 = A（陈旧）
  const FRESH_B = {
    realName: '账户详情-已改新姓名', gender: 'M', nation: '维吾尔族',
    idCard: '65010319721024321X', idCardAddress: '昌吉市亚中路 88 号',
    idCardExpire: '2031-01-01', idCardLongTerm: false, idCardFront: '', idCardBack: '',
  };
  await setDb(FRESH_B); // 模拟用户在「账户详情」保存后 DB 变化，localStorage 不刷新
  await withPage(async (page, errors) => {
    await injectLogin(page, login3);
    const stale = await page.evaluate(() => {
      const u = JSON.parse(localStorage.getItem('user_info') || '{}');
      return { realName: u.realName ?? '', gender: u.gender ?? '', nation: u.nation ?? '' };
    });
    check('S3 前置条件：登录态仍是旧快照', stale.realName === '旧快照姓名', brief(stale));
    await clickNewApply(page);
    const got = await readForm(page);
    const want = fromProfile(await dbProfile(login3.accessToken));
    check('S3 陈旧快照：表单严格回填 DB 最新值（不错填）', same(got, want), `got=${brief(got)} want=${brief(want)}`);
    check('S3 已清空的证件影像不被旧快照复活', got.certFront === '0' && got.certBack === '0', `front=${got.certFront} back=${got.certBack}`);
    check('S3 长期有效 boolean 不被旧快照 true 覆盖', got.idCardLongTerm === false, `longTerm=${got.idCardLongTerm}`);
    check('S3 表单无运行时异常', errors.length === 0, errors.slice(0, 2).join(' | '));
  });

  /* ───── S4 重复创建 + 残留 onboarding 预填 ───── */
  const REPEAT = {
    realName: '回填验收-重复创建', gender: 'F', nation: '哈萨克族',
    idCard: '65010319721024321X', idCardAddress: '乌鲁木齐市新市区 12 号',
    idCardExpire: '2033-03-03', idCardLongTerm: false,
    idCardFront: '/uploads/1794416846984-568174066.jpg', idCardBack: '/uploads/1794416853805-878218731.jpg',
  };
  await setDb(REPEAT);
  const login4 = await realLogin(PHONE, PWD);
  await withPage(async (page, errors) => {
    await injectLogin(page, login4);
    // 残留一份过期的「注册即入驻」预填（含会错填的姓名 / 证件号）
    await page.evaluate((key, p) => sessionStorage.setItem(key, JSON.stringify(p)), PREFILL_KEY, {
      kind: 'provider', applicantName: '过期预填姓名', certNo: '11010519491231002X',
      certExpire: '2020-01-01', reason: '过期预填说明',
    });
    const want = fromProfile(await dbProfile(login4.accessToken));
    await clickNewApply(page);
    const g1 = await readForm(page);
    check('S4 第 1 次新建：不被残留预填错填', same(g1, want) && !g1.prefillTip, `got=${brief(g1)}`);
    const cleared = await page.evaluate((key) => sessionStorage.getItem(key) === null, PREFILL_KEY);
    check('S4 新建时清除残留预填（刷新也不会复活）', cleared);
    await clickNewApply(page);
    const g2 = await readForm(page);
    check('S4 第 2 次新建：与第 1 次一致且仍等于 DB', same(g2, want) && brief(g1) === brief(g2), `got=${brief(g2)}`);
    check('S4 重复创建无运行时异常', errors.length === 0, errors.slice(0, 2).join(' | '));
  });

  /* ───── S7 异步竞态：用户先改 / 清空字段，权威资料后到 ───── */
  const RACE = {
    realName: '竞态-权威姓名', gender: 'M', nation: '回族',
    idCard: '65010319721024321X', idCardAddress: '昌吉市竞态地址',
    idCardExpire: '2034-04-04', idCardLongTerm: false,
    idCardFront: '/uploads/1794416846984-568174066.jpg', idCardBack: '/uploads/1794416853805-878218731.jpg',
  };
  await setDb(RACE);
  const login7 = await realLogin(PHONE, PWD);
  await withPage(async (page, errors) => {
    await injectLogin(page, login7);
    let delayed = 0;
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (req.url().includes('/api/user/dashboard')) {
        delayed += 1;
        setTimeout(() => req.continue().catch(() => {}), 1800);
      } else {
        req.continue().catch(() => {});
      }
    });
    await page.goto(`${WEB}/user/apply`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await wait(700);
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').includes('新建业务申请'));
      if (b) b.click();
    });
    await page.waitForFunction(() => location.pathname === '/user/apply-form', { timeout: 15000 });
    await page.waitForFunction(() => [...document.querySelectorAll('button')]
      .some((b) => (b.innerText || '').trim().split('\n')[0].trim() === '入驻'), { timeout: 20000 });
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim().split('\n')[0].trim() === '入驻');
      if (b) b.click();
    });
    await page.waitForSelector('[data-testid="panel-identity-material"]', { timeout: 15000 });
    // 在权威 profile 返回前，用户先手填姓名 / 住址（此时两字段还是空）
    await page.evaluate(() => {
      const setVal = (id, v) => {
        const el = document.querySelector(`[data-testid="material-${id}"]`);
        if (!el) return;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal('realName', '用户手填的姓名');
      setVal('idCardAddress', '用户手填的新住址');
    });
    await wait(2600); // 等被延迟的 dashboard 返回并触发重同步
    const got = await readForm(page);
    check('S7 前置条件：权威资料确实被延迟到用户操作之后', delayed > 0, `delayedRequests=${delayed}`);
    check('S7 用户先手填的姓名不被权威资料回灌', got.realName === '用户手填的姓名', `realName=${JSON.stringify(got.realName)}`);
    check('S7 用户先手填的住址不被异常覆盖', got.idCardAddress === '用户手填的新住址', `address=${got.idCardAddress}`);
    check('S7 未改动的字段仍准确回填权威资料', got.gender === 'M' && got.nation === '回族' && got.idCardExpire === '2034-04-04' && got.certFront === '1', brief(got));
    // 权威资料到达后再主动清空民族，确认后续不再被回灌（select 的 change 事件）
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="material-nation"]');
      if (!el) return;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
      setter.call(el, '');
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await wait(400);
    const afterClear = await readForm(page);
    check('S7 回填后用户主动清空字段不被再次覆盖', afterClear.nation === '', `nation=${JSON.stringify(afterClear.nation)}`);
    check('S7 竞态场景无运行时异常', errors.length === 0, errors.slice(0, 2).join(' | '));
  });

  /* ───── S5 运营端用户视角基准一致性 ───── */
  const adminLogin = await realLogin('13800000002', PWD);
  const ownProfile = await dbProfile(login4.accessToken);
  const scopedProfile = await dbProfile(adminLogin.accessToken, origUser.id);
  const own9 = fromProfile(ownProfile);
  const scoped9 = fromProfile(scopedProfile);
  check('S5 运营端作用域 dashboard 与本人 dashboard 同 9 字段', same(own9, scoped9), `own=${brief(own9)} scoped=${brief(scoped9)}`);
  const webSrc = fs.readFileSync(path.join(ROOT, 'apps/web/src/user/ApplyForm.tsx'), 'utf8');
  const adminSrc = fs.readFileSync(path.join(ROOT, 'apps/admin/src/pages/user/UserApplyForm.tsx'), 'utf8');
  const webNewApply = fs.readFileSync(path.join(ROOT, 'apps/web/src/user/Apply.tsx'), 'utf8');
  check('S5 双端同源：readIdentityMaterial + mergeIdentityMaterial',
    /readIdentityMaterial\(/.test(webSrc) && /mergeIdentityMaterial\(/.test(webSrc) &&
    /readIdentityMaterial\(/.test(adminSrc) && /mergeIdentityMaterial\(/.test(adminSrc));
  check('S5 双端同源：稳定 profileKey 触发确定性重同步',
    /profileKey/.test(webSrc) && /profileKey/.test(adminSrc));
  check('S5 Web 不再读登录态快照作为身份资料来源',
    !/useAuthStore/.test(webSrc) && !/readIdentityMaterial\(user/.test(webSrc));
  check('S5 「新建业务申请」带 fresh 创建标记', /state:\s*\{\s*fresh:\s*true\s*\}/.test(webNewApply));

  /* ───── S6 其他流程不回归：onboarding 预填 ───── */
  const PREFILL_DB = {
    realName: '账户详情-权威姓名', gender: 'M', nation: '汉族',
    idCard: '65010319721024321X', idCardAddress: '昌吉市权威地址',
    idCardExpire: '', idCardLongTerm: true, idCardFront: '', idCardBack: '',
  };
  await setDb(PREFILL_DB);
  const login6 = await realLogin(PHONE, PWD);
  await withPage(async (page, errors) => {
    await injectLogin(page, login6);
    // 直接进表单（不带 fresh）= 注册即入驻通道，预填仍应生效；且不携带 certLongTerm
    await page.evaluate((key, p) => sessionStorage.setItem(key, JSON.stringify(p)), PREFILL_KEY, {
      kind: 'provider', applicantName: '入驻预填姓名', certNo: '11010519491231002X',
      certExpire: '2035-05-05', reason: '入驻预填说明',
    });
    await page.goto(`${WEB}/user/apply-form`, { waitUntil: 'networkidle2', timeout: 60000 });
    await hideDrift(page);
    await page.waitForSelector('[data-testid="panel-identity-material"]', { timeout: 15000 });
    await wait(1100);
    const got = await readForm(page);
    check('S6 onboarding 预填字段仍准确映射', got.realName === '入驻预填姓名' && got.idCard === '11010519491231002X' && got.idCardExpire === '2035-05-05', brief(got));
    check('S6 缺省 certLongTerm 不再把权威资料的 true 冲成 false', got.idCardLongTerm === true, `longTerm=${got.idCardLongTerm}`);
    check('S6 预填通道其余字段仍由权威资料补齐', got.gender === 'M' && got.nation === '汉族' && got.idCardAddress === '昌吉市权威地址', brief(got));
    check('S6 表单无运行时异常', errors.length === 0, errors.slice(0, 2).join(' | '));
  });
} catch (e) {
  console.error('EXCEPTION:', e?.stack || String(e));
  results.push(false);
} finally {
  await cleanup();
  const passed = results.filter(Boolean).length;
  console.log(`\n==== ${passed}/${results.length} PASS ====`);
  process.exitCode = passed === results.length && results.length > 0 ? 0 : 1;
}
