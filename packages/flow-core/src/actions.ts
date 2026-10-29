/**
 * 动作 / 转移注册表（§5.2 —— 19 个动作的完整转移矩阵，唯一真源）。
 *
 * 职责：给定「kind 定义 + 当前状态」，回答「哪些动作合法」「落到哪个目标状态」
 * 「谁可以做」「是否必须填原因」「附件策略」。引擎与其它调用方一律不得自行
 * 硬编码状态跳转（对齐既有 qualification 的 TRANSITION_ACTIONS 范式）。
 */
import type { FlowAction, FlowSeat, FlowStatus, Role } from './types';
import { isTerminalStatus } from './types';

export type AttachmentPolicy = 'NONE' | 'OPTIONAL' | 'REQUIRED';

/** 源状态通配符：用于 EXPIRE / CLOSE / REOPEN 这类「对一整类状态生效」的动作 */
export type FromStateClass = 'ANY_NON_TERMINAL' | 'ANY_TERMINAL';

export interface FlowActionMeta {
  /** 允许的源状态列表；null = 无源状态（CREATE 建单） */
  from: readonly FlowStatus[] | null;
  /** 源状态通配符（与 from 二选一，优先于 from） */
  fromStateClass?: FromStateClass;
  /** 目标状态；null = 自环，保持当前状态（REASSIGN） */
  to: FlowStatus | null;
  /**
   * 末位签署方完成签署后的目标状态（仅 SIGN 使用）。
   * §5.2：SIGN 非末位 → SIGNING（自环）；末位 → SIGNED。
   */
  lastSignatoryTo?: FlowStatus;
  /** 允许席位；'ADMIN' 为超级席位（须记录审计，见 §10.3） */
  seats: readonly (FlowSeat | Role)[];
  /** 原因是否必填（§5.2 reason 必填列） */
  reasonRequired: boolean;
  /** 附件策略；kind 的 requireAttachmentOn 可升为 REQUIRED */
  attachments: AttachmentPolicy;
  /** 仅系统定时器可触发（EXPIRE），任何人工调用一律拒绝 */
  systemOnly?: boolean;
  note: string;
}

const NON_TERMINAL_REVIEW_STATES: readonly FlowStatus[] = [
  'DRAFT',
  'PENDING',
  'IN_REVIEW',
  'SUPPLEMENT_REQUIRED',
  'SUPPLEMENTING',
];

export const TRANSITION_ACTIONS: Record<FlowAction, FlowActionMeta> = {
  CREATE: {
    from: null,
    to: 'DRAFT',
    seats: ['INITIATOR'],
    reasonRequired: false,
    attachments: 'OPTIONAL',
    note: '建单（草稿），可携带预上传附件',
  },
  EDIT: {
    from: ['DRAFT'],
    to: 'DRAFT',
    seats: ['INITIATOR'],
    reasonRequired: false,
    attachments: 'OPTIONAL',
    note: '草稿编辑（自环，每次编辑均留痕）',
  },
  SUBMIT: {
    from: ['DRAFT'],
    to: 'PENDING',
    seats: ['INITIATOR'],
    reasonRequired: false,
    attachments: 'OPTIONAL',
    note: '正式提交，进入受理队列',
  },
  REASSIGN: {
    from: ['PENDING', 'IN_REVIEW'],
    to: null,
    seats: ['COUNTERPART', 'ADMIN'],
    reasonRequired: false,
    attachments: 'NONE',
    note: '转派，改 handlerId（自环，不改状态）',
  },
  CLAIM: {
    from: ['PENDING'],
    to: 'IN_REVIEW',
    seats: ['COUNTERPART'],
    reasonRequired: false,
    attachments: 'NONE',
    note: '受理方认领，进入处理中',
  },
  REQUEST_SUPPLEMENT: {
    from: ['IN_REVIEW'],
    to: 'SUPPLEMENT_REQUIRED',
    seats: ['COUNTERPART'],
    reasonRequired: true,
    attachments: 'OPTIONAL',
    note: '反向交互：要求补充（§5.3 合并原 RETURN，须带 reasonCode）',
  },
  SUBMIT_SUPPLEMENT: {
    from: ['SUPPLEMENT_REQUIRED'],
    to: 'SUPPLEMENTING',
    seats: ['INITIATOR'],
    reasonRequired: false,
    attachments: 'REQUIRED',
    note: '正向交互：提交补充材料（修正 A1 死状态，先落 SUPPLEMENTING）',
  },
  RESUME_REVIEW: {
    from: ['SUPPLEMENTING'],
    to: 'IN_REVIEW',
    seats: ['COUNTERPART'],
    reasonRequired: false,
    attachments: 'NONE',
    note: '受理方收讫并复审（reviewRound+1）',
  },
  APPROVE: {
    from: ['IN_REVIEW'],
    to: 'APPROVED',
    seats: ['COUNTERPART'],
    reasonRequired: false,
    attachments: 'NONE',
    note: '审核通过 / 协商达成一致',
  },
  REJECT: {
    from: ['IN_REVIEW'],
    to: 'REJECTED',
    seats: ['COUNTERPART'],
    reasonRequired: true,
    attachments: 'NONE',
    note: '驳回（终态）',
  },
  WITHDRAW: {
    from: NON_TERMINAL_REVIEW_STATES,
    to: 'WITHDRAWN',
    seats: ['INITIATOR'],
    reasonRequired: false,
    attachments: 'NONE',
    note: '发起方窗口内撤回（终态）',
  },
  START_SIGNING: {
    from: ['APPROVED'],
    to: 'SIGNING',
    seats: ['COUNTERPART', 'INITIATOR'],
    reasonRequired: false,
    attachments: 'REQUIRED',
    note: '进入签署，须携带合同 / 协议终稿',
  },
  SIGN: {
    from: ['SIGNING'],
    to: 'SIGNING',
    lastSignatoryTo: 'SIGNED',
    seats: ['SIGNATORY'],
    reasonRequired: false,
    attachments: 'OPTIONAL',
    note: '当前位签署方签署；末位完成后置 SIGNED',
  },
  DECLINE_SIGN: {
    from: ['SIGNING'],
    to: 'REJECTED',
    seats: ['SIGNATORY'],
    reasonRequired: true,
    attachments: 'NONE',
    note: '拒签 → REJECTED（reasonCode=DECLINED_TO_SIGN）',
  },
  COMPLETE: {
    from: ['APPROVED', 'SIGNED'],
    to: 'COMPLETED',
    seats: ['COUNTERPART'],
    reasonRequired: false,
    attachments: 'NONE',
    note: '闭环（终态）',
  },
  EXPIRE: {
    from: null,
    fromStateClass: 'ANY_NON_TERMINAL',
    to: 'CLOSED',
    seats: [],
    reasonRequired: false,
    attachments: 'NONE',
    systemOnly: true,
    note: '到期扫描，closedReason=EXPIRED；仅定时器触发，只提醒不裁定',
  },
  VOID: {
    from: ['APPROVED', 'SIGNING', 'SIGNED', 'COMPLETED'],
    to: 'VOIDED',
    seats: ['ADMIN'],
    reasonRequired: true,
    attachments: 'NONE',
    note: '事后解除 / 作废（终态，对齐 ProviderContract.VOIDED）',
  },
  CLOSE: {
    from: null,
    fromStateClass: 'ANY_NON_TERMINAL',
    to: 'CLOSED',
    seats: ['ADMIN'],
    reasonRequired: true,
    attachments: 'NONE',
    note: '总台协商关闭（终态）',
  },
  REOPEN: {
    from: null,
    fromStateClass: 'ANY_TERMINAL',
    to: 'PENDING',
    seats: ['ADMIN', 'INITIATOR'],
    reasonRequired: true,
    attachments: 'NONE',
    note: '终态重开，回到待受理',
  },
};

/** kind 定义的形状（避免与 definitions.ts 循环依赖，此处只声明用到的片段） */
export interface FlowDefinitionShape {
  states: readonly FlowStatus[];
  actions: readonly FlowAction[];
  requireAttachmentOn?: readonly FlowAction[];
}

export function actionMeta(action: FlowAction): FlowActionMeta {
  return TRANSITION_ACTIONS[action];
}

/** 判断「某状态下该动作是否可用」（同时受 kind 的 states / actions 白名单约束） */
export function isActionAvailable(
  def: FlowDefinitionShape,
  action: FlowAction,
  status: FlowStatus | null,
): boolean {
  if (!def.actions.includes(action)) return false;
  // 目标 / 源状态必须落在该 kind 启用范围内（CREATE 无源状态）
  if (status !== null && !def.states.includes(status)) return false;

  const meta = TRANSITION_ACTIONS[action];

  if (meta.fromStateClass) {
    if (status === null) return false;
    if (meta.fromStateClass === 'ANY_NON_TERMINAL') return !isTerminalStatus(status);
    return isTerminalStatus(status);
  }

  if (meta.from === null) return status === null; // CREATE
  if (status === null) return false;
  return meta.from.includes(status);
}

/** 列出某状态下全部可用动作（顺序对齐 FLOW_ACTIONS 声明顺序，保证 UI 稳定排序） */
export function availableActions(
  def: FlowDefinitionShape,
  status: FlowStatus | null,
): FlowAction[] {
  return (Object.keys(TRANSITION_ACTIONS) as FlowAction[]).filter((a) =>
    isActionAvailable(def, a, status),
  );
}

/** 解析目标状态（处理自环与 SIGN 末位语义） */
export function resolveTargetStatus(
  action: FlowAction,
  currentStatus: FlowStatus,
  opts?: { isLastSignatory?: boolean },
): FlowStatus {
  const meta = TRANSITION_ACTIONS[action];
  if (action === 'SIGN' && opts?.isLastSignatory && meta.lastSignatoryTo) {
    return meta.lastSignatoryTo;
  }
  return meta.to ?? currentStatus; // to===null → 自环
}

/** 附件策略：kind 的 requireAttachmentOn 可将 OPTIONAL 升级为 REQUIRED（§5.4） */
export function attachmentPolicyFor(
  def: FlowDefinitionShape,
  action: FlowAction,
): AttachmentPolicy {
  if (def.requireAttachmentOn?.includes(action)) return 'REQUIRED';
  return TRANSITION_ACTIONS[action].attachments;
}
