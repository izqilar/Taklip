-- 注册管线改造：整型会员状态机 + 身份认证材料校验标记 + OCR 校验审计表
-- 幂等：全部使用 IF NOT EXISTS；存量账号统一视为正式会员，避免新策略误锁既有 dev / 测试账号。
-- 表名 "User"（User 模型无 @@map）；枚举类型 "Role" / "MemberLevel" 由既有迁移创建。

ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "member_state" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "member_state_updated_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "state_version" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "registration_role" "Role",
  ADD COLUMN IF NOT EXISTS "identity_material_verified" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "identity_material_verified_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "identity_material_check_status" TEXT,
  ADD COLUMN IF NOT EXISTS "identity_material_check_message" TEXT;

CREATE INDEX IF NOT EXISTS "User_member_state_idx" ON "User"("member_state");

-- 存量账号：迁移前已存在的行一律视为正式会员（ACTIVE=1），并同步社交圈展示枚举，
-- 保证 memberState / memberLevel 不出现互相矛盾的真相源。
-- 条件带 member_state_updated_at IS NULL：即使脚本被重复执行，也不会把之后新注册的
-- 预备会员（注册入口会显式写状态时间）误升为正式会员。
UPDATE "User"
SET "member_state" = 1,
    "member_state_updated_at" = CURRENT_TIMESTAMP,
    "state_version" = 1,
    "member_level" = 'FORMAL',
    "formalized_at" = COALESCE("formalized_at", CURRENT_TIMESTAMP)
WHERE "member_state" = 0
  AND "member_state_updated_at" IS NULL;

CREATE TABLE IF NOT EXISTS "identity_material_checks" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "front_key" TEXT,
  "back_key" TEXT,
  "result" TEXT NOT NULL DEFAULT 'PENDING',
  "confidence" DOUBLE PRECISION,
  "simulated" BOOLEAN NOT NULL DEFAULT false,
  "front_fields" JSONB,
  "back_fields" JSONB,
  "message" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "identity_material_checks_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "identity_material_checks_user_id_created_at_idx"
  ON "identity_material_checks"("user_id", "created_at");

DO $$
BEGIN
  ALTER TABLE "identity_material_checks"
    ADD CONSTRAINT "identity_material_checks_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
