/**
 * 复现脚本：用户 13909999999 的「可加入」区域数据排查
 * 1) 打印用户信息
 * 2) 打印其成员关系（CircleMember 全量）
 * 3) 打印所有 SHARED 未删除未归档的圈 + 每个圈的成员关系快照
 * 4) 直接复现 listPartitioned 的 available 查询，检查是否重复
 */
const { PrismaClient } = require('../apps/server/prisma/prisma-client');

const prisma = new PrismaClient();

async function main() {
  const PHONE = '13909999999';
  const user = await prisma.user.findFirst({ where: { phone: PHONE } });
  console.log('== 用户 ==');
  console.log(JSON.stringify(user, null, 2));
  if (!user) {
    console.log('未找到用户', PHONE);
    return;
  }
  const me = user.id;

  console.log('\n== 我的成员关系（全量，含 LEFT/REJECTED 历史） ==');
  const myMemberships = await prisma.circleMember.findMany({
    where: { userId: me },
    select: { id: true, circleId: true, status: true, isCreator: true, joinSource: true, hidden: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  console.log(JSON.stringify(myMemberships, null, 2));

  console.log('\n== 我创建/归属的圈 ==');
  const owned = await prisma.socialCircle.findMany({
    where: { ownerId: me },
    select: { id: true, name: true, visibility: true, archivedAt: true, deletedAt: true },
  });
  console.log(JSON.stringify(owned, null, 2));

  console.log('\n== 所有 SHARED / 未归档 / 未软删的圈（含 ownerId=me 的，便于对比） ==');
  const sharedCircles = await prisma.socialCircle.findMany({
    where: { visibility: 'SHARED', archivedAt: null, deletedAt: null },
    select: {
      id: true,
      name: true,
      ownerId: true,
      updatedAt: true,
      members: {
        select: { id: true, userId: true, memberName: true, status: true, isCreator: true, hidden: true },
        orderBy: { createdAt: 'asc' },
      },
    },
    orderBy: { updatedAt: 'desc' },
  });
  for (const c of sharedCircles) {
    const dupNote = '';
    console.log(`- circle ${c.id} | ${c.name} | owner=${c.ownerId} | members=${c.members.length}`);
    for (const m of c.members) {
      const flag = m.userId === me ? '  <<< 我' : '';
      console.log(`    - ${m.id} user=${m.userId} name=${m.memberName} status=${m.status} isCreator=${m.isCreator} hidden=${m.hidden}${flag}`);
    }
  }

  console.log('\n== 复现 available 查询（原样） ==');
  const available = await prisma.socialCircle.findMany({
    where: {
      visibility: 'SHARED',
      archivedAt: null,
      deletedAt: null,
      ownerId: { not: me },
      members: { none: { userId: me, status: { in: ['JOINED', 'PENDING'] } } },
    },
    include: { _count: { select: { members: { where: { hidden: false } } } } },
    orderBy: { updatedAt: 'desc' },
    take: 50,
  });
  console.log('available 条数 =', available.length);
  const idCount = new Map();
  for (const c of available) idCount.set(c.id, (idCount.get(c.id) ?? 0) + 1);
  for (const c of available) console.log(`- ${c.id} | ${c.name} | owner=${c.ownerId} | count(可见成员)=${c._count?.members}`);
  const dups = [...idCount.entries()].filter(([, n]) => n > 1);
  console.log('\n重复项：', JSON.stringify(dups));

  console.log('\n== 复现 joined/pending 查询 ==');
  const byStatus = new Map();
  for (const m of myMemberships.filter((m) => m.status === 'JOINED' || m.status === 'PENDING')) byStatus.set(m.circleId, m);
  for (const o of owned) if (!byStatus.has(o.id)) byStatus.set(o.id, { circleId: o.id, status: 'JOINED', isCreator: true, joinSource: 'MANUAL' });
  const joinedIds = [...byStatus.values()].filter((v) => v.status === 'JOINED').map((v) => v.circleId);
  const pendingIds = [...byStatus.values()].filter((v) => v.status === 'PENDING').map((v) => v.circleId);
  console.log('joinedIds =', JSON.stringify(joinedIds));
  console.log('pendingIds =', JSON.stringify(pendingIds));
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
