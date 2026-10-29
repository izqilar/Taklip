-- 任务 T09：多层角色交互流转状态机 —— 五表 + 五枚举
-- 规范：docs/多层角色交互流转状态机-标准化开发文档.md §8
--
-- 定位（§1.3）：本组表是「编排留痕层」，**不是**领域真相。
--   · 未新增 / 未修改 Template.status、ProviderContract.signStage、RecruitLead.stage；
--   · 二者由 FlowPipelineService 在同事务内双写保持一致（§17.2），漂移经对账告警发现（§17.3）。
--
-- 不可变性（§8.7）：flow_transitions / flow_sign_records / flow_attachments 为 append-only，
--   应用层不提供 UPDATE / DELETE 路由；FK 的 Cascade / SetNull 仅为「删除工单」时的清理路径。
--
-- 全部语句幂等（IF NOT EXISTS / DO-EXCEPTION），可安全重放。

-- ─── STMT 1 ─── 枚举类型（已存在则跳过）
DO $$ BEGIN
  CREATE TYPE "FlowKind" AS ENUM (
    'TEMPLATE_APPROVAL', 'BUSINESS_DEVELOPMENT', 'ROLE_UPGRADE',
    'CONTRACT_SIGNING', 'AGREEMENT_SUPPLEMENT', 'QUALIFICATION_UPLOAD'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "FlowStatus" AS ENUM (
    'DRAFT', 'PENDING', 'IN_REVIEW', 'SUPPLEMENT_REQUIRED', 'SUPPLEMENTING',
    'APPROVED', 'REJECTED', 'SIGNING', 'SIGNED', 'COMPLETED',
    'WITHDRAWN', 'VOIDED', 'CLOSED'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "FlowAction" AS ENUM (
    'CREATE', 'EDIT', 'SUBMIT', 'REASSIGN', 'CLAIM',
    'REQUEST_SUPPLEMENT', 'SUBMIT_SUPPLEMENT', 'RESUME_REVIEW',
    'APPROVE', 'REJECT', 'WITHDRAW', 'START_SIGNING', 'SIGN',
    'DECLINE_SIGN', 'COMPLETE', 'EXPIRE', 'VOID', 'CLOSE', 'REOPEN'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "FlowAttachmentCategory" AS ENUM ('FILE', 'IMAGE', 'AUDIO', 'VIDEO');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "FlowSeat" AS ENUM ('INITIATOR', 'COUNTERPART', 'OBSERVER', 'SIGNATORY');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ─── STMT 2 ─── 工单聚合根
CREATE TABLE IF NOT EXISTS "flow_tickets" (
  "id"              TEXT           NOT NULL,
  "code"            TEXT           NOT NULL,
  "kind"            "FlowKind"     NOT NULL,
  "status"          "FlowStatus"   NOT NULL DEFAULT 'DRAFT',
  "def_version"     INTEGER        NOT NULL DEFAULT 1,
  "version"         INTEGER        NOT NULL DEFAULT 1,
  "title"           TEXT           NOT NULL,
  "summary"         TEXT,
  "initiator_id"    TEXT           NOT NULL,
  "initiator_role"  "Role"         NOT NULL,
  "counterpart_role" "Role",
  "handler_id"      TEXT,
  "region_path"     TEXT,
  "priority"        INTEGER        NOT NULL DEFAULT 0,
  "review_round"    INTEGER        NOT NULL DEFAULT 0,
  "sign_cursor"     INTEGER        NOT NULL DEFAULT 0,
  "biz_domain"      TEXT,
  "biz_id"          TEXT,
  "risk_flags"      TEXT[]         NOT NULL DEFAULT ARRAY[]::TEXT[],
  "stage_entered_at" TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at"      TIMESTAMP(3),
  "closed_reason"   TEXT,
  "created_at"      TIMESTAMP(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"      TIMESTAMP(3)   NOT NULL,

  CONSTRAINT "flow_tickets_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "flow_tickets_code_key" ON "flow_tickets" ("code");
-- 同一领域对象 + 同一 kind 仅一条编排单；注意 PG 对含 NULL 的组合允许多行（§8.2 注）
CREATE UNIQUE INDEX IF NOT EXISTS "flow_tickets_biz_domain_biz_id_kind_key"
  ON "flow_tickets" ("biz_domain", "biz_id", "kind");
-- 索引对齐扫描谓词（§8.5）
CREATE INDEX IF NOT EXISTS "flow_tickets_kind_status_stage_entered_at_idx"
  ON "flow_tickets" ("kind", "status", "stage_entered_at");
CREATE INDEX IF NOT EXISTS "flow_tickets_status_stage_entered_at_idx"
  ON "flow_tickets" ("status", "stage_entered_at");
CREATE INDEX IF NOT EXISTS "flow_tickets_handler_id_status_idx"
  ON "flow_tickets" ("handler_id", "status");
CREATE INDEX IF NOT EXISTS "flow_tickets_initiator_id_status_idx"
  ON "flow_tickets" ("initiator_id", "status");
CREATE INDEX IF NOT EXISTS "flow_tickets_counterpart_role_status_idx"
  ON "flow_tickets" ("counterpart_role", "status");
CREATE INDEX IF NOT EXISTS "flow_tickets_region_path_idx" ON "flow_tickets" ("region_path");
CREATE INDEX IF NOT EXISTS "flow_tickets_expires_at_idx" ON "flow_tickets" ("expires_at");

-- ─── STMT 3 ─── 流转留痕（append-only）
CREATE TABLE IF NOT EXISTS "flow_transitions" (
  "id"               TEXT          NOT NULL,
  "ticket_id"        TEXT          NOT NULL,
  "seq"              INTEGER       NOT NULL,
  "from_status"      "FlowStatus"  NOT NULL,
  "to_status"        "FlowStatus"  NOT NULL,
  "action"           "FlowAction"  NOT NULL,
  "actor_id"         TEXT          NOT NULL,
  "actor_role"       "Role"        NOT NULL,
  "actor_region_path" TEXT,
  "reason"           TEXT,
  "reason_code"      TEXT,
  "attachment_ids"   TEXT[]        NOT NULL DEFAULT ARRAY[]::TEXT[],
  "snapshot"         JSONB         NOT NULL,
  "idempotency_key"  TEXT          NOT NULL,
  "notify_status"    TEXT,
  "created_at"       TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "flow_transitions_pkey" PRIMARY KEY ("id")
);

-- 幂等键唯一（§9.5 L2）：并发重复写在此被挡下 → 视为幂等命中而非错误
CREATE UNIQUE INDEX IF NOT EXISTS "flow_transitions_ticket_id_idempotency_key_key"
  ON "flow_transitions" ("ticket_id", "idempotency_key");
CREATE UNIQUE INDEX IF NOT EXISTS "flow_transitions_ticket_id_seq_key"
  ON "flow_transitions" ("ticket_id", "seq");
CREATE INDEX IF NOT EXISTS "flow_transitions_ticket_id_created_at_idx"
  ON "flow_transitions" ("ticket_id", "created_at");

-- ─── STMT 4 ─── 流转附件（引用 Asset，不重复造存储列）
CREATE TABLE IF NOT EXISTS "flow_attachments" (
  "id"            TEXT                     NOT NULL,
  "ticket_id"     TEXT                     NOT NULL,
  "transition_id" TEXT,
  "asset_id"      TEXT                     NOT NULL,
  "owner_id"      TEXT                     NOT NULL,
  "owner_role"    "Role"                   NOT NULL,
  "category"      "FlowAttachmentCategory" NOT NULL,
  "label"         TEXT,
  "created_at"    TIMESTAMP(3)             NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "flow_attachments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "flow_attachments_ticket_id_idx" ON "flow_attachments" ("ticket_id");
CREATE INDEX IF NOT EXISTS "flow_attachments_transition_id_idx" ON "flow_attachments" ("transition_id");
CREATE INDEX IF NOT EXISTS "flow_attachments_asset_id_idx" ON "flow_attachments" ("asset_id");

-- ─── STMT 5 ─── 参与方席位
CREATE TABLE IF NOT EXISTS "flow_participants" (
  "id"         TEXT        NOT NULL,
  "ticket_id"  TEXT        NOT NULL,
  "user_id"    TEXT        NOT NULL,
  "role"       "Role"      NOT NULL,
  "seat"       "FlowSeat"  NOT NULL,
  "sign_order" INTEGER,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "flow_participants_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "flow_participants_ticket_id_user_id_key"
  ON "flow_participants" ("ticket_id", "user_id");
CREATE INDEX IF NOT EXISTS "flow_participants_user_id_idx" ON "flow_participants" ("user_id");
CREATE INDEX IF NOT EXISTS "flow_participants_ticket_id_sign_order_idx"
  ON "flow_participants" ("ticket_id", "sign_order");

-- ─── STMT 6 ─── 签署证据（append-only）
CREATE TABLE IF NOT EXISTS "flow_sign_records" (
  "id"            TEXT        NOT NULL,
  "ticket_id"     TEXT        NOT NULL,
  "transition_id" TEXT        NOT NULL,
  "signer_id"     TEXT        NOT NULL,
  "signer_role"   "Role"      NOT NULL,
  "order"         INTEGER     NOT NULL,
  "content_hash"  TEXT        NOT NULL,
  "asset_id"      TEXT,
  "signed_at"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "method"        TEXT        NOT NULL DEFAULT 'PLATFORM_CONFIRM',
  "ip"            TEXT,
  "user_agent"    TEXT,

  CONSTRAINT "flow_sign_records_pkey" PRIMARY KEY ("id")
);

-- 同一人在同一单只签一次（§9.5 L3，SIGN 并发兜底）
CREATE UNIQUE INDEX IF NOT EXISTS "flow_sign_records_ticket_id_signer_id_key"
  ON "flow_sign_records" ("ticket_id", "signer_id");
CREATE INDEX IF NOT EXISTS "flow_sign_records_ticket_id_order_idx"
  ON "flow_sign_records" ("ticket_id", "order");

-- ─── STMT 7 ─── 外键
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'flow_transitions_ticket_id_fkey'
  ) THEN
    ALTER TABLE "flow_transitions"
      ADD CONSTRAINT "flow_transitions_ticket_id_fkey"
      FOREIGN KEY ("ticket_id") REFERENCES "flow_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'flow_attachments_ticket_id_fkey'
  ) THEN
    ALTER TABLE "flow_attachments"
      ADD CONSTRAINT "flow_attachments_ticket_id_fkey"
      FOREIGN KEY ("ticket_id") REFERENCES "flow_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- onDelete: SetNull —— 正常情况下留痕不会被删，兜底防止删除逻辑误级联抹除附件引用
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'flow_attachments_transition_id_fkey'
  ) THEN
    ALTER TABLE "flow_attachments"
      ADD CONSTRAINT "flow_attachments_transition_id_fkey"
      FOREIGN KEY ("transition_id") REFERENCES "flow_transitions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Asset 用 Restrict：附件绑定期间禁止物理删除底层资产（保护历史回放所需原文）
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'flow_attachments_asset_id_fkey'
  ) THEN
    ALTER TABLE "flow_attachments"
      ADD CONSTRAINT "flow_attachments_asset_id_fkey"
      FOREIGN KEY ("asset_id") REFERENCES "Asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'flow_participants_ticket_id_fkey'
  ) THEN
    ALTER TABLE "flow_participants"
      ADD CONSTRAINT "flow_participants_ticket_id_fkey"
      FOREIGN KEY ("ticket_id") REFERENCES "flow_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'flow_sign_records_ticket_id_fkey'
  ) THEN
    ALTER TABLE "flow_sign_records"
      ADD CONSTRAINT "flow_sign_records_ticket_id_fkey"
      FOREIGN KEY ("ticket_id") REFERENCES "flow_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
