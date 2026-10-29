/**
 * 社交圈链路改造 E2E 验证（2026-10-22）
 *
 * 覆盖四项产品改动对应的**真实行为**（不是只看状态码）：
 *  A. 活动级分享邀请码：POST /api/social-activities/:id/share-code
 *     - 首次生成 → DRAFT 推进到 COLLECTING，返回 shareCode；
 *     - 再次调用 → 幂等，返回同一 shareCode、200（旧「发布并生成邀请码」在此会 409
 *       「活动状态不允许从 COLLECTING 变更为 COLLECTING」，即本轮要清掉的缺陷）。
 *  B. 公开 H5：GET /preview 以分享码可达（mode=SHARE）；POST /submit 宾客自填入库
 *     - 同一手机号二次提交 → 同一 guestId（按身份归并，不重复入列）；
 *     - 提交后活动详情 handled=true（操作状态：已处理）。
 *  C. 圈内名单合流：分享采集写入 CircleMember（joinSource=INVITE_LINK）+ 外部名单导入
 *     POST /api/social-circles/:id/members/import → added>0 且成员数增加。
 *  D. 批量删除：DELETE /api/social-circles/:id/members
 *     - 删勾选成员 → deleted 数正确；
 *     - 含发起人 → 409 CREATOR_LOCKED（前端复选框亦禁用）。
 *  E. 采集字段回落（2026-10-22 新增）：活动 collectFieldDefs 为空时
 *     - 创建期继承圈子「活动设计」快照；
 *     - 详情 / 公开预览 / 公开提交读时回落圈子字段；详情读取后自愈写回；
 *     - 回落后 submit 可用（修复旧行为 EMPTY_VALUES 全量拦截 + 分享弹窗左栏空白）。
 *
 * 夹具自建自清（社交圈 + 活动由本脚本创建；结束时软删 + 彻底删除）。
 * 账号：USER test_user_alice 13900001001 / Test123456
 */
const BASE = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const USER = { type: 'phone', account: '13900001001', password: 'Test123456' };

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

const collectFieldDefs = [
  { key: 'guest_name', label: '姓名', type: 'text', kind: 'text', required: true },
  { key: 'phone', label: '手机号', type: 'text', kind: 'text' },
  { key: 'work_unit', label: '工作单位', type: 'text', kind: 'text' },
  { key: 'table_no', label: '桌号', type: 'text', kind: 'text' },
];

(async () => {
  const token = await login(USER);
  const stamp = Date.now();
  /* 防泄漏（2026-10-24）：全程 try/finally，失败/中断路径也清理夹具圈，
   * 否则泄漏的 SHARED 夹具会出现在所有用户的「可加入」区（历史事故根因）。 */
  let circleId;
  let activityId;
  let circle2Id;
  let activity2Id;
  let fixtureListId;
  let exitCode = 0;
  try {

  /* ── 夹具：社交圈 + 活动 ── */
  const circleRes = await req('POST', '/social-circles', {
    token,
    body: {
      name: `E2E分享邀请-${stamp}`,
      type: 'OTHER',
      visibility: 'PRIVATE',
      collectFieldDefs,
    },
  });
  ok('创建社交圈夹具 200', circleRes.status === 200 || circleRes.status === 201, JSON.stringify(circleRes.data)?.slice(0, 200));
  circleId = circleRes.data?.id;
  if (!circleId) throw new Error('circle fixture failed');

  const actRes = await req('POST', '/social-activities', {
    token,
    body: {
      title: `E2E分享邀请活动-${stamp}`,
      type: 'OTHER',
      circleId,
      activityDate: new Date(Date.now() + 86400000).toISOString(),
      collectFieldDefs,
    },
  });
  ok('创建活动夹具 200', actRes.status === 200 || actRes.status === 201, JSON.stringify(actRes.data)?.slice(0, 200));
  activityId = actRes.data?.id;
  if (!activityId) throw new Error('activity fixture failed');
  ok('活动初始状态 DRAFT', actRes.data?.status === 'DRAFT', actRes.data?.status);

  /* ── A. share-code 幂等 ── */
  const sc1 = await req('POST', `/social-activities/${activityId}/share-code`, { token });
  ok('首次生成分享邀请码 200', sc1.status === 200, JSON.stringify(sc1.data)?.slice(0, 200));
  const code = sc1.data?.shareCode;
  ok('返回非空 shareCode', typeof code === 'string' && code.length >= 8, code);
  ok('分享码把 DRAFT 推进到 COLLECTING', sc1.data?.status === 'COLLECTING', sc1.data?.status);

  const sc2 = await req('POST', `/social-activities/${activityId}/share-code`, { token });
  ok(
    '二次调用幂等（不再 409 COLLECTING→COLLECTING）',
    sc2.status === 200 && sc2.data?.shareCode === code,
    `${sc2.status} ${JSON.stringify(sc2.data)?.slice(0, 160)}`,
  );

  /* ── B. 公开 H5：preview + submit ── */
  const pv = await req('GET', `/i/${activityId}/${code}/preview`);
  ok('分享码可访问公开预览 200', pv.status === 200, pv.status);
  ok('mode = SHARE（活动级通用码）', pv.data?.mode === 'SHARE', pv.data?.mode);
  ok('share 模式不暴露宾客姓名', pv.data?.guestName === null, pv.data?.guestName);
  ok('预览返回采集字段定义', Array.isArray(pv.data?.collectFieldDefs) && pv.data.collectFieldDefs.length === 4);

  const bad = await req('GET', `/i/${activityId}/not-a-real-code/preview`);
  ok('错误邀请码 404（不泄露存在性）', bad.status === 404, bad.status);

  const phone = `137${String(stamp).slice(-8)}`;
  const sub1 = await req('POST', `/i/${activityId}/${code}/submit`, {
    body: { values: { guest_name: '分享宾客甲', phone, work_unit: '某单位' } },
  });
  ok('宾客自助提交 200', sub1.status === 200 || sub1.status === 201, `${sub1.status} ${JSON.stringify(sub1.data)?.slice(0, 200)}`);
  ok('首次提交 created=true', sub1.data?.created === true, JSON.stringify(sub1.data));
  const guestId = sub1.data?.guestId;

  const sub2 = await req('POST', `/i/${activityId}/${code}/submit`, {
    body: { values: { guest_name: '分享宾客甲', phone, work_unit: '某单位（改）' } },
  });
  ok('同手机号二次提交归并到同一宾客', sub2.data?.guestId === guestId && sub2.data?.created === false, JSON.stringify(sub2.data));

  const empty = await req('POST', `/i/${activityId}/${code}/submit`, { body: { values: {} } });
  ok('空提交 400 EMPTY_VALUES', empty.status === 400, empty.status);
  const missingName = await req('POST', `/i/${activityId}/${code}/submit`, { body: { values: { phone: '13700000000' } } });
  ok('缺必填姓名 400 REQUIRED_FIELD', missingName.status === 400, `${missingName.status} ${JSON.stringify(missingName.data)?.slice(0, 160)}`);

  /* ── A/B 落点：活动详情 handled=true ── */
  const detail = await req('GET', `/social-activities/${activityId}`, { token });
  const guests = detail.data?.guests ?? [];
  ok('活动详情宾客数 = 1（归并生效）', guests.length === 1, guests.length);
  ok('操作状态 handled=true（已处理）', guests[0]?.handled === true, JSON.stringify(guests[0]));
  ok('shareSubmittedAt 已写入', !!guests[0]?.shareSubmittedAt, guests[0]?.shareSubmittedAt);
  ok('活动详情下发 shareCode（前端弹窗可直用）', detail.data?.activity?.shareCode === code, detail.data?.activity?.shareCode);

  /* ── C. 圈内名单合流 ── */
  const circle1 = await req('GET', `/social-circles/${circleId}`, { token });
  const members1 = circle1.data?.members ?? [];
  const shared = members1.find((m) => m.memberName === '分享宾客甲');
  ok('分享采集的宾客已汇入圈内名单', !!shared, JSON.stringify(members1.map((m) => m.memberName)));
  ok('圈内成员来源 joinSource=INVITE_LINK', shared?.joinSource === 'INVITE_LINK', shared?.joinSource);
  ok('采集字段带入圈内单位列', shared?.unit === '某单位（改）', shared?.unit);

  // 外部名单导入（自建独立夹具名单，不依赖环境数据）：
  // 2026-10-24 修复——此前取 alice 首个非空名单，与历史 UI 冒烟测试改名的发起人
  // realName（UI冒烟主体）撞名 → 服务端姓名去重 added:0/skipped:1，断言假失败。
  const fixtureListRes = await req('POST', '/guest-lists', {
    token,
    body: { name: `E2E导入名单-${stamp}` },
  });
  ok('创建导入夹具名单 200', fixtureListRes.status === 200 || fixtureListRes.status === 201, JSON.stringify(fixtureListRes.data)?.slice(0, 200));
  const targetList = fixtureListRes.data;
  if (targetList?.id) {
    fixtureListId = targetList.id;
    const rec = await req('POST', `/guest-lists/${targetList.id}/records/batch`, {
      token,
      body: {
        records: [
          {
            guest_name: `导入宾客-${stamp}`,
            husband_name: `导入新郎-${stamp}`,
            wife_name: `导入新娘-${stamp}`,
            phone: `138${String(stamp).slice(-8)}`,
            work_unit: '导入单位',
          },
        ],
      },
    });
    ok('夹具名单写入记录 200', rec.status === 200 || rec.status === 201, JSON.stringify(rec.data)?.slice(0, 160));
    // 标准键 + 婚礼键齐发：默认模板列定义随种子可能为婚礼列（husband/wife），
    // normalizeGuestData 会剔除不在列定义内的键——两套键并存保证任一模板下都有姓名存活
    const imp = await req('POST', `/social-circles/${circleId}/members/import`, { token, body: { listId: targetList.id } });
    ok('导入宾客到圈内名单 200', imp.status === 200 || imp.status === 201, `${imp.status} ${JSON.stringify(imp.data)?.slice(0, 200)}`);
    ok('导入 added > 0', (imp.data?.added ?? 0) > 0, JSON.stringify(imp.data));

    const circle2 = await req('GET', `/social-circles/${circleId}`, { token });
    const members2 = circle2.data?.members ?? [];
    ok('导入后成员数增加', members2.length > members1.length, `${members1.length} → ${members2.length}`);

    /* ── D. 批量删除 ── */
    const removable = members2.filter((m) => !m.isCreator).slice(0, 2).map((m) => m.id);
    const del = await req('DELETE', `/social-circles/${circleId}/members`, { token, body: { memberIds: removable } });
    ok('批量删除成员 200', del.status === 200, `${del.status} ${JSON.stringify(del.data)?.slice(0, 200)}`);
    ok('deleted = 勾选数', del.data?.deleted === removable.length, JSON.stringify(del.data));

    const creator = members2.find((m) => m.isCreator);
    const delCreator = await req('DELETE', `/social-circles/${circleId}/members`, { token, body: { memberIds: [creator.id] } });
    ok('删除发起人被拒 409 CREATOR_LOCKED', delCreator.status === 409, `${delCreator.status} ${JSON.stringify(delCreator.data)?.slice(0, 160)}`);

    const delEmpty = await req('DELETE', `/social-circles/${circleId}/members`, { token, body: { memberIds: [] } });
    ok('空勾选 400 EMPTY_SELECTION', delEmpty.status === 400, delEmpty.status);
  }

  /* ── E. 采集字段回落（2026-10-22：修复分享弹窗左栏空白 / H5 提交被空白名单拦截） ── */
  // 注意「一票一活动」闸门：同一社交圈不能重复发起，故回落夹具另建圈子
  const circle2Res = await req('POST', '/social-circles', {
    token,
    body: { name: `E2E回落圈-${stamp}`, type: 'OTHER', visibility: 'PRIVATE', collectFieldDefs },
  });
  circle2Id = circle2Res.data?.id;
  ok('创建回落夹具圈 200', circle2Res.status === 200 || circle2Res.status === 201, `${circle2Res.status}`);

  // E1. 创建期快照：不传 collectFieldDefs 也应继承圈子「活动设计」
  const act2Res = await req('POST', '/social-activities', {
    token,
    body: {
      title: `E2E回落活动-${stamp}`,
      type: 'OTHER',
      circleId: circle2Id,
      activityDate: new Date(Date.now() + 86400000).toISOString(),
      // 故意不传 collectFieldDefs（复现 NewSocialActivity 漏传 / 历史脏数据）
    },
  });
  activity2Id = act2Res.data?.id;
  ok('不传采集字段创建活动 200', act2Res.status === 200 || act2Res.status === 201, `${act2Res.status} ${JSON.stringify(act2Res.data)?.slice(0, 160)}`);
  ok(
    '创建期继承圈子采集字段快照（4 项）',
    Array.isArray(act2Res.data?.collectFieldDefs) && act2Res.data.collectFieldDefs.length === 4,
    JSON.stringify(act2Res.data?.collectFieldDefs)?.slice(0, 160),
  );

  // E2. 读时回落 + 自愈：把库内快照清成空数组（模拟用户现场 collectFieldDefs=[]），
  //     详情 / 公开预览 / 公开提交都应回落圈子字段，且详情读取后自愈写回
  const { PrismaClient } = require('../apps/server/prisma/prisma-client');
  const prisma = new PrismaClient();
  await prisma.invitationActivity.update({ where: { id: activity2Id }, data: { collectFieldDefs: [] } });
  await prisma.$disconnect();

  const sc2Res = await req('POST', `/social-activities/${activity2Id}/share-code`, { token });
  const code2 = sc2Res.data?.shareCode;
  ok('回落活动可生成分享码', typeof code2 === 'string' && code2.length >= 8, code2);

  const detail2 = await req('GET', `/social-activities/${activity2Id}`, { token });
  ok(
    '详情读取回落圈子采集字段（左栏不再空白）',
    Array.isArray(detail2.data?.activity?.collectFieldDefs) && detail2.data.activity.collectFieldDefs.length === 4,
    JSON.stringify(detail2.data?.activity?.collectFieldDefs)?.slice(0, 160),
  );

  const { PrismaClient: PC2 } = require('../apps/server/prisma/prisma-client');
  const prisma2 = new PC2();
  const healed = await prisma2.invitationActivity.findUnique({ where: { id: activity2Id }, select: { collectFieldDefs: true } });
  await prisma2.$disconnect();
  ok(
    '自愈写回：详情读取后快照已补齐',
    Array.isArray(healed?.collectFieldDefs) && healed.collectFieldDefs.length === 4,
    JSON.stringify(healed?.collectFieldDefs)?.slice(0, 120),
  );

  const pv2 = await req('GET', `/i/${activity2Id}/${code2}/preview`);
  ok('公开预览同样回落采集字段', Array.isArray(pv2.data?.collectFieldDefs) && pv2.data.collectFieldDefs.length === 4, pv2.status);

  const phone2 = `136${String(stamp).slice(-8)}`;
  const sub3 = await req('POST', `/i/${activity2Id}/${code2}/submit`, {
    body: { values: { guest_name: '回落宾客', phone: phone2, work_unit: '回落单位' } },
  });
  ok('回落后提交不再被空白名单拦截（非 EMPTY_VALUES）', sub3.status === 200 || sub3.status === 201, `${sub3.status} ${JSON.stringify(sub3.data)?.slice(0, 160)}`);

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
    exitCode = fail === 0 ? 0 : 1;
  } finally {
    /* ── 清理夹具（软删 → 彻底删除；活动先删）——失败路径也执行，幂等跳过缺失项 ── */
    const del = async (p) => {
      try {
        await req('DELETE', p, { token });
      } catch {
        /* 清理异常不遮蔽原始结果 */
      }
    };
    if (activity2Id) await del(`/social-activities/${activity2Id}`);
    if (activityId) await del(`/social-activities/${activityId}`);
    if (fixtureListId) await del(`/guest-lists/${fixtureListId}`);
    if (circle2Id) {
      await del(`/social-circles/${circle2Id}`);
      await del(`/social-circles/${circle2Id}/permanent`);
    }
    if (circleId) {
      await del(`/social-circles/${circleId}`);
      await del(`/social-circles/${circleId}/permanent`);
    }
    console.log('  · 夹具清理（finally）：活动/导入名单已删，社交圈彻底删除');
  }
  process.exit(exitCode);
})().catch((e) => {
  console.error('E2E 异常：', e);
  process.exit(1);
});
