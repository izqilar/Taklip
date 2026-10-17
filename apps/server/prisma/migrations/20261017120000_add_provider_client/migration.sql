-- 补齐 ProviderClient / ProviderClientReach 建表迁移（修复策划文档 §1.4「部署」级缺陷）
--
-- 背景：两模型早已存在于 schema.prisma，但本地开发库是当年 `db push` 直接推上去的，
-- migrations 目录从未生成对应 SQL → 新环境执行 `prisma migrate deploy` 会缺这两张表，
-- 服务商客户维护 / 营销分组 CLIENT 候选池一上线就 500。
-- 本迁移按本地库实勘 DDL 逐字还原（列序、类型、默认值、索引名全部对齐 information_schema / pg_indexes），
-- 全部 IF NOT EXISTS 幂等 —— 对已存在表的本地库是零操作，对新环境是建表。
--
-- 实勘基准（2026-10-17）：
--   ProviderClient      14 列（createdAt/updatedAt 为 camelCase：schema 该两字段无 @map）；4 行种子数据
--   ProviderClientReach  11 列（created_at snake：schema 有 @map；无 updatedAt：schema 本就未定义）

-- ==== STMT 1 ==== ProviderClient 建表
CREATE TABLE IF NOT EXISTS "ProviderClient" (
  "id" TEXT NOT NULL,
  "provider_id" TEXT NOT NULL,
  "client_no" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "total_spend" INTEGER NOT NULL DEFAULT 0,
  "last_service" TEXT,
  "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "prefs" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "channels" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "interactions" INTEGER NOT NULL DEFAULT 0,
  "last_maintain" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProviderClient_pkey" PRIMARY KEY ("id")
);

-- ==== STMT 2 ==== ProviderClient.client_no 唯一索引（schema @unique）
CREATE UNIQUE INDEX IF NOT EXISTS "ProviderClient_client_no_key" ON "ProviderClient"("client_no");

-- ==== STMT 3 ==== ProviderClient.provider_id 索引（schema @@index([providerId])）
CREATE INDEX IF NOT EXISTS "ProviderClient_provider_id_idx" ON "ProviderClient"("provider_id");

-- ==== STMT 4 ==== ProviderClientReach 建表
CREATE TABLE IF NOT EXISTS "ProviderClientReach" (
  "id" TEXT NOT NULL,
  "provider_id" TEXT NOT NULL,
  "client_id" TEXT NOT NULL,
  "client_no" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "amount" INTEGER,
  "valid_to" TIMESTAMP(3),
  "subject" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProviderClientReach_pkey" PRIMARY KEY ("id")
);

-- ==== STMT 5 ==== ProviderClientReach.provider_id 索引（schema @@index([providerId])）
CREATE INDEX IF NOT EXISTS "ProviderClientReach_provider_id_idx" ON "ProviderClientReach"("provider_id");

-- ==== STMT 6 ==== ProviderClientReach.client_id 索引（schema @@index([clientId])）
CREATE INDEX IF NOT EXISTS "ProviderClientReach_client_id_idx" ON "ProviderClientReach"("client_id");
