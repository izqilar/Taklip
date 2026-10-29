/**
 * 流转模块运行参数（文档 §12 配置化参数清单）。
 *
 * 分层：
 *   L1 env（本文件）—— 部署期固定项：开关、周期、上限；
 *   L2 DB 单例 `flow_operational_config`（T26）—— 运营期可调项。
 *
 * 取值优先级：**DB > env > 内建默认**。运营在后台改完即时生效，无需重启进程。
 * env 优先于内建默认，是为了让「该环境的默认行为」能被 IaC 统一管理；
 * DB 再优先于 env，是因为运营侧调整不该需要改部署配置。
 */
const envStr = (k: string, d: string): string => process.env[k] ?? d;
const envInt = (k: string, d: number): number => {
  const v = Number.parseInt(process.env[k] ?? '', 10);
  return Number.isFinite(v) ? v : d;
};
const envBool = (k: string, d: boolean): boolean => {
  const raw = (process.env[k] ?? '').trim().toLowerCase();
  if (raw === '') return d;
  return raw === '1' || raw === 'true' || raw === 'on';
};

const MB = 1024 * 1024;

export const flowConfig = {
  /** 单号前缀（§9.4） */
  codePrefix: envStr('FLOW_CODE_PREFIX', 'FL'),
  /** 单号撞唯一索引的最大重试次数 */
  codeMaxAttempts: envInt('FLOW_CODE_MAX_ATTEMPTS', 5),

  /** 驳回 / 补充原因长度上限 */
  maxReasonLength: envInt('FLOW_MAX_REASON_LEN', 500),
  /** 单次数控（审核意见）长度上限 */
  maxNoteLength: envInt('FLOW_MAX_NOTE_LEN', 500),
  /** 单次转移允许携带的附件数量上限 */
  maxAttachmentsPerTransition: envInt('FLOW_MAX_ATTACHMENTS', 20),

  /** 类别大小上限（字节），取 §7.2 表 */
  sizeLimits: {
    FILE: envInt('FLOW_MAX_FILE_BYTES', 50 * MB),
    IMAGE: envInt('FLOW_MAX_IMAGE_BYTES', 20 * MB),
    AUDIO: envInt('FLOW_MAX_AUDIO_BYTES', 100 * MB),
    VIDEO: envInt('FLOW_MAX_VIDEO_BYTES', 500 * MB),
  },

  /** 分页 */
  defaultPageSize: envInt('FLOW_DEFAULT_PAGE_SIZE', 20),
  maxPageSize: envInt('FLOW_MAX_PAGE_SIZE', 100),
  /** 批量处理上限 */
  maxBatchReview: envInt('FLOW_MAX_BATCH_REVIEW', 100),

  /** 超时扫描三件套 */
  scanEnabled: envBool('FLOW_SCAN_ENABLED', true),
  scanIntervalMs: envInt('FLOW_SCAN_INTERVAL_MS', 300_000),
  scanPageSize: envInt('FLOW_SCAN_PAGE_SIZE', 200),
  /** 单轮扫描最大处理条数（含 EXPIRE 与提醒），防止历史积压一次性打爆下游 */
  scanMaxActionsPerRun: envInt('FLOW_SCAN_MAX_ACTIONS', 200),
  /** EXPIRE 扫描子开关（§9.8 新增 `@@index([expiresAt])`） */
  expireScanEnabled: envBool('FLOW_EXPIRE_SCAN_ENABLED', true),
  /** 通知失败是否阻断主流转（§11.3 notifyStrict） */
  notifyStrict: envBool('FLOW_NOTIFY_STRICT', false),
  /** 催办冷却（小时） */
  remindCooldownHours: envInt('FLOW_REMIND_COOLDOWN_HOURS', 24),
  /** 孤儿 Asset 存活时长（小时） */
  orphanTtlHours: envInt('FLOW_ORPHAN_TTL_HOURS', 24),
  /** 超时是否升级总台 */
  escalateToAdmin: envBool('FLOW_ESCALATE_TO_ADMIN', true),
  /** 系统 actor id（EXPIRE / GC 等无人身写入用） */
  systemActorId: envStr('FLOW_SYSTEM_ACTOR_ID', 'system'),
  /** 孤儿 Asset 回收扫描周期（毫秒，T30 调度器） */
  orphanScanIntervalMs: envInt('FLOW_ORPHAN_SCAN_INTERVAL_MS', 24 * 3600_000),
  /** 双写对账扫描周期（毫秒，T30 调度器） */
  reconcileIntervalMs: envInt('FLOW_RECONCILE_INTERVAL_MS', 3600_000),
} as const;
