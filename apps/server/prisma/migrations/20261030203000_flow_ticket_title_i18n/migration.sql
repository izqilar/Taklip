-- 镜像单业务标题多语言（Phase 6）：
--   title      保留中文兜底（搜索 / 通知 / 导出 / 无 i18n 消费方）
--   title_key  系统生成标题的 i18n 模板键，前端优先按当前语言渲染
--   title_params 模板插值参数（金额、单号、姓名等业务原值），不预格式化
-- 历史镜像单 title_key 为空 → 前端回退 title（设计内降级），由 backfill 复跑补齐。
ALTER TABLE "flow_tickets" ADD COLUMN IF NOT EXISTS "title_key" TEXT;
ALTER TABLE "flow_tickets" ADD COLUMN IF NOT EXISTS "title_params" JSONB;
