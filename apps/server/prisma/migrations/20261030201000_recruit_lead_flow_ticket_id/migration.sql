-- 流转中心镜像单关联（Phase 4：招商 BUSINESS_DEVELOPMENT，mirrorOnly 单向投影）
-- RecruitLead 加一列 flow_ticket_id，指向 flow_tickets.id（镜像投影工单）。
-- ⚠️ 本表无 @@map，实际表名为大小写敏感的 "RecruitLead"（非 recruit_leads）；
--    领域 stage 仍为唯一真相，本列仅投影关联。
-- 执行链：prisma db execute --file → prisma migrate resolve --applied → prisma generate

ALTER TABLE "RecruitLead" ADD COLUMN IF NOT EXISTS "flow_ticket_id" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname = 'RecruitLead_flow_ticket_id_key'
  ) THEN
    CREATE UNIQUE INDEX "RecruitLead_flow_ticket_id_key"
      ON "RecruitLead"("flow_ticket_id");
  END IF;
END $$;
