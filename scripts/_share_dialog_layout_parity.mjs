/**
 * 「共建社交名单」弹窗 · 两端布局一致性回归（2026-10-23）
 *
 * 背景（已定位根因）：运营端关闭了 Tailwind preflight，原生 input/textarea 默认 content-box，
 * `inputStyle` 的 width:100% + padding + border 外溢 22px，在 2 列栅格里与相邻列控件重叠；
 * 且 textarea 缺 `grid-column: 1 / -1`（web 为 sm:col-span-2）、栅格用 1fr 而非 minmax(0,1fr)、
 * 内边距 20 而非 web 的 24。
 *
 * 本脚本以 **web 端为唯一基准**，逐字段比对运营端（用户视角）：
 *   P1 网格列宽完全一致（grid-template-columns 文本相等）
 *   P2 每个字段控件的 x / width / right 与 web 完全一致（±1px 浮点容差）
 *   P3 多行文本字段整行占位（宽 = 网格内容宽）
 *   P4 无横向溢出（控件右边界不超网格右边界）
 *   P5 无控件两两重叠
 *   P6 box-sizing 两端一致（border-box）
 *   P7 运营端提交交互未受影响（填必填 → 提交 → 出现「已提交」提示）
 *
 * 用法：node scripts/_share_dialog_layout_parity.mjs （web :5173、admin :5174、api :3000）
 * 产出：shots/_share_dialog_parity_{web,admin}.png
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const API = 'http://127.0.0.1:3000/api';
const WEB = 'http://127.0.0.1:5173';
const ADMIN_WEB = 'http://localhost:5174';
const OUT = path.resolve('shots');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

const USER = { type: 'phone', account: '13900001001', password: 'Test123456' };
const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
const fails = [];
const ok = (name, cond, extra) => {
  if (cond) {
    pass += 1;
    console.log(`  ✅ ${name}`);
  } else {
    fails.push(name);
    console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + JSON.stringify(extra) : ''}`);
  }
};

async function api(method, p, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty */
  }
  return { status: res.status, data };
}

/** 与截图同序的字段集：含两个 textarea（家庭住址 / 备注），用于暴露列跨位差异 */
const collectFieldDefs = [
  { key: 'guest_name', label: '姓名', type: 'text', kind: 'text', required: true },
  { key: 'husband_name', label: '丈夫姓名', type: 'text', kind: 'text' },
  { key: 'wife_name', label: '夫人姓名', type: 'text', kind: 'text' },
  { key: 'work_unit', label: '工作单位', type: 'text', kind: 'text' },
  { key: 'phone', label: '手机号', type: 'text', kind: 'text' },
  { key: 'address', label: '家庭住址', type: 'text', kind: 'textarea' },
  { key: 'wechat', label: '微信号', type: 'text', kind: 'text' },
  { key: 'qq', label: 'QQ号', type: 'text', kind: 'text' },
  { key: 'relationship', label: '社交关系', type: 'text', kind: 'text' },
  { key: 'table_no', label: '桌号', type: 'text', kind: 'text' },
  { key: 'remark', label: '备注', type: 'text', kind: 'textarea' },
];

const userLogin = await api('POST', '/auth/login', { body: USER });
const token = userLogin.data?.accessToken;
if (!token) throw new Error('user login failed');
const userInfo = userLogin.data?.user ?? userLogin.data?.userInfo ?? null;
const stamp = Date.now();
const circle = await api('POST', '/social-circles', {
  token,
  body: { name: `PARITY布局圈-${stamp}`, type: 'WEDDING', visibility: 'PRIVATE', collectFieldDefs },
});
const circleId = circle.data?.id;
const act = await api('POST', '/social-activities', {
  token,
  body: {
    title: `PARITY布局活动-${stamp}`,
    type: 'WEDDING',
    circleId,
    activityDate: new Date(Date.now() + 86400000).toISOString(),
    collectFieldDefs,
    groomName: '穆萨',
    brideName: '阿依努尔',
  },
});
const activityId = act.data?.id;
if (!activityId) throw new Error('activity fixture failed');
await api('POST', `/social-activities/${activityId}/share-code`, { token });
console.log(`fixture: circle=${circleId} activity=${activityId}`);

/** 在页面内测量弹窗左栏字段布局 */
const MEASURE = () => {
  const dlg = [...document.querySelectorAll('div')].find(
    (d) => d.querySelector('h3') && d.querySelector('h3').textContent.includes('共建社交名单'),
  );
  if (!dlg) return { error: 'dialog not found' };
  const labels = [...dlg.querySelectorAll('label')];
  if (!labels.length) return { error: 'no field labels' };
  const grid = labels[0].parentElement;
  const gs = getComputedStyle(grid);
  const gr = grid.getBoundingClientRect();
  const round = (n) => Math.round(n * 100) / 100;
  const items = labels.map((l) => {
    const ctrl = l.querySelector('input, select, textarea');
    const cr = ctrl.getBoundingClientRect();
    const cs = getComputedStyle(ctrl);
    return {
      label: (l.querySelector('span')?.textContent ?? '').trim(),
      tag: ctrl.tagName.toLowerCase(),
      x: round(cr.x),
      w: round(cr.width),
      right: round(cr.right),
      h: round(cr.height),
      boxSizing: cs.boxSizing,
      gridColumn: getComputedStyle(l).gridColumn,
    };
  });
  const gridRight = gr.x + gr.width - parseFloat(gs.paddingRight || '0');
  return {
    gridTemplateColumns: gs.gridTemplateColumns,
    gridGap: gs.gap,
    gridWidth: round(gr.width),
    contentWidth: round(gridRight - gr.x),
    items,
    overflow: items.filter((i) => i.right > gridRight + 1).map((i) => ({ label: i.label, over: round(i.right - gridRight) })),
  };
};

/** 收集矩形做真正的重叠判定（含纵向） */
const MEASURE_RECTS = () => {
  const dlg = [...document.querySelectorAll('div')].find(
    (d) => d.querySelector('h3') && d.querySelector('h3').textContent.includes('共建社交名单'),
  );
  const labels = [...dlg.querySelectorAll('label')];
  return labels.map((l) => {
    const ctrl = l.querySelector('input, select, textarea');
    const r = ctrl.getBoundingClientRect();
    return { label: (l.querySelector('span')?.textContent ?? '').trim(), x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
  });
};

const report = {};

/* ───────── web 基准 ───────── */
{
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
  await page.addInitScript(
    ([t, u]) => {
      localStorage.setItem('access_token', t);
      if (u) localStorage.setItem('user_info', u);
    },
    [token, userInfo ? JSON.stringify(userInfo) : ''],
  );
  await page.goto(`${WEB}/user/social-activities/${activityId}`, { waitUntil: 'networkidle' });
  await sleep(1500);
  await page.getByRole('button', { name: /分享邀请码/ }).click();
  await sleep(2000);
  report.web = await page.evaluate(MEASURE);
  report.webRects = await page.evaluate(MEASURE_RECTS);
  await page.screenshot({ path: path.join(OUT, '_share_dialog_parity_web.png') });
  await browser.close();
}

/* ───────── 运营端（用户视角）───────── */
{
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
  await page.goto(`${ADMIN_WEB}/login`, { waitUntil: 'domcontentloaded' });
  await sleep(1200);
  await page.locator('#account').fill(ADMIN.account);
  await page.locator('#password').fill(ADMIN.password);
  await page.getByRole('button', { name: /登\s*录/ }).click();
  await sleep(3500);
  await page.getByRole('button', { name: '用户视角' }).click();
  await sleep(2000);
  await page.goto(`${ADMIN_WEB}/user/social-activities/${activityId}`, { waitUntil: 'domcontentloaded' });
  await sleep(3500);
  const search = page.locator('[data-testid="objscope-search"] input');
  await search.fill(USER.account);
  await page.getByRole('button', { name: /检\s*索/ }).click();
  await sleep(2500);
  await page.locator('.ant-select-item').first().click();
  await sleep(4000);
  await page.locator('.acc-trigger').click();
  await sleep(800);
  const superMode = page.locator('.ap-mode', { hasText: '超级管理员' }).first();
  if ((await superMode.count()) === 1) {
    await superMode.click();
    await sleep(1200);
    await page.keyboard.press('Escape');
    await sleep(600);
  }
  await page.getByRole('button', { name: /分享邀请码/ }).click();
  await sleep(2500);
  report.admin = await page.evaluate(MEASURE);
  report.adminRects = await page.evaluate(MEASURE_RECTS);
  await page.screenshot({ path: path.join(OUT, '_share_dialog_parity_admin.png') });

  /* P7 提交交互未受影响：填必填项 → 提交 → 出现「已提交」 */
  const inputs = page.locator('[data-testid]').first(); // noop，保持选择器安全
  void inputs;
  const labels = page.locator('label').filter({ hasText: '姓名' });
  void labels;
  await page.evaluate(() => {
    const dlg = [...document.querySelectorAll('div')].find(
      (d) => d.querySelector('h3') && d.querySelector('h3').textContent.includes('共建社交名单'),
    );
    const setVal = (el, v) => {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const map = { '姓名 *': '适配测试', '丈夫姓名 *': '适配', '夫人姓名 *': '验证' };
    for (const l of dlg.querySelectorAll('label')) {
      const key = (l.querySelector('span')?.textContent ?? '').trim();
      const ctrl = l.querySelector('input, textarea');
      if (map[key] && ctrl && !ctrl.disabled) setVal(ctrl, map[key]);
    }
  });
  await sleep(400);
  await page.getByRole('button', { name: /确认并提交/ }).click();
  await sleep(3000);
  const afterSubmit = await page.innerText('body');
  ok('P7 运营端「确认并提交」仍可提交成功（已提交提示）', /已提交「/.test(afterSubmit), afterSubmit.slice(-200));
  await page.screenshot({ path: path.join(OUT, '_share_dialog_parity_admin_submitted.png') });
  await browser.close();
}

/* ───────── 断言 ───────── */
console.log('\n=== 两端几何对比 ===');
const w = report.web;
const a = report.admin;
if (w.error || a.error) {
  ok('两端弹窗均可测量', false, { web: w.error, admin: a.error });
} else {
  ok('P1 栅格列宽一致', w.gridTemplateColumns === a.gridTemplateColumns, { web: w.gridTemplateColumns, admin: a.gridTemplateColumns });
  ok('P1b 栅格间距与内容宽一致', w.gridGap === a.gridGap && w.contentWidth === a.contentWidth, {
    webGap: w.gridGap, adminGap: a.gridGap, webW: w.contentWidth, adminW: a.contentWidth,
  });
  ok('P2 字段数量与顺序一致', w.items.length === a.items.length && w.items.every((it, i) => it.label === a.items[i].label), {
    web: w.items.map((i) => i.label), admin: a.items.map((i) => i.label),
  });
  const geomDiff = w.items
    .map((it, i) => ({ label: it.label, web: [it.x, it.w, it.right], admin: [a.items[i].x, a.items[i].w, a.items[i].right] }))
    .filter((d) => Math.abs(d.web[0] - d.admin[0]) > 1 || Math.abs(d.web[1] - d.admin[1]) > 1 || Math.abs(d.web[2] - d.admin[2]) > 1);
  ok('P2b 每个字段的 x / 宽度 / 右边界一致（±1px）', geomDiff.length === 0, geomDiff);
  const taLabels = w.items.filter((i) => i.tag === 'textarea').map((i) => i.label);
  ok('P3 多行文本两端均整行占位（宽 = 网格内容宽）',
    taLabels.length >= 2 && taLabels.every((lb) => {
      const wi = w.items.find((i) => i.label === lb);
      const ai = a.items.find((i) => i.label === lb);
      return Math.abs(wi.w - w.contentWidth) <= 1 && Math.abs(ai.w - a.contentWidth) <= 1;
    }), { taLabels, webContentW: w.contentWidth, adminContentW: a.contentWidth });
  ok('P4 两端均无横向溢出', w.overflow.length === 0 && a.overflow.length === 0, { web: w.overflow, admin: a.overflow });
  const collide = (rects) => {
    const out = [];
    for (let i = 0; i < rects.length; i += 1)
      for (let j = i + 1; j < rects.length; j += 1) {
        const p = rects[i];
        const q = rects[j];
        const h = Math.min(p.right, q.right) - Math.max(p.x, q.x);
        const v = Math.min(p.bottom, q.bottom) - Math.max(p.y, q.y);
        if (h > 1 && v > 1) out.push([p.label, q.label]);
      }
    return out;
  };
  const cw = collide(report.webRects);
  const ca = collide(report.adminRects);
  ok('P5 两端均无控件重叠', cw.length === 0 && ca.length === 0, { web: cw, admin: ca });
  ok('P6 box-sizing 两端一致（border-box）',
    w.items.every((i) => i.boxSizing === 'border-box') && a.items.every((i) => i.boxSizing === 'border-box'),
    { web: [...new Set(w.items.map((i) => i.boxSizing))], admin: [...new Set(a.items.map((i) => i.boxSizing))] });
}

/* ───────── 清理 ───────── */
await api('DELETE', `/social-activities/${activityId}`, { token });
await api('DELETE', `/social-circles/${circleId}`, { token });
await api('DELETE', `/social-circles/${circleId}/permanent`, { token });
console.log('夹具清理完成');

console.log(`\n结果：${pass} 通过 / ${fails.length} 失败`);
if (fails.length) {
  console.log('失败项：\n - ' + fails.join('\n - '));
  process.exit(1);
}
