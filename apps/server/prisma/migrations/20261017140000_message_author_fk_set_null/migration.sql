-- Message.authorId 外键动作对齐（RESTRICT → SET NULL）
--
-- 背景（2026-10-17 迁移漂移排查）：
--   20261002160000_message_author_nullable 只把 author_id 改为可空（支持「系统通知」），
--   但没有动外键动作；库里实勘为 ON DELETE RESTRICT，而 schema 的 author 关系未声明 onDelete
--   → Prisma 对可选关系的默认动作是 SET NULL（migrate diff 实勘期望值亦为 SET NULL ON UPDATE CASCADE）。
--   真实影响：admin.service.ts:589 硬删用户时，只要该用户 author 过任何 Message，
--   RESTRICT 直接抛外键违例（500）——「可空 author」的设计意图（删用户后消息保留、作者置空）
--   在库层被 RESTRICT 抵消。recipient_id 的外键本就是 SET NULL，两者行为不一致。
--
-- 修法：换外键动作，与 schema 默认意图、与 recipient_id 既有行为逐字对齐。
-- DROP/ADD 均 IF EXISTS 幂等；新环境 migrate deploy 时本迁移同样生效（init 建的 RESTRICT 也会被换掉）。

-- ==== STMT 1 ==== 去掉旧外键（RESTRICT）
ALTER TABLE "Message" DROP CONSTRAINT IF EXISTS "Message_author_id_fkey";

-- ==== STMT 2 ==== 按 schema 默认意图重建（SET NULL ON UPDATE CASCADE）
ALTER TABLE "Message" ADD CONSTRAINT "Message_author_id_fkey"
  FOREIGN KEY ("author_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
