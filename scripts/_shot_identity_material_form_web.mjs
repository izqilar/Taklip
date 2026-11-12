#!/usr/bin/env node
/** Web 端「业务申请表单」：申请类型=入驻 × 申请层次=服务商 →
 *  截取「主体资质材料」板块并输出字段顺序 / 控件类型 / 自动回填值断言。
 *  只读验收：不提交表单、不改动任何数据。 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));
const puppeteer = require('puppeteer-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const WEB = 'http://localhost:5173';
const API = 'http://localhost:3000/api';
/** --layer=agent → 申请层次切「代理商」，输出独立截图；缺省为「服务商」 */
const AGENT = process.argv.includes('--layer=agent');
const OUT = path.join(ROOT, 'shots', AGENT ? 'apply-web-agent-identity-material.png' : 'apply-web-identity-material.png');

/**
 * 🔴 2026-11-12：必须用**真实登录响应**的 user 注入 localStorage。
 * 旧版用 JWT + /api/user/me 注入完整对象，掩盖了 validateUser 只带 realName 的缺陷，
 * 形成「全字段回填成功」的假阳性（用户实测只有姓名回填）。Matao 真实密码 dev123456。
 */
const loginRes = await fetch(`${API}/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ type: 'phone', account: '13900009988', password: 'dev123456' }),
});
const login = await loginRes.json();
if (loginRes.status !== 200 || !login.accessToken) {
  throw new Error(`真实登录失败 ${loginRes.status}: ${JSON.stringify(login)}`);
}
const tok = login.accessToken;
const me = login.user;
console.log('REAL LOGIN user keys:', Object.keys(me).join(','));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
let shot = false;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 1800, deviceScaleFactor: 2 });
  await page.goto(WEB, { waitUntil: 'networkidle2', timeout: 60000 });
  await page.evaluate((at, u) => {
    localStorage.setItem('access_token', at);
    localStorage.setItem('refresh_token', at);
    localStorage.setItem('user_info', JSON.stringify(u));
  }, tok, me);

  await page.goto(`${WEB}/user/apply-form`, { waitUntil: 'networkidle2', timeout: 60000 });
  await page.waitForSelector('button', { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 1200));

  // 注入登录态可能触发 IdentityDriftNotice 全屏遮罩 → 仅隐藏，不改状态
  await page.evaluate(() => {
    document.querySelectorAll('[role="alertdialog"]').forEach((el) => {
      if ((el.textContent || '').includes('账号资质已变更') && el.parentElement) el.parentElement.style.display = 'none';
    });
    document.querySelectorAll('div.fixed.inset-0').forEach((el) => {
      if ((el.textContent || '').includes('账号资质已变更')) el.style.display = 'none';
    });
  });

  // 申请类型：默认「加入」→ 切「入驻」（申请层次默认「服务商」，无需切换）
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
    return {
      text: panel.innerText,
      leaves: leaves.slice(0, 50),
      vals,
      inputs: [...panel.querySelectorAll('input')].map((i) => ({ type: i.type, testid: i.getAttribute('data-testid'), value: i.value })),
      selects: [...panel.querySelectorAll('select')].map((s) => ({ testid: s.getAttribute('data-testid'), value: s.value })),
      imgs: [...panel.querySelectorAll('img')].map((i) => i.getAttribute('src')),
      fileInputs: panel.querySelectorAll('input[type=file]').length,
      rect: { w: Math.round(panel.getBoundingClientRect().width), h: Math.round(panel.getBoundingClientRect().height) },
    };
  });
  console.log('PANEL:', JSON.stringify(info, null, 2));

  /* ── 真实登录态下逐字段回填断言（杜绝「只回填姓名」假阳性）── */
  const FIELDS = ['realName', 'gender', 'nation', 'idCard', 'idCardAddress', 'idCardExpire', 'idCardLongTerm'];
  const expect = {
    realName: me.realName ?? '', gender: me.gender ?? '', nation: me.nation ?? '',
    idCard: me.idCard ?? '', idCardAddress: me.idCardAddress ?? '',
    idCardExpire: me.idCardExpire ?? '', idCardLongTerm: !!me.idCardLongTerm,
  };
  const mismatch = FIELDS.filter((k) => {
    const v = info.vals[k];
    if (!v) return true;
    const got = k === 'idCardLongTerm' ? !!v.checked : String(v.value ?? '');
    return got !== expect[k];
  });
  console.log('BACKFILL expect:', JSON.stringify(expect));
  console.log('BACKFILL got   :', JSON.stringify(Object.fromEntries(
    FIELDS.map((k) => [k, k === 'idCardLongTerm' ? info.vals[k]?.checked : info.vals[k]?.value]),
  )));
  if (mismatch.length) throw new Error(`真实登录态未回填 / 不一致字段: ${mismatch.join(', ')}`);
  console.log(`BACKFILL ${FIELDS.length}/${FIELDS.length} PASS`);

  /* ── 16:10 证件框 + hover 三按钮 ── */
  const boxes = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="panel-identity-material"] [data-side]')].map((el) => ({
      side: el.getAttribute('data-side'),
      ratio: el.getAttribute('data-ratio'),
      hasImage: el.getAttribute('data-has-image'),
      testId: el.getAttribute('data-testid'),
    })),
  );
  console.log('CERT BOXES:', JSON.stringify(boxes));
  if (boxes.length !== 2 || boxes.some((b) => b.ratio !== '16 / 10')) throw new Error('证件框不是 16:10');
  if (boxes.some((b) => b.hasImage !== '1')) throw new Error('证件影像未从登录态回填');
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
