-- 把占位符管理现有全部记录固化为「系统默认」（2026-10-20）
-- 依据：这些 key 与展示名已成为系统级默认口径（含运营端补充的「关系 / 活动图片」），
--       需要在新建环境初始化后同样存在，且不可被误删。
-- 处置：legacy = true（列表「来源」列展示「系统默认」，服务层 deletePlaceholder 拒绝删除）
--       source = 'SYSTEM'（规范 §3.4 字段来源分类）。
-- 说明：legacy 仅拦截删除，不限制编辑（标签/提示/默认值/序号/状态仍可维护）。

UPDATE "PlaceholderRegistry"
SET legacy = true, source = 'SYSTEM'
WHERE legacy = false OR source <> 'SYSTEM';
