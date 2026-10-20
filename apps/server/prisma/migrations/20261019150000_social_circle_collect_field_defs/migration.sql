-- 社交圈「活动设计」采集字段快照（2026-10-19）
-- 依据 docs/社交圈活动设计-字段采集选择器开发文档.md §3.3
--
-- 内容：
--   1. SocialCircle 增补 collect_field_defs JSONB 列（默认 '[]'）
--
-- 语义：组织者在「创建社交圈」页的「活动设计」区勾选要向宾客采集的信息字段，
--   结果以 CollectFieldDef[] 快照固化到社交圈上。快照而非引用 PlaceholderRegistry：
--   注册表后续改标签/下架条目，不 retroactive 改变已建成社交圈的采集口径。
--   清洗规则见 packages/core/src/collect-fields.ts 的 sanitizeCollectFieldDefs。
--
-- 全部语句幂等（IF NOT EXISTS），可重复执行；零数据回填（新列默认空数组）。

ALTER TABLE "SocialCircle" ADD COLUMN IF NOT EXISTS "collect_field_defs" JSONB NOT NULL DEFAULT '[]';
