/**
 * 流转通知文案（任务 T27 —— 对应文档 §11.2 / §11.3）。
 *
 * 范式对齐既有 `composeResultNotice`（packages/qualification）：
 * 把「动作 → 文案」的映射放在共享内核，而不是散落在控制器里。
 * 好处是 web / admin / 服务端三端渲染出的回执行文天然一致，
 * 改文案只需改一处，不必担心某端漏改导致用户看到两种说法。
 *
 * 返回值同时带 §11.2 约定的 `bizType`：消息中心靠它做聚合与跳转，
 * 因此 bizType 不能由调用方随手传（那必然出现拼写漂移）。
 */
import { FLOW_DEFINITIONS } from './definitions';
import type { FlowAction, FlowKind, FlowReasonCode } from './types';

export const FLOW_BIZ_TYPES = [
  'FLOW_SUBMITTED',
  'FLOW_SUPPLEMENT_REQUIRED',
  'FLOW_SUPPLEMENT_SUBMITTED',
  'FLOW_RESULT',
  'FLOW_TODO_SIGN',
  'FLOW_COMPLETED',
  'FLOW_VOIDED',
  'FLOW_CLOSED',
  'FLOW_TIMEOUT',
  'FLOW_REMIND',
] as const;
export type FlowBizType = (typeof FLOW_BIZ_TYPES)[number];

/** §5.3 原因码 → 文案（缺件 / 更正 / 格式 / 澄清 / 拒签） */
export const FLOW_REASON_META: Record<FlowReasonCode, { label: string; i18nKey: string }> = {
  MATERIAL_MISSING: { label: '材料缺失', i18nKey: 'flow.reason.MATERIAL_MISSING' },
  CONTENT_INCORRECT: { label: '内容有误', i18nKey: 'flow.reason.CONTENT_INCORRECT' },
  FORMAT_INVALID: { label: '格式不符合要求', i18nKey: 'flow.reason.FORMAT_INVALID' },
  NEED_CLARIFICATION: { label: '需进一步说明', i18nKey: 'flow.reason.NEED_CLARIFICATION' },
  DECLINED_TO_SIGN: { label: '签署方拒签', i18nKey: 'flow.reason.DECLINED_TO_SIGN' },
};

export interface FlowNotice {
  bizType: FlowBizType;
  title: string;
  content: string;
}

/** 动作 → bizType（未纳入通知的动作返回 null，表示该动作不产生回执） */
export function flowBizTypeFor(action: FlowAction): FlowBizType | null {
  switch (action) {
    case 'SUBMIT':
      return 'FLOW_SUBMITTED';
    case 'REQUEST_SUPPLEMENT':
      return 'FLOW_SUPPLEMENT_REQUIRED';
    case 'SUBMIT_SUPPLEMENT':
      return 'FLOW_SUPPLEMENT_SUBMITTED';
    case 'APPROVE':
    case 'REJECT':
    case 'DECLINE_SIGN':
      return 'FLOW_RESULT';
    case 'START_SIGNING':
    case 'SIGN':
      return 'FLOW_TODO_SIGN';
    case 'COMPLETE':
      return 'FLOW_COMPLETED';
    case 'VOID':
      return 'FLOW_VOIDED';
    case 'CLOSE':
    case 'EXPIRE':
      return 'FLOW_CLOSED';
    default:
      return null; // CREATE / EDIT / REASSIGN / CLAIM / RESUME_REVIEW / WITHDRAW / REOPEN 不发回执
  }
}

/**
 * 生成回执行文。
 * @param note   操作者填写的原因 / 意见
 * @param code   工单单号（尾段，便于人工核对）
 * @returns null = 该动作无需通知（调用方据此跳过投递，不写 FAILED）
 */
export function composeFlowNotice(
  kind: FlowKind,
  action: FlowAction,
  reasonCode: FlowReasonCode | string | null | undefined,
  note: string | null | undefined,
  code: string,
): FlowNotice | null {
  const bizType = flowBizTypeFor(action);
  if (!bizType) return null;

  const label = FLOW_DEFINITIONS[kind]?.label ?? kind;
  const tail = String(code ?? '').slice(-6).toUpperCase();
  const reasonLine = reasonCode
    ? `${FLOW_REASON_META[reasonCode as FlowReasonCode]?.label ?? reasonCode}：${note ?? '（未填写说明）'}`
    : note ?? null;

  switch (bizType) {
    case 'FLOW_SUBMITTED':
      return {
        bizType,
        title: `新的${label}待受理`,
        content: `单号 ${tail} 的${label}已提交，请及时处理。${reasonLine ?? ''}`.trim(),
      };
    case 'FLOW_SUPPLEMENT_REQUIRED':
      return {
        bizType,
        title: `${label}需补充材料`,
        content: `单号 ${tail} 的${label}需要您补充材料。${reasonLine ?? ''}`.trim(),
      };
    case 'FLOW_SUPPLEMENT_SUBMITTED':
      return {
        bizType,
        title: `${label}已补充材料`,
        content: `单号 ${tail} 的${label}已提交补充材料，请复审。`.trim(),
      };
    case 'FLOW_RESULT':
      return action === 'APPROVE'
        ? { bizType, title: `${label}已通过`, content: `单号 ${tail} 的${label}已审核通过。${reasonLine ?? ''}`.trim() }
        : {
            bizType,
            title: action === 'DECLINE_SIGN' ? `${label}签署方拒签` : `${label}已被驳回`,
            content: `单号 ${tail} 的${label}${action === 'DECLINE_SIGN' ? '有签署方拒绝签署' : '未通过审核'}。${reasonLine ?? ''}`.trim(),
          };
    case 'FLOW_TODO_SIGN':
      return action === 'START_SIGNING'
        ? { bizType, title: `${label}待签署`, content: `单号 ${tail} 的${label}已进入签署环节，请在有效期内完成签署。` }
        : { bizType, title: `${label}签署进展`, content: `单号 ${tail} 的${label}已有签署方完成签署。` };
    case 'FLOW_COMPLETED':
      return { bizType, title: `${label}已完成`, content: `单号 ${tail} 的${label}已闭环。` };
    case 'FLOW_VOIDED':
      return { bizType, title: `${label}已作废`, content: `单号 ${tail} 的${label}已作废。${reasonLine ?? ''}`.trim() };
    case 'FLOW_CLOSED':
      return {
        bizType,
        title: `${label}已关闭`,
        content: action === 'EXPIRE'
          ? `单号 ${tail} 的${label}超过处理时限，已自动关闭。`
          : `单号 ${tail} 的${label}已被总台关闭。${reasonLine ?? ''}`.trim(),
      };
    default:
      return null;
  }
}

/** §11.3：按最近一条转移推导应补发的动作（与既有 SETTLE 的 deriveResultAction 同范式） */
export function deriveResultActionForTicket(status: string): FlowAction | null {
  switch (status) {
    case 'PENDING':
      return 'SUBMIT';
    case 'SUPPLEMENT_REQUIRED':
      return 'REQUEST_SUPPLEMENT';
    case 'SUPPLEMENTING':
      return 'SUBMIT_SUPPLEMENT';
    case 'APPROVED':
      return 'APPROVE';
    case 'REJECTED':
      return 'REJECT';
    case 'SIGNING':
      return 'START_SIGNING';
    case 'SIGNED':
      return 'SIGN';
    case 'COMPLETED':
      return 'COMPLETE';
    case 'VOIDED':
      return 'VOID';
    case 'CLOSED':
      return 'CLOSE';
    default:
      return null; // DRAFT / IN_REVIEW / WITHDRAWN：无结果可发
  }
}
