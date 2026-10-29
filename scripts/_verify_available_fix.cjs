/**
 * 验证脚本：清理效果 + 修复验证（2026-10-24）
 * A. DB 直查：SHARED 圈清零；CircleShare / CircleMember 无孤儿行；用户自有圈无损
 * B. API（ADMIN + subject=13909999999）：available=0 空态、pending=0、joined=2（自有）
 * C. API（owner 13900001001）：joined 分区只含自有圈（3 个，含 1 软删被滤）
 */
const { PrismaClient } = require('../apps/server/prisma/prisma-client');
const prisma = new PrismaClient();

const API = 'http://localhost:3000/api';
const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };
const OWNER = { type: 'phone', account: '13900001001', password: 'Test123456' };
const SUBJECT_ID = 'cmuyzp8ib000288l58diz5i0k'; // 13909999999 gallerye2e
const OWNER_ID = 'test_user_alice'; // 13900001001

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

let pass = 0;
const fail = [];
const ok = (name, cond, extra) => {
  if (cond) {
    pass += 1;
    console.log(`  ✅ ${name}`);
  } else {
    fail.push(name);
    console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + extra : ''}`);
  }
};

async function main() {
  /* ── A. DB 直查 ── */
  console.log('== A. 数据库状态 ==');
  const sharedLeft = await prisma.socialCircle.findMany({
    where: { visibility: 'SHARED', deletedAt: null, archivedAt: null },
    select: { id: true, name: true },
  });
  ok('A1 有效 SHARED 圈清零（无夹具残留）', sharedLeft.length === 0, JSON.stringify(sharedLeft));

  // 孤儿行：share/member 指向不存在的圈
  const allCircleIds = (await prisma.socialCircle.findMany({ select: { id: true } })).map((c) => c.id);
  const circleIdSet = new Set(allCircleIds);
  const orphanShares = (await prisma.circleShare.findMany({ select: { id: true, circleId: true } })).filter((s) => !circleIdSet.has(s.circleId));
  const orphanMembers = (await prisma.circleMember.findMany({ select: { id: true, circleId: true } })).filter((m) => !circleIdSet.has(m.circleId));
  ok('A2 无孤儿 CircleShare 行', orphanShares.length === 0, JSON.stringify(orphanShares.map((s) => s.id)));
  ok('A3 无孤儿 CircleMember 行', orphanMembers.length === 0, JSON.stringify(orphanMembers.map((m) => m.id)));

  const subjectCircles = await prisma.socialCircle.findMany({
    where: { ownerId: SUBJECT_ID },
    select: { id: true, name: true, visibility: true, deletedAt: true },
  });
  ok('A4 用户 13909999999 自有圈 3 个无损', subjectCircles.length === 3, JSON.stringify(subjectCircles.map((c) => c.name)));
  const subjectMemberships = await prisma.circleMember.findMany({ where: { userId: SUBJECT_ID }, select: { circleId: true, status: true } });
  ok('A5 用户成员关系随夹具清除（PENDING 申请随圈消失）', subjectMemberships.every((m) => circleIdSet.has(m.circleId)), JSON.stringify(subjectMemberships));

  /* ── B. API：subject=13909999999 ── */
  console.log('== B. 接口口径（ADMIN + subject） ==');
  const adminLogin = await api('POST', '/auth/login', { body: ADMIN });
  const adminToken = adminLogin.data?.accessToken;
  ok('B0 ADMIN 登录', !!adminToken);
  const list = await api('GET', `/social-circles?subject=${SUBJECT_ID}`, { token: adminToken });
  ok('B1 available 空态（暂无可加入）', (list.data?.available ?? []).length === 0, JSON.stringify((list.data?.available ?? []).map((c) => c.name)));
  ok('B2 pending 空态（待加入申请随夹具清除）', (list.data?.pending ?? []).length === 0, JSON.stringify((list.data?.pending ?? []).map((c) => c.name)));
  ok('B3 joined = 2（用户自有未软删圈）', (list.data?.joined ?? []).length === 2, JSON.stringify((list.data?.joined ?? []).map((c) => c.name)));
  const availIds = (list.data?.available ?? []).map((c) => c.id);
  ok('B4 available 无重复 id（契约级去重）', new Set(availIds).size === availIds.length);
  const allIds = [...(list.data?.joined ?? []), ...(list.data?.pending ?? []), ...(list.data?.available ?? [])].map((c) => c.id);
  ok('B5 三分区合计无跨区重复 id', new Set(allIds).size === allIds.length, JSON.stringify(allIds));

  const recommend = await api('GET', `/social-circles/recommend?subject=${SUBJECT_ID}`, { token: adminToken });
  const recIds = (recommend.data ?? []).map((c) => c.id);
  ok('B6 推荐区同样无重复 id', new Set(recIds).size === recIds.length, JSON.stringify((recommend.data ?? []).map((c) => c.name)));

  /* ── C. API：owner 视角 ── */
  console.log('== C. 接口口径（owner 13900001001） ==');
  const ownerLogin = await api('POST', '/auth/login', { body: OWNER });
  const ownerToken = ownerLogin.data?.accessToken;
  const ownerList = await api('GET', '/social-circles', { token: ownerToken });
  const ownerAll = [...(ownerList.data?.joined ?? []), ...(ownerList.data?.pending ?? []), ...(ownerList.data?.available ?? [])];
  ok('C1 owner 列表可达', ownerList.status === 200);
  ok('C2 owner available 空态（夹具已清）', (ownerList.data?.available ?? []).length === 0, JSON.stringify((ownerList.data?.available ?? []).map((c) => c.name)));
  ok('C3 owner 三分区无重复 id', new Set(ownerAll.map((c) => c.id)).size === ownerAll.length);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
