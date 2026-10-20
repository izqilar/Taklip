-- CircleMember 圈内联系资料列（2026-10-19，对齐规范 §7.3 名单页字段集）
-- 全部可空：存量成员与新加入的预备用户均无这些资料，不设默认值。
ALTER TABLE "CircleMember" ADD COLUMN IF NOT EXISTS "gender" TEXT;
ALTER TABLE "CircleMember" ADD COLUMN IF NOT EXISTS "phone_enc" TEXT;
ALTER TABLE "CircleMember" ADD COLUMN IF NOT EXISTS "unit" TEXT;
ALTER TABLE "CircleMember" ADD COLUMN IF NOT EXISTS "wechat" TEXT;
ALTER TABLE "CircleMember" ADD COLUMN IF NOT EXISTS "qq" TEXT;
ALTER TABLE "CircleMember" ADD COLUMN IF NOT EXISTS "address" TEXT;
