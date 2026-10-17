-- 营销分组 ↔ 批量请柬项目 1:1 绑定（决策 7 选 A）
-- 依据：docs/营销分组-功能策划建议.md §5-7 —— 不绑定则第二次执行会新建项目，
--       语义漂移且已购额度作废。载体用新增 projectId 列，不用 memberType='BATCH_PROJECT' 成员。
-- 约束：projectId 无外键（BatchRenderProject 由 invitation 模块管理，且项目可被清理），
--       绑定关系由应用层维护；索引服务常用查询（按分组查绑定项目）。
ALTER TABLE "MarketingGroup" ADD COLUMN IF NOT EXISTS "project_id" TEXT;
CREATE INDEX IF NOT EXISTS "MarketingGroup_project_id_idx" ON "MarketingGroup"("project_id");
