-- 流转中心镜像单关联（Phase 2：mirrorOnly 单向投影）
-- QualificationApplication / TeamJoinApplication 各加一列 flow_ticket_id，
-- 指向 flow_tickets.id（镜像投影工单）。领域 status 仍为唯一真相，本列仅投影关联。
-- 执行链：prisma db execute --file → prisma migrate resolve --applied → prisma generate

-- 1. QualificationApplication 新增 flow_ticket_id
ALTER TABLE "QualificationApplication" ADD COLUMN IF NOT EXISTS "flow_ticket_id" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname = 'QualificationApplication_flow_ticket_id_key'
  ) THEN
    CREATE UNIQUE INDEX "QualificationApplication_flow_ticket_id_key"
      ON "QualificationApplication"("flow_ticket_id");
  END IF;
END $$;

-- 2. TeamJoinApplication 新增 flow_ticket_id
ALTER TABLE "TeamJoinApplication" ADD COLUMN IF NOT EXISTS "flow_ticket_id" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname = 'TeamJoinApplication_flow_ticket_id_key'
  ) THEN
    CREATE UNIQUE INDEX "TeamJoinApplication_flow_ticket_id_key"
      ON "TeamJoinApplication"("flow_ticket_id");
  END IF;
END $$;
