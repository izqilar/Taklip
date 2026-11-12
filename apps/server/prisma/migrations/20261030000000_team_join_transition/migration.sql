-- 加入团队申请（JOIN 隧道）收编统一管线（U5）
-- 新增 TeamJoinTransition 流转留痕表，与 QualificationTransition / RoleDowngradeTransition 对称。
-- 执行链：prisma db execute --file → prisma migrate resolve --applied → prisma generate

-- 1. 加入团队申请流转记录
CREATE TABLE IF NOT EXISTS "TeamJoinTransition" (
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
    CONSTRAINT "TeamJoinTransition_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "TeamJoinTransition_application_id_idempotency_key_key"
  ON "TeamJoinTransition"("application_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "TeamJoinTransition_application_id_created_at_idx"
  ON "TeamJoinTransition"("application_id", "created_at");

-- 2. 外键：TeamJoinTransition.application_id → TeamJoinApplication.id
--    TeamJoinApplication 已存在，仅补建引用关系（不级联删除，保留流转历史）。
ALTER TABLE "TeamJoinTransition"
    ADD CONSTRAINT "TeamJoinTransition_application_id_fkey"
    FOREIGN KEY ("application_id") REFERENCES "TeamJoinApplication"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
