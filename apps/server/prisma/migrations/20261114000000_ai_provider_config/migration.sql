-- 「平台设置 · AI接入」：模型接入配置 + 渲染角色（智能体角色设计）。
-- 手写迁移，遵循项目迁移流：db execute --file -> migrate resolve --applied -> generate。
-- 幂等：全程使用 IF NOT EXISTS / 冲突忽略；表名与 schema.prisma 中 @@map 一致。

CREATE TABLE IF NOT EXISTS "ai_provider_config" (
  "id"          TEXT    NOT NULL,
  "name"        TEXT    NOT NULL,
  "vendor"      TEXT    NOT NULL,
  "base_url"    TEXT    NOT NULL,
  "api_key"     TEXT,
  "model"       TEXT    NOT NULL,
  "is_default"  BOOLEAN NOT NULL DEFAULT false,
  "extra"       JSONB,
  "created_at"  TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at"  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "ai_provider_config_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ai_provider_config_vendor_idx" ON "ai_provider_config" ("vendor");

CREATE TABLE IF NOT EXISTS "ai_render_role" (
  "id"           TEXT    NOT NULL,
  "key"          TEXT    NOT NULL,
  "name"         TEXT    NOT NULL,
  "scene"        TEXT    NOT NULL,
  "persona"      TEXT    NOT NULL,
  "default_tone" TEXT    NOT NULL DEFAULT 'formal',
  "constraints"  TEXT,
  "enabled"      BOOLEAN NOT NULL DEFAULT true,
  "priority"     INTEGER NOT NULL DEFAULT 0,
  "created_at"   TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at"   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "ai_render_role_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ai_render_role_key_key" UNIQUE ("key")
);
CREATE INDEX IF NOT EXISTS "ai_render_role_scene_idx" ON "ai_render_role" ("scene");
CREATE INDEX IF NOT EXISTS "ai_render_role_enabled_idx" ON "ai_render_role" ("enabled");
