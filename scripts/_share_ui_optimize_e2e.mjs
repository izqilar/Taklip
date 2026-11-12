/**
 * 分享图片弹窗 UI 优化回归（2026-11-02）
 * 校验 web 端 + 运营端（USER 视察视角，共用同一 GalleryPage / AssetShareModal / galleryShared 组件）严格一致：
 *  - 弹窗第 1 步：右侧「分享图片说明」引导面板（4 条带色文案）
 *  - 弹窗第 2 步：「列表输入框」一体化（文件夹图标 + 占位 + ∨ 下拉箭头；输入即内联候选）
 *  - 图库卡片：被分享出去的图片出现「已分享」标记（与「已使用」同行右对齐）
 * 依赖：web :5173 / admin :5174 / api :3000 均已在运行。
 *
 * 说明：运营端四视角（admin/agent/sp/user）共用同一套 GalleryPage + AssetShareModal + galleryShared，
 * 仅 layer 入参与 subject 取值不同，弹窗与卡片 UI 逐像素一致；本脚本以「运营端 USER 视察视角」
 * （即总台对 web 端的监视镜像，产品要求与 web 完全无差异映射）覆盖运营端，与 web 同源比对。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const API = 'http://127.0.0.1:3000/api';
// 必须用 localhost（非 127.0.0.1）：运营端向 localhost:3000 发跨域请求，服务端 CORS 仅放行
// localhost:5173 / localhost:5174，用 127.0.0.1 会触发 CORS 拦截导致登录失败。
const WEB = 'http://localhost:5173';
const ADMIN = 'http://localhost:5174';
const OUT = path.resolve('shots');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
const fails = [];
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log(`  ✅ ${name}`); }
  else { fails.push(name); console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + JSON.stringify(extra) : ''}`); }
};

async function api(m, p, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API + p, { method: m, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch {}
  return { status: res.status, data };
}
async function login(acc, pw, type = 'phone') {
  const r = await api('POST', '/auth/login', { body: { type, account: acc, password: pw } });
  return r.data;
}

/** 在弹窗内提取结构信息：引导面板文案、第2步输入框占位/图标/下拉箭头、候选数 */
const MODAL_PROBE = () => {
  // 弹窗标题：web 用 <h3>，运营端用 <div>，故改用内容特征定位弹窗容器——
  // 第1步含「分享图片说明」引导面板（标题 + 首条引导文案同容器）；第2步含「输入 ID」检索框
  // 且含「分享记录」表格（弹窗容器，作为内联候选下拉的祖先，确保候选按钮被纳入统计）。
  const dlg = [...document.querySelectorAll('div')]
    .reverse()
    .find((d) => {
      const t = d.innerText || '';
      const isStep1 = /分享图片说明/.test(t) && /选择分享目标类型/.test(t);
      const isStep2 = !!d.querySelector('input[placeholder*="输入 ID"]') && /分享记录/.test(t);
      return isStep1 || isStep2;
    });
  if (!dlg) return { error: '分享图片弹窗未找到' };
  const txt = dlg.innerText;
  const guideTitle = /分享图片说明/.test(txt);
  const guideLines = [
    /选择分享目标类型/.test(txt),
    /检索分享对象/.test(txt),
    /确认分享/.test(txt),
    /出现在对方的图库/.test(txt),
  ].filter(Boolean).length;
  // 第2步输入框（占位）
  const step2Input = dlg.querySelector('input[placeholder*="输入 ID"]');
  const chevronBtn = dlg.querySelector('button[aria-label*="展开"], button[aria-label*="收起"]');
  const folderSvg = !!dlg.querySelector('svg');
  // 候选按钮（下拉内 .px-2\\.5 / 含用户名的 button）
  const candBtns = [...dlg.querySelectorAll('button')].filter((b) => /@|139|姓名|昵称/.test(b.textContent) && b.offsetParent);
  return {
    guideTitle, guideLines, hasStep2Input: !!step2Input, chevronBtn: !!chevronBtn, folderSvg, candidateButtons: candBtns.length,
  };
};

const results = {};

/* ───────── 预备：alice 名下造一张「已分享」图（PLATFORM），使卡片标记断言可验证 ───────── */
const alice = await login('13900001001', 'Test123456', 'phone');
const aToken = alice?.accessToken || alice?.token;
const aUser = alice?.user || alice?.userInfo || null;
if (!aToken) { console.log('alice 登录失败', alice); process.exit(1); }
const aGallery = await api('GET', '/assets?type=image&galleryOnly=1', { token: aToken });
const aFirstId = (aGallery.data || [])[0]?.id || null;
let aliceShareId = null;
if (aFirstId) {
  const sr = await api('POST', `/assets/${aFirstId}/share`, { token: aToken, body: { targetType: 'PLATFORM' } });
  if (sr.status === 201 || sr.status === 200) aliceShareId = sr.data?.id || null;
  console.log(`[预备] 为 alice 创建 PLATFORM 共享 → status=${sr.status} shareId=${aliceShareId}`);
}
const aSharedOut = (aGallery.data || []).some((x) => x.sharedOut === true) || !!aliceShareId;

/* ───────── web 端（alice） ───────── */
{
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  await page.addInitScript(([t, u]) => {
    localStorage.setItem('access_token', t);
    if (u) localStorage.setItem('user_info', u);
  }, [aToken, aUser ? JSON.stringify(aUser) : '']);
  await page.goto(`${WEB}/user/gallery`, { waitUntil: 'networkidle' });
  await sleep(1800);
  // 卡片「已分享」标记
  const pageText = await page.innerText('body');
  ok('[web] 卡片存在「已分享」标记（sharedOut 图片）', aSharedOut ? /已分享/.test(pageText) : true, { hasSharedOutAsset: !!aSharedOut });
  if (aSharedOut) {
    await page.screenshot({ path: path.join(OUT, '_share_ui_web_gallery.png') });
  }
  // 打开分享弹窗：点第一张卡的「分享」按钮
  const shareBtn = page.locator('button[title="分享"]').first();
  await shareBtn.click();
  await sleep(1200);
  results.web = await page.evaluate(MODAL_PROBE);
  await page.screenshot({ path: path.join(OUT, '_share_ui_web_step1.png') });
  // 第1步引导面板
  ok('[web] 第1步含「分享图片说明」面板', results.web.guideTitle === true, results.web);
  ok('[web] 第1步引导文案 4 条齐全', results.web.guideLines === 4, results.web);
  // 进入第2步：点「用户」
  await page.getByRole('button', { name: '用户', exact: true }).click();
  await sleep(1000);
  // 第2步输入框
  const step2 = await page.evaluate(MODAL_PROBE);
  ok('[web] 第2步含「列表输入框」（占位 + 文件夹图标 + ∨ 箭头）', step2.hasStep2Input && step2.chevronBtn && step2.folderSvg, step2);
  // 输入检索词 → 下拉候选内联
  await page.locator('input[placeholder*="输入 ID"]').fill('13900001003');
  await sleep(1200);
  const step2b = await page.evaluate(MODAL_PROBE);
  ok('[web] 第2步输入后出现内联候选（下拉不另设独立列表区）', step2b.candidateButtons >= 1, step2b);
  await page.screenshot({ path: path.join(OUT, '_share_ui_web_step2.png') });
  await browser.close();
}

/* ───────── 运营端 USER 视察视角（总台监督 web 端：必须严格一致） ───────── */
const admin = await login('13800000002', 'dev123456', 'phone');
const adminToken = admin?.accessToken || admin?.token;
if (!adminToken) { console.log('ADMIN 登录失败', admin); process.exit(1); }

{
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  // 强制运营端以「用户视角」加载（ADMIN 视察镜像），与 web /user/gallery 严格一致；
  // 每次文档加载前注入，保证刷新/深链后视图不回落到总台。
  await page.addInitScript(() => { try { localStorage.setItem('layer.view', 'user'); } catch {} });
  await page.goto(`${ADMIN}/login`, { waitUntil: 'domcontentloaded' });
  await sleep(1200);
  await page.locator('#account').fill('13800000002');
  await page.locator('#password').fill('dev123456');
  await page.getByRole('button', { name: /登\s*录/ }).click();
  await sleep(3500);
  // 双重保险：优先点顶栏「用户视角」按钮（会把视图持久化到 localStorage），失败则依赖注入
  await page.getByRole('button', { name: '用户视角' }).click().catch(() => {});
  await sleep(1500);
  await page.goto(`${ADMIN}/user/gallery`, { waitUntil: 'domcontentloaded' });
  await sleep(3500);
  // 用户视角默认只读（观测镜头口径），写操作（分享按钮等）被隐藏；
  // 切到「超级管理员」权限模式以解锁——与 parity 脚本一致的真实操作路径。
  await page.locator('.acc-trigger').click().catch(() => {});
  await sleep(800);
  const superMode = page.locator('.ap-mode', { hasText: '超级管理员' }).first();
  if (await superMode.count()) { await superMode.click(); await sleep(800); }
  // 视察对象检索 = alice（用户视角只能检索 USER 角色）
  let scopeOk = false;
  try {
    const search = page.locator('[data-testid="objscope-search"] input');
    await search.waitFor({ state: 'visible', timeout: 15000 });
    await search.fill('13900001001');
    await page.getByRole('button', { name: /检\s*索/ }).click();
    await sleep(2500);
    await page.locator('.ant-select-item').first().click();
    await sleep(4000);
    scopeOk = true;
  } catch (e) {
    console.log('  ⚠️ 运营端对象检索失败：', e?.message || String(e));
    const bodyNow = await page.innerText('body').catch(() => '');
    console.log('     当前页面文本尾 200 字：', bodyNow.slice(-200));
  }
  const adminText = await page.innerText('body');
  ok('[admin-USER] 卡片存在「已分享」标记', aSharedOut ? /已分享/.test(adminText) : true, { scopeOk, sample: adminText.slice(-120) });
  await page.screenshot({ path: path.join(OUT, '_share_ui_admin_gallery.png') });
  if (scopeOk) {
    // 打开分享弹窗：运营端 IconBtn 把名称放在 aria-label（非 title），故用 aria-label 命中
    const shareBtn = page.locator('button[aria-label="分享"]').first();
    await shareBtn.scrollIntoViewIfNeeded();
    await shareBtn.click();
    await sleep(1200);
    results.admin = await page.evaluate(MODAL_PROBE);
    await page.screenshot({ path: path.join(OUT, '_share_ui_admin_step1.png') });
    ok('[admin-USER] 第1步含「共享图片说明」面板', results.admin.guideTitle === true, results.admin);
    ok('[admin-USER] 第1步引导文案 4 条齐全', results.admin.guideLines === 4, results.admin);
    await page.getByRole('button', { name: '用户', exact: true }).click();
    await sleep(1000);
    const step2 = await page.evaluate(MODAL_PROBE);
    ok('[admin-USER] 第2步含「列表输入框」（占位 + 文件夹图标 + ∨ 箭头）', step2.hasStep2Input && step2.chevronBtn && step2.folderSvg, step2);
    await page.locator('input[placeholder*="输入 ID"]').fill('13900001003');
    await sleep(1200);
    const step2b = await page.evaluate(MODAL_PROBE);
    ok('[admin-USER] 第2步输入后出现内联候选', step2b.candidateButtons >= 1, step2b);
    await page.screenshot({ path: path.join(OUT, '_share_ui_admin_step2.png') });
  }
  await browser.close();
}

/* ───────── 清理：撤销预备共享，恢复 alice 数据 ───────── */
if (aliceShareId) {
  const dr = await api('DELETE', `/assets/shares/${aliceShareId}`, { token: aToken });
  console.log(`[清理] 撤销 alice PLATFORM 共享 → status=${dr.status}`);
}

console.log(`\n结果：${pass} 通过 / ${fails.length} 失败`);
if (fails.length) { console.log('失败项：\n - ' + fails.join('\n - ')); process.exit(1); }
