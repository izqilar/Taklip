-- P3：Withdrawal 泛化 ownerType（服务商 / 代理商共用一张表）
-- 配套 schema.prisma 修改：新增 owner_type / agent_id，provider_id 可空，
-- 解除 wallet_id → ProviderWallet 外键（代理商提现指向 AgentWallet），移除 ProviderWallet.withdrawals 反向关系。

-- 1. 新增 ownerType / agentId 列 + 索引
ALTER TABLE "Withdrawal" ADD COLUMN "owner_type" TEXT NOT NULL DEFAULT 'PROVIDER';
ALTER TABLE "Withdrawal" ADD COLUMN "agent_id" TEXT;
CREATE INDEX "Withdrawal_owner_type_idx" ON "Withdrawal"("owner_type");
CREATE INDEX "Withdrawal_agent_id_idx" ON "Withdrawal"("agent_id");

-- 2. providerId 改为可空（代理商提现为 NULL）
ALTER TABLE "Withdrawal" ALTER COLUMN "providerId" DROP NOT NULL;

-- 3. 解除 wallet_id → ProviderWallet 外键，改为纯字符串引用（可指向 AgentWallet 行 id）
ALTER TABLE "Withdrawal" DROP CONSTRAINT "Withdrawal_walletId_fkey";

-- 4. 移除随 wallet 关系生成的 walletId 单列索引（schema 已不再声明，避免漂移）
DROP INDEX IF EXISTS "Withdrawal_walletId_idx";
