-- 流转中心镜像单关联（Phase 4：提现 WITHDRAWAL_REVIEW，mirrorOnly 单向投影）
-- Withdrawal 加一列 flow_ticket_id，指向 flow_tickets.id（镜像投影工单）。
-- ⚠️ 本表无 @@map，实际表名为大小写敏感的 "Withdrawal"（非 withdrawals）；
--    领域 status/reviewStage 仍为唯一真相（资金闸门），本列仅投影关联，绝不参与动账。
-- 执行链：prisma db execute --file → prisma migrate resolve --applied → prisma generate

ALTER TABLE "Withdrawal" ADD COLUMN IF NOT EXISTS "flow_ticket_id" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname = 'Withdrawal_flow_ticket_id_key'
  ) THEN
    CREATE UNIQUE INDEX "Withdrawal_flow_ticket_id_key"
      ON "Withdrawal"("flow_ticket_id");
  END IF;
END $$;
