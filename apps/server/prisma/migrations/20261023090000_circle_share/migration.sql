-- 社交圈共享（2026-10-23）
-- 依据本轮需求「社交圈共享给服务商(代客) + 共享给他人」：
--   1. CircleMember 增补 guest_visible（共享给他人时，成员对宾客可见开关）
--   2. 新建 CircleShare 表（圈→服务商/宾客 共享关系，字段级隐私 + 随时取消）
--
-- 全部语句幂等（IF NOT EXISTS / ON CONFLICT DO NOTHING / ADD COLUMN IF NOT EXISTS），可重复执行。

-- ==== STMT 1 ==== CircleMember.guest_visible（DO 块幂等，兼容老版本 PG 不支持 ADD COLUMN IF NOT EXISTS）
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'CircleMember' AND column_name = 'guest_visible'
  ) THEN
    ALTER TABLE "CircleMember" ADD COLUMN "guest_visible" BOOLEAN NOT NULL DEFAULT false;
  END IF;
END $$;

-- ==== STMT 2 ==== CircleShare 建表
CREATE TABLE IF NOT EXISTS "CircleShare" (
  "id" TEXT NOT NULL,
  "circle_id" TEXT NOT NULL,
  "share_kind" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "owner_id" TEXT NOT NULL,
  "owner_type" TEXT NOT NULL DEFAULT 'SELF',
  "org_id" TEXT,
  "client_id" TEXT,
  "field_keys" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "member_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "shared_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revoked_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "CircleShare_pkey" PRIMARY KEY ("id")
);

-- ==== STMT 3 ==== CircleShare 约束与索引（与 schema @@unique / @@index 逐一对应）
CREATE INDEX IF NOT EXISTS "CircleShare_targetId_shareKind_revokedAt_idx" ON "CircleShare"("target_id", "share_kind", "revoked_at");
CREATE INDEX IF NOT EXISTS "CircleShare_circleId_revokedAt_idx" ON "CircleShare"("circle_id", "revoked_at");

-- 唯一约束在老版本 PG 不支持 ADD CONSTRAINT IF NOT EXISTS，改用 DO 块幂等
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_name = 'CircleShare_circleId_shareKind_targetId_key' AND table_name = 'CircleShare'
  ) THEN
    ALTER TABLE "CircleShare"
      ADD CONSTRAINT "CircleShare_circleId_shareKind_targetId_key" UNIQUE ("circle_id", "share_kind", "target_id");
  END IF;
END $$;

-- ==== STMT 4 ==== CircleShare.circle_id → SocialCircle.id 外键（级联删除）
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_name = 'CircleShare_circleId_fkey' AND table_name = 'CircleShare'
  ) THEN
    ALTER TABLE "CircleShare"
      ADD CONSTRAINT "CircleShare_circleId_fkey"
      FOREIGN KEY ("circle_id") REFERENCES "SocialCircle"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
