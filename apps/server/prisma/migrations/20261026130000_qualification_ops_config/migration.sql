-- 20261026130000_qualification_ops_config
-- 入驻/升级管线运营配置覆盖层（单例表）。仅存显式覆盖，缺行即回落环境变量。

CREATE TABLE IF NOT EXISTS "qualification_operational_config" (
  "id"                       TEXT                      NOT NULL,
  "sla_first_review_hours"   INTEGER                   NOT NULL,
  "sla_final_review_hours"   INTEGER                   NOT NULL,
  "scan_enabled"             BOOLEAN                   NOT NULL,
  "scan_interval_ms"         INTEGER                   NOT NULL,
  "scan_page_size"           INTEGER                   NOT NULL,
  "escalate_to_admin"        BOOLEAN                   NOT NULL,
  "remind_cooldown_hours"    INTEGER                   NOT NULL,
  "updated_at"               TIMESTAMP(3)              NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_by"               TEXT,
  CONSTRAINT "qualification_operational_config_pkey" PRIMARY KEY ("id")
);
