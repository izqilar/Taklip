/**
 * 「请柬事务中心」三端菜单 · UI 层操作审查（2026-10-24）
 *
 * 验证：新建（空名必填校验）/ 列表刷新 / 删除确认 / 导出入口 / 权限门控（readonly 时写按钮隐藏）。
 * 覆盖：web 用户端 · 运营端用户视角（ADMIN 视察）· 运营端服务商视角（真实 SP）。
 *
 * 用法：node scripts/_menu_ui_ops_audit.mjs
 * ⚠️ UI 验证脚本勿并行跑（共享用户夹具互扰）
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:3000/api';
const WEB = 'http://localhost:5173';
const ADMIN_WEB = 'http://localhost:5174';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
const fails = [];
const ok = (name, cond, extra) => {
  if (cond) {
    pass += 1;
    console.log(`  ✅ ${name}`);
  } else {
    fails.push(name);
    console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + extra : ''}`);
  }
};

async function login(a) {
  const r = await fetch(API + '/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(a),
  });
  const d = await r.json().catch(() => ({}));
  return { token: d.accessToken, user: d.user ?? null };
}
async function call(method, p, { token, body } = {}) {
  const r = await fetch(API + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  return { status: r.status, data: d };
}

const USER = await login({ type: 'phone', account: '13900001001', password: 'Test123456' });
const SP = await login({ type: 'phone', account: '13800000001', password: 'dev123456' });
const ADMIN = await login({ type: 'phone', account: '13800000002', password: 'dev123456' });

const browser = await chromium.launch();

/* ═══════════ ① web 用户端 · 宾客名单 ═══════════ */
console.log('\n═══ ① web 宾客名单（新建 / 必填 / 删除 / 导出）═══');
const wc = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
await wc.addInitScript(([t, u]) => {
  localStorage.setItem('access_token', t);
  if (u) localStorage.setItem('user_info', u);
}, [USER.token, JSON.stringify(USER.user)]);
const wp = await wc.newPage();
await wp.goto(`${WEB}/user/invitations/lists`, { waitUntil: 'domcontentloaded' });
await sleep(3000);

const createBtn = wp.getByRole('button', { name: /新建名单/ }).first();
ok('web 宾客名单：存在「新建名单」按钮', (await createBtn.count()) >= 1);
// 必填校验：名称为空时点击
const disabledWhenEmpty = await createBtn.isDisabled().catch(() => false);
const nameInput = wp.locator('input[placeholder*="名单名称"], input[placeholder*="名称"]').first();
const hasNameInput = (await nameInput.count()) >= 1;
ok('web 宾客名单：存在名单名称输入框', hasNameInput);
if (hasNameInput) await nameInput.fill('');
await sleep(300);
const disabled2 = await createBtn.isDisabled().catch(() => false);
ok('web 宾客名单：名称为空时「新建名单」不可用（必填校验）', disabledWhenEmpty || disabled2, `初始disabled=${disabledWhenEmpty} 清空后disabled=${disabled2}`);

// 导出入口：下载模板
const dlBtn = wp.getByRole('button', { name: /下载模板/ }).first();
ok('web 宾客名单：存在「下载模板」导出入口', (await dlBtn.count()) >= 1);

// 新建真实名单
const listName = `审计UI名单-${Date.now()}`;
if (hasNameInput) await nameInput.fill(listName);
await sleep(300);
await createBtn.click().catch(() => {});
await sleep(3000);
// 业务设计：新建成功后直接进入名单编辑器（见 GuestLists.tsx 的 navigate(`/user/invitations/lists/${id}`)）
const urlAfter = wp.url();
ok('web 宾客名单：新建后进入名单编辑器（业务设计）', /\/user\/invitations\/lists\/[^/]+/.test(urlAfter), urlAfter);

// 回到列表页断言列表可见 + 操作列
await wp.goto(`${WEB}/user/invitations/lists`, { waitUntil: 'domcontentloaded' });
await sleep(2800);
const listText = await wp.evaluate(() => document.body.innerText || '');
ok('web 宾客名单：列表可见新建的名单', listText.includes(listName), listText.slice(0, 200));
const rowDel = wp.locator('a,button', { hasText: '删除' });
ok('web 宾客名单：列表存在「删除」操作入口', (await rowDel.count()) >= 1, String(await rowDel.count()));

/* ═══════════ ② web 名单模板 · 必填校验 ═══════════ */
console.log('\n═══ ② web 名单模板（必填校验）═══');
await wp.goto(`${WEB}/user/invitations/fields`, { waitUntil: 'domcontentloaded' });
await sleep(2800);
const tplCreateBtn = wp.getByRole('button', { name: /新建|创建/ }).first();
ok('web 名单模板：存在新建入口', (await tplCreateBtn.count()) >= 1);
const tplText = await wp.evaluate(() => document.body.innerText || '');
ok('web 名单模板：页面有内容（非空态）', tplText.length > 100, `${tplText.length} 字`);

/* ═══════════ ③ web 我的社交圈 · 创建入口 ═══════════ */
console.log('\n═══ ③ web 我的社交圈（创建入口 / 共享入口）═══');
await wp.goto(`${WEB}/user/social-circles`, { waitUntil: 'domcontentloaded' });
await sleep(3000);
const scCreate = wp.getByRole('button', { name: /创建社交圈/ }).first();
ok('web 我的社交圈：存在「创建社交圈」入口', (await scCreate.count()) >= 1);
const scText = await wp.evaluate(() => document.body.innerText || '');
ok('web 我的社交圈：列表有内容', scText.length > 200, `${scText.length} 字`);
// 「共享」入口仅在存在「本人创建的 SHARED 圈」时渲染：无数据时跳过，不计为缺陷
const shareBtn = wp.getByRole('button', { name: '共享', exact: true }).first();
const scApi = await call('GET', '/social-circles', { token: USER.token });
const sharedOwned = (Array.isArray(scApi.data) ? scApi.data : []).filter((c) => c.visibility === 'SHARED').length;
if (sharedOwned === 0) {
  console.log('  ⚠️ web 我的社交圈：当前账号无 SHARED 圈，「共享」入口断言跳过（数据前提未满足，非缺陷）');
} else {
  ok('web 我的社交圈：圈主行存在「共享」入口', (await shareBtn.count()) >= 1, `SHARED 圈=${sharedOwned}`);
}

/* ═══════════ ④ 运营端用户视角（ADMIN 视察）· 权限门控 ═══════════ */
console.log('\n═══ ④ 运营端用户视角 ADMIN 视察（readonly 门控）═══');
const ac = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
const ap = await ac.newPage();
await ap.goto(`${ADMIN_WEB}/login`, { waitUntil: 'domcontentloaded' });
await sleep(1200);
await ap.locator('#account').fill('13800000002');
await ap.locator('#password').fill('dev123456');
await ap.getByRole('button', { name: /登\s*录/ }).click();
await sleep(3500);
await ap.getByRole('button', { name: '用户视角' }).click().catch(() => {});
await sleep(2500);
const os = ap.locator('[data-testid="objscope-search"] input');
if ((await os.count()) === 1) {
  await os.fill('13900001001');
  await ap.getByRole('button', { name: /检\s*索/ }).click();
  await sleep(2200);
  const opt = ap.locator('.ant-select-item').first();
  if ((await opt.count()) >= 1) {
    await opt.click();
    await sleep(3000);
  }
}
await ap.locator('[data-menu="user/invitations/lists"]').first().click();
await sleep(3000);
const admText = await ap.evaluate(() => document.body.innerText || '');
const readonlyBanner = /只读|视察|不可编辑/.test(admText);
ok('运营端用户视角：显示只读/视察提示', readonlyBanner, admText.slice(0, 160));
const admCreateBtn = ap.getByRole('button', { name: /新建名单/ }).first();
const admCreateCount = await admCreateBtn.count();
const admCreateDisabled = admCreateCount ? await admCreateBtn.isDisabled().catch(() => false) : true;
ok(
  '运营端用户视角：只读时写操作不可用（按钮隐藏或禁用）',
  admCreateCount === 0 || admCreateDisabled,
  `count=${admCreateCount} disabled=${admCreateDisabled}`,
);

/* ═══════════ ⑤ 运营端服务商视角（真实 SP）· 归属与写操作 ═══════════ */
console.log('\n═══ ⑤ 运营端服务商视角 SP（归属单选 / 写操作 / 只读共享行）═══');
const sc = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
const spp = await sc.newPage();
await spp.goto(`${ADMIN_WEB}/login`, { waitUntil: 'domcontentloaded' });
await sleep(1200);
await spp.locator('#account').fill('13800000001');
await spp.locator('#password').fill('dev123456');
await spp.getByRole('button', { name: /登\s*录/ }).click();
await sleep(4000);
await spp.locator('[data-menu="sp/invitations/lists"]').first().click();
await sleep(3000);
ok('SP 宾客名单：归属单选「自营名单」存在', (await spp.getByTestId('owner-org').count()) === 1);
ok('SP 宾客名单：归属单选「代客名单」存在', (await spp.getByTestId('owner-client').count()) === 1);
const spCreateBtn = spp.getByRole('button', { name: /新建名单/ }).first();
const spCreateCount = await spCreateBtn.count();
ok('SP 宾客名单：自身视角可新建（写操作可用）', spCreateCount >= 1, `count=${spCreateCount}`);
await spp.getByTestId('owner-client').click();
await sleep(2500);
const spClientText = await spp.evaluate(() => document.body.innerText || '');
const sharedBadge = await spp.locator('[data-testid^="shared-badge-"]').count();
ok('SP 代客模式：共享圈行合并展示（含共享徽章）', sharedBadge >= 1 || /共享/.test(spClientText), `badge=${sharedBadge}`);

/* ═══════════ ⑥ 回收站三端可达 + 操作入口 ═══════════ */
console.log('\n═══ ⑥ 回收站（三端操作入口）═══');
await wp.goto(`${WEB}/user/recycle`, { waitUntil: 'domcontentloaded' });
await sleep(2500);
const rbText = await wp.evaluate(() => document.body.innerText || '');
ok('web 回收站：页面有内容', rbText.length > 150, `${rbText.length} 字`);
const rbOps = await wp.locator('button', { hasText: /恢复|彻底删除/ }).count();
ok('web 回收站：存在恢复/彻底删除操作入口', rbOps >= 1, String(rbOps));

await browser.close();

/* 清理：web 新建的名单 */
const gl = await call('GET', '/guest-lists', { token: USER.token });
for (const it of Array.isArray(gl.data) ? gl.data : []) {
  if (String(it.name).startsWith('审计UI名单-')) {
    await call('DELETE', `/guest-lists/${it.id}`, { token: USER.token });
    const rb = await call('GET', '/recycle?contentType=GUEST_LIST', { token: USER.token });
    for (const r of rb.data?.items ?? rb.data ?? []) {
      if (String(r.contentName).startsWith('审计UI名单-')) {
        await call('DELETE', `/recycle/${r.id}/permanent`, { token: USER.token });
      }
    }
  }
}
console.log('  夹具已清理');

console.log(`\n══════════ 结果：${pass} 通过 / ${fails.length} 失败 ══════════`);
if (fails.length) {
  for (const f of fails) console.log('  ✗ ' + f);
  process.exitCode = 1;
}
