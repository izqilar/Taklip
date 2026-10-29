/**
 * 「社交圈名单共享」· 归属单选 + 共享名单合并 + 编辑往返 · 验证（2026-10-23 晚）
 *
 * 覆盖本轮改造（设计稿截图_20261023214310 / _220024 / _220038）：
 *  缺陷 2（两端数据管线同步）：服务商独立工作台 /sp/invitations/lists 与运营端服务商视角
 *    （ADMIN → 服务商视角 + subject）都能看到用户共享的社交圈名单；
 *  缺陷 3（检索模糊匹配）：ID / 昵称 / 姓名 / 手机号片段（大小写不敏感）均命中；
 *  缺陷 5（编辑 404 + 返回路径）：自营名单「编辑」正确加载（ownerType=ORG），
 *    「← 保存并返回」回到 /sp/invitations/lists?ownerType=ORG 并保留归属选中态；
 *  归属单选：「自营名单 / 代客名单」radio；代客模式 = CLIENT 名单 + 共享社交圈名单合并展示，
 *    共享行带红底白字「共享」徽章，操作列仅「查看」（只读弹窗，成员信息 + 脱敏联系电话）。
 *
 * 用法：node scripts/_circle_share_fix_verify.mjs   （admin :5174, api :3000 需已启动）
 * 产出：shots/_circle_share_fix_*.png
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const API = process.env.API_BASE || 'http://127.0.0.1:3000/api';
// ⚠️ 运营端必须用 localhost:5174（服务端 CORS 白名单只放行 localhost:5173/5174；127.0.0.1 会 preflight 失败）
const ADMIN_WEB = process.env.ADMIN_BASE || 'http://localhost:5174';
const OUT = path.resolve('shots');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

const OWNER = { type: 'phone', account: '13900001001', password: 'Test123456' };
const PROVIDER = { type: 'phone', account: '13800000001', password: 'dev123456' };
const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };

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

const ownerLogin = await api('POST', '/auth/login', { body: OWNER });
const ownerToken = ownerLogin.data?.accessToken;
if (!ownerToken) throw new Error('owner login failed');
const ownerUser = ownerLogin.data.user ?? null;

const provLogin = await api('POST', '/auth/login', { body: PROVIDER });
const provToken = provLogin.data?.accessToken;
if (!provToken) throw new Error('provider login failed');
const provUser = provLogin.data.user ?? null;
const providerId = provUser?.id;

/* ── 夹具：SHARED 圈 + 3 成员 + 1 条 PROVIDER 共享 + SP 自营/代客名单各一份 ── */
const stamp = Date.now();
const suffix = String(stamp).slice(-8);
const circleName = `Fix共享圈-${stamp}`;
/* 合法 11 位手机号：139 + 8 位时间后缀（旧夹具 139+8位+序号 = 12 位，会绕过 maskPhone 脱敏） */
const phoneBase = `139${suffix}`;
const circle = await api('POST', '/social-circles', {
  token: ownerToken,
  body: {
    name: circleName,
    type: 'WEDDING',
    visibility: 'SHARED',
    members: [
      { name: '甲某', phone: phoneBase, relation: 'FRIEND', unit: '甲公司' },
      { name: '乙某', phone: `${phoneBase.slice(0, 10)}2`, relation: 'KIN' },
      { name: '丙某', phone: `${phoneBase.slice(0, 10)}3`, relation: 'COLLEAGUE', unit: '丙公司' },
    ],
  },
});
const circleId = circle.data?.id;
const orgListName = `Fix自营名单-${stamp}`;
const orgList = await api('POST', '/guest-lists?ownerType=ORG', { token: provToken, body: { name: orgListName } });
const orgListId = orgList.data?.id;
const clientListName = `Fix代客名单-${stamp}`;
const clientList = await api('POST', '/guest-lists?ownerType=CLIENT', { token: provToken, body: { name: clientListName } });
const clientListId = clientList.data?.id;

const shareRes = await api('POST', `/social-circles/${circleId}/shares`, {
  token: ownerToken,
  body: { shareKind: 'PROVIDER', targetId: providerId, fieldKeys: ['memberName', 'relation', 'unit', 'phone'] },
});
const shareId = shareRes.data?.id;
ok('夹具：创建 PROVIDER 共享 200', shareRes.status === 200, String(shareRes.status));
ok('夹具：SP 自营/代客名单就绪', !!orgListId && !!clientListId, `${orgListId}/${clientListId}`);
console.log(`fixture: circle=${circleId} share=${shareId} org=${orgListId} client=${clientListId}`);

/* 清理：软删名单 → 回收站彻底删除；软删圈 → 回收站彻底删除 */
const cleanup = async () => {
  if (orgListId) {
    await api('DELETE', `/guest-lists/${orgListId}?ownerType=ORG`, { token: provToken });
    const rb = await api('GET', '/recycle?contentType=GUEST_LIST', { token: provToken });
    for (const it of rb.data?.items ?? rb.data ?? []) {
      if (it.contentName === orgListName) await api('DELETE', `/recycle/${it.id}/permanent`, { token: provToken });
    }
  }
  if (clientListId) {
    await api('DELETE', `/guest-lists/${clientListId}?ownerType=CLIENT`, { token: provToken });
    const rb = await api('GET', '/recycle?contentType=GUEST_LIST', { token: provToken });
    for (const it of rb.data?.items ?? rb.data ?? []) {
      if (it.contentName === clientListName) await api('DELETE', `/recycle/${it.id}/permanent`, { token: provToken });
    }
  }
  await api('DELETE', `/social-circles/${circleId}`, { token: ownerToken });
  const rb = await api('GET', '/recycle?contentType=CIRCLE', { token: ownerToken });
  for (const it of rb.data?.items ?? rb.data ?? []) {
    if (it.contentName === circleName) await api('DELETE', `/recycle/${it.id}/permanent`, { token: ownerToken });
  }
};
process.on('unhandledRejection', async (e) => {
  console.error('UNHANDLED:', e);
  await cleanup();
  process.exit(1);
});
/* 防泄漏（2026-10-24）：Ctrl+C / kill 等信号中断也要清理夹具，否则泄漏的
 * SHARED 夹具圈会出现在所有用户的「可加入」区（历史事故根因）。 */
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    console.log(`\n收到 ${sig}：清理夹具后退出…`);
    try {
      await cleanup();
    } catch {
      /* ignore */
    }
    process.exit(130);
  });
}

/* ═══════════ 缺陷 3：检索模糊匹配（API 层取证） ═══════════ */
console.log('\n=== 缺陷 3 · 检索模糊匹配（API）===');
for (const [q, desc] of [
  ['kam', '姓名小写片段'],
  ['Kam', '姓名原始大小写'],
  ['天山', '昵称片段'],
  ['138000', '手机号前缀'],
  ['0001', '手机号后缀'],
  ['dev', 'ID 片段(3字符)'],
  ['dev_provider', 'ID 片段(长)'],
]) {
  const r = await api('GET', `/social-circles/search-users?q=${encodeURIComponent(q)}&role=SERVICE_PROVIDER`, { token: ownerToken });
  const hit = Array.isArray(r.data) && r.data.some((u) => u.id === providerId);
  ok(`检索「${q}」（${desc}）命中服务商`, hit, JSON.stringify(r.data).slice(0, 120));
}

/* ═══════════ 缺陷 2：服务商端回显（API 层取证） ═══════════ */
console.log('\n=== 缺陷 2 · 服务商端回显（API）===');
const swm = await api('GET', '/social-circles/shared-with-me?kind=PROVIDER', { token: provToken });
const hitCircle = Array.isArray(swm.data) && swm.data.find((s) => s.circle.id === circleId);
ok('服务商 shared-with-me 含该共享圈', !!hitCircle, JSON.stringify(swm.data).slice(0, 160));
ok('代客归属 = 发起用户', hitCircle?.owner?.realName === ownerUser?.realName, JSON.stringify(hitCircle?.owner));
ok('成员按 fieldKeys 下发（4 行 = 3 添加 + 发起人）', hitCircle?.members?.length === 4, String(hitCircle?.members?.length));

const browser = await chromium.launch();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ═══════════ 服务商独立工作台：归属单选 + 合并共享行 + 只读查看 ═══════════ */
console.log('\n=== 服务商独立工作台 /sp/invitations/lists ===');
const spCtx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
const spPage = await spCtx.newPage();
const jsErrors = [];
spPage.on('pageerror', (e) => jsErrors.push(String(e)));
await spPage.goto(`${ADMIN_WEB}/login`, { waitUntil: 'domcontentloaded' });
await sleep(1500);
await spPage.locator('#account').fill(PROVIDER.account);
await spPage.locator('#password').fill(PROVIDER.password);
await spPage.getByRole('button', { name: /登\s*录/ }).click();
await spPage.waitForURL(/\/sp\/(studio|invitations|dashboard)/, { timeout: 25000 }).catch(() => {});
await sleep(2500);
await spPage.goto(`${ADMIN_WEB}/sp/invitations/lists`, { waitUntil: 'domcontentloaded' });
await sleep(3500);
console.log('  SP 登录后 URL:', spPage.url());

ok('归属单选：存在「自营名单」radio', (await spPage.getByTestId('owner-org').count()) === 1);
ok('归属单选：存在「代客名单」radio', (await spPage.getByTestId('owner-client').count()) === 1);
ok('归属单选：默认选中「自营名单」', (await spPage.getByTestId('owner-org').isChecked()) === true);

const spTextOrg = await spPage.evaluate(() => document.body.innerText);
ok('自营模式展示服务商自建名单', spTextOrg.includes(orgListName), spTextOrg.slice(0, 300));
ok('自营模式不展示共享圈（合并仅在代客模式）', !spTextOrg.includes(circleName), spTextOrg.slice(0, 300));

/* 缺陷 5：编辑往返（自营名单） */
console.log('\n=== 缺陷 5 · 编辑往返（修复运营端服务商视角编辑 404）===');
const orgRow = spPage.locator('tr', { hasText: orgListName }).last();
await orgRow.getByRole('button', { name: '编辑' }).click();
await sleep(3000);
const editorUrl = spPage.url();
ok('缺陷5：点击「编辑」进入编辑器且 URL 带 ownerType=ORG', /\/sp\/invitations\/lists\/[^/?]+\?ownerType=ORG/.test(editorUrl), editorUrl);
const nameInput = spPage.locator('input[placeholder="名单名称"]');
ok('缺陷5：编辑器正确加载名单数据（名称回填，无 404）', (await nameInput.count()) === 1 && (await nameInput.inputValue()) === orgListName, await nameInput.inputValue().catch(() => '<none>'));
await spPage.screenshot({ path: path.join(OUT, '_circle_share_fix_6_editor.png') });
await spPage.getByTestId('save-and-back').click();
await sleep(3000);
const backUrl = spPage.url();
ok('缺陷5：「保存并返回」回到宾客名单制作页并保留归属', /\/sp\/invitations\/lists\?ownerType=ORG/.test(backUrl), backUrl);
ok('缺陷5：返回后「自营名单」仍为选中态', (await spPage.getByTestId('owner-org').isChecked()) === true);

/* 切到代客名单：CLIENT 名单 + 共享社交圈名单合并 */
console.log('\n=== 归属单选 · 代客名单（合并共享名单）===');
await spPage.getByTestId('owner-client').click();
await sleep(2500);
const clientUrl = spPage.url();
ok('代客模式 URL 同步 ownerType=CLIENT', /ownerType=CLIENT/.test(clientUrl), clientUrl);
const spTextClient = await spPage.evaluate(() => document.body.innerText);
ok('代客模式展示以客户名义创建的名单', spTextClient.includes(clientListName), spTextClient.slice(0, 300));
ok('代客模式合并展示共享社交圈名单（不再单独分区）', spTextClient.includes(circleName), spTextClient.slice(0, 300));

const badge = spPage.getByTestId(`shared-badge-${shareId}`);
ok('共享行带红底白字「共享」徽章', (await badge.count()) === 1);
if ((await badge.count()) === 1) {
  const bg = await badge.evaluate((el) => getComputedStyle(el).backgroundColor);
  const color = await badge.evaluate((el) => getComputedStyle(el).color);
  ok('徽章配色 = 红底白字（#fc2217）', bg === 'rgb(252, 34, 23)' && color === 'rgb(255, 255, 255)', `${bg}/${color}`);
}

const viewBtn = spPage.getByTestId(`shared-view-${shareId}`);
ok('共享行操作列仅「查看」', (await viewBtn.count()) === 1);
const sharedRowBtns = await spPage.evaluate((sid) => {
  const btn = document.querySelector(`[data-testid="shared-view-${sid}"]`);
  const td = btn?.closest('td');
  return td ? [...td.querySelectorAll('button')].map((b) => b.textContent.trim()) : [];
}, shareId);
ok('共享行无「编辑 / 删除」按钮（只读）', sharedRowBtns.length === 1 && sharedRowBtns[0] === '查看', JSON.stringify(sharedRowBtns));

await viewBtn.click();
await sleep(1200);
const modal = spPage.locator('.ant-modal').last();
ok('「查看」弹出只读成员弹窗', (await modal.count()) === 1);
const modalText = await modal.innerText();
ok('弹窗标题含共享圈名', modalText.includes(circleName), modalText.slice(0, 120));
ok('弹窗标注归属为发起用户 + 只读', modalText.includes(ownerUser?.realName ?? '@@') && modalText.includes('只读'), modalText.slice(0, 200));
const modalRows = await modal.locator('tbody tr').count();
ok('成员表 4 行（3 添加 + 发起人）', modalRows === 4, String(modalRows));
ok('联系电话脱敏展示（含 *）', /\d{3}\*+\d{2,}/.test(modalText), modalText.slice(0, 300));
ok('关系/状态中文化（非裸枚举）', /朋友/.test(modalText) && !/\bFRIEND\b/.test(modalText));
await spPage.screenshot({ path: path.join(OUT, '_circle_share_fix_7_shared_view.png') });
await spPage.keyboard.press('Escape');
await sleep(500);

/* 切回自营：共享行消失 */
await spPage.getByTestId('owner-org').click();
await sleep(2000);
const spTextBack = await spPage.evaluate(() => document.body.innerText);
ok('切回自营后共享圈行消失（合并仅在代客模式）', !spTextBack.includes(circleName), spTextBack.slice(0, 300));

/* ═══════════ 运营端服务商视角（ADMIN + subject）：两端同步 ═══════════ */
console.log('\n=== 运营端服务商视角（ADMIN 监督窗口）===');
const admCtx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
const admPage = await admCtx.newPage();
admPage.on('pageerror', (e) => jsErrors.push(String(e)));
await admPage.goto(`${ADMIN_WEB}/login`, { waitUntil: 'domcontentloaded' });
await sleep(1500);
await admPage.locator('#account').fill(ADMIN.account);
await admPage.locator('#password').fill(ADMIN.password);
await admPage.getByRole('button', { name: /登\s*录/ }).click();
await sleep(3500);
await admPage.getByRole('button', { name: '服务商视角' }).click();
await sleep(2500);
const objSearch = admPage.locator('[data-testid="objscope-search"] input');
if ((await objSearch.count()) === 1) {
  await objSearch.fill(PROVIDER.account);
  await admPage.getByRole('button', { name: /检\s*索/ }).click();
  await sleep(2500);
  const spOpt = admPage.locator('.ant-select-item').first();
  ok('监督窗口：对象检索返回被视察服务商', (await spOpt.count()) >= 1);
  await spOpt.click();
  await sleep(3500);
}
// 站内导航到「宾客名单」（admin sider 为自定义 div[data-menu]，无 menuitem 角色；
// subject 为内存态，禁整页 goto，必须走 sider 点击保持 SPA 状态）
await admPage.locator('[data-menu="sp/invitations/lists"]').first().click();
await admPage.waitForURL(/\/sp\/invitations\/lists/, { timeout: 15000 }).catch(() => {});
await sleep(3000);
console.log('  ADMIN provider 视角 URL:', admPage.url());
const admText = await admPage.evaluate(() => document.body.innerText);
ok('监督窗口：宾客名单页展示自营名单', admText.includes(orgListName), admText.slice(0, 300));
await admPage.getByTestId('owner-client').click();
await sleep(2500);
const admTextClient = await admPage.evaluate(() => document.body.innerText);
ok('监督窗口：代客模式同样合并展示共享社交圈名单（两端同步）', admTextClient.includes(circleName), admTextClient.slice(0, 300));
ok('监督窗口：共享徽章可见', (await admPage.getByTestId(`shared-badge-${shareId}`).count()) === 1);
ok('监督窗口：共享行仅「查看」', (await admPage.getByTestId(`shared-view-${shareId}`).count()) === 1);
await admPage.screenshot({ path: path.join(OUT, '_circle_share_fix_8_admin_provider_view.png'), fullPage: true });

ok('全程无 JS 报错', jsErrors.length === 0, jsErrors.slice(0, 3).join(' | '));

/* ── 清理 ── */
await cleanup();
await browser.close();

console.log(`\n════════════════════════════════`);
console.log(`结果：${pass} 通过 / ${fail.length} 失败`);
if (fail.length) {
  console.log('失败项：');
  for (const f of fail) console.log('  - ' + f);
  process.exitCode = 1;
}
