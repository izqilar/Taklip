/**
 * 清理孤儿 CircleShare：发起用户已不存在（owner 查不到）的共享记录。
 * 这类记录会让服务商「代客名单」区永远展示无法追溯的测试残留。
 * 仅删除 owner 用户不存在的行；幂等。
 */
const path = require('path');
const { PrismaClient } = require(path.join(__dirname, '..', 'apps', 'server', 'prisma', 'prisma-client'));

(async () => {
  const prisma = new PrismaClient();
  try {
    const shares = await prisma.circleShare.findMany({
      where: { revokedAt: null },
      select: { id: true, circleId: true, ownerId: true, shareKind: true, targetId: true },
    });
    const ownerIds = [...new Set(shares.map((s) => s.ownerId))];
    const owners = await prisma.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true } });
    const alive = new Set(owners.map((o) => o.id));
    const orphan = shares.filter((s) => !alive.has(s.ownerId));
    console.log('active shares:', shares.length, 'orphan(owner deleted):', orphan.length);
    for (const s of orphan) {
      const circle = await prisma.socialCircle.findUnique({ where: { id: s.circleId }, select: { name: true } });
      console.log(' - purge', s.id, s.shareKind, circle?.name ?? s.circleId);
      await prisma.circleShare.delete({ where: { id: s.id } });
    }
    console.log('done');
  } finally {
    await prisma.$disconnect();
  }
})().catch((e) => {
  console.error('ERR', e.message);
  process.exitCode = 1;
});
