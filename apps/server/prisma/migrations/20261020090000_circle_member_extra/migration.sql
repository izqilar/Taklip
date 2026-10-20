-- CircleMember.extra：无专属列的采集字段容器（2026-10-20）
-- 背景：「活动设计」勾选的记录性占位符里，桌号 table_no / 丈夫姓名 husband_name /
-- 夫人姓名 wife_name 及运营端自定义占位符没有对应的 CircleMember 列。
-- 若不落地，这些字段在「添加成员」表单里要么消失（静默丢弃，用户以为存了），
-- 要么阻塞整个联动。故增设 extra JSONB 兜底，值形如 {"table_no":"3","husband_name":"张三"}。
-- 与 collect_field_defs 同属「设计期快照」语义：键来自占位符注册表，值由圈主录入。
ALTER TABLE "CircleMember" ADD COLUMN IF NOT EXISTS "extra" JSONB NOT NULL DEFAULT '{}';
