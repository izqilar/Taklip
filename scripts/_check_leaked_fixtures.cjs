/** 清理前置检查：泄漏夹具圈的关联数据（activity / share / member / recycleItem） */
const { PrismaClient } = require('../apps/server/prisma/prisma-client');
const prisma = new PrismaClient();

const LEAKED = [
  'cmvlybeew001u4qemxqiiwcgn',
  'cmvly80q4001o4qemestpyapv',
  'cmvly2ozw001i4qem7g46qevp',
  'cmvlxyfsz001c4qem0hzr6ti0',
  'cmvlxqp5r00164qemn6phm3ua',
  'cmvlxone500104qemrc08r38b',
  'cmvl4hsq5000im1u9vdlzaumv',
  'cmvl48tvc0030fzuio3j7nn7d',
  'cmvl40ecq000ifzuihdgk9i2k',
];

async function main() {
  for (const id of LEAKED) {
    const c = await prisma.socialCircle.findUnique({ where: { id }, select: { id: true, name: true, ownerId: true, deletedAt: true } });
    if (!c) {
      console.log(id, '不存在');
      continue;
    }
    const [members, shares, acts, recycles] = await Promise.all([
      prisma.circleMember.count({ where: { circleId: id } }),
      prisma.circleShare.count({ where: { circleId: id } }),
      prisma.invitationActivity.count({ where: { circleId: id } }),
      prisma.recycleItem.count({ where: { contentType: 'CIRCLE', contentId: id } }),
    ]);
    console.log(`${c.name} | owner=${c.ownerId} | deleted=${c.deletedAt ? 'Y' : 'N'} | members=${members} shares=${shares} activities=${acts} recycleItems=${recycles}`);
  }
  // 顺带：全库还有没有其他 SHARED 夹具残留（除上述 9 个 + 用户自己的圈）
  const allShared = await prisma.socialCircle.findMany({
    where: { visibility: 'SHARED', deletedAt: null, archivedAt: null },
    select: { id: true, name: true, ownerId: true },
    orderBy: { updatedAt: 'desc' },
  });
  console.log('\n全库有效 SHARED 圈共', allShared.length, '个：');
  for (const c of allShared) console.log('  ', c.id, c.name, c.ownerId);
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
