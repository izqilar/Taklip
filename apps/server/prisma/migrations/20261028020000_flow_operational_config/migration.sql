-- 流转模块运营配置单例（T26 / 文档 §12）
-- 仅存运行期可调覆盖项；缺行回落环境变量基线。
CREATE TABLE IF NOT EXISTS "flow_operational_config" (
  "id"                         text       NOT NULL,
  "scan_enabled"              boolean    NOT NULL DEFAULT true,
  "scan_interval_ms"           integer    NOT NULL DEFAULT 300000,
  "scan_page_size"            integer    NOT NULL DEFAULT 200,
  "scan_max_actions_per_run"   integer    NOT NULL DEFAULT 200,
  "expire_scan_enabled"        boolean    NOT NULL DEFAULT true,
  "escalate_to_admin"         boolean    NOT NULL DEFAULT true,
  "remind_cooldown_hours"      integer    NOT NULL DEFAULT 24,
  "orphan_ttl_hours"           integer    NOT NULL DEFAULT 24,
  "default_page_size"          integer    NOT NULL DEFAULT 20,
  "max_page_size"             integer    NOT NULL DEFAULT 100,
  "max_batch_review"           integer    NOT NULL DEFAULT 100,
  "notify_strict"              boolean    NOT NULL DEFAULT false,
  "sla_overrides"             jsonb,
  "updated_at"                timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_by"                text,
  CONSTRAINT "flow_operational_config_pkey" PRIMARY KEY ("id")
);
