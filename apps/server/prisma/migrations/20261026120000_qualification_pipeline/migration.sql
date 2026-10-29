-- 升级管线标准化（P0）：申请单号 / 落地状态 / 流转记录 / 阶段校验结果
-- 按项目迁移铁律手写，执行链：db execute --file → migrate resolve --applied → generate

-- 1. QualificationApplication 新增字段
ALTER TABLE "QualificationApplication" ADD COLUMN IF NOT EXISTS "code" TEXT;
ALTER TABLE "QualificationApplication" ADD COLUMN IF NOT EXISTS "settle_status" TEXT NOT NULL DEFAULT 'NONE';
ALTER TABLE "QualificationApplication" ADD COLUMN IF NOT EXISTS "settle_error" TEXT;
ALTER TABLE "QualificationApplication" ADD COLUMN IF NOT EXISTS "settled_at" TIMESTAMP(3);
ALTER TABLE "QualificationApplication" ADD COLUMN IF NOT EXISTS "stage_entered_at" TIMESTAMP(3);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'QualificationApplication_code_key'
  ) THEN
    CREATE UNIQUE INDEX "QualificationApplication_code_key" ON "QualificationApplication"("code");
  END IF;
END $$;

-- 2. 状态流转记录
CREATE TABLE IF NOT EXISTS "QualificationTransition" (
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
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "QualificationTransition_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "QualificationTransition_application_id_created_at_idx"
  ON "QualificationTransition"("application_id", "created_at");
CREATE INDEX IF NOT EXISTS "QualificationTransition_action_idx"
  ON "QualificationTransition"("action");
CREATE INDEX IF NOT EXISTS "QualificationTransition_actor_id_idx"
  ON "QualificationTransition"("actor_id");
CREATE INDEX IF NOT EXISTS "QualificationTransition_application_id_action_idx"
  ON "QualificationTransition"("application_id", "action");

-- 3. 阶段校验结果
CREATE TABLE IF NOT EXISTS "QualificationStageCheck" (
    "id" TEXT NOT NULL,
    "application_id" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "item_code" TEXT NOT NULL,
    "passed" BOOLEAN NOT NULL,
    "level" TEXT NOT NULL,
    "detail" TEXT,
    "checked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "QualificationStageCheck_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "QualificationStageCheck_application_id_stage_idx"
  ON "QualificationStageCheck"("application_id", "stage");
CREATE INDEX IF NOT EXISTS "QualificationStageCheck_application_id_item_code_idx"
  ON "QualificationStageCheck"("application_id", "item_code");

-- 4. 超时扫描支撑索引（按状态分页扫描 + 环节停留时长）
CREATE INDEX IF NOT EXISTS "QualificationApplication_status_stage_entered_at_idx"
  ON "QualificationApplication"("status", "stage_entered_at");

-- 5. 历史数据兜底：stage_entered_at 为空时回落 created_at，保证扫描可用
UPDATE "QualificationApplication"
SET "stage_entered_at" = COALESCE("stage_entered_at", "created_at")
WHERE "stage_entered_at" IS NULL;
