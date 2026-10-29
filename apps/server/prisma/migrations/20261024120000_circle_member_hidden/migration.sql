-- 成员隐藏（2026-10-24）：CircleMember.hidden
-- 勾选后该成员在所有下游场景（批量生成 / 共享转发 / 成员端名单）不可见且不参与选择；
-- 仅圈主在「圈内名单」编辑页可勾选/取消，取消后即时恢复可见。
ALTER TABLE "CircleMember" ADD COLUMN "hidden" BOOLEAN NOT NULL DEFAULT false;
