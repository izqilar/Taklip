// scripts/_agent_wallet_backfill.mjs
// 代理商钱包 · 历史订单回填（P1，R2）
// 仅补 TemplateOrder.agentId（分账归属快照，下单时 provider.agentId），
// 不补 agentIncome（历史已结算给服务商，不追溯扣减，符合立项方案 §4.2）。
// 幂等：已填 agentId 的订单跳过；可安全重跑（重跑 2 次结果相同）。
//
// 用法：
//   DATABASE_URL=... node scripts/_agent_wallet_backfill.mjs            # 执行回填
//   DATABASE_URL=... DRY_RUN=1 node scripts/_agent_wallet_backfill.mjs  # 仅统计不写库

const { PrismaClient } = await import(
  'file:///D:/MyWorkBuddy/2026-08-10-22-39-56/apps/server/prisma/prisma-client/index.js'
);

const prisma = new PrismaClient();
const BATCH = 500;
const DRY_RUN = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true';

async function main() {
  let scanned = 0;
  let filled = 0;
  let skipped = 0;

  // 每轮取当前前 BATCH 个 agentId=null 的订单；update 后它们不再匹配，
  // 下一轮自动取下一批，无需游标，天然幂等。
  while (true) {
    const orders = await prisma.templateOrder.findMany({
      where: { agentId: null },
      include: { template: { select: { authorId: true } } },
      take: BATCH,
      orderBy: { id: 'asc' },
    });
    if (orders.length === 0) break;

    for (const o of orders) {
      scanned++;
      const authorId = o.template?.authorId;
      if (!authorId) {
        skipped++;
        continue;
      }
      const author = await prisma.user.findUnique({
        where: { id: authorId },
        select: { agentId: true },
      });
      const agentId = author?.agentId ?? null;
      if (!agentId) {
        skipped++;
        continue;
      }
      filled++;
      if (DRY_RUN) continue;
      await prisma.templateOrder.update({
        where: { id: o.id },
        data: { agentId },
      });
    }

    if (DRY_RUN || orders.length < BATCH) break;
  }

  const result = { scanned, filled, skipped, dryRun: DRY_RUN };
  console.log('[agent-wallet-backfill]', JSON.stringify(result));
  return result;
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error('[agent-wallet-backfill] failed:', e);
    await prisma.$disconnect();
    process.exit(1);
  });
