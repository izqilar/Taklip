-- 流转工单枚举新增 TEAM_JOIN（团队加入镜像 kind）。
-- 仅纯枚举增值，不改动任何表结构；PG15 允许在事务内 ALTER TYPE ADD VALUE。
ALTER TYPE "FlowKind" ADD VALUE 'TEAM_JOIN';
