import type { ActorRole, TransitionAction } from './types';
import { JOIN_ACTIONS, type ActionMetaLike } from './join-actions';

export interface ActionMeta {
  /** 起始状态；'*' 表示任意非终态（自环类动作） */
  from: string[];
  /** 目标状态（自环时与 from 相同） */
  to: string;
  /** 动作中文名（时间线徽章用） */
  label: string;
  /** 原因/意见是否必填 */
  reasonRequired: boolean;
  /** 允许的操作角色 */
  allowedRoles: ActorRole[];
  /** 是否写入流转记录（恒为 true，留作显式声明） */
  traced: true;
}

/**
 * 流转动作注册表 —— 服务端据此外层守卫，前端据此渲染时间线徽章。
 * 不变量 I2：凡写 status 的代码路径，必须命中本表并同事务落 transition。
 */
export const TRANSITION_ACTIONS: Record<TransitionAction, ActionMeta> = {
  SUBMIT: {
    from: ['INIT'],
    to: 'FIRST_PENDING',
    label: '提交申请',
    reasonRequired: false,
    allowedRoles: ['USER', 'AGENT', 'ADMIN'],
    traced: true,
  },
  MATERIAL_SUBMIT: {
    from: ['FIRST_PENDING', 'FIRST_PASSED'],
    to: '*',
    label: '提交材料',
    reasonRequired: false,
    allowedRoles: ['USER', 'AGENT', 'ADMIN'],
    traced: true,
  },
  FIRST_REVIEW_PASS: {
    from: ['FIRST_PENDING', 'FIRST_PASSED'],
    to: 'FIRST_PASSED',
    label: '一审通过',
    reasonRequired: false,
    allowedRoles: ['AGENT', 'ADMIN'],
    traced: true,
  },
  FIRST_REVIEW_REJECT: {
    from: ['FIRST_PENDING', 'FIRST_PASSED'],
    to: 'REJECTED',
    label: '一审驳回',
    reasonRequired: true,
    allowedRoles: ['AGENT', 'ADMIN'],
    traced: true,
  },
  FINAL_REVIEW_PASS: {
    from: ['FINAL_PENDING'],
    to: 'APPROVED',
    label: '终审通过',
    reasonRequired: false,
    allowedRoles: ['ADMIN'],
    traced: true,
  },
  FINAL_REVIEW_REJECT: {
    from: ['FINAL_PENDING'],
    to: 'REJECTED',
    label: '终审驳回',
    reasonRequired: true,
    allowedRoles: ['ADMIN'],
    traced: true,
  },
  FINAL_REVIEW_RETURN: {
    from: ['FINAL_PENDING'],
    to: 'FIRST_PASSED',
    label: '终审打回补料',
    reasonRequired: true,
    allowedRoles: ['ADMIN'],
    traced: true,
  },
  WITHDRAW: {
    // 仅「待上层处理」可撤回。FIRST_PASSED（一审已通过）意味着上层已作出裁定，
    // 申请人不得再单方撤回（与 APPROVED/SIGNING 禁 WITHDRAW 同一口径：已裁定即不可单方推翻）。
    from: ['FIRST_PENDING'],
    to: 'WITHDRAWN',
    label: '撤回申请',
    reasonRequired: false,
    allowedRoles: ['USER', 'AGENT', 'ADMIN'],
    traced: true,
  },
  RESUBMIT: {
    from: ['REJECTED', 'WITHDRAWN'],
    to: 'FIRST_PENDING',
    label: '重新提交',
    reasonRequired: false,
    allowedRoles: ['USER', 'AGENT', 'ADMIN'],
    traced: true,
  },
  SETTLE_RETRY: {
    from: ['APPROVED'],
    to: 'APPROVED',
    label: '资格落地重试',
    reasonRequired: false,
    allowedRoles: ['ADMIN', 'SYSTEM'],
    traced: true,
  },
  SETTLE_FAILED: {
    from: ['APPROVED'],
    to: 'APPROVED',
    label: '资格落地失败',
    reasonRequired: true,
    allowedRoles: ['SYSTEM'],
    traced: true,
  },
  REMIND: {
    from: ['FIRST_PENDING', 'FIRST_PASSED', 'FINAL_PENDING'],
    to: '*',
    label: '催办',
    reasonRequired: false,
    allowedRoles: ['USER', 'AGENT', 'ADMIN'],
    traced: true,
  },
  TIMEOUT_ESCALATE: {
    from: ['FIRST_PENDING', 'FIRST_PASSED', 'FINAL_PENDING'],
    to: '*',
    label: '超时升级',
    reasonRequired: false,
    allowedRoles: ['SYSTEM'],
    traced: true,
  },
};

/** 动作码集合（服务端入参校验用） */
export const ACTION_CODES = Object.keys(TRANSITION_ACTIONS) as TransitionAction[];

/** 上层（审批人）角色：代理商一审 + 总台终审。发起人（USER）不计入。 */
export const UPPER_ACTOR_ROLES: readonly ActorRole[] = ['AGENT', 'ADMIN'];

/**
 * 上层**审理动作**集合 —— 判定「该申请是否已被上层处理过」的唯一口径。
 *
 * 只含真正作出审理裁定的动作（一审通过 / 驳回、终审通过 / 驳回 / 打回补料）；
 * 刻意排除 `MATERIAL_SUBMIT`、`REMIND`、`WITHDRAW` 等非裁定动作 —— 上层代位补料或
 * 代位撤回不算「已处理」，否则申请人会因无关动作丧失撤回权。
 */
export const UPPER_REVIEW_ACTIONS: readonly string[] = [
  'FIRST_REVIEW_PASS',
  'FIRST_REVIEW_REJECT',
  'FINAL_REVIEW_PASS',
  'FINAL_REVIEW_REJECT',
  'FINAL_REVIEW_RETURN',
];

/** 是否属于上层审理动作（服务端守卫与列表过滤共用，避免两处各写一份枚举） */
export function isUpperReviewAction(action: string): boolean {
  return UPPER_REVIEW_ACTIONS.includes(action);
}

export function actionMeta(action: string): ActionMeta | null {
  // 资格申请动作优先；JOIN 隧道动作（加入团队）回退解析，供前端 TransitionTimeline 统一渲染标签
  return (
    (TRANSITION_ACTIONS as Record<string, ActionMeta>)[action] ??
    (JOIN_ACTIONS as Record<string, ActionMetaLike>)[action] ??
    null
  );
}

/**
 * 兼容映射：旧终审入参 { pass, final } → 新 decision。
 * 长期兼容，勿删除（前端 qualificationReview 仍在用）。
 */
export function legacyDecision(
  pass: boolean,
  final: boolean | undefined,
): 'PASS' | 'REJECT' | 'FIRST_PASS' | 'FIRST_REJECT' {
  if (final) return pass ? 'PASS' : 'REJECT';
  return pass ? 'FIRST_PASS' : 'FIRST_REJECT';
}
