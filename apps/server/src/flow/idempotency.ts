/**
 * 幂等键构造器（任务 T15 —— 对应文档 §9.3 / §9.5 L2）。
 *
 * 🔴 **本模块与 SETTLE 的关键差异：`round` 必须入键。**
 *    既有 QualificationPipeline 的管线是**无环的**（一审→材料→终审，单向推进），
 *    所以 `{action}:{applicationId}` 足以表达「这一动作只做一次」。
 *    但本状态机存在**复审回路**：IN_REVIEW → SUPPLEMENT_REQUIRED → SUPPLEMENTING → IN_REVIEW，
 *    同一 `APPROVE` 动作在第 0 轮与第 1 轮是两次**语义不同**的裁定。
 *    若沿用无 round 的键，第二轮 APPROVE 会被第一轮的键短路成「重复点击」→ 单据永远无法通过。
 *
 * 键三态：
 *   ① 客户端显式携带 → 直接采用（§9.3「建议客户端生成 UUID，重试时复用同一值」）；
 *   ② 动作有幂等语义 → 按 §9.3 表构造（含 round / signerId / 日期桶等维度）；
 *   ③ 动作明确允许多次（EDIT / REASSIGN / SUBMIT_SUPPLEMENT）→ 附加随机 nonce，
 *      保证每次都新留痕，但受 `@@unique([ticketId, idempotencyKey])` 保护该次请求的重放。
 */
import { randomUUID } from 'crypto';
import type { FlowAction, FlowStatus } from '@h5design/flow-core';

/** 构造幂等键所需的工单 / 操作者上下文（不含 Prisma 依赖，便于单测） */
export interface IdempotencyContext {
  ticketId: string;
  /** 复审轮次（reviewRound）—— 回路去重的核心维度 */
  reviewRound: number;
  /** 当前签署游标；SIGN 按签署人而非游标入键，但保留以备扩展 */
  signCursor: number;
  /** 操作者 userId（SIGN / DECLINE_SIGN 按人入键） */
  actorId: string;
  /** 当前状态（EXPIRE 日期桶需要） */
  status: FlowStatus;
  reasonCode?: string | null;
  /** REOPEN 已重开次数（支持多次重开） */
  reopenCount?: number;
  now?: Date;
}

/** 每次调用都必须新留痕的动作（§9.3 明标「不设」） */
const NON_IDEMPOTENT_ACTIONS: readonly FlowAction[] = ['EDIT', 'REASSIGN', 'SUBMIT_SUPPLEMENT'];

function yyyymmdd(d: Date): string {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * 构造服务端幂等键。
 * @param clientKey 客户端显式幂等键；**优先级最高**，存在则原样返回
 * @returns 幂等键字符串（非空）
 */
export function buildIdempotencyKey(
  action: FlowAction,
  ctx: IdempotencyContext,
  clientKey?: string | null,
): string {
  if (clientKey && clientKey.trim()) return clientKey.trim();

  const round = ctx.reviewRound;
  switch (action) {
    case 'CREATE':
      return `CREATE:${ctx.ticketId}`;
    case 'SUBMIT':
      return `SUBMIT:${ctx.ticketId}`;
    case 'CLAIM':
      return `CLAIM:${ctx.ticketId}:${round}`;
    case 'REQUEST_SUPPLEMENT':
      return `RS:${ctx.ticketId}:${round}:${ctx.reasonCode ?? 'NA'}`;
    case 'RESUME_REVIEW':
      return `RESUME:${ctx.ticketId}:${round}`;
    case 'APPROVE':
    case 'REJECT':
      return `${action}:${ctx.ticketId}:${round}`;
    case 'WITHDRAW':
      return `WITHDRAW:${ctx.ticketId}:${round}`;
    case 'START_SIGNING':
      return `SIGSTART:${ctx.ticketId}:${round}`;
    case 'SIGN':
      return `SIGN:${ctx.ticketId}:${ctx.actorId}:${round}`;
    case 'DECLINE_SIGN':
      return `DECLINE:${ctx.ticketId}:${ctx.actorId}:${round}`;
    case 'COMPLETE':
      return `COMPLETE:${ctx.ticketId}`;
    case 'EXPIRE':
      return `EXPIRE:${ctx.ticketId}:${ctx.status}:${yyyymmdd(ctx.now ?? new Date())}`;
    case 'VOID':
    case 'CLOSE':
      return `${action}:${ctx.ticketId}:${round}`;
    case 'REOPEN':
      return `REOPEN:${ctx.ticketId}:${(ctx.reopenCount ?? 0) + 1}`;
    default:
      // EDIT / REASSIGN / SUBMIT_SUPPLEMENT —— 每次都是独立事实，加 nonce 只为独占唯一槽位
      return `${action}:${ctx.ticketId}:n:${randomUUID()}`;
  }
}

/** 供调用方判断：该动作是否具备幂等去重语义（UI 可据此决定是否禁用二次提交） */
export function isIdempotentAction(action: FlowAction): boolean {
  return !NON_IDEMPOTENT_ACTIONS.includes(action);
}
