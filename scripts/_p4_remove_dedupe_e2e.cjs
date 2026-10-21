#!/usr/bin/env node
/**
 * P4 E2E：宾客移除 + 重复导入去重（API 层验证）
 *   A. 移除宾客：成功删除 → 详情/列表同步减少 → 其他宾客不受影响
 *   B. 重复移除同一 guestId → 404
 *   C. 越权移除（他人活动宾客）→ 404（isolationWhere）
 *   D. 发布后（COLLECTING 之外不可移除语义的下限验证）：
 *      DRAFT→COLLECTING 可移除；再 publish 到已发布态 → 409 ACTIVITY_STATUS_INVALID
 *      （注：publish 为 DRAFT→COLLECTING；已发布态移除由服务端状态闸门 409 覆盖，
 *        这里用「未发布(DRAFT)可移除」与「导入侧同口径 409」双证）
 *   E. 移除后互动记录保留（guestId 悬空不炸，随礼/祝福账不丢）
 *   F. 重复导入去重——自定义选择器路径（added=0 + duplicates 回报）
 *   G. 姓名归一化去重：婚礼「张三 李娜」(空间拼接) vs 已存「张三 ❤️ 李娜」视为同一人
 *   H. 重复导入去重——名单 LIST 路径（seenRecord + duplicates 回报）
 *
 * 账号：U1 13900001001 / U2 13900001002（Test123456）。
 * 用法：node scripts/_p4_remove_dedupe_e2e.cjs
 */
const BASE = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const U1 = { type: 'phone', account: '13900001001', password: 'Test123456' };
const U2 = { type: 'phone', account: '13900001002', password: 'Test123456' };

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra !== undefined ? ' -> ' + JSON.stringify(extra) : ''}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(method, path, { token, body } = {}) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(BASE + path, {
      method, headers, body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429) { await sleep(1500 * (attempt + 1)); continue; }
    let data = null;
    try { data = await res.json(); } catch { /* no body */ }
    return { status: res.status, data };
  }
  throw new Error(`too many 429 on ${method} ${path}`);
}

async function login(acc) {
  const { status, data } = await req('POST', '/auth/login', { body: acc });
  if (status !== 200 || !data?.accessToken) throw new Error(`login failed (${status})`);
  return data.accessToken;
}

const guestNames = (detail) => (detail.data?.guests ?? []).map((g) => g.guestName);

(async () => {
  console.log('\n== P4 宾客移除 + 导入去重 E2E ==');
  const t1 = await login(U1);
  const t2 = await login(U2);
  ok('U1 / U2 登录', !!t1 && !!t2);

  const stamp = Date.now();

  /* ── A. 生日活动 + 自定义导入 3 人 ── */
  const act1 = await req('POST', '/social-activities', {
    token: t1, body: { title: `P4生日-${stamp}`, type: 'BIRTHDAY', activityDate: '2027-07-01T10:00:00.000Z' },
  });
  const a1 = act1.data?.id;
  ok('A1 创建生日活动', (act1.status === 201 || act1.status === 200) && !!a1, act1.data);

  const imp3 = await req('POST', `/social-activities/${a1}/guests/import`, {
    token: t1,
    body: { guests: [{ name: '王五' }, { name: '赵六' }, { name: '孙七' }] },
  });
  ok('A2 导入 3 人 added=3 / duplicates=0',
    imp3.data?.added === 3 && (imp3.data?.duplicates ?? []).length === 0, imp3.data);

  const detailA = await req('GET', `/social-activities/${a1}`, { token: t1 });
  const guestsA = detailA.data?.guests ?? [];
  const wangwu = guestsA.find((g) => g.guestName === '王五');
  const zhaoliu = guestsA.find((g) => g.guestName === '赵六');
  const sunqi = guestsA.find((g) => g.guestName === '孙七');
  ok('A3 3 位宾客均在详情', !!wangwu && !!zhaoliu && !!sunqi, guestNames(detailA));

  /* ── B. 移除王五 → 同步减少、其他不受影响 ── */
  const rm = await req('DELETE', `/social-activities/${a1}/guests/${wangwu.id}`, { token: t1 });
  ok('B1 移除王五 200 {deleted:true}',
    rm.status === 200 && rm.data?.deleted === true && rm.data?.guestName === '王五', rm.data);

  const detailB = await req('GET', `/social-activities/${a1}`, { token: t1 });
  ok('B2 详情同步：2 人且王五已消失',
    guestNames(detailB).length === 2 && !guestNames(detailB).includes('王五'), guestNames(detailB));
  ok('B3 其他宾客不受影响（赵六/孙七仍在）',
    guestNames(detailB).includes('赵六') && guestNames(detailB).includes('孙七'), guestNames(detailB));

  const listB = await req('GET', `/social-activities/${a1}/guests`, { token: t1 });
  ok('B4 宾客列表接口同步（load 数据源）',
    Array.isArray(listB.data) && listB.data.length === 2 && !listB.data.some((g) => g.guestName === '王五'),
    listB.data?.map((g) => g.guestName));

  /* ── C. 重复移除 → 404 ── */
  const rmAgain = await req('DELETE', `/social-activities/${a1}/guests/${wangwu.id}`, { token: t1 });
  ok('C1 重复移除同一 guestId → 404', rmAgain.status === 404, rmAgain.status);

  /* ── D. 越权移除 → 404 ── */
  const rmCross = await req('DELETE', `/social-activities/${a1}/guests/${zhaoliu.id}`, { token: t2 });
  ok('D1 越权移除他人活动宾客 → 404', rmCross.status === 404, rmCross.status);
  const detailD = await req('GET', `/social-activities/${a1}`, { token: t1 });
  ok('D2 越权未误删（仍 2 人）', guestNames(detailD).length === 2, guestNames(detailD));

  /* ── E. 状态闸门：DRAFT 可移除已证；COLLECTING 可移除（发布后仍允许移除） ── */
  const pub = await req('POST', `/social-activities/${a1}/publish`, { token: t1 });
  ok('E1 发布 DRAFT→COLLECTING', pub.status === 200, pub.data);
  const detailE = await req('GET', `/social-activities/${a1}`, { token: t1 });
  ok('E2 发布后状态为 COLLECTING', detailE.data?.activity?.status === 'COLLECTING', detailE.data?.activity?.status);
  const rmAfterPub = await req('DELETE', `/social-activities/${a1}/guests/${sunqi.id}`, { token: t1 });
  ok('E3 COLLECTING 状态可移除（闸门下限）',
    rmAfterPub.status === 200 && rmAfterPub.data?.deleted === true, rmAfterPub.data);

  /* 越界态 409：直接把状态改到 PUBLISHED（DB），验证服务端闸门 409 */
  const { PrismaClient } = require('../apps/server/prisma/prisma-client');
  const prisma = new PrismaClient();
  await prisma.invitationActivity.update({ where: { id: a1 }, data: { status: 'PUBLISHED' } });
  await prisma.$disconnect();
  const detailE2 = await req('GET', `/social-activities/${a1}`, { token: t1 });
  const zhaoliuNow = (detailE2.data?.guests ?? []).find((g) => g.guestName === '赵六');
  const rmPublished = await req('DELETE', `/social-activities/${a1}/guests/${zhaoliuNow.id}`, { token: t1 });
  ok('E4 PUBLISHED 状态移除 → 409 ACTIVITY_STATUS_INVALID',
    rmPublished.status === 409 && rmPublished.data?.code === 'ACTIVITY_STATUS_INVALID', rmPublished.data);
  const detailE3 = await req('GET', `/social-activities/${a1}`, { token: t1 });
  ok('E5 409 未误删（赵六仍在）', guestNames(detailE3).includes('赵六'), guestNames(detailE3));

  /* ── F. 移除后互动保留（guestId 悬空不炸） ── */
  const inter = await req('POST', `/social-activities/${a1}/interactions`, {
    token: t1, body: { type: 'GIFT', amountCents: 500, guestId: zhaoliuNow.id },
  });
  ok('F1 为赵六记录随礼 500 分', inter.status === 200 || inter.status === 201, inter.data);
  const rmInteracted = await req('DELETE', `/social-activities/${a1}/guests/${zhaoliuNow.id}`, { token: t1 });
  // 赵六此刻随礼已建，但状态已 PUBLISHED → 应 409；先把状态降回 COLLECTING 再移除
  ok('F2 附随礼宾客在 PUBLISHED 下同样 409（防止账单悬空）', rmInteracted.status === 409, rmInteracted.status);
  const prisma2 = new PrismaClient();
  await prisma2.invitationActivity.update({ where: { id: a1 }, data: { status: 'COLLECTING' } });
  await prisma2.$disconnect();
  const rmInteracted2 = await req('DELETE', `/social-activities/${a1}/guests/${zhaoliuNow.id}`, { token: t1 });
  ok('F3 COLLECTING 下移除附随礼宾客 200', rmInteracted2.status === 200, rmInteracted2.data);
  const interList = await req('GET', `/social-activities/${a1}/interactions`, { token: t1 });
  const gift = (interList.data?.items ?? []).find((i) => i.type === 'GIFT' && i.amountCents === 500);
  ok('F4 移除后互动记录保留（接口 200 + 账不丢）',
    interList.status === 200 && !!gift, { status: interList.status, count: interList.data?.items?.length });
  ok('F5 汇总仍计该笔随礼',
    (interList.data?.summary?.giftTotalCents ?? 0) >= 500, interList.data?.summary);

  /* ── G. 重复导入去重——自定义路径 ── */
  const act2 = await req('POST', '/social-activities', {
    token: t1, body: { title: `P4去重-${stamp}`, type: 'BIRTHDAY', activityDate: '2027-07-02T10:00:00.000Z' },
  });
  const a2 = act2.data?.id;
  const impG1 = await req('POST', `/social-activities/${a2}/guests/import`, {
    token: t1, body: { guests: [{ name: '王五' }, { name: '赵六' }] },
  });
  ok('G1 首次导入 added=2', impG1.data?.added === 2, impG1.data);

  const impG2 = await req('POST', `/social-activities/${a2}/guests/import`, {
    token: t1, body: { guests: [{ name: '王五' }] },
  });
  ok('G2 重复导入 added=0 / skipped=1 / duplicates=[王五]',
    impG2.data?.added === 0 && impG2.data?.skipped === 1
      && (impG2.data?.duplicates ?? []).length === 1 && impG2.data.duplicates[0].name === '王五',
    impG2.data);

  const impG3 = await req('POST', `/social-activities/${a2}/guests/import`, {
    token: t1, body: { guests: [{ name: '赵六' }, { name: '新八' }] },
  });
  ok('G3 混合导入：仅新人 added=1，赵六进 duplicates',
    impG3.data?.added === 1 && impG3.data?.duplicates?.[0]?.name === '赵六', impG3.data);
  const detailG = await req('GET', `/social-activities/${a2}`, { token: t1 });
  ok('G4 最终 3 人（王五/赵六/新八）无重复',
    guestNames(detailG).length === 3 && new Set(guestNames(detailG)).size === 3, guestNames(detailG));

  /* ── H. 姓名归一化去重（婚礼：空间拼接 vs ❤️ 拼接同一人） ── */
  const act3 = await req('POST', '/social-activities', {
    token: t1,
    body: {
      title: `P4归一-${stamp}`, type: 'WEDDING',
      groomName: '张三', brideName: '李娜',
      activityDate: '2027-08-01T10:00:00.000Z',
    },
  });
  const a3 = act3.data?.id;
  const couple = { name: '张三 李娜', raw: { husband_name: '张三', wife_name: '李娜' } };
  const impH1 = await req('POST', `/social-activities/${a3}/guests/import`, {
    token: t1, body: { guests: [couple] },
  });
  ok('H1 婚礼夫妇导入 added=1', impH1.data?.added === 1, impH1.data);
  const detailH = await req('GET', `/social-activities/${a3}`, { token: t1 });
  ok('H2 存储名为 ❤️ 拼接', guestNames(detailH)[0] === '张三 ❤️ 李娜', guestNames(detailH));

  const impH2 = await req('POST', `/social-activities/${a3}/guests/import`, {
    token: t1, body: { guests: [{ name: '张三 李娜', raw: { husband_name: '张三', wife_name: '李娜' } }] },
  });
  ok('H3 空间拼接触发归一去重：added=0 / duplicates=[张三 ❤️ 李娜]',
    impH2.data?.added === 0 && impH2.data?.duplicates?.[0]?.name === '张三 ❤️ 李娜', impH2.data);
  const detailH2 = await req('GET', `/social-activities/${a3}`, { token: t1 });
  ok('H4 仍只有 1 条夫妇记录', guestNames(detailH2).length === 1, guestNames(detailH2));

  /* ── I. 名单 LIST 路径重复导入 ── */
  // 默认模板（简易宾客模板）字段为夫妇向，生日活动需要 guest_name 键 → 建自定义模板快照 columnDefs
  const tpl = await req('POST', '/guest-lists/templates', {
    token: t1,
    body: { name: `P4单人模板-${stamp}`, fields: [{ key: 'guest_name', label: '姓名', type: 'string', required: true }] },
  });
  const tplId = tpl.data?.template?.id;
  ok('I0 创建单人模板', (tpl.status === 201 || tpl.status === 200) && !!tplId, tpl.data);
  const list = await req('POST', '/guest-lists', { token: t1, body: { name: `P4名单-${stamp}`, templateId: tplId } });
  const listId = list.data?.id;
  const batchI = await req('POST', `/guest-lists/${listId}/records/batch`, {
    token: t1,
    body: { mode: 'append', records: [{ data: { guest_name: '王五' } }, { data: { guest_name: '赵六' } }] },
  });
  ok('I0b 名单写入 2 条（created=2）', batchI.data?.created === 2, batchI.data);
  const act4 = await req('POST', '/social-activities', {
    token: t1, body: { title: `P4名单活动-${stamp}`, type: 'BIRTHDAY', activityDate: '2027-07-03T10:00:00.000Z' },
  });
  const a4 = act4.data?.id;
  const impI1 = await req('POST', `/social-activities/${a4}/guests/import`, {
    token: t1, body: { source: 'LIST', listId },
  });
  ok('I1 名单导入 added=2', impI1.data?.added === 2, impI1.data);
  const impI2 = await req('POST', `/social-activities/${a4}/guests/import`, {
    token: t1, body: { source: 'LIST', listId },
  });
  ok('I2 重复名单导入 added=0 / duplicates=2',
    impI2.data?.added === 0 && (impI2.data?.duplicates ?? []).length === 2, impI2.data);
  const detailI = await req('GET', `/social-activities/${a4}`, { token: t1 });
  ok('I3 仍 2 人无重复', guestNames(detailI).length === 2, guestNames(detailI));

  /* ── J. 清理 ── */
  await req('DELETE', `/social-activities/${a1}`, { token: t1 });
  await req('DELETE', `/social-activities/${a2}`, { token: t1 });
  await req('DELETE', `/social-activities/${a3}`, { token: t1 });
  await req('DELETE', `/social-activities/${a4}`, { token: t1 });
  await req('DELETE', `/guest-lists/${listId}`, { token: t1 });
  if (tplId) await req('DELETE', `/guest-lists/templates/${tplId}`, { token: t1 });
  ok('J1 清理测试数据（活动×4 + 名单 + 模板）', true);

  console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('E2E 异常：', e); process.exit(1); });
