-- 用户画像标签字典（总台唯一真源）+ 口径版本快照
-- 幂等：全程 IF NOT EXISTS；表名/列名与 schema.prisma 的 @@map/@map 一致。
CREATE TABLE IF NOT EXISTS "profile_tag" (
  "id"             TEXT        NOT NULL,
  "code"           TEXT        NOT NULL,
  "dimension"      TEXT        NOT NULL,
  "level"          TEXT        NOT NULL DEFAULT 'L2',
  "parent_code"    TEXT,
  "labels"         JSONB       NOT NULL,
  "definition"     TEXT,
  "positives"      JSONB,
  "negatives"      JSONB,
  "source_type"    TEXT        NOT NULL DEFAULT 'SELF',
  "sensitivity"    TEXT        NOT NULL DEFAULT 'BUSINESS',
  "view_scope"     JSONB       NOT NULL,
  "status"         TEXT        NOT NULL DEFAULT 'DRAFT',
  "version"        INTEGER     NOT NULL DEFAULT 1,
  "effective_from" TIMESTAMPTZ,
  "effective_to"   TIMESTAMPTZ,
  "sort_order"     INTEGER     NOT NULL DEFAULT 0,
  "remark"         TEXT,
  "created_at"     TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at"     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "profile_tag_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "profile_tag_code_key" UNIQUE ("code")
);
CREATE INDEX IF NOT EXISTS "profile_tag_dimension_level_idx" ON "profile_tag" ("dimension", "level");
CREATE INDEX IF NOT EXISTS "profile_tag_status_idx" ON "profile_tag" ("status");
CREATE INDEX IF NOT EXISTS "profile_tag_parent_code_idx" ON "profile_tag" ("parent_code");

CREATE TABLE IF NOT EXISTS "profile_tag_version" (
  "id"          TEXT        NOT NULL,
  "tag_id"      TEXT        NOT NULL,
  "version"     INTEGER     NOT NULL,
  "snapshot"    JSONB       NOT NULL,
  "reason"      TEXT,
  "operator_id" TEXT,
  "created_at"  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "profile_tag_version_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "profile_tag_version_tag_id_version_key" UNIQUE ("tag_id", "version")
);
CREATE INDEX IF NOT EXISTS "profile_tag_version_tag_id_idx" ON "profile_tag_version" ("tag_id");
