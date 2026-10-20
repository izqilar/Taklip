-- 社交圈体系（2026-10-19）
-- 依据《电子请柬+社交圈体系 字段架构重构报告.md》/《字段架构重构-标准化落地开发规范.md》§4
--
-- 内容：
--   1. User 增补社交资料 6 列（unionid / member_level / gender / contact_address / birthday / formalized_at）
--   2. PlaceholderRegistry 增补 source 三值来源列（SYSTEM / CUSTOM / AUTO）
--   3. 建表 SocialCircle / CircleMember / InvitationActivity / ActivityGuest / ActivityInteraction
--   4. 占位符数据：新增新人名义常量 groom_name / bride_name，删除合并单字段 couple_names
--
-- 全部语句幂等（IF NOT EXISTS / ON CONFLICT），可重复执行。

-- ==== STMT 1 ==== User：社交资料增量列
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "unionid" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "member_level" TEXT NOT NULL DEFAULT 'PROVISIONAL';
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "gender" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "contact_address" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "birthday" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "formalized_at" TIMESTAMP(3);

-- ==== STMT 2 ==== User：unionid 唯一索引（部分唯一，空值不冲突）
CREATE UNIQUE INDEX IF NOT EXISTS "User_unionid_key" ON "User"("unionid");

-- ==== STMT 3 ==== PlaceholderRegistry：source 三值来源列
ALTER TABLE "PlaceholderRegistry" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'SYSTEM';

-- ==== STMT 4 ==== SocialCircle 建表
CREATE TABLE IF NOT EXISTS "SocialCircle" (
  "id" TEXT NOT NULL,
  "owner_id" TEXT NOT NULL,
  "owner_type" TEXT NOT NULL DEFAULT 'SELF',
  "org_id" TEXT,
  "client_id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL DEFAULT 'OTHER',
  "description" TEXT,
  "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "visibility" TEXT NOT NULL DEFAULT 'PRIVATE',
  "archived_at" TIMESTAMP(3),
  "deleted_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SocialCircle_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "SocialCircle_owner_id_owner_type_idx" ON "SocialCircle"("owner_id", "owner_type");
CREATE INDEX IF NOT EXISTS "SocialCircle_owner_type_org_id_client_id_idx" ON "SocialCircle"("owner_type", "org_id", "client_id");
CREATE INDEX IF NOT EXISTS "SocialCircle_visibility_idx" ON "SocialCircle"("visibility");

-- ==== STMT 5 ==== CircleMember 建表
CREATE TABLE IF NOT EXISTS "CircleMember" (
  "id" TEXT NOT NULL,
  "circle_id" TEXT NOT NULL,
  "user_id" TEXT,
  "identity" TEXT,
  "member_name" TEXT NOT NULL,
  "member_title" TEXT,
  "relation" TEXT,
  "is_creator" BOOLEAN NOT NULL DEFAULT false,
  "join_source" TEXT NOT NULL,
  "remark" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "joined_at" TIMESTAMP(3),
  "left_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CircleMember_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "CircleMember_circle_id_user_id_key" ON "CircleMember"("circle_id", "user_id");
CREATE UNIQUE INDEX IF NOT EXISTS "CircleMember_circle_id_identity_key" ON "CircleMember"("circle_id", "identity");
CREATE INDEX IF NOT EXISTS "CircleMember_user_id_status_idx" ON "CircleMember"("user_id", "status");
CREATE INDEX IF NOT EXISTS "CircleMember_circle_id_status_idx" ON "CircleMember"("circle_id", "status");

-- ==== STMT 6 ==== InvitationActivity 建表
CREATE TABLE IF NOT EXISTS "InvitationActivity" (
  "id" TEXT NOT NULL,
  "owner_id" TEXT NOT NULL,
  "owner_type" TEXT NOT NULL DEFAULT 'SELF',
  "org_id" TEXT,
  "client_id" TEXT,
  "circle_id" TEXT,
  "list_id" TEXT,
  "template_id" TEXT,
  "render_project_id" TEXT,
  "title" TEXT NOT NULL,
  "type" TEXT NOT NULL DEFAULT 'OTHER',
  "groom_name" TEXT,
  "bride_name" TEXT,
  "activity_date" TIMESTAMP(3) NOT NULL,
  "ceremony_at" TIMESTAMP(3),
  "banquet_at" TIMESTAMP(3),
  "venue_name" TEXT,
  "venue_address" TEXT,
  "venue_lat" DOUBLE PRECISION,
  "venue_lng" DOUBLE PRECISION,
  "host_name" TEXT,
  "collect_field_defs" JSONB NOT NULL DEFAULT '[]',
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "InvitationActivity_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "InvitationActivity_owner_id_owner_type_idx" ON "InvitationActivity"("owner_id", "owner_type");
CREATE INDEX IF NOT EXISTS "InvitationActivity_circle_id_idx" ON "InvitationActivity"("circle_id");
CREATE INDEX IF NOT EXISTS "InvitationActivity_status_idx" ON "InvitationActivity"("status");

-- ==== STMT 7 ==== ActivityGuest 建表
CREATE TABLE IF NOT EXISTS "ActivityGuest" (
  "id" TEXT NOT NULL,
  "activity_id" TEXT NOT NULL,
  "record_id" TEXT,
  "circle_member_id" TEXT,
  "user_id" TEXT,
  "invite_code" TEXT NOT NULL,
  "guest_name" TEXT NOT NULL,
  "phone_enc" TEXT,
  "wx_openid" TEXT,
  "unionid" TEXT,
  "provisional_profile" JSONB,
  "subscribe_auth" BOOLEAN NOT NULL DEFAULT false,
  "subscribe_tpl_id" TEXT,
  "subscribe_granted_at" TIMESTAMP(3),
  "push_status" TEXT NOT NULL DEFAULT 'PENDING',
  "pushed_at" TIMESTAMP(3),
  "first_viewed_at" TIMESTAMP(3),
  "rsvp_submitted" BOOLEAN NOT NULL DEFAULT false,
  "rsvp_at" TIMESTAMP(3),
  "rsvp_data" JSONB,
  "joined_circle_at" TIMESTAMP(3),
  "table_no" TEXT,
  "remark" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ActivityGuest_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ActivityGuest_invite_code_key" ON "ActivityGuest"("invite_code");
CREATE INDEX IF NOT EXISTS "ActivityGuest_activity_id_idx" ON "ActivityGuest"("activity_id");
CREATE INDEX IF NOT EXISTS "ActivityGuest_user_id_idx" ON "ActivityGuest"("user_id");
CREATE INDEX IF NOT EXISTS "ActivityGuest_push_status_idx" ON "ActivityGuest"("push_status");

-- ==== STMT 8 ==== ActivityInteraction 建表
CREATE TABLE IF NOT EXISTS "ActivityInteraction" (
  "id" TEXT NOT NULL,
  "activity_id" TEXT NOT NULL,
  "guest_id" TEXT,
  "user_id" TEXT,
  "type" TEXT NOT NULL,
  "content" TEXT,
  "amount_cents" INTEGER,
  "is_anonymous" BOOLEAN NOT NULL DEFAULT false,
  "reply_remark" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ActivityInteraction_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ActivityInteraction_activity_id_idx" ON "ActivityInteraction"("activity_id");
CREATE INDEX IF NOT EXISTS "ActivityInteraction_guest_id_idx" ON "ActivityInteraction"("guest_id");

-- ==== STMT 9 ==== 占位符：新人名义常量 groom_name / bride_name（batch 作用域）
-- 2026-10-19 决策：原合并单字段 couple_names 拆分为两个独立字段，
-- 以支持双人联合名义与各自单独名义的请柬制作。
INSERT INTO "PlaceholderRegistry" ("id", "key", "type", "label", "hint", "default_value", "scope", "source", "required_def", "status", "legacy", "created_at", "updated_at")
VALUES
  (gen_random_uuid()::text, 'groom_name', 'text', '新郎姓名', '婚礼请柬新人名义：新郎姓名', '', 'batch', 'SYSTEM', true, 'visible', false, NOW(), NOW()),
  (gen_random_uuid()::text, 'bride_name', 'text', '新娘姓名', '婚礼请柬新人名义：新娘姓名', '', 'batch', 'SYSTEM', true, 'visible', false, NOW(), NOW())
ON CONFLICT ("key") DO UPDATE
  SET "label" = EXCLUDED."label",
      "hint" = EXCLUDED."hint",
      "scope" = 'batch',
      "source" = 'SYSTEM',
      "required_def" = true,
      "updated_at" = NOW();

-- ==== STMT 10 ==== 占位符：删除被拆分的合并单字段 couple_names
DELETE FROM "PlaceholderRegistry" WHERE "key" = 'couple_names';
