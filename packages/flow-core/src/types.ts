/**
 * flow-core 共享内核 —— 类型与枚举（文档中 §2 术语表 / §5.1 状态 / §5.2 动作 / §8.1 枚举 的单一真源）。
 *
 * 约束（对齐 packages/qualification）：
 *   · 纯 TS、零运行时依赖，禁止出现 IO / 网络 / Prisma 引用；
 *   · 三端共用：server 端 CJS 走 dist/index.js，web/admin 由 Vite 直接打包 src；
 *   · 所有枚举值以 const 数组为唯一声明处，类型由其推导，避免「字符串与类型两套」。
 */

/** 平台角色（沿用既有 Role 枚举，此处仅作型式引用，避免依赖 Prisma 产物） */
export type Role = 'USER' | 'SERVICE_PROVIDER' | 'AGENT' | 'ADMIN';

/** 状态：工单在其生命周期中某一时刻的稳定取值（§5.1，共 13 态） */
export const FLOW_STATUSES = [
  'DRAFT',
  'PENDING',
  'IN_REVIEW',
  'SUPPLEMENT_REQUIRED',
  'SUPPLEMENTING',
  'APPROVED',
  'REJECTED',
  'SIGNING',
  'SIGNED',
  'COMPLETED',
  'WITHDRAWN',
  'VOIDED',
  'CLOSED',
] as const;
export type FlowStatus = (typeof FLOW_STATUSES)[number];

/** 动作：驱动状态转移的事件（§5.2，共 19 个） */
export const FLOW_ACTIONS = [
  'CREATE',
  'EDIT',
  'SUBMIT',
  'REASSIGN',
  'CLAIM',
  'REQUEST_SUPPLEMENT',
  'SUBMIT_SUPPLEMENT',
  'RESUME_REVIEW',
  'APPROVE',
  'REJECT',
  'WITHDRAW',
  'START_SIGNING',
  'SIGN',
  'DECLINE_SIGN',
  'COMPLETE',
  'EXPIRE',
  'VOID',
  'CLOSE',
  'REOPEN',
] as const;
export type FlowAction = (typeof FLOW_ACTIONS)[number];

/** 业务类型（§4） */
export const FLOW_KINDS = [
  'TEMPLATE_APPROVAL',
  'BUSINESS_DEVELOPMENT',
  'ROLE_UPGRADE',
  'CONTRACT_SIGNING',
  'AGREEMENT_SUPPLEMENT',
  'QUALIFICATION_UPLOAD',
  'TEAM_JOIN',
  'WITHDRAWAL_REVIEW',
] as const;
export type FlowKind = (typeof FLOW_KINDS)[number];

/** 席位：参与方在某一转移中的责任身份（§2 术语表） */
export const FLOW_SEATS = ['INITIATOR', 'COUNTERPART', 'OBSERVER', 'SIGNATORY'] as const;
export type FlowSeat = (typeof FLOW_SEATS)[number];

/** 富媒体类别（§7.2） */
export const FLOW_ATTACHMENT_CATEGORIES = ['FILE', 'IMAGE', 'AUDIO', 'VIDEO'] as const;
export type FlowAttachmentCategory = (typeof FLOW_ATTACHMENT_CATEGORIES)[number];

/**
 * 标准化原因码（§5.3）。
 * `DECLINED_TO_SIGN` 由 §5.1 规定：拒签落到 REJECTED 终态，并以该码区分语义。
 */
export const FLOW_REASON_CODES = [
  'MATERIAL_MISSING',
  'CONTENT_INCORRECT',
  'FORMAT_INVALID',
  'NEED_CLARIFICATION',
  'DECLINED_TO_SIGN',
] as const;
export type FlowReasonCode = (typeof FLOW_REASON_CODES)[number];

/** 领域真相关联域（§1.3 / §8.2 bizDomain） */
export const FLOW_BIZ_DOMAINS = [
  'template',
  'provider_contract',
  'recruit_lead',
  'qualification',
  'team_join',
  'cashout',
] as const;
export type FlowBizDomain = (typeof FLOW_BIZ_DOMAINS)[number];

/** 终态集合（§5.1 terminal，用于不变量 I-2 与 EXPIRE/CLOSE/REOPEN 判定） */
export const FLOW_TERMINAL_STATUSES = [
  'REJECTED',
  'COMPLETED',
  'WITHDRAWN',
  'VOIDED',
  'CLOSED',
] as const;
export type FlowTerminalStatus = (typeof FLOW_TERMINAL_STATUSES)[number];

/** 非终态集合（派生，供 guards 使用） */
export function isTerminalStatus(status: FlowStatus): boolean {
  return (FLOW_TERMINAL_STATUSES as readonly FlowStatus[]).includes(status);
}

/** 无辖区覆盖旗标（§3.2 受理方缺失兜底） */
export const FLOW_RISK_FLAGS = ['NO_AGENT_COVERAGE'] as const;
export type FlowRiskFlag = (typeof FLOW_RISK_FLAGS)[number];
