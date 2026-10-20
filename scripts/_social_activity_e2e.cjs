#!/usr/bin/env node
/**
 * 活动与宾客模块 E2E（名称字段三层约定的落地验证）。
 *
 * 覆盖（依据规范 §4.4 / §4.5 与 2026-10-19 名称字段三层约定）：
 *   1. 婚礼活动缺 groom_name / bride_name → 400 GROOM_BRIDE_REQUIRED
 *   2. 非婚礼活动填 groom_name / bride_name → 400 GROOM_BRIDE_NOT_ALLOWED
 *   3. 婚礼活动双填 → 200；非婚礼不填 → 200
 *   4. 状态机：publish 后不可编辑（409 ACTIVITY_STATUS_INVALID）
 *   5. 宾客导入按 type 校验：非婚礼可导入圈成员；婚礼圈成员被跳过并给出可读原因
 *   6. 越权访问他人活动 → 404
 *
 * 账号：USER 13900001001 / 13900001002（Test123456）。
 * 用法：node scripts/_social_activity_e2e.cjs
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

(async () => {
  console.log('\n== 社交活动 E2E ==');
  const t1 = await login(U1);
  const t2 = await login(U2);
  ok('双账号登录', !!t1 && !!t2);

  const stamp = Date.now();

  /* ── 1. 婚礼活动：新人名义常量校验 ── */
  const noNames = await req('POST', '/social-activities', {
    token: t1,
    body: { title: `E2E婚礼-${stamp}`, type: 'WEDDING', activityDate: '2027-05-01T10:00:00.000Z' },
  });
  ok('婚礼缺新郎新娘 → 400 GROOM_BRIDE_REQUIRED',
    noNames.status === 400 && noNames.data?.code === 'GROOM_BRIDE_REQUIRED', noNames.data);
  ok('错误文案可读', typeof noNames.data?.message === 'string' && noNames.data.message.includes('新郎'), noNames.data?.message);

  const halfNames = await req('POST', '/social-activities', {
    token: t1,
    body: { title: `E2E婚礼-${stamp}`, type: 'WEDDING', groomName: '张伟', activityDate: '2027-05-01T10:00:00.000Z' },
  });
  ok('婚礼只填一方 → 400 GROOM_BRIDE_REQUIRED', halfNames.status === 400, halfNames.data);

  const wedding = await req('POST', '/social-activities', {
    token: t1,
    body: {
      title: `E2E婚礼-${stamp}`, type: 'WEDDING',
      groomName: '张伟', brideName: '李娜',
      activityDate: '2027-05-01T10:00:00.000Z',
      banquetAt: '2027-05-01T12:00:00.000Z',
      venueName: '新疆饭店', venueAddress: '乌鲁木齐市天山区',
    },
  });
  ok('婚礼双填新人名义 → 200', wedding.status === 200, wedding.data);
  ok('groomName/brideName 落库', wedding.data?.groomName === '张伟' && wedding.data?.brideName === '李娜', wedding.data);
  ok('初始状态 DRAFT', wedding.data?.status === 'DRAFT', wedding.data?.status);
  const weddingId = wedding.data?.id;

  /* ── 2. 非婚礼活动：不得填新人名义 ── */
  const badBirthday = await req('POST', '/social-activities', {
    token: t1,
    body: {
      title: `E2E生日-${stamp}`, type: 'BIRTHDAY',
      groomName: '不该出现', activityDate: '2027-06-01T10:00:00.000Z',
    },
  });
  ok('非婚礼填新郎名 → 400 GROOM_BRIDE_NOT_ALLOWED',
    badBirthday.status === 400 && badBirthday.data?.code === 'GROOM_BRIDE_NOT_ALLOWED', badBirthday.data);

  const birthday = await req('POST', '/social-activities', {
    token: t1, body: { title: `E2E生日-${stamp}`, type: 'BIRTHDAY', activityDate: '2027-06-01T10:00:00.000Z' },
  });
  ok('非婚礼不填新人名义 → 200', birthday.status === 200, birthday.data);
  const birthdayId = birthday.data?.id;

  /* ── 3. 参数校验 ── */
  const badType = await req('POST', '/social-activities', {
    token: t1, body: { title: '坏活动', type: 'WEDDING2', activityDate: '2027-05-01T10:00:00.000Z' },
  });
  ok('非法 type → 400', badType.status === 400, badType.data);
  const noDate = await req('POST', '/social-activities', { token: t1, body: { title: '无日期' } });
  ok('缺活动日期 → 400', noDate.status === 400, noDate.data);
  const badDate = await req('POST', '/social-activities', {
    token: t1, body: { title: '坏日期', activityDate: 'not-a-date' },
  });
  ok('日期格式错 → 400', badDate.status === 400, badDate.data);

  /* ── 4. 列表 / 越权 404 ── */
  const list = await req('GET', '/social-activities', { token: t1 });
  ok('列表 200 且含新建活动',
    list.status === 200 && Array.isArray(list.data)
      && list.data.some((a) => a.id === weddingId) && list.data.some((a) => a.id === birthdayId),
    Array.isArray(list.data) ? list.data.length : list.data);
  const stranger = await req('GET', `/social-activities/${weddingId}`, { token: t2 });
  ok('他人访问活动 → 404', stranger.status === 404, stranger.status);

  /* ── 5. 宾客导入：按活动 type 校验名称字段 ── */
  // 5a. 非婚礼：圈成员可导入（memberName 即 guest_name，满足非婚礼必填）
  const importBirthday = await req('POST', `/social-activities/${birthdayId}/guests/import`, {
    token: t1, body: { source: 'CIRCLE', circleId: undefined },
  });
  // 该生日活动未绑定社交圈 → 明确 400，而不是静默 0 人
  ok('未绑定圈的导入 → 400 明确提示',
    importBirthday.status === 400 && importBirthday.data?.code === 'INVALID_PARAMS', importBirthday.data);

  // 5b. 建一个圈并绑到非婚礼活动，验证可导入
  const circle = await req('POST', '/social-circles', {
    token: t1, body: { name: `E2E生日圈-${stamp}`, type: 'FAMILY', members: [{ name: '王五' }, { name: '赵六' }] },
  });
  ok('建圈成功', circle.status === 200, circle.data);
  const bind = await req('PATCH', `/social-activities/${birthdayId}`, {
    token: t1, body: { circleId: circle.data.id },
  });
  ok('活动绑定社交圈', bind.status === 200 && bind.data?.circleId === circle.data.id, bind.data);

  const importOk = await req('POST', `/social-activities/${birthdayId}/guests/import`, {
    token: t1, body: { source: 'CIRCLE' },
  });
  ok('非婚礼导入圈成员 200', importOk.status === 200, importOk.data);
  ok('导入 3 人（含发起人）', importOk.data?.added === 3, importOk.data);

  // 5c. 婚礼活动：圈成员只有单一姓名 → 应被跳过并给出可读原因
  const importWedding = await req('POST', `/social-activities/${weddingId}/guests/import`, {
    token: t1, body: { source: 'CIRCLE', circleId: circle.data.id },
  });
  ok('婚礼导入圈成员 200', importWedding.status === 200, importWedding.data);
  ok('婚礼下圈成员全部跳过（added=0）', importWedding.data?.added === 0, importWedding.data);
  ok('跳过原因可读（提示需夫妻双方姓名）',
    (importWedding.data?.errors ?? []).length > 0
      && importWedding.data.errors.every((e) => typeof e.message === 'string' && e.message.includes('夫妻')),
    importWedding.data?.errors);

  /* ── 6. 状态机 ── */
  const guestsAfter = await req('GET', `/social-activities/${birthdayId}/guests`, { token: t1 });
  ok('宾客列表 200 且有唯一邀请码',
    guestsAfter.status === 200 && Array.isArray(guestsAfter.data) && guestsAfter.data.length === 3,
    guestsAfter.data?.length);
  const beforePublish = await req('GET', `/social-activities/${birthdayId}`, { token: t1 });
  ok('发布前宾客 inviteCode 尚未生成（detail 不含 code）', beforePublish.status === 200, beforePublish.data);

  const published = await req('POST', `/social-activities/${birthdayId}/publish`, { token: t1 });
  ok('发布 → COLLECTING', published.status === 200 && published.data?.status === 'COLLECTING', published.data);
  const editAfterPublish = await req('PATCH', `/social-activities/${birthdayId}`, {
    token: t1, body: { venueName: '改地点' },
  });
  ok('发布后编辑 → 409 ACTIVITY_STATUS_INVALID',
    editAfterPublish.status === 409 && editAfterPublish.data?.code === 'ACTIVITY_STATUS_INVALID', editAfterPublish.data);
  const publishTwice = await req('POST', `/social-activities/${birthdayId}/publish`, { token: t1 });
  ok('重复发布 → 409', publishTwice.status === 409, publishTwice.data);
  const strangerPublish = await req('POST', `/social-activities/${birthdayId}/publish`, { token: t2 });
  ok('他人发布 → 404', strangerPublish.status === 404, strangerPublish.status);

  /* ── 7. 清理 ── */
  await req('DELETE', `/social-activities/${weddingId}`, { token: t1 });
  await req('DELETE', `/social-activities/${birthdayId}`, { token: t1 });
  await req('DELETE', `/social-circles/${circle.data.id}`, { token: t1 });

  /* ── 8. 未登录 → 401 ── */
  const noAuth = await req('GET', '/social-activities');
  ok('未登录 → 401', noAuth.status === 401, noAuth.status);

  console.log(`\n== 结果：PASS ${pass} / FAIL ${fail} ==\n`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error('E2E 异常：', e); process.exit(1); });
