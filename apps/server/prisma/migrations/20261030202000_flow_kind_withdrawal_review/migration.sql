-- 流转中心新增业务类型：提现审核（Phase 4，mirrorOnly 单向投影）
-- FlowTicket.kind 为 PG 原生枚举 FlowKind，新增取值须 ALTER TYPE ADD VALUE。
-- 执行链：prisma db execute --file → prisma migrate resolve --applied → prisma generate
ALTER TYPE "FlowKind" ADD VALUE IF NOT EXISTS 'WITHDRAWAL_REVIEW';
