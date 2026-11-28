#!/usr/bin/env node
/**
 * 「身份认证资料」第三轮验收（2026-11-12）
 *
 * 覆盖 web / 运营端两个落点 × 正常态 / 编辑态四个组合：
 *  ① 「身份证号 | 住址」行下方新增「有效期至（日历）| 长期有效（复选框）」；
 *  ② 身份证人像面 / 国徽面 16:10 显示区域，编辑态 hover 出「预览 / 替换 / 删除」；
 *  ③ 与「业务申请表单 · 主体资质材料」共用同一份 User 表资料（真实登录态）。
 *
 * 只读验收：不保存、不改动任何数据。输出 4 张截图到 shots/。
 * 🔴 web 端必须用真实登录响应的 user 注入 localStorage，禁止用 /api/auth/me 快照
 *    （旧版截图脚本因此掩盖了 validateUser 只带 realName 的缺陷，形成假阳性）。
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));
const puppeteer = require('puppeteer-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const WEB = 'http://localhost:5173';
const ADMIN = 'http://localhost:5174';
const API = 'http://localhost:3000/api';
const SHOTS = path.join(ROOT, 'shots');

const results = [];
const check = (name, ok, detail = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
};
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const RATIO = '16 / 10';
const THREE = ['预览', '替换', '删除'];

const lr = await fetch(`${API}/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ type: 'phone', account: '13900009988', password: 'dev123456' }),
});
const login = await lr.json();
if (lr.status !== 200 || !login.accessToken) throw new Error(`Matao 真实登录失败 ${lr.status}: ${JSON.stringify(login)}`);
console.log('REAL LOGIN identity keys:',
  ['realName', 'gender', 'nation', 'idCard', 'idCardAddress', 'idCardExpire', 'idCardLongTerm', 'idCardFront', 'idCardBack']
    .filter((k) => k in login.user).join(','));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  /* ─────────────────── WEB：真实登录态 ─────────────────── */
  {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 1700, deviceScaleFactor: 2 });
    await page.goto(WEB, { waitUntil: 'networkidle2', timeout: 60000 });
    await page.evaluate((at, u) => {
      localStorage.setItem('access_token', at);
      localStorage.setItem('refresh_token', at);
      localStorage.setItem('user_info', JSON.stringify(u));
    }, login.accessToken, login.user);
    await page.goto(`${WEB}/user/account`, { waitUntil: 'networkidle2', timeout: 60000 });
    await page.waitForSelector('[data-testid="panel-identity"]', { timeout: 20000 });
    await pause(900);
    // 注入登录态可能触发 IdentityDriftNotice 遮罩：仅隐藏，不改状态
    await page.evaluate(() => {
      document.querySelectorAll('div.fixed.inset-0, [role="alertdialog"]').forEach((el) => {
        if ((el.textContent || '').includes('账号资质已变更')) el.style.display = 'none';
      });
    });

    const normal = await page.evaluate(() => {
      const p = document.querySelector('[data-testid="panel-identity"]');
      return {
        text: p.innerText,
        boxes: [...p.querySelectorAll('[data-side]')].map((el) => ({
          side: el.getAttribute('data-side'),
          ratio: el.getAttribute('data-ratio'),
          hasImage: el.getAttribute('data-has-image'),
        })),
      };
    });
    check('W1 web 正常态含「有效期至」「长期有效」', /有效期至/.test(normal.text) && /长期有效/.test(normal.text));
    check('W2 web 正常态证件框 16:10 且影像已回填',
      normal.boxes.length === 2 && normal.boxes.every((b) => b.ratio === RATIO && b.hasImage === '1'),
      JSON.stringify(normal.boxes));
    const pn = await page.$('[data-testid="panel-identity"]');
    await pn.screenshot({ path: path.join(SHOTS, 'account-web-identity-normal.png') });

    // 2026-11-26：各板块独立编辑，须精确点「身份认证资料」板块的编辑入口，
    // 不能再取页面第一个「编辑」按钮（可能是账号 / 基础数据板块）。
    const clicked = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="section-edit-identity"]');
      if (!b) return false;
      b.click();
      return true;
    });
    check('W3 web 进入编辑态', clicked);
    await pause(900);
    const edit = await page.evaluate(() => {
      const p = document.querySelector('[data-testid="panel-identity"]');
      const date = p.querySelector('[data-testid="account-cert-expire"]');
      const cb = p.querySelector('[data-testid="account-cert-longterm"]');
      return {
        hasDate: !!date, dateType: date?.getAttribute('type') ?? null,
        hasCb: !!cb, cbType: cb?.getAttribute('type') ?? null,
        boxes: [...p.querySelectorAll('[data-side]')].map((el) => el.getAttribute('data-ratio')),
        actions: [...p.querySelectorAll('[data-testid="cert-actions-front"] button')].map((b) => (b.textContent || '').trim()),
      };
    });
    check('W4 web 编辑态「有效期至」为日历 date 控件', edit.hasDate && edit.dateType === 'date');
    check('W5 web 编辑态「长期有效」为 checkbox', edit.hasCb && edit.cbType === 'checkbox');
    check('W6 web 编辑态证件框 16:10', edit.boxes.length === 2 && edit.boxes.every((r) => r === RATIO));
    check('W7 web 编辑态 hover 三按钮', THREE.every((x) => edit.actions.includes(x)), JSON.stringify(edit.actions));
    await page.hover('[data-testid="cert-area-front"]');
    await pause(250);
    const pe = await page.$('[data-testid="panel-identity"]');
    await pe.screenshot({ path: path.join(SHOTS, 'account-web-identity-edit.png') });
    await page.close();
  }

  /* ─────────────────── 运营端：真实 UI 登录（自身视角，可编辑） ─────────────────── */
  {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 1700, deviceScaleFactor: 2 });
    await page.goto(`${ADMIN}/login`, { waitUntil: 'networkidle2', timeout: 60000 });
    await pause(900);
    await page.evaluate(() => document.querySelector('button[type="submit"]')?.click());
    await pause(3500);
    check('A0 运营端登录成功', !/\/login/.test(page.url()));
    await page.goto(`${ADMIN}/account/profile`, { waitUntil: 'networkidle2', timeout: 60000 });
    await pause(1400);

    const PANEL_FN = () => [...document.querySelectorAll('.profile-panel')]
      .find((x) => (x.querySelector('.panel-title')?.textContent || '').includes('身份认证资料'));

    const normal = await page.evaluate(() => {
      const p = [...document.querySelectorAll('.profile-panel')]
        .find((x) => (x.querySelector('.panel-title')?.textContent || '').includes('身份认证资料'));
      if (!p) return null;
      return {
        text: p.innerText,
        boxes: [...p.querySelectorAll('[data-side]')].map((el) => ({
          side: el.getAttribute('data-side'),
          ratio: el.getAttribute('data-ratio'),
        })),
      };
    });
    check('A1 运营端正常态含「有效期至」「长期有效」', !!normal && /有效期至/.test(normal.text) && /长期有效/.test(normal.text));
    check('A2 运营端正常态证件框 16:10',
      !!normal && normal.boxes.length === 2 && normal.boxes.every((b) => b.ratio === RATIO),
      JSON.stringify(normal?.boxes));
    const hp = await page.evaluateHandle(PANEL_FN);
    if (hp.asElement()) await hp.asElement().screenshot({ path: path.join(SHOTS, 'account-admin-identity-normal.png') });

    // 2026-11-26：各板块独立编辑，须精确点「身份认证资料」板块的编辑入口
    const clicked = await page.evaluate(() => {
      const scope = document.querySelector('[data-testid="section-action-identity"]');
      const b = scope?.querySelector('button') || [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === '编辑');
      if (!b) return false;
      b.click();
      return true;
    });
    check('A3 运营端进入编辑态', clicked);
    await pause(1100);
    const edit = await page.evaluate(() => {
      const p = [...document.querySelectorAll('.profile-panel')]
        .find((x) => (x.querySelector('.panel-title')?.textContent || '').includes('身份认证资料'));
      if (!p) return null;
      const longTermField = [...p.querySelectorAll('.pfield')]
        .find((f) => (f.querySelector('.pf-label')?.textContent || '').trim() === '长期有效');
      const expireField = [...p.querySelectorAll('.pfield')]
        .find((f) => (f.querySelector('.pf-label')?.textContent || '').trim() === '有效期至');
      return {
        hasDatePicker: !!expireField?.querySelector('.ant-picker'),
        hasCheckbox: !!longTermField?.querySelector('.ant-checkbox-wrapper'),
        boxes: [...p.querySelectorAll('[data-side]')].map((el) => el.getAttribute('data-ratio')),
        actions: [...p.querySelectorAll('[data-testid="cert-actions-front"] button')].map((b) => (b.textContent || '').trim()),
      };
    });
    check('A4 运营端编辑态「有效期至」为 antd DatePicker', !!edit?.hasDatePicker);
    check('A5 运营端编辑态「长期有效」为 antd Checkbox', !!edit?.hasCheckbox);
    check('A6 运营端编辑态证件框 16:10', !!edit && edit.boxes.length === 2 && edit.boxes.every((r) => r === RATIO));
    check('A7 运营端编辑态 hover 三按钮', !!edit && THREE.every((x) => edit.actions.includes(x)), JSON.stringify(edit?.actions));
    await page.hover('[data-testid="cert-area-front"]');
    await pause(250);
    const he = await page.evaluateHandle(PANEL_FN);
    if (he.asElement()) await he.asElement().screenshot({ path: path.join(SHOTS, 'account-admin-identity-edit.png') });
    await page.close();
  }
} finally {
  await browser.close();
}

const passed = results.filter(Boolean).length;
console.log(`\n=== ${passed}/${results.length} PASS ===`);
process.exit(passed === results.length ? 0 : 1);
