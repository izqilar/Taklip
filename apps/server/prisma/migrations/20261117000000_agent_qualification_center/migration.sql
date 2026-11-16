-- 代理商「资质中心」独立化改造（2026-11-17）
-- 1) agent_license：代理商主体资质证照（SELF，owner_id = AGENT 本人）
-- 2) business_application / business_transition：业务申请经营许可管线（与资质申请完全独立）
-- 3) user_feature_grant：审批通过后写入的动态能力授权
-- 幂等：全程 IF NOT EXISTS；列名与 schema.prisma 的 @map 一致。

-- ── 1. 代理商主体资质证照 ──
CREATE TABLE IF NOT EXISTS "AgentLicense" (
  "id"            TEXT        NOT NULL,
  "owner_id"      TEXT        NOT NULL,
  "lic_no"        TEXT        NOT NULL,
  "name"          TEXT        NOT NULL,
  "type"          TEXT        NOT NULL,
  "cert_no"       TEXT        NOT NULL,
  "issuer"        TEXT,
  "valid_from"    TIMESTAMPTZ,
  "valid_to"      TIMESTAMPTZ,
  "long_term"     BOOLEAN     NOT NULL DEFAULT false,
  "expire_remind" TEXT,
  "status"        TEXT        NOT NULL DEFAULT '待审核',
  "description"   TEXT,
  "attachments"   JSONB,
  "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "agent_license_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "agent_license_owner_id_idx" ON "AgentLicense" ("owner_id");
CREATE INDEX IF NOT EXISTS "agent_license_owner_id_status_idx" ON "AgentLicense" ("owner_id", "status");

-- ── 2. 业务申请主表 ──
CREATE TABLE IF NOT EXISTS "BusinessApplication" (
  "id"                 TEXT        NOT NULL,
  "code"               TEXT,
  "applicant_id"       TEXT        NOT NULL,
  "business_name"      TEXT        NOT NULL,
  "business_types"     JSONB       NOT NULL,
  "scope_region_path"  TEXT,
  "scope_targets"      JSONB       NOT NULL,
  "valid_from"         TIMESTAMPTZ,
  "valid_until"        TIMESTAMPTZ,
  "capability_proof"   JSONB,
  "description"        TEXT,
  "agreement_accepted" BOOLEAN     NOT NULL DEFAULT false,
  "status"             TEXT        NOT NULL DEFAULT 'DRAFT',
  "reason"             TEXT,
  "review_note"        TEXT,
  "reviewed_by_id"     TEXT,
  "reviewed_at"        TIMESTAMPTZ,
  "stage_entered_at"   TIMESTAMPTZ,
  "cycle"              INTEGER     NOT NULL DEFAULT 1,
  "settlement_status"  TEXT        NOT NULL DEFAULT 'NONE',
  "settlement_error"   TEXT,
  "created_at"         TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at"         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "business_application_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "business_application_code_key" UNIQUE ("code")
);
CREATE INDEX IF NOT EXISTS "business_application_applicant_id_idx" ON "BusinessApplication" ("applicant_id");
CREATE INDEX IF NOT EXISTS "business_application_status_idx" ON "BusinessApplication" ("status");
CREATE INDEX IF NOT EXISTS "business_application_status_valid_until_idx" ON "BusinessApplication" ("status", "valid_until");
CREATE INDEX IF NOT EXISTS "business_application_applicant_id_status_idx" ON "BusinessApplication" ("applicant_id", "status");

-- ── 3. 业务申请流转记录 ──
CREATE TABLE IF NOT EXISTS "BusinessTransition" (
  "id"              TEXT        NOT NULL,
  "application_id"  TEXT        NOT NULL,
  "from_status"     TEXT        NOT NULL,
  "to_status"       TEXT        NOT NULL,
  "action"          TEXT        NOT NULL,
  "actor_id"        TEXT        NOT NULL,
  "actor_role"      TEXT        NOT NULL,
  "actor_name"      TEXT,
  "reason"          TEXT,
  "snapshot"        JSONB,
  "idempotency_key" TEXT,
  "created_at"      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "business_transition_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "business_transition_app_idem_key" ON "BusinessTransition" ("application_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "business_transition_app_created_idx" ON "BusinessTransition" ("application_id", "created_at");
CREATE INDEX IF NOT EXISTS "business_transition_action_idx" ON "BusinessTransition" ("action");
CREATE INDEX IF NOT EXISTS "business_transition_actor_idx" ON "BusinessTransition" ("actor_id");

-- ── 4. 动态能力授权 ──
CREATE TABLE IF NOT EXISTS "UserFeatureGrant" (
  "id"                   TEXT        NOT NULL,
  "user_id"              TEXT        NOT NULL,
  "feature_key"          TEXT        NOT NULL,
  "business_type_codes"  JSONB       NOT NULL,
  "source_application_id" TEXT,
  "scope_region_path"    TEXT,
  "valid_from"           TIMESTAMPTZ,
  "valid_until"          TIMESTAMPTZ,
  "status"               TEXT        NOT NULL DEFAULT 'ACTIVE',
  "created_at"           TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at"           TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "user_feature_grant_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "user_feature_grant_user_feature_key" ON "UserFeatureGrant" ("user_id", "feature_key");
CREATE INDEX IF NOT EXISTS "user_feature_grant_user_status_idx" ON "UserFeatureGrant" ("user_id", "status");
CREATE INDEX IF NOT EXISTS "user_feature_grant_status_valid_until_idx" ON "UserFeatureGrant" ("status", "valid_until");

-- ── 外键（User 反向关系的正向约束；用 DO 块幂等，若已存在则跳过） ──
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agent_license_owner_fkey') THEN
    ALTER TABLE "AgentLicense" ADD CONSTRAINT "agent_license_owner_fkey" FOREIGN KEY ("owner_id") REFERENCES "User"(id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_application_applicant_fkey') THEN
    ALTER TABLE "BusinessApplication" ADD CONSTRAINT "business_application_applicant_fkey" FOREIGN KEY ("applicant_id") REFERENCES "User"(id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_application_reviewer_fkey') THEN
    ALTER TABLE "BusinessApplication" ADD CONSTRAINT "business_application_reviewer_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "User"(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_transition_application_fkey') THEN
    ALTER TABLE "BusinessTransition" ADD CONSTRAINT "business_transition_application_fkey" FOREIGN KEY ("application_id") REFERENCES "BusinessApplication"(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_feature_grant_user_fkey') THEN
    ALTER TABLE "UserFeatureGrant" ADD CONSTRAINT "user_feature_grant_user_fkey" FOREIGN KEY ("user_id") REFERENCES "User"(id) ON DELETE CASCADE;
  END IF;
END $$;
