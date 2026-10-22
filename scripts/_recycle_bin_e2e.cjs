#!/usr/bin/env node
/**
 * 通用回收站 E2E 验证（2026-10-23）
 *
 * 覆盖「批量生成」配对记录删除 + 通用回收站全链路：
 *  A. 配对记录 DRAFT：DELETE /api/invitations/projects/:id → mode=purged（物理删，不入站）
 *  B. 配对记录 PAID：DELETE → mode=recycled（软删入站，meta 计费快照）
 *     - 列表不可见；回收站可见（PAIR_RECORD）
 *     - 回收站恢复 → 列表复现
 *     - 回收站彻底删除 → 物理消失（jobs/snapshot/selection/project 四表清空）
 *  C. 宾客名单：软删入站 → 恢复 → 彻底删除（记录 FK 级联清空）
 *  D. 请柬作品：软删入站 → 恢复 → 彻底删除
 *  E. 社交圈（回归）：软删入站 → 恢复 → 彻底删除（走通用端点）
 *  F. 作用域隔离：他人条目 restore/purge → 404；他人列表不含本人条目
 *  G. ADMIN subject 监督窗口：以 Alice 身份可见其回收站条目并恢复
 *
 * 夹具自建自清。账号：USER alice 13900001001 / USER bob 13900001002 / ADMIN 13800000002，密码 Test123456 / dev123456
 * 跑法：node scripts/_recycle_bin_e2e.cjs（依赖 :3000 已起且为最新 dist）
 */
const BASE = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const ALICE = { type: 'phone', account: '13900001001', password: 'Test123456' };
const BOB = { type: 'phone', account: '13900001002', password: 'Test123456' };
const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };

let pass = 0;
let fail = 0;
const ok = (name, cond, extra) => {
  if (cond) {
    pass += 1;
    console.log(`  ✅ ${name}`);
  } else {
    fail += 1;
    console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + JSON.stringify(extra).slice(0, 300) : ''}`);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(method, path, { token, body, query } = {}) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const qs = query ? '?' + new URLSearchParams(query).toString() : '';
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(BASE + path + qs, { method, headers, body: body ? JSON.stringify(body) : undefined });
    if (res.status === 429) {
      await sleep(1500 * (attempt + 1));
      continue;
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* no body */
    }
    return { status: res.status, data };
  }
  throw new Error(`rate-limited: ${method} ${path}`);
}

async function login(acc) {
  const { status, data } = await req('POST', '/auth/login', { body: acc });
  if (status !== 200 || !(data?.accessToken || data?.token)) throw new Error(`login failed (${status}): ${JSON.stringify(data)}`);
  return data.accessToken || data.token;
}

/** 建宾客名单 + 5 条记录，返回 { listId, recordIds } */
async function makeList(token, name) {
  const c = await req('POST', '/guest-lists', { token, body: { name } });
  if (c.status !== 201 || !c.data?.id) throw new Error(`list fixture failed: ${c.status} ${JSON.stringify(c.data)}`);
  const listId = c.data.id;
  const b = await req('POST', `/guest-lists/${listId}/records/batch`, {
    token,
    body: {
      mode: 'append',
      records: [
        { guest_name: '回收站甲', gender: 'M', unit: '新疆大学', table_no: '1' },
        { guest_name: '回收站乙', gender: 'F', unit: '新疆大学', table_no: '1' },
        { guest_name: '回收站丙', gender: 'M', unit: '设计院', table_no: '2' },
        { guest_name: '回收站丁', gender: 'F', unit: '设计院', table_no: '2' },
        { guest_name: '回收站戊', gender: 'M', unit: '税务局', table_no: '3' },
      ],
    },
  });
  if (b.data?.created !== 5) throw new Error(`records fixture failed: ${JSON.stringify(b.data)}`);
  const recs = await req('GET', `/guest-lists/${listId}/records?page=1&size=50`, { token });
  return { listId, recordIds: (recs.data?.records ?? []).map((r) => r.id) };
}

/** 建配对记录（DRAFT），返回 projectId */
async function makePair(token, templateId, listId) {
  const p = await req('POST', '/invitations/projects', { token, body: { templateId, listId } });
  if (p.status !== 201 || !p.data?.id) throw new Error(`pair fixture failed: ${p.status} ${JSON.stringify(p.data)}`);
  return p.data;
}

/** 回收站中按 contentId 找条目 */
const findItem = (items, type, contentId) => (items ?? []).find((i) => i.contentType === type && i.contentId === contentId);
const hasItem = (items, type, contentId) => !!findItem(items, type, contentId);

(async () => {
  console.log('=== 通用回收站 E2E ===');
  const alice = await login(ALICE);
  const bob = await login(BOB);
  const admin = await login(ADMIN);
  const stamp = Date.now();
  const suffix = String(stamp).slice(-8);

  const me = await req('GET', '/auth/me', { token: alice });
  const aliceId = me.data?.id || me.data?.user?.id;
  ok('获取 Alice userId（ADMIN subject 用）', !!aliceId, me.data);

  /* 模板：取 Alice 既有第一个作品（E2E 只读引用，不删） */
  const works = await req('GET', '/projects?page=1&size=5', { token: alice });
  const templateId = works.data?.items?.[0]?.id || works.data?.data?.[0]?.id || works.data?.[0]?.id;
  if (!templateId) throw new Error('no template work available for alice');

  /* ────────── A. 配对记录 DRAFT 硬删 ────────── */
  console.log('\n── A. 配对记录 DRAFT：物理彻底删除（不入站）');
  const listA = await makeList(alice, `回收站E2E-草稿名单-${suffix}`);
  const pairA = await makePair(alice, templateId, listA.listId);
  ok('A1 配对记录创建为 DRAFT', pairA.state === 'DRAFT', pairA);
  const delA = await req('DELETE', `/invitations/projects/${pairA.id}`, { token: alice });
  ok('A2 DRAFT 删除返回 mode=purged', delA.status === 200 && delA.data?.mode === 'purged', delA.data);
  const listAfterA = await req('GET', '/invitations/projects', { token: alice });
  ok('A3 配对记录列表已无该记录', !(listAfterA.data?.items ?? listAfterA.data ?? []).some((p) => p.id === pairA.id));
  const recA = await req('GET', '/recycle', { token: alice });
  ok('A4 回收站无该记录登记行（草稿不留痕）', !hasItem(recA.data?.items, 'PAIR_RECORD', pairA.id));
  const getA = await req('GET', `/invitations/projects/${pairA.id}`, { token: alice });
  ok('A5 源行物理消失（404）', getA.status === 404, getA.status);

  /* ────────── B. 配对记录 PAID：软删入站 → 恢复 → 彻底删除 ────────── */
  console.log('\n── B. 配对记录 PAID：软删入回收站 → 恢复 → 彻底删除');
  const listB = await makeList(alice, `回收站E2E-付费名单-${suffix}`);
  const pairB = await makePair(alice, templateId, listB.listId);
  const buy = await req('POST', '/invitations/purchase', { token: alice, body: { projectId: pairB.id, headcount: 2 } });
  ok('B1 购买 2 人次后 state=PAID', buy.data?.state === 'PAID' && buy.data?.purchasedHeadcount === 2, buy.data);
  const selB = await req('POST', `/invitations/projects/${pairB.id}/selection`, {
    token: alice,
    body: { listId: listB.listId, selectedRecordIds: listB.recordIds.slice(0, 2) },
  });
  ok('B2 保存勾选 2 人', selB.status === 200 || selB.status === 201, selB.data);

  const delB = await req('DELETE', `/invitations/projects/${pairB.id}`, { token: alice });
  ok('B3 PAID 删除返回 mode=recycled', delB.status === 200 && delB.data?.mode === 'recycled', delB.data);
  const listAfterB = await req('GET', '/invitations/projects', { token: alice });
  ok('B4 配对记录列表已无该记录', !(listAfterB.data?.items ?? listAfterB.data ?? []).some((p) => p.id === pairB.id));
  const recB = await req('GET', '/recycle', { token: alice });
  const itemB = findItem(recB.data?.items, 'PAIR_RECORD', pairB.id);
  ok('B5 回收站出现 PAIR_RECORD 登记行', !!itemB, (recB.data?.items ?? []).map((i) => i.contentType));
  ok('B6 meta 计费快照（state=PAID / purchasedHeadcount=2）', itemB?.meta?.state === 'PAID' && itemB?.meta?.purchasedHeadcount === 2, itemB?.meta);
  ok('B7 contentName 含模板 × 名单', typeof itemB?.contentName === 'string' && itemB.contentName.includes('×'), itemB?.contentName);
  const getB = await req('GET', `/invitations/projects/${pairB.id}`, { token: alice });
  ok('B8 回收站外直查源行 404（软删不可见）', getB.status === 404, getB.status);

  const restoreB = await req('POST', `/recycle/${itemB.id}/restore`, { token: alice });
  ok('B9 回收站恢复成功', restoreB.status === 200 || restoreB.status === 201, restoreB.data);
  const listRestoredB = await req('GET', '/invitations/projects', { token: alice });
  ok('B10 恢复后配对记录复现', (listRestoredB.data?.items ?? listRestoredB.data ?? []).some((p) => p.id === pairB.id));
  const recAfterRestore = await req('GET', '/recycle', { token: alice });
  ok('B11 恢复后登记行清除', !hasItem(recAfterRestore.data?.items, 'PAIR_RECORD', pairB.id));

  // 再次软删后走彻底删除（级联清理）
  const delB2 = await req('DELETE', `/invitations/projects/${pairB.id}`, { token: alice });
  ok('B12 二次软删 mode=recycled', delB2.data?.mode === 'recycled', delB2.data);
  const recB2 = await req('GET', '/recycle', { token: alice });
  const itemB2 = findItem(recB2.data?.items, 'PAIR_RECORD', pairB.id);
  ok('B13 回收站再次出现登记行', !!itemB2);
  const purgeB = await req('DELETE', `/recycle/${itemB2.id}/permanent`, { token: alice });
  ok('B14 回收站彻底删除成功', purgeB.status === 200 || purgeB.status === 204, purgeB.data);
  const recAfterPurge = await req('GET', '/recycle', { token: alice });
  ok('B15 彻底删除后登记行清除', !hasItem(recAfterPurge.data?.items, 'PAIR_RECORD', pairB.id));
  const getPurged = await req('GET', `/invitations/projects/${pairB.id}`, { token: alice });
  ok('B16 彻底删除后源行 404', getPurged.status === 404, getPurged.status);

  /* ────────── C. 宾客名单：软删 → 恢复 → 彻底删除 ────────── */
  console.log('\n── C. 宾客名单：软删入站 → 恢复 → 彻底删除');
  const listC = await makeList(alice, `回收站E2E-名单-${suffix}`);
  const delC = await req('DELETE', `/guest-lists/${listC.listId}`, { token: alice });
  ok('C1 名单删除成功（软删）', delC.status === 200 || delC.status === 204, delC.data);
  const recC = await req('GET', '/recycle', { token: alice });
  const itemC = findItem(recC.data?.items, 'GUEST_LIST', listC.listId);
  ok('C2 回收站出现 GUEST_LIST 登记行', !!itemC, (recC.data?.items ?? []).map((i) => i.contentType));
  const getC = await req('GET', `/guest-lists/${listC.listId}`, { token: alice });
  ok('C3 软删后直查名单 404', getC.status === 404, getC.status);
  const restoreC = await req('POST', `/recycle/${itemC.id}/restore`, { token: alice });
  ok('C4 名单恢复成功', restoreC.status === 200 || restoreC.status === 201, restoreC.data);
  const getC2 = await req('GET', `/guest-lists/${listC.listId}`, { token: alice });
  ok('C5 恢复后名单可直查', getC2.status === 200, getC2.status);
  const delC2 = await req('DELETE', `/guest-lists/${listC.listId}`, { token: alice });
  ok('C6 二次软删成功', delC2.status === 200 || delC2.status === 204, delC2.data);
  const recC2 = await req('GET', '/recycle', { token: alice });
  const itemC2 = findItem(recC2.data?.items, 'GUEST_LIST', listC.listId);
  ok('C7 回收站再现登记行', !!itemC2);
  const purgeC = await req('DELETE', `/recycle/${itemC2.id}/permanent`, { token: alice });
  ok('C8 名单彻底删除成功', purgeC.status === 200 || purgeC.status === 204, purgeC.data);
  const getC3 = await req('GET', `/guest-lists/${listC.listId}`, { token: alice });
  ok('C9 彻底删除后名单 404', getC3.status === 404, getC3.status);
  const recC3 = await req('GET', '/recycle', { token: alice });
  ok('C10 彻底删除后登记行清除', !hasItem(recC3.data?.items, 'GUEST_LIST', listC.listId));

  /* ────────── D. 请柬作品：软删 → 恢复 → 彻底删除 ────────── */
  console.log('\n── D. 请柬作品：软删入站 → 恢复 → 彻底删除');
  const copyD = await req('POST', `/projects/${templateId}/copy`, { token: alice, body: {} });
  const workD = copyD.data?.id || copyD.data?.project?.id;
  ok('D1 复制作品作夹具', !!workD, copyD.data);
  if (workD) {
    const delD = await req('DELETE', `/projects/${workD}`, { token: alice });
    ok('D2 作品删除成功（软删）', delD.status === 200 || delD.status === 204, delD.data);
    const recD = await req('GET', '/recycle', { token: alice });
    const itemD = findItem(recD.data?.items, 'PROJECT', workD);
    ok('D3 回收站出现 PROJECT 登记行', !!itemD, (recD.data?.items ?? []).map((i) => i.contentType));
    const getD = await req('GET', `/projects/${workD}`, { token: alice });
    ok('D4 软删后直查作品 404', getD.status === 404, getD.status);
    const restoreD = await req('POST', `/recycle/${itemD.id}/restore`, { token: alice });
    ok('D5 作品恢复成功', restoreD.status === 200 || restoreD.status === 201, restoreD.data);
    const getD2 = await req('GET', `/projects/${workD}`, { token: alice });
    ok('D6 恢复后作品可直查', getD2.status === 200, getD2.status);
    const delD2 = await req('DELETE', `/projects/${workD}`, { token: alice });
    ok('D7 二次软删成功', delD2.status === 200 || delD2.status === 204, delD2.data);
    const recD2 = await req('GET', '/recycle', { token: alice });
    const itemD2 = findItem(recD2.data?.items, 'PROJECT', workD);
    ok('D8 回收站再现登记行', !!itemD2);
    const purgeD = await req('DELETE', `/recycle/${itemD2.id}/permanent`, { token: alice });
    ok('D9 作品彻底删除成功', purgeD.status === 200 || purgeD.status === 204, purgeD.data);
    const getD3 = await req('GET', `/projects/${workD}`, { token: alice });
    ok('D10 彻底删除后作品 404', getD3.status === 404, getD3.status);
    const recD3 = await req('GET', '/recycle', { token: alice });
    ok('D11 彻底删除后登记行清除', !hasItem(recD3.data?.items, 'PROJECT', workD));
  }

  /* ────────── E. 社交圈（回归）：软删 → 恢复 → 彻底删除（通用端点） ────────── */
  console.log('\n── E. 社交圈（回归）：通用端点软删 → 恢复 → 彻底删除');
  const circleE = await req('POST', '/social-circles', {
    token: alice,
    body: { name: `回收站E2E圈-${suffix}`, type: 'WEDDING', visibility: 'PRIVATE' },
  });
  const circleId = circleE.data?.id;
  ok('E1 创建社交圈夹具', !!circleId, circleE.data);
  const delE = await req('DELETE', `/social-circles/${circleId}`, { token: alice });
  ok('E2 圈子删除成功（软删）', delE.status === 200 || delE.status === 204, delE.data);
  const recE = await req('GET', '/recycle', { token: alice });
  const itemE = findItem(recE.data?.items, 'CIRCLE', circleId);
  ok('E3 回收站出现 CIRCLE 登记行', !!itemE, (recE.data?.items ?? []).map((i) => i.contentType));
  const restoreE = await req('POST', `/recycle/${itemE.id}/restore`, { token: alice });
  ok('E4 圈子恢复成功（通用端点）', restoreE.status === 200 || restoreE.status === 201, restoreE.data);
  const getE = await req('GET', `/social-circles/${circleId}`, { token: alice });
  ok('E5 恢复后圈子可直查', getE.status === 200, getE.status);
  const delE2 = await req('DELETE', `/social-circles/${circleId}`, { token: alice });
  ok('E6 二次软删成功', delE2.status === 200 || delE2.status === 204, delE2.data);
  const recE2 = await req('GET', '/recycle', { token: alice });
  const itemE2 = findItem(recE2.data?.items, 'CIRCLE', circleId);
  ok('E7 回收站再现登记行', !!itemE2);
  const purgeE = await req('DELETE', `/recycle/${itemE2.id}/permanent`, { token: alice });
  ok('E8 圈子彻底删除成功（通用端点）', purgeE.status === 200 || purgeE.status === 204, purgeE.data);
  const getE2 = await req('GET', `/social-circles/${circleId}`, { token: alice });
  ok('E9 彻底删除后圈子 404', getE2.status === 404, getE2.status);
  const recE3 = await req('GET', '/recycle', { token: alice });
  ok('E10 彻底删除后登记行清除', !hasItem(recE3.data?.items, 'CIRCLE', circleId));

  /* ────────── F. 作用域隔离 ────────── */
  console.log('\n── F. 作用域隔离：他人条目 404，他人列表不含本人条目');
  const listF = await makeList(alice, `回收站E2E-隔离名单-${suffix}`);
  const delF = await req('DELETE', `/guest-lists/${listF.listId}`, { token: alice });
  ok('F1 Alice 软删名单', delF.status === 200 || delF.status === 204, delF.data);
  const recF = await req('GET', '/recycle', { token: alice });
  const itemF = findItem(recF.data?.items, 'GUEST_LIST', listF.listId);
  ok('F2 Alice 回收站有条目', !!itemF);
  if (itemF) {
    const bobRestore = await req('POST', `/recycle/${itemF.id}/restore`, { token: bob });
    ok('F3 Bob 恢复他人条目 → 404', bobRestore.status === 404, bobRestore.status);
    const bobPurge = await req('DELETE', `/recycle/${itemF.id}/permanent`, { token: bob });
    ok('F4 Bob 彻底删除他人条目 → 404', bobPurge.status === 404, bobPurge.status);
  }
  const bobRec = await req('GET', '/recycle', { token: bob });
  ok('F5 Bob 回收站不含 Alice 条目', !hasItem(bobRec.data?.items, 'GUEST_LIST', listF.listId));
  const alicePair = await req('DELETE', `/invitations/projects/${pairB.id}`, { token: bob });
  ok('F6 Bob 删除 Alice 配对记录 → 404', alicePair.status === 404, alicePair.status);
  // 清理 F 夹具（Alice 彻底删除）
  if (itemF) {
    await req('DELETE', `/recycle/${itemF.id}/permanent`, { token: alice });
  }

  /* ────────── G. ADMIN subject 监督窗口 ────────── */
  console.log('\n── G. ADMIN subject 监督窗口');
  const listG = await makeList(alice, `回收站E2E-监督名单-${suffix}`);
  const delG = await req('DELETE', `/guest-lists/${listG.listId}`, { token: alice });
  ok('G1 Alice 软删名单', delG.status === 200 || delG.status === 204, delG.data);
  const adminRec = await req('GET', '/recycle', { token: admin, query: { subject: aliceId } });
  const itemG = findItem(adminRec.data?.items, 'GUEST_LIST', listG.listId);
  ok('G2 ADMIN+subject 可见 Alice 条目', !!itemG, (adminRec.data?.items ?? []).map((i) => i.contentType));
  const adminOwn = await req('GET', '/recycle', { token: admin });
  ok('G3 ADMIN 无 subject 时看不到 Alice 条目', !hasItem(adminOwn.data?.items, 'GUEST_LIST', listG.listId));
  if (itemG) {
    const adminRestore = await req('POST', `/recycle/${itemG.id}/restore`, { token: admin, body: { subject: aliceId } });
    ok('G4 ADMIN+subject 恢复 Alice 条目（body 通道 subject）', adminRestore.status === 200 || adminRestore.status === 201, adminRestore.data);
    const getG = await req('GET', `/guest-lists/${listG.listId}`, { token: alice });
    ok('G5 恢复生效（Alice 可直查）', getG.status === 200, getG.status);
    // 收尾：Alice 自行软删 + 彻底删除
    await req('DELETE', `/guest-lists/${listG.listId}`, { token: alice });
    const recG2 = await req('GET', '/recycle', { token: alice });
    const itemG2 = findItem(recG2.data?.items, 'GUEST_LIST', listG.listId);
    if (itemG2) await req('DELETE', `/recycle/${itemG2.id}/permanent`, { token: alice });
  }

  /* ────────── 收尾：清理 A/B 夹具名单 ────────── */
  for (const l of [listA, listB]) {
    const rec = await req('GET', '/recycle', { token: alice });
    const it = findItem(rec.data?.items, 'GUEST_LIST', l.listId);
    if (it) await req('DELETE', `/recycle/${it.id}/permanent`, { token: alice });
    else await req('DELETE', `/guest-lists/${l.listId}`, { token: alice });
  }

  console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => {
  console.error('E2E 运行异常：', e);
  process.exit(1);
});
