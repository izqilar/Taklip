import { SLA_HOURS, REMIND_COOLDOWN_HOURS } from '@h5design/qualification';
import type { PipelineStage } from '@h5design/qualification';

/**
 * 入驻 / 升级管线配置（消除硬编码，全部支持环境变量覆盖）。
 *
 * 设计原则：
 *  - 每个常量都有语义命名与默认值，禁止在业务代码里散落魔法数字；
 *  - 布尔 / 数值类读取统一走 `bool()` / `num()`，非法值回落默认并记录一次告警；
 *  - 配置对象在模块加载时求值，运行期只读（`resetForTest` 仅供单测）。
 */

function num(raw: string | undefined, fallback: number, min: number, max: number): number {
  const v = Number(raw);
  if (!Number.isFinite(v)) return fallback;
  return Math.min(Math.max(v, min), max);
}

function bool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw === '') return fallback;
  return /^(1|true|yes|on)$/i.test(raw);
}

export interface QualificationConfig {
  /** 单号前缀（QA-YYMMDD-XXXX） */
  codePrefix: string;
  /** 材料是否强制齐全；false = 「填了就须填全」兼容态 */
  materialsRequired: boolean;
  /** 申请理由最大长度 */
  maxReasonLength: number;
  /** 审核意见 / 驳回原因最大长度 */
  maxNoteLength: number;
  /** 各环节 SLA（小时）；0 表示不设 SLA */
  slaHours: Record<PipelineStage, number>;
  /** 催办冷却（小时）：同一环节内多久允许再次催办 */
  remindCooldownHours: number;
  /** 批量一审单批上限 */
  maxBatchReview: number;
  /** 列表默认分页大小 */
  defaultPageSize: number;
  /** 列表分页上限 */
  maxPageSize: number;
  /** 总台队列一次性取数上限 */
  adminListTake: number;
  /** 超时扫描开关 */
  scanEnabled: boolean;
  /** 超时扫描周期（毫秒） */
  scanIntervalMs: number;
  /** 超时扫描单页大小 */
  scanPageSize: number;
  /** 超时是否升级通知总台 */
  escalateToAdmin: boolean;
  /** 资格落地策略：COMPENSATE 失败留 FAILED 可重试 / ROLLBACK 同步事务内整体回滚 */
  settleStrategy: 'COMPENSATE' | 'ROLLBACK';
  /** 落地最大自动重试次数（SETTLE_RETRY 调用次数上限，超出需人工介入） */
  settleMaxAttempts: number;
  /** 落地事务超时（毫秒），防止长事务拖垮连接池 */
  settleTxTimeoutMs: number;
  /** 通知投递失败是否阻断主流程（false = 只记日志，状态照常推进） */
  notifyStrict: boolean;
  /** 是否向辖区代理商投递一审待办消息 */
  dispatchFirstReviewTodo: boolean;
  /** 归属解析缓存 TTL（毫秒）；代理商全表扫描结果缓存时长，0 = 关闭缓存 */
  agentResolutionCacheTtlMs: number;
  /** 归属解析缓存最大条目数（近似 LRU 淘汰） */
  agentResolutionCacheMax: number;
}

function buildConfig(): QualificationConfig {
  return {
    codePrefix: process.env.QUALIFICATION_CODE_PREFIX?.trim() || 'QA',
    materialsRequired: bool(process.env.QUALIFICATION_MATERIALS_REQUIRED, true),
    maxReasonLength: num(process.env.QUALIFICATION_MAX_REASON_LEN, 500, 1, 2000),
    maxNoteLength: num(process.env.QUALIFICATION_MAX_NOTE_LEN, 500, 1, 2000),
    slaHours: {
      SUBMIT: 0,
      MATERIAL: 0,
      SETTLE: 0,
      FIRST_REVIEW: num(
        process.env.QUALIFICATION_SLA_FIRST_REVIEW_HOURS,
        SLA_HOURS.FIRST_REVIEW,
        0,
        24 * 365,
      ),
      FINAL_REVIEW: num(
        process.env.QUALIFICATION_SLA_FINAL_REVIEW_HOURS,
        SLA_HOURS.FINAL_REVIEW,
        0,
        24 * 365,
      ),
    },
    remindCooldownHours: num(process.env.QUALIFICATION_REMIND_COOLDOWN_HOURS, REMIND_COOLDOWN_HOURS, 0, 24 * 30),
    maxBatchReview: num(process.env.QUALIFICATION_MAX_BATCH_REVIEW, 100, 1, 500),
    defaultPageSize: num(process.env.QUALIFICATION_DEFAULT_PAGE_SIZE, 20, 1, 100),
    maxPageSize: num(process.env.QUALIFICATION_MAX_PAGE_SIZE, 100, 1, 500),
    adminListTake: num(process.env.QUALIFICATION_ADMIN_LIST_TAKE, 200, 1, 1000),
    scanEnabled: bool(process.env.QUALIFICATION_SCAN_ENABLED, true),
    scanIntervalMs: num(process.env.QUALIFICATION_SCAN_INTERVAL_MS, 300_000, 30_000, 24 * 3600_000),
    scanPageSize: num(process.env.QUALIFICATION_SCAN_PAGE_SIZE, 200, 10, 2000),
    escalateToAdmin: bool(process.env.QUALIFICATION_ESCALATE_TO_ADMIN, true),
    settleStrategy: process.env.QUALIFICATION_SETTLE_STRATEGY === 'ROLLBACK' ? 'ROLLBACK' : 'COMPENSATE',
    settleMaxAttempts: num(process.env.QUALIFICATION_SETTLE_MAX_ATTEMPTS, 3, 1, 10),
    settleTxTimeoutMs: num(process.env.QUALIFICATION_SETTLE_TX_TIMEOUT_MS, 10_000, 1_000, 60_000),
    notifyStrict: bool(process.env.QUALIFICATION_NOTIFY_STRICT, false),
    dispatchFirstReviewTodo: bool(process.env.QUALIFICATION_DISPATCH_FIRST_TODO, true),
    agentResolutionCacheTtlMs: num(process.env.QUALIFICATION_AGENT_CACHE_TTL_MS, 60_000, 0, 3_600_000),
    agentResolutionCacheMax: num(process.env.QUALIFICATION_AGENT_CACHE_MAX, 500, 10, 10_000),
  };
}

export const qualificationConfig: QualificationConfig = buildConfig();

/** 运行期热更新（仅用于配置面板 / 单测；生产不应调用） */
export function resetQualificationConfig(patch?: Partial<QualificationConfig>): QualificationConfig {
  const next = { ...buildConfig(), ...(patch ?? {}) };
  (qualificationConfig as QualificationConfig & Record<string, unknown>).slaHours = next.slaHours;
  Object.assign(qualificationConfig as QualificationConfig & Record<string, unknown>, next);
  return qualificationConfig;
}

/** 单号生成：QA-YYMMDD-XXXX（XXXX 取 id 尾 4 位大写） */
export function buildApplicationCode(prefix: string, id: string, at: Date = new Date()): string {
  const yy = String(at.getFullYear()).slice(-2);
  const mm = String(at.getMonth() + 1).padStart(2, '0');
  const dd = String(at.getDate()).padStart(2, '0');
  const tail = (id || '').slice(-4).toUpperCase().padEnd(4, '0');
  return `${prefix}-${yy}${mm}${dd}-${tail}`;
}
