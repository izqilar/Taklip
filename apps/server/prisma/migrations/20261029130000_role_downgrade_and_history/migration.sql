-- 资格申请归属转移与角色降级管线（T2）
-- 字段：User 冻结态 / QualificationApplication·TeamJoinApplication 提交身份快照 / 降级三表 / 角色历史审计
-- 执行链：prisma db execute --file → prisma migrate resolve --applied → prisma generate

-- 1. User 冻结态字段（降级发起即冻结，阻断新业务）
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "suspended_at" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "suspended_reason" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "pending_role_change_id" TEXT;
CREATE INDEX IF NOT EXISTS "User_suspended_at_idx" ON "User"("suspended_at");

-- 2. QualificationApplication 提交身份快照 / 被升级覆盖的冗余单标记
ALTER TABLE "QualificationApplication" ADD COLUMN IF NOT EXISTS "applicant_role_at_submission" TEXT;
ALTER TABLE "QualificationApplication" ADD COLUMN IF NOT EXISTS "superseded_by_id" TEXT;
CREATE INDEX IF NOT EXISTS "QualificationApplication_applicant_role_at_submission_idx"
  ON "QualificationApplication"("applicant_role_at_submission");

-- 3. TeamJoinApplication 提交身份快照
ALTER TABLE "TeamJoinApplication" ADD COLUMN IF NOT EXISTS "applicant_role_at_submission" TEXT;

-- 4. 降级申请主表
CREATE TABLE IF NOT EXISTS "RoleDowngradeApplication" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "from_role" TEXT NOT NULL,
    "target_role" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "successor_id" TEXT,
    "to_admin" BOOLEAN NOT NULL DEFAULT FALSE,
    "status" TEXT NOT NULL DEFAULT 'DOWNGRADE_PENDING',
    "frozen_at" TIMESTAMP(3),
    "code" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RoleDowngradeApplication_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "RoleDowngradeApplication_code_key"
  ON "RoleDowngradeApplication"("code");
CREATE INDEX IF NOT EXISTS "RoleDowngradeApplication_user_id_status_idx"
  ON "RoleDowngradeApplication"("user_id", "status");

-- 5. 降级流转记录
CREATE TABLE IF NOT EXISTS "RoleDowngradeTransition" (
    "id" TEXT NOT NULL,
    "application_id" TEXT NOT NULL,
    "from_status" TEXT NOT NULL,
    "to_status" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "actor_name" TEXT,
    "reason" TEXT,
    "snapshot" JSONB,
    "idempotency_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RoleDowngradeTransition_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "RoleDowngradeTransition_application_id_idempotency_key_key"
  ON "RoleDowngradeTransition"("application_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "RoleDowngradeTransition_application_id_created_at_idx"
  ON "RoleDowngradeTransition"("application_id", "created_at");

-- 6. 降级阶段校验（预留：冻结/接管/撤销三关留痕）
CREATE TABLE IF NOT EXISTS "RoleDowngradeStageCheck" (
    "id" TEXT NOT NULL,
    "application_id" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "item_code" TEXT NOT NULL,
    "passed" BOOLEAN NOT NULL,
    "level" TEXT NOT NULL,
    "detail" TEXT,
    "checked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RoleDowngradeStageCheck_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "RoleDowngradeStageCheck_application_id_stage_idx"
  ON "RoleDowngradeStageCheck"("application_id", "stage");

-- 7. 角色历史审计（追加式）
CREATE TABLE IF NOT EXISTS "RoleHistory" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "from_role" TEXT,
    "to_role" TEXT,
    "reason" TEXT,
    "operator_id" TEXT,
    "operator_role" TEXT,
    "ref_id" TEXT,
    "snapshot" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RoleHistory_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "RoleHistory_user_id_created_at_idx"
  ON "RoleHistory"("user_id", "created_at");
