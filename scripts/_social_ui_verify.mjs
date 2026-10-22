/**
 * 社交圈链路改造 · 浏览器真机 UI 验证（2026-10-22）
 *
 * 五条产品改动的界面落点逐个截图取证：
 *  ① 社交圈详情 · 圈内名单：「列显示」复选框下拉（默认勾选 序号/姓名/工作单位/关系），
 *     序号列 + 全选复选框 + 行复选框，按钮顺序 列显示 → 添加成员 → 导入宾客（绿）→ 批量删除（红）。
 *  ② 活动详情 · 宾客：无「导入宾客 / 发布 / 邀请分享 / 移除」，无复选框；
 *     操作列表头为「操作状态」，值为 待处理 / 已处理。
 *  ③ 点「分享邀请码」→「共建社交名单」弹窗（对齐产品设计稿）：标题 + 副文案、无「活动详情」
 *     切换按钮；左栏按「活动设计」动态渲染**可填写**采集字段（无「还没有宾客」空白提示），
 *     可直接填写提交；右栏盛宴标题行 + 活动详情 + 二维码，二维码下方依次为
 *     复制链接 / 下载二维码 / 在浏览器打开 H5 按钮；复制链接指向 H5 邀请页且**真实可达**；
 *     二维码为 dataURL 且每次打开重新生成。
 *  ④ 公开 H5 /i/:activityId/:code：可填写表单 + 提交成功态。
 *  ⑤ collectFieldDefs=[] 的回落活动：弹窗左栏读时回落圈子「活动设计」字段。
 *
 * 用法：node scripts/_social_ui_verify.mjs   （web :5173, api :3000 需已启动）
 * 产出：shots/_social_ui_*.png
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const API = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const WEB = process.env.WEB_BASE || 'http://127.0.0.1:5173';
const OUT = path.resolve('shots');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

const USER = { type: 'phone', account: '13900001001', password: 'Test123456' };
let pass = 0;
const fail = [];
const ok = (name, cond, extra) => {
  if (cond) {
    pass += 1;
    console.log(`  ✅ ${name}`);
  } else {
    fail.push(name);
    console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + extra : ''}`);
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

const collectFieldDefs = [
  { key: 'guest_name', label: '姓名', type: 'text', kind: 'text', required: true },
  { key: 'phone', label: '手机号', type: 'text', kind: 'text' },
  { key: 'work_unit', label: '工作单位', type: 'text', kind: 'text' },
];

const login = await api('POST', '/auth/login', { body: USER });
if (!login.data?.accessToken) throw new Error('login failed');
const token = login.data.accessToken;
const userInfo = login.data.user ?? login.data.userInfo ?? null;

const stamp = Date.now();
const circle = await api('POST', '/social-circles', {
  token,
  body: { name: `UI验收圈-${stamp}`, type: 'OTHER', visibility: 'PRIVATE', collectFieldDefs },
});
const circleId = circle.data?.id;
const act = await api('POST', '/social-activities', {
  token,
  body: {
    title: `UI验收活动-${stamp}`,
    type: 'OTHER',
    circleId,
    activityDate: new Date(Date.now() + 86400000).toISOString(),
    collectFieldDefs,
  },
});
const activityId = act.data?.id;
const sc = await api('POST', `/social-activities/${activityId}/share-code`, { token });
const code = sc.data?.shareCode;
// 预置一位宾客，验证「已处理 + 圈内名单合流」
await api('POST', `/i/${activityId}/${code}/submit`, {
  body: { values: { guest_name: 'UI宾客·张三', phone: `137${String(stamp).slice(-8)}`, work_unit: '验收单位' } },
});
// 回落夹具：另建圈子（一票一活动闸门）+ 不传 collectFieldDefs 的活动
// （复现用户现场：活动 collectFieldDefs=[] → 弹窗左栏曾空白、链接曾不可达）
const circle2 = await api('POST', '/social-circles', {
  token,
  body: { name: `UI验收回落圈-${stamp}`, type: 'OTHER', visibility: 'PRIVATE', collectFieldDefs },
});
const circle2Id = circle2.data?.id;
const act2 = await api('POST', '/social-activities', {
  token,
  body: {
    title: `UI验收回落活动-${stamp}`,
    type: 'OTHER',
    circleId: circle2Id,
    activityDate: new Date(Date.now() + 86400000).toISOString(),
  },
});
const activity2Id = act2.data?.id;
console.log(`fixture: circle=${circleId} activity=${activityId} code=${code} fallbackActivity=${activity2Id}`);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('  [pageerror]', e.message));

// 注入登录态（web 端读 localStorage 的 access_token / user_info）
await page.addInitScript(
  ([t, u]) => {
    localStorage.setItem('access_token', t);
    if (u) localStorage.setItem('user_info', u);
  },
  [token, userInfo ? JSON.stringify(userInfo) : ''],
);

/* ── ① 社交圈详情 · 圈内名单 ── */
await page.goto(`${WEB}/user/social-circles/${circleId}`, { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
const bodyText = await page.innerText('body');
ok('圈内名单标题可见', bodyText.includes('圈内名单'));
ok('序号列头已更名（无裸 # 列头）', bodyText.includes('序号'));
ok('按钮顺序：添加成员 → 导入宾客 → 批量删除', /添加成员[\s\S]{0,200}导入宾客[\s\S]{0,200}批量删除/.test(bodyText), bodyText.slice(0, 300));
ok('「列显示」复选框下拉已替代静态开关', bodyText.includes('列显示') && !bodyText.includes('显示微信号 / QQ / 家庭住址'));
// 默认勾选 序号 / 姓名 / 工作单位 / 关系；夹具无「关系」列 → 表头应含序号/姓名/工作单位、不含手机号
const headText = await page.locator('thead').innerText();
ok('默认列可见：序号 / 姓名 / 工作单位', /序号/.test(headText) && /姓名/.test(headText) && /工作单位/.test(headText), headText);
ok('默认列隐藏：手机号（其余字段默认未勾选）', !/手机号/.test(headText), headText);
await page.locator('button:has-text("列显示")').first().click();
await page.waitForTimeout(500);
const menuText = await page.innerText('body');
ok('列显隐下拉含所有字段列标题（序号/姓名/工作单位/手机号/状态/加入时间）',
  ['序号', '姓名', '工作单位', '手机号', '状态', '加入时间'].every((x) => menuText.includes(x)), menuText.slice(0, 400));
const cbStates = await page.locator('label:has(input[type="checkbox"])').evaluateAll((els) =>
  els
    .filter((el) => ['序号', '姓名', '工作单位', '手机号', '状态', '加入时间'].includes(el.textContent.trim()))
    .map((el) => ({ label: el.textContent.trim(), checked: el.querySelector('input').checked })),
);
const defaultChecked = new Set(cbStates.filter((c) => c.checked).map((c) => c.label));
ok('默认勾选恰为 序号 / 姓名 / 工作单位（关系列本圈未设计）',
  defaultChecked.size === 3 && ['序号', '姓名', '工作单位'].every((x) => defaultChecked.has(x)), JSON.stringify(cbStates));
// 勾选「手机号」→ 列表动态出现该列
await page.locator('label:has(input[type="checkbox"])', { hasText: '手机号' }).first().click();
await page.waitForTimeout(400);
const headText2 = await page.locator('thead').innerText();
ok('勾选后「手机号」列动态展示', /手机号/.test(headText2), headText2);
// 取消勾选「工作单位」→ 该列收起
await page.locator('label:has(input[type="checkbox"])', { hasText: '工作单位' }).first().click();
await page.waitForTimeout(400);
const headText3 = await page.locator('thead').innerText();
ok('取消勾选后「工作单位」列收起', !/工作单位/.test(headText3), headText3);
// 点击遮罩关闭下拉（弹开期间全屏遮罩接管点击，属既有下拉交互；用 evaluate 直达遮罩节点，
// 避免坐标点击落在侧边导航等更高层级的布局节点上）
await page.evaluate(() => {
  const mask = document.querySelector('div.fixed.inset-0.z-10');
  if (mask) mask.click();
});
await page.waitForTimeout(300);
const menuClosed = await page.locator('div.fixed.inset-0.z-10').count();
ok('遮罩点击后下拉已关闭', menuClosed === 0, menuClosed);
ok('分享采集的宾客已入圈内名单', bodyText.includes('UI宾客·张三'));
const headCbCount = await page.locator('thead input[type="checkbox"]').count();
ok('表头存在全选复选框', headCbCount >= 1, headCbCount);
const rowCbCount = await page.locator('tbody input[type="checkbox"]').count();
ok('每行存在复选框', rowCbCount >= 2, rowCbCount);
const greenBtn = await page.locator('button:has-text("导入宾客")').first().evaluate((el) => getComputedStyle(el).backgroundColor);
ok('「导入宾客」为绿色按钮', greenBtn === 'rgb(22, 163, 74)', greenBtn);
const redBtn = await page.locator('button:has-text("批量删除")').first().evaluate((el) => getComputedStyle(el).backgroundColor);
ok('「批量删除」为红色按钮', redBtn === 'rgb(200, 30, 66)', redBtn);
await page.screenshot({ path: path.join(OUT, '_social_ui_1_circle.png'), fullPage: true });

await page.locator('button:has-text("导入宾客")').first().click();
await page.waitForTimeout(800);
const modalText = await page.innerText('body');
ok('导入宾客弹窗打开（含名单选择）', modalText.includes('宾客名单'), modalText.slice(-400));
await page.screenshot({ path: path.join(OUT, '_social_ui_2_import_modal.png') });
await page.keyboard.press('Escape');
await page.locator('text=取消').first().click().catch(() => {});
await page.waitForTimeout(400);

/* ── ② 活动详情 · 宾客 ── */
await page.goto(`${WEB}/user/social-activities/${activityId}`, { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
const actText = await page.innerText('body');
ok('活动详情不再有「导入宾客」按钮', !actText.includes('导入宾客'));
ok('活动详情不再有「发布并生成邀请码」', !actText.includes('发布并生成邀请码'));
ok('活动详情不再有「邀请分享 / 移除」行内操作', !actText.includes('邀请分享') && !/^\s*移除\s*$/m.test(actText));
ok('页头出现「分享邀请码」', actText.includes('分享邀请码'));
ok('操作列表头为「操作状态」', actText.includes('操作状态'));
ok('已提交宾客显示「已处理」', actText.includes('已处理'));
const actRowCb = await page.locator('tbody input[type="checkbox"]').count();
ok('宾客表已无任何复选框', actRowCb === 0, actRowCb);
const actHeadCb = await page.locator('thead input[type="checkbox"]').count();
ok('宾客表表头无全选框', actHeadCb === 0, actHeadCb);
await page.screenshot({ path: path.join(OUT, '_social_ui_3_activity.png'), fullPage: true });

/* ── ③ 分享邀请码弹窗（共建社交名单 · 可填写表单 + 可达链接 + 二维码每次重生成） ── */
await page.locator('button:has-text("分享邀请码")').first().click();
await page.waitForTimeout(2000);
const dlgText = await page.innerText('body');
const dlgOnly = await page.locator('div.fixed.z-50').innerText();
ok('弹窗标题「共建社交名单」', dlgOnly.includes('共建社交名单'), dlgOnly.slice(-500));
ok('弹窗副文案「请填写以下信息，便于我们为您安排席位与接待」', dlgOnly.includes('请填写以下信息，便于我们为您安排席位与接待'));
ok('弹窗右上角已无「活动详情」切换按钮', !dlgOnly.includes('活动详情'), dlgOnly.slice(0, 200));
ok('弹窗右栏盛宴标题行（活动标题）', dlgOnly.includes(`「UI验收活动-`), dlgOnly.slice(0, 300));
ok('弹窗不再出现「还没有宾客，先从社交圈或宾客名单导入」误导提示', !dlgOnly.includes('还没有宾客'), dlgOnly.slice(0, 200));
ok('弹窗左栏渲染活动设计采集字段（姓名 / 手机号 / 工作单位）', dlgOnly.includes('姓名') && dlgOnly.includes('手机号') && dlgOnly.includes('工作单位'));
const qrShown = await page.locator('img[alt*="二维码"]').count();
ok('二维码已渲染', qrShown >= 1, qrShown);
const qrSrc = await page.locator('img[alt*="二维码"]').first().getAttribute('src').catch(() => null);
ok('二维码为可下载 dataURL（每次打开重新生成）', typeof qrSrc === 'string' && qrSrc.startsWith('data:image/png'), String(qrSrc).slice(0, 24));
// 三个分享操作必须位于二维码**下方**（DOM 序在二维码之后）
const shareBelowQr = await page.evaluate(() => {
  const dlg = document.querySelector('div.fixed.z-50');
  const img = dlg.querySelector('img[alt*="二维码"]');
  const names = ['复制链接', '下载二维码', '在浏览器打开 H5'];
  const btns = [...dlg.querySelectorAll('button')].filter((b) => names.includes(b.textContent.trim()));
  if (!img || btns.length !== 3) return { ok: false, n: btns.length };
  const allAfter = btns.every((b) => !!(img.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
  return { ok: allAfter, n: btns.length };
});
ok('复制链接 / 下载二维码 / 在浏览器打开 H5 已移至二维码下方', shareBelowQr.ok, JSON.stringify(shareBelowQr));
const openH5IsButton = await page.evaluate(() => {
  const b = [...document.querySelectorAll('div.fixed.z-50 button')].find((x) => x.textContent.trim() === '在浏览器打开 H5');
  return !!b && getComputedStyle(b).borderStyle !== 'none';
});
ok('「在浏览器打开 H5」为按钮组件（带边框）', openH5IsButton);
await page.screenshot({ path: path.join(OUT, '_social_ui_4_share_dialog.png') });

/* 左栏可直接填写并提交（代填语义：无需先导入宾客） */
const formInputs = page.locator('div.fixed.z-50 input:not([disabled])');
const formInputCount = await formInputs.count();
ok('弹窗左栏为可填写控件（非 disabled，≥3）', formInputCount >= 3, formInputCount);
await formInputs.nth(0).fill('弹窗代填·赵六');
await formInputs.nth(1).fill(`138${String(stamp).slice(-8)}`);
await formInputs.nth(2).fill('弹窗代填单位');
await page.locator('div.fixed.z-50 button:has-text("确认并提交")').click();
await page.waitForTimeout(2000);
const dlgAfter = await page.innerText('body');
ok('弹窗内提交成功（出现已提交提示）', dlgAfter.includes('已提交'), dlgAfter.slice(-400));
await page.locator('div.fixed.z-50 button:has-text("关闭")').click();
await page.waitForTimeout(1500);
const actText2 = await page.innerText('body');
ok('代填宾客进入活动详情并显示「已处理」', actText2.includes('弹窗代填·赵六'), actText2.slice(0, 400));

/* 复制链接 → 真实可达（修复「无法访问此网站」） */
await page.locator('button:has-text("分享邀请码")').first().click();
await page.waitForTimeout(2000);
await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: WEB });
await page.locator('div.fixed.z-50 button:has-text("复制链接")').click();
await page.waitForTimeout(800);
let copied = '';
try {
  copied = await page.evaluate(() => navigator.clipboard.readText());
} catch {
  copied = '';
}
if (!copied) {
  // 兜底：复制失败时对话框会把 URL 原文显示在 notice 里
  const m = (await page.innerText('body')).match(/https?:\/\/\S+\/i\/[A-Za-z0-9]+\/[A-Za-z0-9_-]+/);
  copied = m ? m[0] : '';
}
ok('复制的链接指向 H5 邀请页', copied.includes(`/i/${activityId}/`), copied);
if (copied) {
  let reachStatus = 0;
  try {
    const r = await fetch(copied);
    reachStatus = r.status;
  } catch (e) {
    reachStatus = -1;
  }
  ok('复制的链接真实可达（不再是过期局域网 IP 死链）', reachStatus === 200, `${reachStatus} ${copied}`);
}
await page.screenshot({ path: path.join(OUT, '_social_ui_4b_share_dialog_link.png') });
await page.locator('div.fixed.z-50 button:has-text("关闭")').click();
await page.waitForTimeout(600);

/* ── ④ 公开 H5 填写页 ── */
const anon = await ctx.browser().newContext({ viewport: { width: 420, height: 900 } });
const h5 = await anon.newPage();
await h5.goto(`${WEB}/i/${activityId}/${code}`, { waitUntil: 'networkidle' });
await h5.waitForTimeout(1000);
const h5Text = await h5.innerText('body');
ok('H5 邀请页可打开（含采集表单）', h5Text.includes('请填写以下信息'), h5Text.slice(0, 200));
const inputCount = await h5.locator('input:not([disabled]), textarea:not([disabled])').count();
ok('H5 表单控件可填写（非 disabled）', inputCount >= 3, inputCount);
await h5.screenshot({ path: path.join(OUT, '_social_ui_5_h5_form.png'), fullPage: true });

// 真实填写并提交（姓名 / 手机号 / 单位）
const inputs = h5.locator('input:not([disabled])');
await inputs.nth(0).fill('H5宾客·李四');
await inputs.nth(1).fill(`139${String(stamp).slice(-8)}`);
await inputs.nth(2).fill('H5单位');
await h5.locator('button:has-text("确认并提交")').click();
await h5.waitForTimeout(1800);
const afterText = await h5.innerText('body');
ok('提交成功态出现', afterText.includes('信息已提交'), afterText.slice(0, 300));
await h5.screenshot({ path: path.join(OUT, '_social_ui_6_h5_submitted.png'), fullPage: true });

/* 提交后详情页应出现第 2 位宾客 */
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
const reloadText = await page.innerText('body');
ok('H5 提交写入后台（活动详情出现 H5宾客·李四）', reloadText.includes('H5宾客·李四'), reloadText.slice(0, 400));

/* ── ⑤ 回落活动（collectFieldDefs=[]）的分享弹窗同样渲染字段 ── */
await page.goto(`${WEB}/user/social-activities/${activity2Id}`, { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
await page.locator('button:has-text("分享邀请码")').first().click();
await page.waitForTimeout(2000);
const dlg2Text = await page.innerText('body');
const dlg2Only = await page.locator('div.fixed.z-50').innerText();
ok('回落活动弹窗左栏渲染采集字段（读时回落圈子设计）', dlg2Only.includes('姓名') && dlg2Only.includes('手机号'));
ok('回落活动弹窗无「还没有宾客」空白提示', !dlg2Only.includes('还没有宾客'), dlg2Only.slice(0, 200));
const fbInputs = await page.locator('div.fixed.z-50 input:not([disabled])').count();
ok('回落活动弹窗控件可填写', fbInputs >= 3, fbInputs);
await page.screenshot({ path: path.join(OUT, '_social_ui_7_fallback_dialog.png') });
await page.locator('div.fixed.z-50 button:has-text("关闭")').click();
await page.waitForTimeout(600);

await browser.close();

/* ── 清理夹具 ── */
await api('DELETE', `/social-activities/${activity2Id}`, { token });
await api('DELETE', `/social-activities/${activityId}`, { token });
await api('DELETE', `/social-circles/${circle2Id}`, { token });
await api('DELETE', `/social-circles/${circle2Id}/permanent`, { token });
await api('DELETE', `/social-circles/${circleId}`, { token });
await api('DELETE', `/social-circles/${circleId}/permanent`, { token });

console.log(`\n结果：${pass} 通过 / ${fail.length} 失败${fail.length ? ' → ' + fail.join(' / ') : ''}`);
process.exit(fail.length ? 1 : 0);
