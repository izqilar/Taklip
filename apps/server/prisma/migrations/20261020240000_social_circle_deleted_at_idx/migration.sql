-- 社交圈回收站列表索引（对齐 GuestList 的 [ownerId, deletedAt]）
-- 表名/列名拼写以 20261019100000_social_circle_system 的实际 DDL 为准：
--   表 "SocialCircle"，列 "owner_id" / "deleted_at"（schema 无 @@map，表名即 model 名）
CREATE INDEX IF NOT EXISTS "SocialCircle_owner_id_deleted_at_idx" ON "SocialCircle"("owner_id", "deleted_at");
