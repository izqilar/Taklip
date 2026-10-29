/**
 * 工单单号生成（任务 T17 —— 对应文档 §9.4）。
 *
 * 为什么不用既有 `buildApplicationCode()`（`qualification.config.ts:122`）：
 *   它取 cuid 尾 4 位（36^4 ≈ 168 万，实际更窄），在 `code @unique` 下按生日悖论，
 *   **同日千级单据的碰撞概率约 26%** —— 对 SETTLE 当前的申请量可接受，
 *   但本模块面向全部六类业务（含高频的模板审批），必须换成随机域更大的方案。
 *
 * 本模块方案：
 *   格式  FL-YYMMDD-<Crockford base32(6)>      6 位 ≈ 10.7 亿组合
 *   健壮性 create 撞 P2002 → 重新随机，最多 `attempts`（默认 5）次
 *   兜底  5 次仍撞 → 抛 FlowCodeExhaustedError（500 FLOW_CODE_EXHAUSTED，人工介入）
 *
 * ⚠️ **禁止静默回落为序列号 / 时间戳**：那会把碰撞从「小概率失败」变成「必然重复或可枚举」，
 *   更难排查。宁可响亮地失败（有告警），也不要静悄悄产出错误数据。
 */
import { randomBytes } from 'crypto';
import { flowConfig } from './flow.config';

/** Crockford base32：剔除 I / L / O / U，避免手抄与 OCR 歧义 */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export const DEFAULT_CODE_MAX_ATTEMPTS = flowConfig.codeMaxAttempts;

export class FlowCodeExhaustedError extends Error {
  constructor(attempts: number) {
    super(`工单单号生成重试 ${attempts} 次仍撞唯一索引`);
    this.name = 'FlowCodeExhaustedError';
  }
}

/** YYMMDD（本地时区即可 —— 单号只用于排序与人工识别，不承担跨时区语义） */
export function dateTag(d: Date = new Date()): string {
  const yy = String(d.getFullYear()).slice(-2);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yy}${mm}${dd}`;
}

/** 生成 6 位随机 base32 段（无偏.implementation：先用 randomBytes 取字节再取模映射） */
export function randomSegment(len = 6): string {
  const bytes = randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i += 1) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

/** 完整单号（前缀取自 §12 的 `FLOW_CODE_PREFIX`） */
export function buildFlowCode(d: Date = new Date()): string {
  return `${flowConfig.codePrefix}-${dateTag(d)}-${randomSegment(6)}`;
}

/**
 * 带重试的单号获取：**必须传入事务内的 tryInsert**，让「尝试 + 占位」落在同一事务里。
 *
 * 用法（由 FlowPipelineService 在建单时调用）：
 * ```ts
 * const code = await retryFlowCode(5, async (c) => {
 *   const t = await db.flowTicket.create({ data: { ...rest, code: c } });
 *   return t;
 * });
 * ```
 * 这样每次尝试都是一次真实的 insert，撞号由 DB 唯一索引裁定，杜绝 check-then-act 竞态。
 */
export async function retryFlowCode<T>(
  tryCreate: (code: string, attempt: number) => Promise<T>,
  attempts = DEFAULT_CODE_MAX_ATTEMPTS,
  onExhausted?: (lastError: unknown) => void,
): Promise<T> {
  let lastError: unknown;
  for (let i = 1; i <= attempts; i += 1) {
    try {
      return await tryCreate(buildFlowCode(), i);
    } catch (e) {
      if (!isUniqueViolation(e)) throw e; // 非唯一冲突（约束 / 网络）直接上抛，不该重试
      lastError = e;
    }
  }
  onExhausted?.(lastError);
  throw new FlowCodeExhaustedError(attempts);
}

/** Prisma P2002 / 文本兜底识别 */
export function isUniqueViolation(e: unknown): boolean {
  const code = (e as { code?: string })?.code;
  return code === 'P2002' || /Unique constraint/i.test(String((e as Error)?.message ?? ''));
}
