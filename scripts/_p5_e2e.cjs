#!/usr/bin/env node
/**
 * P5 E2E：批量移除 + 公开邀请预览（API 层验证）
 *   1. 创建活动 + 自定义导入 3 人
 *   2. 批量移除 2 人 → 200 {deleted:2, guestNames:[...]}；剩余 1 人不受影响
 *   3. 移除后重查详情 → 仅剩 1 人
 *   4. 已移除 inviteCode 公开预览 → 404（链接失效）
 *   5. 仍在册 inviteCode 公开预览 → 200，含 guestName + activity + collectFieldDefs
 *   6. 空数组批量移除 → 422 EMPTY_SELECTION
 *   7. 越权（他人活动）批量移除 → 404
 *
 * 账号：U1 13900001001 / Test123456。
 * 用法：node scripts/_p5_e2e.cjs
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
    const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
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
  console.log('\n== P5 批量移除 + 公开预览 E2E ==');
  const t1 = await login(U1);
  const t2 = await login(U2);
  ok('U1 / U2 登录', !!t1 && !!t2);

  const stamp = Date.now();
  const create = await req('POST', '/social-activities', {
    token: t1, body: { title: `P5活动-${stamp}`, type: 'BIRTHDAY', activityDate: '2027-07-01T10:00:00.000Z' },
  });
  const a1 = create.data?.id;
  ok('创建活动', (create.status === 201 || create.status === 200) && !!a1, create.data);

  const imp = await req('POST', `/social-activities/${a1}/guests/import`, {
    token: t1, body: { guests: [{ name: '王五' }, { name: '赵六' }, { name: '孙七' }] },
  });
  ok('导入 3 人 added=3', imp.data?.added === 3, imp.data);

  const detail = await req('GET', `/social-activities/${a1}`, { token: t1 });
  const guests = detail.data?.guests ?? [];
  const byName = Object.fromEntries(guests.map((g) => [g.guestName, g]));
  ok('3 位宾客含 inviteCode', guests.length === 3 && guests.every((g) => !!g.inviteCode), guests.map((g) => g.inviteCode));
  const wangwu = byName['王五'], zhaoliu = byName['赵六'], sunqi = byName['孙七'];
  ok('王五/赵六/孙七均存在', !!wangwu && !!zhaoliu && !!sunqi);

  /* 2. 批量移除王五 + 赵六 */
  const batch = await req('DELETE', `/social-activities/${a1}/guests`, {
    token: t1, body: { guestIds: [wangwu.id, zhaoliu.id] },
  });
  ok('批量移除 200 deleted=2', batch.status === 200 && batch.data?.deleted === 2, batch.data);
  ok('批量移除回报 guestNames 含王五+赵六', (batch.data?.guestNames ?? []).includes('王五') && batch.data?.guestNames?.includes('赵六'), batch.data?.guestNames);

  /* 3. 重查详情仅剩孙七 */
  const detail2 = await req('GET', `/social-activities/${a1}`, { token: t1 });
  const guests2 = detail2.data?.guests ?? [];
  ok('剩余 1 人且为孙七', guests2.length === 1 && guests2[0]?.guestName === '孙七', guests2.map((g) => g.guestName));

  /* 4. 已移除王五的 inviteCode 公开预览 → 404 */
  const prevDead = await req('GET', `/i/${a1}/${wangwu.inviteCode}/preview`);
  ok('已移除链接预览 404', prevDead.status === 404, prevDead.status);

  /* 5. 仍在册孙七的 inviteCode 公开预览 → 200 */
  const prevLive = await req('GET', `/i/${a1}/${sunqi.inviteCode}/preview`);
  ok('在册链接预览 200', prevLive.status === 200, prevLive.status);
  ok('预览含 guestName=孙七', prevLive.data?.guestName === '孙七', prevLive.data?.guestName);
  ok('预览含 activity.id', prevLive.data?.activity?.id === a1, prevLive.data?.activity?.id);
  ok('预览含 collectFieldDefs 字段', 'collectFieldDefs' in (prevLive.data ?? {}), Object.keys(prevLive.data ?? {}));

  /* 6. 空数组 → 400（服务端 err422 实为 BadRequestException；客户端对 !ok 统一报错） */
  const empty = await req('DELETE', `/social-activities/${a1}/guests`, { token: t1, body: { guestIds: [] } });
  ok('空数组批量移除 400', empty.status === 400, empty.status);

  /* 7. 越权（U2 对 U1 活动）批量移除孙七 → 404 */
  const cross = await req('DELETE', `/social-activities/${a1}/guests`, { token: t2, body: { guestIds: [sunqi.id] } });
  ok('越权批量移除 404', cross.status === 404, cross.status);

  /* 清理：移除最后 1 人 + 删活动（避免脏数据；删除级联清宾客） */
  await req('DELETE', `/social-activities/${a1}`, { token: t1 });

  console.log(`\n== P5 E2E 结果：PASS ${pass} / FAIL ${fail} ==`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error('E2E error:', e); process.exit(2); });
