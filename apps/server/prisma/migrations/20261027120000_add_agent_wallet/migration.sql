-- 20261027120000_add_agent_wallet
-- 代理商自有钱包（可分账经营收入，与服务商 ProviderWallet 隔离）+ 流水；
-- TemplateOrder 扩代理商分账归属（下单时快照 provider.agentId，金额默认 0 兼容历史行）。

CREATE TABLE IF NOT EXISTS "agent_wallets" (
  "id"           TEXT      NOT NULL,
  "agent_id"     TEXT      NOT NULL,
  "balance"      INTEGER   NOT NULL DEFAULT 0,
  "frozen"       INTEGER   NOT NULL DEFAULT 0,
  "total_income" INTEGER   NOT NULL DEFAULT 0,
  "withdrawn"    INTEGER   NOT NULL DEFAULT 0,
  "updated_at"   TIMESTAMP(3) NOT NULL,
  CONSTRAINT "agent_wallets_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "agent_wallets_agent_id_key" ON "agent_wallets" ("agent_id");

CREATE TABLE IF NOT EXISTS "agent_wallet_logs" (
  "id"             TEXT      NOT NULL,
  "agent_id"       TEXT      NOT NULL,
  "type"           TEXT      NOT NULL,
  "amount"         INTEGER   NOT NULL,
  "balance_after"  INTEGER   NOT NULL,
  "ref_type"       TEXT,
  "ref_id"         TEXT,
  "note"           TEXT,
  "created_at"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "agent_wallet_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "agent_wallet_logs_agent_id_idx" ON "agent_wallet_logs" ("agent_id");
CREATE INDEX IF NOT EXISTS "agent_wallet_logs_created_at_idx" ON "agent_wallet_logs" ("created_at");

ALTER TABLE "TemplateOrder" ADD COLUMN IF NOT EXISTS "agent_id" TEXT;
ALTER TABLE "TemplateOrder" ADD COLUMN IF NOT EXISTS "agent_income" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "TemplateOrder_agent_id_idx" ON "TemplateOrder" ("agent_id");
