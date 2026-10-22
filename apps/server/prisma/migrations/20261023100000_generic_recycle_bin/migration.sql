-- 通用回收站（2026-10-23）
-- 依据本轮需求「配对记录删除 + 回收站通用化」：
--   1. 建表 RecycleItem（通用回收站登记表：被删内容名称/归属类型/删除时间/快照 meta）
--   2. BatchRenderProject 增补 deleted_at（配对记录软删；DRAFT 态仍走物理删除不入站）
--   3. Project 增补 deleted_at（请柬作品软删入站；冻结期作品仍禁止删除）
--   4. 既有社交圈软删数据迁移：为已软删的 SocialCircle 补写 RecycleItem 行（功能迁移与兼容），
--      使旧数据在新通用回收站立即可见、可恢复、可彻底删除。
--
-- 全部语句幂等（IF NOT EXISTS / ON CONFLICT DO NOTHING），可重复执行。

-- ==== STMT 1 ==== RecycleItem 建表
CREATE TABLE IF NOT EXISTS "RecycleItem" (
  "id" TEXT NOT NULL,
  "content_type" TEXT NOT NULL,
  "content_id" TEXT NOT NULL,
  "content_name" TEXT NOT NULL,
  "owner_id" TEXT NOT NULL,
  "owner_type" TEXT NOT NULL DEFAULT 'SELF',
  "org_id" TEXT,
  "client_id" TEXT,
  "deleted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "meta" JSONB NOT NULL DEFAULT '{}',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "RecycleItem_pkey" PRIMARY KEY ("id")
);

-- ==== STMT 2 ==== RecycleItem 索引（与 schema @@index 逐一对应）
CREATE UNIQUE INDEX IF NOT EXISTS "RecycleItem_content_type_content_id_key" ON "RecycleItem"("content_type", "content_id");
CREATE INDEX IF NOT EXISTS "RecycleItem_owner_id_owner_type_deleted_at_idx" ON "RecycleItem"("owner_id", "owner_type", "deleted_at");
CREATE INDEX IF NOT EXISTS "RecycleItem_content_type_idx" ON "RecycleItem"("content_type");

-- ==== STMT 3 ==== BatchRenderProject：软删列 + 索引
ALTER TABLE "BatchRenderProject" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "BatchRenderProject_owner_id_deleted_at_idx" ON "BatchRenderProject"("owner_id", "deleted_at");

-- ==== STMT 4 ==== Project：软删列（复用既有 [userId] 索引，不新增）
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMP(3);

-- ==== STMT 5 ==== 既有社交圈软删数据迁移（兼容：旧回收站数据进通用站）
-- owner 维度整行复制；meta 带入站时成员数与类型快照（供列表展示）。
-- deleted_at 沿用圈子原软删时间，保持「删除时间」口径连续。
INSERT INTO "RecycleItem" ("id", "content_type", "content_id", "content_name", "owner_id", "owner_type", "org_id", "client_id", "deleted_at", "meta", "created_at")
SELECT
  gen_random_uuid()::text,
  'CIRCLE',
  c."id",
  c."name",
  c."owner_id",
  c."owner_type",
  c."org_id",
  c."client_id",
  c."deleted_at",
  jsonb_build_object(
    'memberCount', (SELECT COUNT(*) FROM "CircleMember" m WHERE m."circle_id" = c."id"),
    'type', c."type",
    'visibility', c."visibility"
  ),
  NOW()
FROM "SocialCircle" c
WHERE c."deleted_at" IS NOT NULL
ON CONFLICT ("content_type", "content_id") DO NOTHING;
