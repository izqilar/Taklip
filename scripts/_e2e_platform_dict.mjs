#!/usr/bin/env node
/**
 * 平台设置 · 字典管理 E2E（2026-11-26 · 视觉重构版）
 * 覆盖：菜单入口 / 等宽高辨识选项卡 / 四类字典均无适用层（弹窗无复选框、表格无列、落库 orgType=null）/
 *       稳定标识动态 placeholder 不回填 / 状态 Switch / 排序已移除 / 备注 AI 长文本 /
 *       查询 / 新增 / 编辑（code 不可变）/ 删除 / 非 ADMIN 拦截
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));
const puppeteer = require('puppeteer-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ADMIN = 'http://localhost:5174';
const API = 'http://localhost:3000/api';
const SHOTS = path.join(ROOT, 'shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NAME = 'E2E字典校验岗';
const NAME2 = 'E2E字典校验岗2';
const CODE = NAME; // 岗位名称稳定标识取名称本身（分层/编码已在岗位管理生成）

let pass = 0, fail = 0;
const check = (n, ok, d = '') => { if (ok) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, d); } };
const cache = new Map();
async function login(account, password) {
  if (cache.has(account)) return cache.get(account);
  for (let i = 0; i < 8; i++) {
    const r = await fetch(API + '/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'phone', account, password }),
    });
    const j = await r.json().catch(() => ({}));
    if (j.accessToken) { cache.set(account, { token: j.accessToken, user: j.user }); return cache.get(account); }
    if (r.status === 429) { await sleep(15000); continue; }
    throw new Error(`login ${account} failed: ${JSON.stringify(j).slice(0, 160)}`);
  }
  throw new Error('rate limit exhausted ' + account);
}

async function openDictPage(browser, token, user, view = 'admin') {
  const page = await browser.newPage();
  await page.setViewport({ width: 1500, height: 1000, deviceScaleFactor: 1 });
  await page.goto(ADMIN, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.evaluate((t, u, v) => {
    localStorage.setItem('access_token', t);
    localStorage.setItem('h5_admin_token', t);
    localStorage.setItem('user_info', JSON.stringify(u));
    localStorage.setItem('h5_admin_user', JSON.stringify(u));
    localStorage.setItem('layer.view', v);
  }, token, user, view);
  await page.goto(`${ADMIN}/admin/platform-dicts`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(1800);
  return page;
}

async function clickByText(page, selector, text) {
  return page.evaluate((sel, t) => {
    const el = [...document.querySelectorAll(sel)].find((x) => (x.textContent || '').includes(t));
    if (el) { el.click(); return true; }
    return false;
  }, selector, text);
}

const tableText = (page) => page.evaluate(() => document.querySelector('.ant-table-tbody')?.innerText || '');

// try 外声明（铁律：finally 变量须在 try 外）
const createdIds = [];
let browser;
try {
  const admin = await login('13800000002', 'dev123456');
  browser = await puppeteer.launch({ headless: true, executablePath: CHROME, args: ['--no-sandbox'] });
  const page = await openDictPage(browser, admin.token, admin.user);

  check('① 菜单「字典管理」可见', (await page.evaluate(() => document.body.innerText)).includes('字典管理'));
  await page.waitForSelector('.ant-tabs', { timeout: 25000 });
  const tabs = await page.$$eval('.ant-tabs-tab', (els) => els.map((e) => e.textContent));
  check('① 四选项卡齐全', ['部门名称', '角色名称', '岗位名称', '键值对'].every((s) => tabs.some((t) => t.includes(s))), JSON.stringify(tabs));

  // 等宽 + 活动态高辨识：读取每个 tab 内 span 的宽度、前景色、底色
  const tabStyle = await page.$$eval('.ant-tabs-tab', (els) => els.map((e) => {
    const s = e.querySelector('span');
    const cs = s ? getComputedStyle(s) : null;
    return { w: Math.round(s?.getBoundingClientRect().width || 0), color: cs?.color, bg: cs?.backgroundColor };
  }));
  const widths = tabStyle.map((x) => x.w);
  check('① 四选项卡等宽', widths.length === 4 && Math.max(...widths) - Math.min(...widths) <= 2, JSON.stringify(widths));
  const active = tabStyle[0];
  // Live 已采纳朱砂实底变体：柔底朱砂字与实底暖白字均属高辨识活动态。
  const activeSoft = active.color === 'rgb(210, 72, 48)' && active.bg !== 'rgba(0, 0, 0, 0)';
  const activeSolid = active.bg === 'rgb(210, 72, 48)' && active.color === 'rgb(255, 254, 251)';
  check('① 活动选项卡朱砂描边/底色高辨识', activeSoft || activeSolid, JSON.stringify(active));
  await page.screenshot({ path: path.join(SHOTS, '_e2e_platform_dict_tabs.png'), fullPage: true });

  // ②-a 四类统一无适用层：默认「部门名称」Tab 的新增弹窗与表格均无适用层
  check('②-a 部门名称表格无适用层列', !(await page.$eval('.ant-table-thead', (el) => el.innerText.includes('适用层'))));
  await clickByText(page, 'button', '新增');
  await page.waitForSelector('.ant-modal', { visible: true, timeout: 15000 });
  check('②-a 部门名称弹窗无「适用层」复选框', await page.$eval('.ant-modal', (m) => m.querySelectorAll('.ant-checkbox-wrapper').length === 0));
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.ant-modal-footer button')].find((b) => /取\s*消/.test(b.textContent || ''));
    btn?.click();
  });
  // 等 Modal 与遮罩彻底移除，避免拦截后续点击
  await page.waitForFunction(() => !document.querySelector('.ant-modal-wrap') || document.querySelector('.ant-modal-wrap').style.display === 'none', { timeout: 10000 });
  await sleep(400);

  // 切到「岗位名称」Tab
  await page.evaluate(() => {
    const tab = [...document.querySelectorAll('.ant-tabs-tab')].find((e) => (e.textContent || '').includes('岗位名称'));
    tab?.click();
  });
  await sleep(700);

  // 新增：岗位名称 → 稳定标识 placeholder 应实时显示名称本身（不回填 value），且弹窗无「适用层」
  await clickByText(page, 'button', '新增');
  await page.waitForSelector('.ant-modal', { visible: true, timeout: 15000 });
  await page.type('[data-testid="dict-name"]', NAME, { delay: 20 });
  await sleep(250);
  const codeState = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="dict-code"]');
    const item = el?.closest('.ant-form-item');
    return { ph: el?.getAttribute('placeholder') || '', value: el?.value || '', extra: item?.querySelector('.ant-form-item-extra')?.textContent || '' };
  });
  check('② 岗位编码预览随名称实时变化', codeState.ph === NAME, JSON.stringify(codeState));
  check('② 稳定标识不回填、仅文本框内提示', codeState.value === '' && codeState.extra === '', JSON.stringify(codeState));
  check('② 岗位名称弹窗无「适用层」复选框', await page.$eval('.ant-modal', (m) => m.querySelectorAll('.ant-checkbox-wrapper').length === 0));
  check('② 排序组件已移除', await page.$eval('.ant-modal', (m) => !m.textContent.includes('排序')));
  check('② 状态改为 Switch', await page.$eval('[data-testid="dict-status"]', (el) => el.classList.contains('ant-switch')));
  check('② 备注接入长文本标准化模块', await page.$eval('[data-testid="dict-remark"]', (el) => el.tagName === 'TEXTAREA'));

  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.ant-modal-footer button')].find((b) => /确\s*定/.test(b.textContent || ''));
    btn?.click();
  });
  await sleep(1200);
  let text = await tableText(page);
  check('② 新增岗位落库编码为名称本身', text.includes(CODE), text.slice(0, 300));

  // 从接口取 id 与落库结果供清理
  const g = await fetch(`${API}/console/platform-dicts?category=POST_NAME&keyword=${encodeURIComponent(NAME)}`, {
    headers: { Authorization: 'Bearer ' + admin.token },
  });
  const gj = await g.json();
  const row = Array.isArray(gj) ? gj.find((x) => x.name === NAME) : null;
  if (row) createdIds.push(row.id);
  check('② 接口回读新增项', !!row, JSON.stringify(gj).slice(0, 200));
  check('② 岗位名称稳定标识=名称且 orgType=null', !!row && row.code === NAME && !row.orgType, JSON.stringify(row));
  check('② 岗位名称表格不显示适用层列', !(await page.$eval('.ant-table-thead', (el) => el.innerText.includes('适用层'))));
  await page.screenshot({ path: path.join(SHOTS, '_e2e_platform_dict_created.png'), fullPage: true });

  // 查询：关键字过滤
  const clickSearch = () => page.evaluate(() => {
    // antd 两字按钮自动插空格（「查 询」），必须用正则
    const btn = [...document.querySelectorAll('button')].find((b) => /查\s*询/.test(b.textContent || ''));
    btn?.click();
    return !!btn;
  });
  await page.type('[data-testid="dict-keyword"]', '不存在的关键字', { delay: 10 });
  await clickSearch();
  await sleep(800);
  text = await tableText(page);
  check('③ 查询过滤生效', !text.includes(CODE), text.slice(0, 200));
  // React 受控输入：clickCount:3 对中文选区不可靠，用原生 setter + input 事件清空
  await page.$eval('[data-testid="dict-keyword"]', (el) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(el, '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await clickSearch();
  await page.waitForFunction((c) => [...document.querySelectorAll('.ant-table-tbody tr')]
    .some((r) => (r.textContent || '').includes(c)), { timeout: 20000 }, CODE);
  await sleep(300);

  // 编辑：改名，稳定标识不可变
  await page.evaluate(() => {
    const tr = [...document.querySelectorAll('.ant-table-tbody tr')].find((r) => (r.textContent || '').includes('E2E字典校验岗'));
    const edit = tr && [...tr.querySelectorAll('a,span')].find((s) => (s.textContent || '').trim() === '编辑');
    edit?.click();
  });
  await page.waitForSelector('.ant-modal', { visible: true, timeout: 15000 });
  const codeDisabled = await page.$eval('[data-testid="dict-code"]', (el) => el.disabled);
  check('④ 编辑态稳定标识只读', codeDisabled === true);
  // 状态 Switch 由 ACTIVE 切到停用：antd Switch 用 button，直接派发 click 最稳
  await page.$eval('[data-testid="dict-status"]', (el) => el.click());
  await sleep(250);
  const switchAfterClick = await page.$eval('[data-testid="dict-status"]', (el) => el.classList.contains('ant-switch-checked'));
  check('④ 状态 Switch 点击后切到关闭态(前端交互)', switchAfterClick === false, String(switchAfterClick));
  // React 受控中文输入：clickCount:3 清空不可靠，须原生 setter + input 事件
  await page.$eval('[data-testid="dict-name"]', (el) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(el, '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.type('[data-testid="dict-name"]', NAME2, { delay: 20 });
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.ant-modal-footer button')].find((b) => /确\s*定/.test(b.textContent || ''));
    btn?.click();
  });
  await sleep(1100);
  text = await tableText(page);
  check('④ 编辑后名称更新且编码不变', text.includes(NAME2) && text.includes(CODE), text.slice(0, 300));
  check('④ 状态 Switch 落库为停用', text.includes('停用'), text.slice(0, 300));

  // 键值对 Tab：留空键 → 自动生成；值必填
  await page.evaluate(() => {
    const tab = [...document.querySelectorAll('.ant-tabs-tab')].find((e) => (e.textContent || '').includes('键值对'));
    tab?.click();
  });
  await sleep(600);
  await clickByText(page, 'button', '新增');
  await page.waitForSelector('[data-testid="dict-code"]', { visible: true, timeout: 15000 });
  await page.type('[data-testid="dict-name"]', 'E2E键值', { delay: 10 });
  const kvPh = await page.$eval('[data-testid="dict-code"]', (el) => el.getAttribute('placeholder'));
  check('⑤ 键值对留空自动生成提示', kvPh.includes('键'), kvPh);
  await page.type('[data-testid="dict-value"]', '生效', { delay: 10 });
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.ant-modal-footer button')].find((b) => /确\s*定/.test(b.textContent || ''));
    btn?.click();
  });
  await sleep(1100);
  text = await tableText(page);
  check('⑤ 键值对留空标识自动生成并落库', text.includes('E2E键值') && text.includes('生效'), text.slice(0, 300));
  const gk = await fetch(`${API}/console/platform-dicts?category=KEY_VALUE&keyword=${encodeURIComponent('E2E键值')}`, {
    headers: { Authorization: 'Bearer ' + admin.token },
  });
  const gkj = await gk.json();
  const kv = Array.isArray(gkj) ? gkj.find((x) => x.name === 'E2E键值') : null;
  if (kv) createdIds.push(kv.id);
  check('⑤ 键值对接回读', !!kv && kv.code === 'E2E键值', JSON.stringify(gkj).slice(0, 200));
  await page.screenshot({ path: path.join(SHOTS, '_e2e_platform_dict_kv.png'), fullPage: true });

  // 删除：切回岗位 Tab，删掉编辑项
  await page.evaluate(() => {
    const tab = [...document.querySelectorAll('.ant-tabs-tab')].find((e) => (e.textContent || '').includes('岗位名称'));
    tab?.click();
  });
  await sleep(600);
  await page.evaluate(() => {
    const tr = [...document.querySelectorAll('.ant-table-tbody tr')].find((r) => (r.textContent || '').includes('E2E字典校验岗2'));
    const del = tr && [...tr.querySelectorAll('a,span')].find((s) => (s.textContent || '').trim() === '删除');
    del?.click();
  });
  await sleep(400);
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.ant-popover button, .ant-popconfirm button')].find((b) => /确\s*定/.test(b.textContent || ''));
    btn?.click();
  });
  await sleep(900);
  text = await tableText(page);
  check('⑥ 删除生效', !text.includes(NAME2), text.slice(0, 200));

  // 非 ADMIN 路由拦截
  const user = await login('13900001001', 'Test123456');
  const p2 = await openDictPage(browser, user.token, user.user);
  const denied = await p2.evaluate(() => ({
    text: document.body.innerText,
    hasKeyword: !!document.querySelector('[data-testid="dict-keyword"]'),
  }));
  check('⑦ 非 ADMIN 无法进入字典管理', !denied.hasKeyword && !denied.text.includes('标准名称与键值对的统一维护入口'), JSON.stringify(denied).slice(0, 200));
  await p2.close();
  await page.close();
} catch (e) {
  console.error('ERR', e.message);
  fail++;
} finally {
  // 幂等清理（即便 UI 删除失败也不留脏数据）
  const admin = cache.get('13800000002');
  if (admin) {
    for (const id of createdIds) {
      await fetch(`${API}/console/platform-dicts/${id}`, {
        method: 'DELETE', headers: { Authorization: 'Bearer ' + admin.token },
      }).catch(() => {});
    }
  }
  if (browser) await browser.close().catch(() => {});
  console.log(`RESULT ${pass}/${pass + fail}`);
}
