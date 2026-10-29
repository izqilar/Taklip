-- 流转记录幂等键：保证「重复提交 / 重试」只产生一条流转记录（不变量 I11）
ALTER TABLE "QualificationTransition" ADD COLUMN IF NOT EXISTS "idempotency_key" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'QualificationTransition_application_id_idempotency_key_key'
  ) THEN
    CREATE UNIQUE INDEX "QualificationTransition_application_id_idempotency_key_key"
      ON "QualificationTransition"("application_id", "idempotency_key");
  END IF;
END $$;
