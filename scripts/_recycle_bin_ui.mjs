/**
 * 通用回收站 · 浏览器真机 UI 验证（2026-10-23）
 *
 * 覆盖「批量生成」详情页配对记录删除 + 通用回收站前端行为：
 *  ① 配对记录表：「状态」后新增「操作」列，每行删除按钮；
 *  ② DRAFT 删除弹窗：彻底删除警告（无回收站说明、无风险框）；
 *  ③ PAID 删除弹窗：移入回收站说明 + 琥珀色不可逆风险框 + 已购/已渲染人次；
 *     确认后 notice 反馈 + 行从列表消失；
 *  ④ 回收站通用列表：类型徽章（配对记录/宾客名单）+ 过滤 chips 计数；
 *  ⑤ 已付费配对记录彻底删除：风险警示 Modal（费用与重渲染权限不可追溯）→ 确认后条目消失。
 *
 * 用法：node scripts/_recycle_bin_ui.mjs   （web :5173, api :3000 需已启动）
 * 产出：shots/_recycle_bin_ui_*.png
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
    console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + String(extra).slice(0, 300) : ''}`);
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

/* ── 夹具 ── */
const login = await api('POST', '/auth/login', { body: USER });
if (!login.data?.accessToken) throw new Error('login failed');
const token = login.data.accessToken;
const userInfo = login.data.user ?? login.data.userInfo ?? null;
const stamp = Date.now();
const suffix = String(stamp).slice(-8);

const works = await api('GET', '/projects?page=1&size=5', { token });
const templateId = works.data?.items?.[0]?.id || works.data?.data?.[0]?.id || works.data?.[0]?.id;
if (!templateId) throw new Error('no template work available');

const mkList = async (name) => {
  const c = await api('POST', '/guest-lists', { token, body: { name } });
  const listId = c.data?.id;
  await api('POST', `/guest-lists/${listId}/records/batch`, {
    token,
    body: {
      mode: 'append',
      records: [
        { guest_name: '回收甲', gender: 'M', unit: '新疆大学', table_no: '1' },
        { guest_name: '回收乙', gender: 'F', unit: '新疆大学', table_no: '1' },
        { guest_name: '回收丙', gender: 'M', unit: '设计院', table_no: '2' },
        { guest_name: '回收丁', gender: 'F', unit: '设计院', table_no: '2' },
        { guest_name: '回收戊', gender: 'M', unit: '税务局', table_no: '3' },
      ],
    },
  });
  const recs = await api('GET', `/guest-lists/${listId}/records?page=1&size=50`, { token });
  return { listId, recordIds: (recs.data?.records ?? []).map((r) => r.id) };
};
const mkPair = async (listId) => {
  const p = await api('POST', '/invitations/projects', { token, body: { templateId, listId } });
  return p.data;
};

// DRAFT 配对记录（草稿弹窗用例）
const listDraft = await mkList(`UI回收站-草稿名单-${suffix}`);
const pairDraft = await mkPair(listDraft.listId);
// PAID 配对记录（已付费弹窗 + 回收站彻底删除用例）
const listPaid = await mkList(`UI回收站-付费名单-${suffix}`);
const pairPaid = await mkPair(listPaid.listId);
await api('POST', '/invitations/purchase', { token, body: { projectId: pairPaid.id, headcount: 2 } });
await api('POST', `/invitations/projects/${pairPaid.id}/selection`, {
  token,
  body: { listId: listPaid.listId, selectedRecordIds: listPaid.recordIds.slice(0, 2) },
});
// 预置软删名单（回收站列表多类型用例）
const listRecycled = await mkList(`UI回收站-名单-${suffix}`);
await api('DELETE', `/guest-lists/${listRecycled.listId}`, { token });
console.log(`fixtures: pairDraft=${pairDraft.id}(${pairDraft.state}) pairPaid=${pairPaid.id} listRecycled=${listRecycled.listId}`);

/* ── 浏览器 ── */
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('  [pageerror]', e.message));
// window.confirm 一律接受（回收站恢复/非付费彻底删除走原生确认）
page.on('dialog', (d) => d.accept());

await page.addInitScript(
  ([t, u]) => {
    localStorage.setItem('access_token', t);
    if (u) localStorage.setItem('user_info', u);
  },
  [token, userInfo ? JSON.stringify(userInfo) : ''],
);

/* ── ① 配对记录表「操作」列 ── */
await page.goto(`${WEB}/user/invitations/jobs`, { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
const headText = await page.evaluate(() => {
  const ths = [...document.querySelectorAll('table thead th')].map((th) => th.textContent.trim());
  return ths;
});
ok('配对记录表含「状态」与「操作」列', headText.includes('状态') && headText.includes('操作'), JSON.stringify(headText));
const draftBtn = page.getByTestId(`pair-delete-${pairDraft.id}`);
const paidBtn = page.getByTestId(`pair-delete-${pairPaid.id}`);
ok('DRAFT 行删除按钮存在', (await draftBtn.count()) === 1);
ok('PAID 行删除按钮存在', (await paidBtn.count()) === 1);

/* ── ② DRAFT 弹窗（彻底删除警告，无风险框） ── */
await draftBtn.click();
await page.waitForTimeout(500);
const draftDlg = await page.innerText('body');
ok('DRAFT 弹窗标题「彻底删除该配对记录？」', draftDlg.includes('彻底删除该配对记录？'), draftDlg.slice(0, 300));
ok('DRAFT 弹窗说明「尚未进入生成期…不可恢复」', draftDlg.includes('该记录尚未进入生成期，删除后将彻底清除、不可恢复。'));
ok('DRAFT 弹窗无回收站说明（不出现「移入回收站」）', !draftDlg.includes('删除后该记录移入回收站'));
ok('DRAFT 弹窗无风险警示框', (await page.getByTestId('pair-delete-risk').count()) === 0);
await page.screenshot({ path: path.join(OUT, '_recycle_bin_ui_1_pair_delete_draft.png') });
// 取消（点遮罩关闭）
await page.locator('div.fixed.inset-0.z-\\[1360\\]').first().click({ position: { x: 5, y: 5 } });
await page.waitForTimeout(400);
ok('取消后弹窗关闭', (await page.getByTestId('pair-delete-confirm').count()) === 0);
ok('取消后配对记录仍在列表', (await page.getByTestId(`pair-delete-${pairDraft.id}`).count()) === 1);

/* ── ③ PAID 弹窗（回收站说明 + 风险框 + 已购人次） ── */
await paidBtn.click();
await page.waitForTimeout(500);
const paidDlg = await page.innerText('body');
ok('PAID 弹窗标题「删除该配对记录（移入回收站）？」', paidDlg.includes('删除该配对记录（移入回收站）？'), paidDlg.slice(0, 300));
ok('PAID 弹窗回收站说明', paidDlg.includes('删除后该记录移入回收站，可随时恢复；回收站内也可彻底删除。'));
const risk = page.getByTestId('pair-delete-risk');
ok('PAID 弹窗有不可逆风险警示框', (await risk.count()) === 1);
const riskText = (await risk.count()) === 1 ? await risk.innerText() : '';
ok('风险框含「彻底删除…不可追溯与恢复」', riskText.includes('一次性清空该记录的全部批量生成内容') && riskText.includes('无法追溯与恢复'), riskText);
ok('风险框含已购人次（2 人次请柬币）', /已购买\s*2\s*人次请柬币/.test(riskText), riskText);
await page.screenshot({ path: path.join(OUT, '_recycle_bin_ui_2_pair_delete_paid.png') });
// 确认删除
await page.getByTestId('pair-delete-confirm').click();
await page.waitForTimeout(1800);
const noticeText = await page.innerText('body');
ok('确认后出现成功反馈（移入回收站提示）', noticeText.includes('已移入回收站'), noticeText.slice(0, 400));
ok('确认后 PAID 行从配对记录列表消失', (await page.getByTestId(`pair-delete-${pairPaid.id}`).count()) === 0);
ok('DRAFT 行不受影响', (await page.getByTestId(`pair-delete-${pairDraft.id}`).count()) === 1);

/* ── ④ 回收站通用列表 ── */
await page.goto(`${WEB}/user/recycle`, { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
const recBody = await page.innerText('body');
ok('回收站标题与说明', recBody.includes('回收站') && recBody.includes('已删除的内容'));
ok('类型徽章：配对记录', recBody.includes('配对记录'));
ok('类型徽章：宾客名单', recBody.includes('宾客名单'));
const filterAll = page.getByTestId('recycle-filter-all');
const filterPair = page.getByTestId('recycle-filter-PAIR_RECORD');
const filterList = page.getByTestId('recycle-filter-GUEST_LIST');
ok('过滤 chips：全部 / 配对记录 / 宾客名单', (await filterAll.count()) === 1 && (await filterPair.count()) === 1 && (await filterList.count()) === 1);
const pairChipText = (await filterPair.count()) === 1 ? await filterPair.innerText() : '';
ok('配对记录 chip 计数 = 1', /配对记录（1）/.test(pairChipText), pairChipText);
// 表格行：配对记录行的名称为 模板 × 名单
const rowText = await page.evaluate(() => document.querySelector('table tbody')?.innerText ?? '');
ok('配对记录行内容（模板 × 名单 + 已购人次附加信息）', rowText.includes('×'), rowText.slice(0, 300));
await page.screenshot({ path: path.join(OUT, '_recycle_bin_ui_3_recycle_list.png') });

// 过滤：只看配对记录
await filterPair.click();
await page.waitForTimeout(400);
const filtered = await page.evaluate(() => document.querySelector('table tbody')?.innerText ?? '');
ok('过滤「配对记录」后仅剩该类型行', filtered.includes('×') && !filtered.includes('UI回收站-名单'), filtered.slice(0, 300));
await filterAll.click();
await page.waitForTimeout(400);

/* ── ⑤ 已付费配对记录彻底删除：风险 Modal ── */
const purgeBtn = page.getByTestId(`recycle-purge-${(await api('GET', '/recycle', { token })).data.items.find((i) => i.contentType === 'PAIR_RECORD' && i.contentId === pairPaid.id).id}`);
await purgeBtn.click();
await page.waitForTimeout(600);
const purgeModal = await page.innerText('body');
ok('彻底删除弹窗标题「彻底删除已付费的配对记录？」', purgeModal.includes('彻底删除已付费的配对记录？'), purgeModal.slice(0, 300));
ok('彻底删除弹窗说明（一次性清空全部批量生成内容）', purgeModal.includes('将一次性清空该记录的全部批量生成内容'));
const purgeRisk = page.getByTestId('recycle-purge-risk');
ok('彻底删除弹窗有风险警示框', (await purgeRisk.count()) === 1);
const purgeRiskText = (await purgeRisk.count()) === 1 ? await purgeRisk.innerText() : '';
ok('风险框含「已付费用与剩余 5 次重渲染权限均无法追溯与恢复」', purgeRiskText.includes('已付费用与剩余的单条记录 5 次重渲染权限均无法追溯与恢复'), purgeRiskText);
ok('风险框含已购/已渲染人次', /已购买\s*2\s*人次请柬币/.test(purgeRiskText), purgeRiskText);
await page.screenshot({ path: path.join(OUT, '_recycle_bin_ui_4_purge_risk.png') });
await page.getByTestId('recycle-purge-confirm').click();
await page.waitForTimeout(1800);
const afterPurge = await page.innerText('body');
ok('确认彻底删除后条目消失（反馈「已彻底删除」）', afterPurge.includes('已彻底删除'), afterPurge.slice(0, 400));
const recAfter = await api('GET', '/recycle', { token });
ok('API 复核：回收站无该配对记录', !recAfter.data.items.some((i) => i.contentId === pairPaid.id));
const pairGone = await api('GET', `/invitations/projects/${pairPaid.id}`, { token });
ok('API 复核：配对记录源行 404（物理删除）', pairGone.status === 404, pairGone.status);

/* ── 收尾：DRAFT 硬删 + 名单夹具清理 ── */
await page.goto(`${WEB}/user/invitations/jobs`, { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
const draftBtn2 = page.getByTestId(`pair-delete-${pairDraft.id}`);
if ((await draftBtn2.count()) === 1) {
  await draftBtn2.click();
  await page.waitForTimeout(400);
  await page.getByTestId('pair-delete-confirm').click();
  await page.waitForTimeout(1200);
}
for (const l of [listDraft, listPaid]) {
  const rec = await api('GET', '/recycle', { token });
  const it = rec.data.items.find((i) => i.contentType === 'GUEST_LIST' && i.contentId === l.listId);
  if (it) await api('DELETE', `/recycle/${it.id}/permanent`, { token });
  else await api('DELETE', `/guest-lists/${l.listId}`, { token }).catch(() => {});
}
// 预置软删名单：恢复后删（保持库干净）—— 直接彻底删除
{
  const rec = await api('GET', '/recycle', { token });
  const it = rec.data.items.find((i) => i.contentType === 'GUEST_LIST' && i.contentId === listRecycled.listId);
  if (it) await api('DELETE', `/recycle/${it.id}/permanent`, { token });
}

await browser.close();
console.log(`\n=== 结果：${pass} 通过 / ${fail.length} 失败 ===`);
if (fail.length) {
  console.log('失败项：');
  for (const f of fail) console.log('  - ' + f);
}
process.exit(fail.length === 0 ? 0 : 1);
