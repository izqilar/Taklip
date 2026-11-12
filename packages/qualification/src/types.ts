/**
 * 入驻/升级管线共享类型定义（零运行时依赖，server / web / admin 三端共用）。
 *
 * 铁律：本包是「术语与状态机」的单一真源，三端禁止自建状态文案 map、
 * 禁止硬编码旗标码文案，一律从注册表解析。
 */

/** 申请单状态（沿用数据库字符串取值，不迁移、不改写） */
export type QualificationStatus =
  | 'FIRST_PENDING'
  | 'FIRST_PASSED'
  | 'FINAL_PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'WITHDRAWN';

/** 流转动作码 */
export type TransitionAction =
  | 'SUBMIT'
  | 'MATERIAL_SUBMIT'
  | 'FIRST_REVIEW_PASS'
  | 'FIRST_REVIEW_REJECT'
  | 'FINAL_REVIEW_PASS'
  | 'FINAL_REVIEW_REJECT'
  | 'FINAL_REVIEW_RETURN'
  | 'WITHDRAW'
  | 'RESUBMIT'
  | 'SETTLE_RETRY'
  | 'SETTLE_FAILED'
  | 'REMIND'
  | 'TIMEOUT_ESCALATE';

/**
 * 操作人角色（系统动作为 SYSTEM）。
 * SERVICE_PROVIDER：加入团队（JOIN）隧道的受理方 —— 目标服务商团队负责人，
 * 与 SETTLE 隧道的受理方（AGENT 一审 / ADMIN 终审）同属「上层」，故纳入同一枚举。
 */
export type ActorRole = 'USER' | 'AGENT' | 'ADMIN' | 'SYSTEM' | 'SERVICE_PROVIDER';

/** 资格落地状态 */
export type SettleStatus = 'NONE' | 'PENDING' | 'DONE' | 'FAILED';

/** 审核环节（Stage） */
export type PipelineStage =
  | 'SUBMIT'
  | 'FIRST_REVIEW'
  | 'MATERIAL'
  | 'FINAL_REVIEW'
  | 'SETTLE';

/** 步骤状态（用户可见进度条每步的呈现态） */
export type StepState = 'DONE' | 'ACTIVE' | 'PENDING' | 'FAILED' | 'SKIPPED';

/** 链路相位 */
export type PipelinePhase = 'ACTIVE' | 'SUCCESS' | 'FAILED' | 'CANCELLED';

/** 风险级别 */
export type RiskLevel = 'HIGH' | 'MID' | 'LOW';

/** 申请层次 */
export type QualificationKind = 'provider' | 'agent';

/** 单步进度 */
export interface PipelineStep {
  /** 步骤序号（1..5） */
  step: number;
  stage: PipelineStage;
  state: StepState;
  /** 该步完成/进入时间（ISO 字符串或 null） */
  at: string | null;
  /** 该步操作人展示名（申请人本人步骤可为空） */
  actorName: string | null;
  /** 是否超过 SLA */
  overdue: boolean;
  /** SLA 到期时间（无 SLA 的环节为 null） */
  dueAt: string | null;
}

/** 整体进度 */
export interface PipelineProgress {
  currentStep: number;
  totalSteps: number;
  /** 0..100 */
  percent: number;
  /** 当前责任方；终态为 null */
  responsible: ActorRole | null;
  /** 待办文案 key（i18n） */
  todoKey: string;
  phase: PipelinePhase;
  steps: PipelineStep[];
}

/** 流转记录（服务端下发前的形态） */
export interface TransitionRecord {
  id: string;
  applicationId: string;
  fromStatus: string;
  toStatus: string;
  /**
   * 流转动作码。资格申请动作见 `TransitionAction`；JOIN 隧道（加入团队）动作见 `JoinAction`
   * （JOIN_SUBMIT / JOIN_ACCEPT / JOIN_REJECT / JOIN_WITHDRAW / JOIN_RESUBMIT），由 `actionMeta()`
   * 统一解析标签。此处放宽为 string 以容纳两族动作码，避免 JOIN 收编后强转类型。
   */
  action: string;
  actorId: string;
  actorRole: ActorRole;
  actorName: string | null;
  reason: string | null;
  /**
   * 申请说明 / 特长自述（加入团队、入驻资格申请时申请人填写的自述内容）。
   * 随「提交 / 重新提交」流转在 流转记录 中展示，与审核 `reason`（意见）区分开，避免混淆。
   */
  applyContent?: string | null;
  snapshot: Record<string, unknown> | null;
  createdAt: string;
}

/** 阶段校验结果 */
export interface StageCheckRecord {
  id?: string;
  stage: PipelineStage;
  itemCode: string;
  passed: boolean;
  level: RiskLevel;
  detail: string | null;
  checkedAt?: string;
}

/** 风险旗标项（预检输出，统一码表） */
export interface RiskFlagItem {
  code: string;
  level: RiskLevel;
  /** 人读说明（含具体数值，如证件号） */
  text: string;
  /** i18n key（无具体数值，供双端本地化） */
  i18nKey: string;
  /** i18n 插值参数 */
  i18nParams: Record<string, string | number>;
}
