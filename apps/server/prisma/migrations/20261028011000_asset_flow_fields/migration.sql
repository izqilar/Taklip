-- 任务 T10：Asset 扩展 —— 承载流转状态机的富媒体（§7.3）
-- 规范：docs/多层角色交互流转状态机-标准化开发文档.md §7.3
--
-- 三处改动（FlowAttachment 以 assetId 引用 Asset，不新增存储列）：
--   ① 新增 "origin"     —— gallery | flow | media，孤儿回收的安全定位依据
--   ② 新增 "duration_ms" —— 音视频时长（前端预览用）
--   ③ 新增组合索引 (origin, status) —— 孤儿扫描谓词 `origin='flow' AND status='uploading'`
--
-- 说明：Asset.type 为 TEXT 列（非 PG 枚举），流转文档类直接写入 'file' 值，
--       无需 DDL 变更；上层由 flow-core 的类别白名单与魔数校验约束（§7.2）。

-- ─── STMT 1 ─── 来源标记（孤儿 GC 的必要条件；缺失则无法区分图库图与流转件）
ALTER TABLE "Asset" ADD COLUMN IF NOT EXISTS "origin" TEXT;

-- ─── STMT 2 ─── 音视频时长
ALTER TABLE "Asset" ADD COLUMN IF NOT EXISTS "duration_ms" INTEGER;

-- ─── STMT 3 ─── 孤儿扫描索引
CREATE INDEX IF NOT EXISTS "Asset_origin_status_idx" ON "Asset" ("origin", "status");

-- ─── 回滚指引（如需撤销，顺序相反）───
-- DROP INDEX IF EXISTS "Asset_origin_status_idx";
-- ALTER TABLE "Asset" DROP COLUMN IF EXISTS "duration_ms";
-- ALTER TABLE "Asset" DROP COLUMN IF EXISTS "origin";
