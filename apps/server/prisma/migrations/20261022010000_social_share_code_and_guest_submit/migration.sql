-- 社交圈链路改造（2026-10-22）：活动级分享邀请码 + 宾客自助提交时间
--
-- 背景（产品定稿）：邀请模板对全场通用，无需按人员逐条生成邀请码。
--   发起人点「分享邀请码」一次性生成本活动的 shareCode，通过微信 / H5 分享给宾客；
--   宾客自填采集字段提交后，服务端按 微信身份码（wx_openid / unionid）或已注册用户 ID
--   区分人，并把个人信息写入 ActivityGuest + 圈内名单（CircleMember）。
--
-- 1) InvitationActivity.share_code：活动级邀请码（唯一；空 = 尚未生成）
-- 2) ActivityGuest.share_submitted_at：宾客自助提交时间（空 = 待处理，非空 = 已处理）
--    与 rsvp_submitted（请柬回执）语义独立，不复用。
--
-- 表名/列名拼写以既有 DDL 为准：schema 无 @@map，表名即 model 名；列名为 snake_case。

ALTER TABLE "InvitationActivity" ADD COLUMN IF NOT EXISTS "share_code" TEXT;
ALTER TABLE "ActivityGuest" ADD COLUMN IF NOT EXISTS "share_submitted_at" TIMESTAMP(3);

-- 唯一索引：同一邀请码不得指向两个活动（NULL 不参与唯一约束，历史数据安全）
CREATE UNIQUE INDEX IF NOT EXISTS "InvitationActivity_share_code_key" ON "InvitationActivity"("share_code");
