#!/usr/bin/env node
/** 截取运营端「用户视角」(Matao) 「我的申请」JA-20261105-9DM7 展开后的「流转记录」面板，
 *  确认新增「申请内容：擅长主持人，婚礼策划」内联展示（与 web 端同款共享组件）。 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));
const puppeteer = require('puppeteer-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ADMIN = 'http://localhost:5174';
const OUT = path.join(ROOT, 'shots', 'apply-admin-user-applycontent.png');

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 2 });

const login = async (base, account, password, prefilled) => {
  await page.goto(`${base}/login`, { waitUntil: 'networkidle2', timeout: 60000 });
  await new Promise((r) => setTimeout(r, 800));
  if (!prefilled) {
    const inputs = await page.$$('form input');
    const setVal = (h, v) => h.evaluate((el, val) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, val); el.dispatchEvent(new Event('input', { bubbles: true }));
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
    const btn = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === '检索');
    btn?.click();
  });
  try { await page.waitForSelector('.ant-select-item-option', { timeout: 15000 }); } catch { return { ok: false, why: 'no options' }; }
  const opts = await page.$$('.ant-select-item-option');
  for (const o of opts) {
    const text = (await o.evaluate((n) => n.innerText.trim())) || '';
    if (text.includes(keyword)) {
      await o.evaluate((node) => { node.scrollIntoView({ block: 'center' }); node.click(); });
      await new Promise((r) => setTimeout(r, 2500));
      const confirmed = await page.evaluate((kw) => (document.body.innerText || '').includes(`当前对象：${kw}`), keyword);
      return { ok: confirmed, label: text };
    }
  }
  return { ok: false, why: 'no match', count: opts.length };
};

const enterAsAdmin = async ({ viewLabel, keyword, menuKey }) => {
  const switched = await page.evaluate((vl) => {
    const btn = [...document.querySelectorAll('header button')].find((b) => b.innerText.trim() === vl);
    if (!btn) return false; btn.click(); return true;
  }, viewLabel);
  await new Promise((r) => setTimeout(r, 2200));
  const pick = await selectSubject(keyword);
  const entered = await page.evaluate((key) => {
    const item = document.querySelector(`[data-menu="${key}"]`);
    if (!item) return false; item.click(); return true;
  }, menuKey);
  await new Promise((r) => setTimeout(r, 3000));
  return { switched, pick, entered };
};

const ok = await login(ADMIN, '13800000002', 'dev123456', true);
console.log('admin login:', ok);

const step = await enterAsAdmin({ viewLabel: '用户视角', keyword: 'Matao', menuKey: 'user/apply' });
console.log('enter user view:', JSON.stringify(step));

// 找到含 JA-20261105-9DM7 的行，点击其「查看进度」
const clicked = await page.evaluate(() => {
  const els = Array.from(document.querySelectorAll('div, tr, li'));
  for (const el of els) {
    if (el.children.length === 0) continue;
    if (el.textContent && el.textContent.includes('JA-20261105-9DM7')) {
      const b = Array.from(el.querySelectorAll('button')).find((x) => x.textContent?.includes('查看进度'))
        || Array.from(el.parentElement?.querySelectorAll('button') ?? []).find((x) => x.textContent?.includes('查看进度'));
      if (b) { b.click(); return true; }
    }
  }
  return false;
});
console.log('clicked 查看进度:', clicked);
// 等详情懒加载完成（运营端 RowDetail 异步拉取 detail）
await page.waitForFunction(
  () => (document.body.innerText || '').includes('申请内容') || (document.body.innerText || '').includes('提交加入申请'),
  { timeout: 12000 },
).catch(() => console.log('warn: 12s 内未等到流转内容'));
await new Promise((r) => setTimeout(r, 500));

const panel = await page.evaluateHandle(() => {
  const all = Array.from(document.querySelectorAll('*'));
  // 优先：含「申请内容」芯片的面板（流转记录面板下挂的 TransitionTimeline）
  for (const el of all) {
    if (el.children.length === 0 && el.textContent && el.textContent.includes('申请内容')) {
      let p = el;
      for (let i = 0; i < 8; i++) {
        p = p.parentElement;
        if (!p) break;
        if (p.tagName === 'SECTION' && p.className && /overflow-hidden/i.test(p.className)) return p;
      }
      return el.parentElement?.parentElement?.parentElement ?? el;
    }
  }
  // 兜底：含「流转记录」标题文字的面板
  for (const h of all) {
    if (h.children.length === 0 && h.textContent && h.textContent.trim() === '流转记录') {
      let p = h;
      for (let i = 0; i < 6; i++) { p = p.parentElement; if (!p) break; if (p.className && /overflow-hidden/i.test(p.className)) return p; }
      return h;
    }
  }
  return null;
});
const foundChip = await page.evaluate(() => (document.body.innerText || '').includes('申请内容'));
console.log('found 申请内容 chip in DOM:', foundChip);
let shot = false;
if (panel) {
  await panel.screenshot({ path: OUT }).then(() => { shot = true; }).catch((e) => console.log('shot err', e.message));
}
console.log('screenshot saved:', shot, OUT);
await browser.close();
process.exit(shot ? 0 : 2);
