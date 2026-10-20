#!/usr/bin/env node
/**
 * 社交圈模块 E2E 真机验证（只走 HTTP API，不直连 DB）。
 *
 * 依据《字段架构重构-标准化落地开发规范.md》§4.2 / §4.3 与隔离铁律：
 *   - 归属四件套隔离，查不到 / 越权一律 **404**（不暴露存在与归属）
 *   - 成员状态机 PENDING → JOINED → LEFT / REJECTED
 *   - 发起人内部备注 remark 仅圈主可见
 *
 * 账号：USER 13900001001 / 13900001002（Test123456）。
 * 用法：node scripts/_social_circle_e2e.cjs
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
  if (status !== 200 || !data?.accessToken) throw new Error(`login failed (${status}): ${JSON.stringify(data)}`);
  return data.accessToken;
}

(async () => {
  console.log('\n== 社交圈 E2E ==');
  const t1 = await login(U1);
  const t2 = await login(U2);
  ok('双账号登录', !!t1 && !!t2);

  /* ── 1. 建圈（含显式成员 + 预备用户） ── */
  const created = await req('POST', '/social-circles', {
    token: t1,
    body: {
      name: `E2E亲友团-${Date.now()}`,
      type: 'WEDDING',
      description: '端到端验证圈',
      tags: ['北京', '婚礼'],
      visibility: 'PRIVATE',
      members: [
        { name: '预备用户甲', phone: '13900009999', relation: 'FRIEND' },
      ],
    },
  });
  ok('建圈 200', created.status === 200, created.data);
  const circleId = created.data?.id;
  ok('建圈返回 myRole=CREATOR', created.data?.myRole === 'CREATOR', created.data?.myRole);
  ok('建圈返回 memberCount=2（我 + 预备用户）', created.data?.memberCount === 2, created.data?.memberCount);

  /* ── 2. 列表三分区 ── */
  const list = await req('GET', '/social-circles', { token: t1 });
  ok('列表 200', list.status === 200, list.data);
  const inJoined = (list.data?.joined ?? []).some((c) => c.id === circleId);
  ok('新圈出现在「已加入」', inJoined);
  const inPending = (list.data?.pending ?? []).some((c) => c.id === circleId);
  ok('新圈不出现在「待加入」', !inPending);
  ok('私密圈不出现在他人「可加入」',
    !(list.data?.available ?? []).some((c) => c.id === circleId));

  /* ── 3. 详情 + 成员 + remark 可见性 ── */
  const detail = await req('GET', `/social-circles/${circleId}`, { token: t1 });
  ok('详情 200', detail.status === 200, detail.data);
  const provisional = (detail.data?.members ?? []).find((m) => m.memberName === '预备用户甲');
  ok('预备用户已入成员列表', !!provisional);
  ok('预备用户 userId 为 null', provisional?.userId === null, provisional?.userId);

  const patched = await req('PATCH', `/social-circles/${circleId}/members/${provisional.id}`, {
    token: t1, body: { remark: '内部备注：需短信提醒' },
  });
  ok('圈主可写 remark', patched.status === 200 && patched.data?.remark === '内部备注：需短信提醒', patched.data);
  const memberView = await req('GET', `/social-circles/${circleId}/members`, { token: t1 });
  const remarkSeen = (memberView.data ?? []).find((m) => m.id === provisional.id)?.remark;
  ok('圈主读成员可见 remark', remarkSeen === '内部备注：需短信提醒', remarkSeen);

  /* ── 4. 越权隔离：他人访问 → 404 ── */
  const otherDetail = await req('GET', `/social-circles/${circleId}`, { token: t2 });
  ok('他人访问私密圈 → 404', otherDetail.status === 404, otherDetail.status);
  const otherUpdate = await req('PATCH', `/social-circles/${circleId}`, { token: t2, body: { name: '篡改' } });
  ok('他人改圈 → 404', otherUpdate.status === 404, otherUpdate.status);
  const otherMembers = await req('POST', `/social-circles/${circleId}/members`, {
    token: t2, body: { members: [{ name: '越权插入' }] },
  });
  ok('他人加成员 → 404', otherMembers.status === 404, otherMembers.status);
  const afterName = (await req('GET', `/social-circles/${circleId}`, { token: t1 })).data?.circle?.name;
  ok('圈名未被篡改', afterName === created.data?.name, afterName);

  /* ── 5. 成员状态机：加入 → 退出 ── */
  const u2me = await req('GET', '/auth/me', { token: t2 });
  const myId2 = u2me.data?.id ?? u2me.data?.user?.id;
  const addU2 = await req('POST', `/social-circles/${circleId}/members`, {
    token: t1, body: { members: [{ userId: myId2, relation: 'CLASSMATE' }] },
  });
  ok('添加平台用户成员', addU2.status === 200 && addU2.data?.added === 1, addU2.data);

  const beforeJoin = await req('GET', `/social-circles/${circleId}`, { token: t2 });
  // PENDING（待加入）成员**应当**能读详情——否则无法在「我的社交圈」里接受/拒绝邀请。
  ok('待加入成员可读详情（为了接受/拒绝）', beforeJoin.status === 200, beforeJoin.status);

  const joined = await req('POST', `/social-circles/${circleId}/join`, { token: t2 });
  ok('接受邀请 → JOINED', joined.status === 200 && joined.data?.status === 'JOINED', joined.data);
  const afterJoinDetail = await req('GET', `/social-circles/${circleId}`, { token: t2 });
  ok('JOINED 后可读详情', afterJoinDetail.status === 200, afterJoinDetail.status);
  ok('成员端读不到 remark（被滤除）',
    !(afterJoinDetail.data?.members ?? []).some((m) => m.remark !== undefined),
    afterJoinDetail.data?.members?.filter((m) => m.remark !== undefined).length);

  const left = await req('POST', `/social-circles/${circleId}/leave`, { token: t2 });
  ok('退出 → LEFT', left.status === 200 && left.data?.status === 'LEFT', left.data);
  const afterLeave = await req('GET', `/social-circles/${circleId}`, { token: t2 });
  ok('退出后不可读详情 → 404', afterLeave.status === 404, afterLeave.status);

  /* ── 6. 从既有圈重组建圈 ── */
  const recreated = await req('POST', '/social-circles', {
    token: t1,
    body: { name: `E2E重组圈-${Date.now()}`, sourceCircleId: circleId, type: 'CLASSMATE' },
  });
  ok('从既有圈重组 200', recreated.status === 200, recreated.data);
  const reDetail = await req('GET', `/social-circles/${recreated.data.id}`, { token: t1 });
  const hasProvisionalCopy = (reDetail.data?.members ?? []).some((m) => m.memberName === '预备用户甲');
  ok('重组圈继承了既有圈人员（JOINED + PENDING）', hasProvisionalCopy, reDetail.data?.members?.map((m) => m.memberName));
  const stranger = await req('GET', `/social-circles/${recreated.data.id}`, { token: t2 });
  ok('与本圈无任何关系的用户 → 404', stranger.status === 404, stranger.status);

  /* ── 7. 共享圈 + 推荐 ── */
  const shared = await req('PATCH', `/social-circles/${circleId}`, { token: t1, body: { visibility: 'SHARED' } });
  ok('改为共享可见', shared.status === 200 && shared.data?.visibility === 'SHARED', shared.data?.visibility);
  const list2 = await req('GET', '/social-circles', { token: t2 });
  const inAvailable = (list2.data?.available ?? []).some((c) => c.id === circleId);
  ok('共享圈出现在他人「可加入」', inAvailable);
  const rec = await req('GET', '/social-circles/recommend', { token: t2 });
  ok('推荐接口 200', rec.status === 200 && Array.isArray(rec.data), rec.data);

  /* ── 8. 参数校验 ── */
  const badVis = await req('POST', '/social-circles', { token: t1, body: { name: '坏圈', visibility: 'EVERYONE' } });
  ok('非法 visibility → 400', badVis.status === 400 && badVis.data?.code === 'INVALID_PARAMS', badVis.data);
  const badType = await req('POST', '/social-circles', { token: t1, body: { name: '坏圈', type: 'WEDDING2' } });
  ok('非法 type → 400', badType.status === 400, badType.data);
  const noName = await req('POST', '/social-circles', { token: t1, body: { name: '   ' } });
  ok('空名称 → 400', noName.status === 400, noName.data);

  /* ── 9. 归档 / 软删 ── */
  const archived = await req('POST', `/social-circles/${circleId}/archive`, { token: t1 });
  ok('归档 200', archived.status === 200 && !!archived.data?.archivedAt, archived.data);
  const list3 = await req('GET', '/social-circles', { token: t1 });
  ok('归档后不在「已加入」', !(list3.data?.joined ?? []).some((c) => c.id === circleId));
  const unarchived = await req('POST', `/social-circles/${circleId}/unarchive`, { token: t1 });
  ok('取消归档 200', unarchived.status === 200 && unarchived.data?.archivedAt === null, unarchived.data);

  const deleted = await req('DELETE', `/social-circles/${circleId}`, { token: t1 });
  ok('软删 200', deleted.status === 200, deleted.data);
  const afterDelete = await req('GET', `/social-circles/${circleId}`, { token: t1 });
  ok('软删后 → 404', afterDelete.status === 404, afterDelete.status);
  // 清理重组圈
  await req('DELETE', `/social-circles/${recreated.data.id}`, { token: t1 });

  /* ── 10. 未登录 → 401 ── */
  const noAuth = await req('GET', '/social-circles');
  ok('未登录 → 401', noAuth.status === 401, noAuth.status);

  console.log(`\n== 结果：PASS ${pass} / FAIL ${fail} ==\n`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error('E2E 异常：', e); process.exit(1); });
