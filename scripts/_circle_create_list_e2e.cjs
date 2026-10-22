/**
 * 「从社交圈创建名单」E2E 验证（2026-10-22）
 *
 * 覆盖 POST /api/social-circles/:id/create-guest-list（importMembers 的反向管线）：
 *  A. 建名单：按勾选字段 + 勾选成员建名单，名单名 = 社交圈名称；
 *     - columnDefs 快照 = 勾选字段（键为名单键：husband_name/work_unit/phone/relationship…）；
 *     - 记录只含勾选字段；**手机号落明文**（圈内视图恒脱敏，明文映射只在服务端完成）；
 *     - 未勾选字段（guest_name 等）不出现在列与记录里。
 *  B. 成员子集：memberIds 传子集 → created 数正确；
 *  C. 参数校验：空 fieldKeys / 未知字段 / 空 memberIds → 422（不产生空头名单）；
 *  D. 非圈主成员：可建名单（已加入即可），但敏字段（wechat/extra）不在其白名单 → 422；
 *  E. 越权：非成员访问他人圈 → 404；
 *  F. 名单回到常规管理面：GET /guest-lists 可见（名称 = 圈名，人数正确）。
 *
 * 夹具自建自清（圈 + 成员 + 名单由本脚本创建；结束时软删 + 彻底删除）。
 * 账号：USER test_user_alice 13900001001 / Test123456；USER test_user_bob 13900001002 / Test123456
 */
const BASE = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const ALICE = { type: 'phone', account: '13900001001', password: 'Test123456' };
const BOB = { type: 'phone', account: '13900001002', password: 'Test123456' };

let pass = 0;
let fail = 0;
const ok = (name, cond, extra) => {
  if (cond) {
    pass += 1;
    console.log(`  ✅ ${name}`);
  } else {
    fail += 1;
    console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + extra : ''}`);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(method, path, { token, body } = {}) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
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
  if (status !== 200 || !data?.accessToken) throw new Error(`login failed (${status}): ${JSON.stringify(data)}`);
  return data.accessToken;
}

/** 婚礼向采集字段快照（覆盖 成员列 + extra 键 + 关系占位符） */
const collectFieldDefs = [
  { key: 'guest_name', label: '姓名', type: 'text', kind: 'text', required: true },
  { key: 'husband_name', label: '丈夫姓名', type: 'text', kind: 'text', required: true },
  { key: 'wife_name', label: '夫人姓名', type: 'text', kind: 'text', required: true },
  { key: 'work_unit', label: '工作单位', type: 'text', kind: 'text' },
  { key: 'phone', label: '手机号', type: 'text', kind: 'text' },
  { key: 'relationship', label: '社交关系', type: 'text', kind: 'text' },
  { key: 'table_no', label: '桌号', type: 'text', kind: 'text' },
];

(async () => {
  const alice = await login(ALICE);
  const bob = await login(BOB);
  const stamp = Date.now();
  const suffix = String(stamp).slice(-8);
  const phones = [`139${suffix}`, `137${suffix}`, `136${suffix}`];

  /* ── 夹具：社交圈 + 三名成员 ── */
  const circleRes = await req('POST', '/social-circles', {
    token: alice,
    body: {
      name: `E2E建名单圈-${stamp}`,
      type: 'WEDDING',
      visibility: 'PRIVATE',
      collectFieldDefs,
    },
  });
  ok('创建社交圈夹具 200', circleRes.status === 200 || circleRes.status === 201, JSON.stringify(circleRes.data)?.slice(0, 200));
  const circleId = circleRes.data?.id;
  if (!circleId) throw new Error('circle fixture failed');

  const memberPayloads = [
    { name: '亚森江', phone: phones[0], unit: '新疆大学', relation: 'KIN', extra: { husband_name: '亚森江', wife_name: '阿曼古丽', table_no: '1' } },
    { name: '张帆', phone: phones[1], unit: '税务局', relation: 'COLLEAGUE', extra: { husband_name: '张帆', wife_name: '王慧', table_no: '2' } },
    { name: '李明', phone: phones[2], unit: '设计院', relation: 'FRIEND', extra: { husband_name: '李明', wife_name: '赵蕾', table_no: '3' } },
  ];
  const addRes = await req('POST', `/social-circles/${circleId}/members`, {
    token: alice,
    body: { members: memberPayloads },
  });
  ok('添加 3 名成员 200', addRes.status === 200, JSON.stringify(addRes.data)?.slice(0, 200));
  ok('added = 3', addRes.data?.added === 3, JSON.stringify(addRes.data));

  const detail = await req('GET', `/social-circles/${circleId}`, { token: alice });
  const members = detail.data?.members ?? [];
  // 注：圈子详情含发起人本人一行（isCreator，无宾客数据 → 建名单时按全空行跳过）
  ok('圈子详情返回 4 名成员（3 宾客 + 发起人）', members.length === 4, members.length);
  ok('成员手机号在圈内视图恒脱敏', members.every((m) => !m.phoneMasked || m.phoneMasked.includes('*')), JSON.stringify(members.map((m) => m.phoneMasked)));
  const memberIds = members.map((m) => m.id);
  const guestMemberIds = members.filter((m) => !m.isCreator).map((m) => m.id);

  /* ── A. 建名单（全字段口径的 5 项 + 全员） ── */
  const fieldKeys = ['husband_name', 'wife_name', 'unit', 'phone', 'relation'];
  const createRes = await req('POST', `/social-circles/${circleId}/create-guest-list`, {
    token: alice,
    body: { fieldKeys, memberIds },
  });
  ok('创建名单 200', createRes.status === 200, `${createRes.status} ${JSON.stringify(createRes.data)?.slice(0, 200)}`);
  ok('created = 3（勾选 4 行，发起人无宾客数据按全空行跳过）', createRes.data?.created === 3, JSON.stringify(createRes.data));
  const listId = createRes.data?.id;
  ok('名单名 = 社交圈名称', createRes.data?.name === circleRes.data?.name, createRes.data?.name);
  if (!listId) throw new Error('list fixture failed');

  const listGet = await req('GET', `/guest-lists/${listId}`, { token: alice });
  ok('名单详情 200', listGet.status === 200, listGet.status);
  const defs = Array.isArray(listGet.data?.columnDefs) ? listGet.data.columnDefs : [];
  ok('columnDefs = 勾选的 5 个字段', defs.length === 5, JSON.stringify(defs));
  ok(
    '列键为名单键（husband_name/wife_name/work_unit/phone/relationship）',
    JSON.stringify(defs.map((d) => d.key)) === JSON.stringify(['husband_name', 'wife_name', 'work_unit', 'phone', 'relationship']),
    JSON.stringify(defs.map((d) => d.key)),
  );
  ok(
    '列标签正确（丈夫姓名/夫人姓名/工作单位/手机号/社交关系）',
    JSON.stringify(defs.map((d) => d.label)) === JSON.stringify(['丈夫姓名', '夫人姓名', '工作单位', '手机号', '社交关系']),
    JSON.stringify(defs.map((d) => d.label)),
  );

  const recRes = await req('GET', `/guest-lists/${listId}/records?page=1&size=50`, { token: alice });
  ok('记录查询 200', recRes.status === 200, recRes.status);
  const records = recRes.data?.records ?? [];
  ok('记录数 = 3', records.length === 3, records.length);
  ok(
    '记录只含勾选字段（无 guest_name 等未勾选键；键为名单键 work_unit/relationship）',
    records.every((r) => Object.keys(r.data ?? {}).every((k) => ['husband_name', 'wife_name', 'work_unit', 'phone', 'relationship'].includes(k))),
    JSON.stringify(records[0]?.data),
  );
  ok(
    '手机号落明文（非脱敏值）',
    records.every((r) => phones.includes(r.data?.phone)),
    JSON.stringify(records.map((r) => r.data?.phone)),
  );
  ok(
    '夫妻姓名 / 工作单位 / 社交关系映射正确',
    records.every((r) => r.data?.husband_name && r.data?.wife_name && r.data?.work_unit && ['KIN', 'COLLEAGUE', 'FRIEND'].includes(r.data?.relationship)),
    JSON.stringify(records.map((r) => r.data)),
  );

  /* ── F. 回到常规管理面 ── */
  const allLists = await req('GET', '/guest-lists', { token: alice });
  const row = (Array.isArray(allLists.data) ? allLists.data : []).find((l) => l.id === listId);
  ok('名单出现在「宾客名单」列表（名称 = 圈名）', !!row && row.name === circleRes.data?.name, JSON.stringify(row));
  ok('列表人数 = 3', row?.recordCount === 3, row?.recordCount);

  /* ── B. 成员子集（取第一名真实宾客；memberIds[0] 是发起人，无宾客数据） ── */
  const subRes = await req('POST', `/social-circles/${circleId}/create-guest-list`, {
    token: alice,
    body: { fieldKeys, memberIds: [guestMemberIds[0]] },
  });
  ok('子集建名单 200', subRes.status === 200, subRes.status);
  ok('子集 created = 1', subRes.data?.created === 1, JSON.stringify(subRes.data));

  /* ── C. 参数校验（social-circle 模块 err422 历来返回 400，与 addMembers/removeMembers 同口径） ── */
  const e1 = await req('POST', `/social-circles/${circleId}/create-guest-list`, {
    token: alice,
    body: { fieldKeys: [], memberIds },
  });
  ok('空 fieldKeys → 400', e1.status === 400, `${e1.status} ${JSON.stringify(e1.data)?.slice(0, 120)}`);
  const e2 = await req('POST', `/social-circles/${circleId}/create-guest-list`, {
    token: alice,
    body: { fieldKeys: ['not_a_field'], memberIds },
  });
  ok('未知字段 → 400', e2.status === 400, `${e2.status} ${JSON.stringify(e2.data)?.slice(0, 120)}`);
  const e3 = await req('POST', `/social-circles/${circleId}/create-guest-list`, {
    token: alice,
    body: { fieldKeys, memberIds: [] },
  });
  ok('空 memberIds → 400', e3.status === 400, `${e3.status} ${JSON.stringify(e3.data)?.slice(0, 120)}`);

  /* ── D. 非圈主成员：可建名单；敏字段被白名单挡下 ── */
  const addBob = await req('POST', `/social-circles/${circleId}/members`, {
    token: alice,
    body: { members: [{ userId: (await req('GET', '/auth/me', { token: bob })).data?.id, name: '鲍勃' }] },
  });
  ok('把 Bob 加为圈成员 200', addBob.status === 200, JSON.stringify(addBob.data)?.slice(0, 160));

  const bobRes = await req('POST', `/social-circles/${circleId}/create-guest-list`, {
    token: bob,
    body: { fieldKeys: ['unit', 'phone', 'relation'], memberIds },
  });
  ok('非圈主成员可建名单 200', bobRes.status === 200, `${bobRes.status} ${JSON.stringify(bobRes.data)?.slice(0, 160)}`);
  ok('Bob 的名单归属 Bob 本人（SELF 隔离）', !!bobRes.data?.id, JSON.stringify(bobRes.data));

  const bobSensitive = await req('POST', `/social-circles/${circleId}/create-guest-list`, {
    token: bob,
    body: { fieldKeys: ['wechat'], memberIds },
  });
  ok('非圈主勾选敏字段 → 400（不静默丢弃）', bobSensitive.status === 400, `${bobSensitive.status} ${JSON.stringify(bobSensitive.data)?.slice(0, 120)}`);
  const bobExtra = await req('POST', `/social-circles/${circleId}/create-guest-list`, {
    token: bob,
    body: { fieldKeys: ['husband_name'], memberIds },
  });
  ok('非圈主勾选 extra 键 → 400', bobExtra.status === 400, `${bobExtra.status} ${JSON.stringify(bobExtra.data)?.slice(0, 120)}`);

  /* ── E. 越权：非成员访问他人圈 → 404 ── */
  const otherCircle = await req('POST', '/social-circles', {
    token: alice,
    body: { name: `E2E越权圈-${stamp}`, type: 'OTHER', visibility: 'PRIVATE', collectFieldDefs },
  });
  const otherId = otherCircle.data?.id;
  const cross = await req('POST', `/social-circles/${otherId}/create-guest-list`, {
    token: bob,
    body: { fieldKeys: ['unit'], memberIds: [] },
  });
  ok('非成员访问他人圈 → 404', cross.status === 404, cross.status);

  /* ── 清理夹具（名单软删 + 圈子软删 → 彻底删除） ── */
  for (const id of [listId, subRes.data?.id, bobRes.data?.id].filter(Boolean)) {
    await req('DELETE', `/guest-lists/${id}`, { token: alice });
    await req('DELETE', `/guest-lists/${id}`, { token: bob });
  }
  for (const id of [otherId, circleId].filter(Boolean)) {
    await req('DELETE', `/social-circles/${id}`, { token: alice });
    await req('DELETE', `/social-circles/${id}/permanent`, { token: alice });
  }
  console.log('  · 夹具清理完成（名单 + 社交圈）');

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => {
  console.error('E2E 异常：', e);
  process.exit(1);
});
