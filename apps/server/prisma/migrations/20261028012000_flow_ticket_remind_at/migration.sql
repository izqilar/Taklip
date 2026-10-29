-- 任务 T18 配套：FlowTicket 增加 reminded_at（催办冷却的持久化依据）
--
-- 文档 §8.2 的字段清单里没有这一列，实现催办冷却时补上的理由：
--   §14.1 定义了 `POST /tickets/:id/remind`（受冷却约束），而「上次何时催办过」
--   必须持久化，否则进程重启即失效、冷却可被反复绕过。
--   可选方案里曾考虑复用 Message 表按 bizId 反查最近一条提醒消息，
--   但那会让「扫描器」每次都对每张工单做一次消息表查询，且提醒与通知语义耦合；
--   单列 + 复用已有的 (expiresAt) 同款模式最省事也最直白。

ALTER TABLE "flow_tickets" ADD COLUMN IF NOT EXISTS "reminded_at" TIMESTAMP(3);
