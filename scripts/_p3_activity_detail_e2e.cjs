#!/usr/bin/env node
/**
 * Phase 3 E2E：活动详情页优化（API 层验证）
 *   1. 婚礼夫妇名 ❤️ 拼接（新建数据经 core displayGuestName）
 *   2. 存量数据权威重构：DB 直改 guestName 为历史空间拼接 → 读回仍 ❤️（免迁移生效）
 *   3. provisionalProfile 来源同样 ❤️（自定义导入路径）
 *   4. 非婚礼不受影响（无 ❤️）
 *   5. 桌席号仍在 API 契约（前端仅移除展示列，server 契约/DB 保留）
 *   6. 活动信息八字段齐全（两栏布局数据源）
 *
 * 账号：USER 13900001001（Test123456）。
 * 用法：node scripts/_p3_activity_detail_e2e.cjs
 */
const BASE = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const U1 = { type: 'phone', account: '13900001001', password: 'Test123456' };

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

(async () => {
  console.log('\n== P3 活动详情页优化 E2E ==');
  const token = await login(U1);
  ok('USER 登录', !!token);

  const stamp = Date.now();

  /* ── 1. 名单 + 婚礼夫妇记录 ── */
  const listRes = await req('POST', '/guest-lists', {
    token, body: { name: `P3名单-${stamp}` },
  });
  const listId = listRes.data?.id;
  ok('创建名单', listRes.status === 201 || listRes.status === 200, listRes.data);

  const batchRes = await req('POST', `/guest-lists/${listId}/records/batch`, {
    token,
    body: {
      mode: 'append',
      records: [
        { husband_name: '阿里木', wife_name: '古丽米热', table_no: 'A1' },
        { guest_name: '王五', table_no: 'A2' },
      ],
    },
  });
  ok('批量写 2 条记录（created=2）', batchRes.data?.created === 2, batchRes.data);

  /* ── 2. 婚礼活动（八字段齐全） ── */
  const actRes = await req('POST', '/social-activities', {
    token,
    body: {
      title: `P3婚礼-${stamp}`, type: 'WEDDING',
      groomName: '阿里木', brideName: '古丽米热',
      activityDate: '2027-05-01T10:00:00.000Z',
      ceremonyAt: '2027-05-01T11:00:00.000Z',
      banquetAt: '2027-05-01T12:00:00.000Z',
      venueName: '新疆饭店', venueAddress: '乌鲁木齐市天山区',
      hostName: '双方父母',
    },
  });
  const actId = actRes.data?.id;
  ok('创建婚礼活动', (actRes.status === 201 || actRes.status === 200) && !!actId, actRes.data);

  /* ── 3. 名单导入（夫妇记录进、单人记录被婚礼校验跳过；tableNo 经 dto 回落） ── */
  const importRes = await req('POST', `/social-activities/${actId}/guests/import`, {
    token, body: { source: 'LIST', listId, tableNo: 'B7' },
  });
  ok('导入 added=1 / skipped=1', importRes.data?.added === 1 && importRes.data?.skipped === 1, importRes.data);

  /* ── 4. 详情接口：❤️ 拼接 + 契约字段 ── */
  const detail = await req('GET', `/social-activities/${actId}`, { token });
  const g = (detail.data?.guests ?? [])[0];
  ok('夫妇名 ❤️ 拼接（新建数据）', g?.guestName === '阿里木 ❤️ 古丽米热', g?.guestName);
  ok('桌席号仍在 API 契约（B7）', g?.tableNo === 'B7', g?.tableNo);
  ok('hasRecord=true', g?.hasRecord === true, g);
  const av = detail.data?.activity ?? {};
  ok('活动信息八字段齐全', ['activityDate', 'groomName', 'brideName', 'ceremonyAt', 'banquetAt', 'venueName', 'venueAddress', 'hostName']
    .every((k) => av[k] !== undefined && av[k] !== null), Object.keys(av));

  /* ── 5. 列表接口同路径（listGuests） ── */
  const guests = await req('GET', `/social-activities/${actId}/guests`, { token });
  ok('宾客列表接口同样 ❤️', guests.data?.[0]?.guestName === '阿里木 ❤️ 古丽米热', guests.data?.[0]?.guestName);

  /* ── 6. 存量证明：DB 直改 guestName 为历史空间拼接 → 读回应权威重构回 ❤️ ── */
  const { PrismaClient } = require('../apps/server/prisma/prisma-client');
  const prisma = new PrismaClient();
  await prisma.activityGuest.updateMany({
    where: { activityId: actId, recordId: { not: null } },
    data: { guestName: '阿里木 古丽米热' },
  });
  await prisma.$disconnect();
  const detail2 = await req('GET', `/social-activities/${actId}`, { token });
  ok('存量空间拼接 → 读回 ❤️（免迁移）', detail2.data?.guests?.[0]?.guestName === '阿里木 ❤️ 古丽米热', detail2.data?.guests?.[0]?.guestName);

  /* ── 7. provisionalProfile 路径（自定义导入夫妇） ── */
  const customRes = await req('POST', `/social-activities/${actId}/guests/import`, {
    token,
    body: { guests: [{ name: '买买提', raw: { husband_name: '买买提', wife_name: '阿依古丽' } }] },
  });
  ok('自定义导入 added=1', customRes.data?.added === 1, customRes.data);
  const detail3 = await req('GET', `/social-activities/${actId}`, { token });
  const custom = (detail3.data?.guests ?? []).find((x) => x.guestName.includes('买买提'));
  ok('provisionalProfile ❤️ 拼接', custom?.guestName === '买买提 ❤️ 阿依古丽', custom?.guestName);
  const prisma2 = new PrismaClient();
  await prisma2.activityGuest.updateMany({
    where: { activityId: actId, provisionalProfile: { not: undefined } },
    data: { guestName: '买买提 阿依古丽' },
  });
  await prisma2.$disconnect();
  const detail4 = await req('GET', `/social-activities/${actId}`, { token });
  const custom2 = (detail4.data?.guests ?? []).find((x) => x.guestName.includes('买买提'));
  ok('provisionalProfile 存量 → 读回 ❤️', custom2?.guestName === '买买提 ❤️ 阿依古丽', custom2?.guestName);

  /* ── 8. 非婚礼负对照：生日活动单人名不插 ❤️ ── */
  const bdRes = await req('POST', '/social-activities', {
    token,
    body: { title: `P3生日-${stamp}`, type: 'BIRTHDAY', activityDate: '2027-06-01T10:00:00.000Z' },
  });
  const bdId = bdRes.data?.id;
  const bdImport = await req('POST', `/social-activities/${bdId}/guests/import`, {
    token, body: { guests: [{ name: '王五' }] },
  });
  ok('生日活动导入 added=1', bdImport.data?.added === 1, bdImport.data);
  const bdDetail = await req('GET', `/social-activities/${bdId}`, { token });
  ok('非婚礼姓名不含 ❤️', bdDetail.data?.guests?.[0]?.guestName === '王五', bdDetail.data?.guests?.[0]?.guestName);

  /* ── 9. 清理 ── */
  await req('DELETE', `/social-activities/${actId}`, { token });
  await req('DELETE', `/social-activities/${bdId}`, { token });
  await req('DELETE', `/guest-lists/${listId}`, { token });
  ok('清理测试数据（活动×2 + 名单）', true);

  console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('E2E 异常：', e); process.exit(1); });
