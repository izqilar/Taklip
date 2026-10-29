/**
 * 状态语义注册表（§5.1 —— 13 态单一真源）。
 *
 * 三端（server / web / admin）统一从本表解析：中文标签、i18n key、色调、
 * 责任席位、待办 key、是否终态。前端不得再本地维护状态文案映射（对齐既有
 * qualification-ui 的 STATUS_META 范式）。
 */
import type { FlowSeat, FlowStatus } from './types';

export type FlowTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export interface FlowStatusMeta {
  /** 中文语义 */
  label: string;
  /** i18n key（落在 `flow.status.*` 命名空间下，六语种含 RTL） */
  i18nKey: string;
  /** 语义色（前端决定具体色值，此处仅语义归类） */
  tone: FlowTone;
  /** 责任席位：处于该状态时「待谁处理」 */
  responsibleSeat: FlowSeat | null;
  /** 待办消息 key；null = 无待办 */
  todoKey: string | null;
  /** 是否终态 */
  terminal: boolean;
  /** 语义说明 */
  description: string;
}

export const STATUS_META: Record<FlowStatus, FlowStatusMeta> = {
  DRAFT: {
    label: '草稿',
    i18nKey: 'flow.status.draft',
    tone: 'neutral',
    responsibleSeat: 'INITIATOR',
    todoKey: null,
    terminal: false,
    description: '发起方编辑中，未提交，不进受理队列',
  },
  PENDING: {
    label: '待受理',
    i18nKey: 'flow.status.pending',
    tone: 'info',
    responsibleSeat: 'COUNTERPART',
    todoKey: 'TODO_REVIEW',
    terminal: false,
    description: '已提交，等待受理方认领',
  },
  IN_REVIEW: {
    label: '处理中',
    i18nKey: 'flow.status.in_review',
    tone: 'info',
    responsibleSeat: 'COUNTERPART',
    todoKey: 'TODO_REVIEW',
    terminal: false,
    description: '受理方已认领，审核 / 协商进行中',
  },
  SUPPLEMENT_REQUIRED: {
    label: '待补充',
    i18nKey: 'flow.status.supplement_required',
    tone: 'warning',
    responsibleSeat: 'INITIATOR',
    todoKey: 'TODO_SUPPLEMENT',
    terminal: false,
    description: '受理方要求补充说明 / 材料',
  },
  SUPPLEMENTING: {
    label: '补充中',
    i18nKey: 'flow.status.supplementing',
    tone: 'warning',
    responsibleSeat: 'COUNTERPART',
    todoKey: 'TODO_SUPPLEMENT',
    terminal: false,
    description: '发起方已交补充件，等待受理方确认收讫并复审',
  },
  APPROVED: {
    label: '已通过',
    i18nKey: 'flow.status.approved',
    tone: 'success',
    responsibleSeat: 'COUNTERPART',
    todoKey: 'TODO_NEXT',
    terminal: false,
    description: '达成一致，待签署或闭环',
  },
  REJECTED: {
    label: '已驳回',
    i18nKey: 'flow.status.rejected',
    tone: 'danger',
    responsibleSeat: null,
    todoKey: null,
    terminal: true,
    description: '受理方不予受理，或签署方拒签（reasonCode=DECLINED_TO_SIGN）',
  },
  SIGNING: {
    label: '签署中',
    i18nKey: 'flow.status.signing',
    tone: 'info',
    responsibleSeat: 'SIGNATORY',
    todoKey: 'TODO_SIGN',
    terminal: false,
    description: '多方按 signOrder 顺序签署',
  },
  SIGNED: {
    label: '已签署',
    i18nKey: 'flow.status.signed',
    tone: 'success',
    responsibleSeat: null,
    todoKey: 'TODO_COMPLETE',
    terminal: false,
    description: '各方签署完成',
  },
  COMPLETED: {
    label: '已完成',
    i18nKey: 'flow.status.completed',
    tone: 'success',
    responsibleSeat: null,
    todoKey: null,
    terminal: true,
    description: '业务闭环',
  },
  WITHDRAWN: {
    label: '已撤回',
    i18nKey: 'flow.status.withdrawn',
    tone: 'neutral',
    responsibleSeat: 'INITIATOR',
    todoKey: null,
    terminal: true,
    description: '发起方窗口内主动撤回',
  },
  VOIDED: {
    label: '已作废',
    i18nKey: 'flow.status.voided',
    tone: 'neutral',
    responsibleSeat: null,
    todoKey: null,
    terminal: true,
    description: '已生效物事后解除 / 作废（对齐 ProviderContract.VOIDED 语义）',
  },
  CLOSED: {
    label: '已关闭',
    i18nKey: 'flow.status.closed',
    tone: 'neutral',
    responsibleSeat: null,
    todoKey: null,
    terminal: true,
    description: '超时到期 / 协商关闭',
  },
};

/** 按 i18n key 反查状态（前端 i18n 兜底用） */
export function statusFromI18nKey(i18nKey: string): FlowStatus | null {
  const hit = (Object.keys(STATUS_META) as FlowStatus[]).find(
    (s) => STATUS_META[s].i18nKey === i18nKey,
  );
  return hit ?? null;
}
