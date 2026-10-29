/**
 * 角色降级管线（DOWNGRADE）共享定义 —— 对称于 SETTLE 资格升级，三端共用单一真源。
 * 零运行时依赖（与 actions.ts / status.ts 同口径）。
 *
 * 关键约束（见 docs/资格申请归属转移与角色降级管线-标准化开发文档.md §4.2）：
 *  - 降级 = 撤销角色能力 + 退场清算（先冻结 → 选接管人 → 撤销），杜绝资产孤儿。
 *  - `targetRole` 可为 `fromRole` 之下**任意层级**（支持逐级 / 一次到位），且**必须随降级原因**填写。
 *  - 违纪类（DISCIPLINE）跳过用户本人确认，但仍须指定接管人 / Admin 接管。
 */

/** 降级原因（枚举值，存库用） */
export type DowngradeReason = 'VOLUNTARY' | 'DISCIPLINE' | 'TRANSFER' | 'CLOSURE' | 'OTHER';

/** 降级申请状态 */
export type RoleDowngradeStatus =
  | 'DOWNGRADE_PENDING' // 待审核（发起即冻结）
  | 'APPROVED' // 撤销角色完成
  | 'REJECTED'; // 维持原角色

/**
 * 发起降级时的「前序状态」——申请创建前尚无状态记录，流转以 INIT 起笔。
 * 与服务端 `writeTransition({ fromStatus: 'INIT' })` 同口径（复核 P11）。
 */
export const DOWNGRADE_INIT_STATUS = 'INIT';

/** 状态联合（含创建前的 INIT），供动作表 from 字段使用 */
export type DowngradeStatusRef = RoleDowngradeStatus | typeof DOWNGRADE_INIT_STATUS;

/** 降级流转动作 */
export type DowngradeAction =
  | 'DOWNGRADE_SUBMIT'
  | 'DOWNGRADE_SET_SUCCESSOR'
  | 'DOWNGRADE_REVIEW_PASS'
  | 'DOWNGRADE_REVIEW_REJECT';

export interface DowngradeActionMeta {
  /** 起始状态；'*' 表示任意（自环类动作）；'INIT' 表示创建前无前序状态 */
  from: DowngradeStatusRef[] | '*';
  to: RoleDowngradeStatus;
  label: string;
  reasonRequired: boolean;
  allowedRoles: import('./types').ActorRole[];
  traced: true;
}

/** 降级动作注册表（服务端守卫 + 前端时间线徽章共用） */
export const DOWNGRADE_ACTIONS: Record<DowngradeAction, DowngradeActionMeta> = {
  DOWNGRADE_SUBMIT: {
    // 创建前无前序状态，流转以 INIT 起笔（复核 P11：此前误写 DOWNGRADE_PENDING）
    from: [DOWNGRADE_INIT_STATUS],
    to: 'DOWNGRADE_PENDING',
    label: '发起降级',
    reasonRequired: true,
    // 自助视角覆盖 USER / SERVICE_PROVIDER / AGENT；AGENT 亦可在辖区范围内代位发起
    // （总台「服务商管理·降级处理」入口）。ADMIN 来源受保护（见 isDowngradeSourceAllowed）。
    allowedRoles: ['USER', 'SERVICE_PROVIDER', 'AGENT', 'ADMIN'],
    traced: true,
  },
  DOWNGRADE_SET_SUCCESSOR: {
    from: ['DOWNGRADE_PENDING'],
    to: 'DOWNGRADE_PENDING',
    label: '指定接管人',
    reasonRequired: false,
    allowedRoles: ['USER', 'SERVICE_PROVIDER', 'AGENT', 'ADMIN'],
    traced: true,
  },
  DOWNGRADE_REVIEW_PASS: {
    from: ['DOWNGRADE_PENDING'],
    to: 'APPROVED',
    label: '审核通过·撤销角色',
    reasonRequired: false,
    allowedRoles: ['ADMIN', 'AGENT'],
    traced: true,
  },
  DOWNGRADE_REVIEW_REJECT: {
    from: ['DOWNGRADE_PENDING'],
    to: 'REJECTED',
    label: '审核驳回·维持原角色',
    reasonRequired: true,
    allowedRoles: ['ADMIN', 'AGENT'],
    traced: true,
  },
};

export const DOWNGRADE_ACTION_CODES = Object.keys(DOWNGRADE_ACTIONS) as DowngradeAction[];

/** 原因 → 中文标签（前端下拉 + 审计展示） */
export const DOWNGRADE_REASON_LABELS: Record<DowngradeReason, string> = {
  VOLUNTARY: '自愿降级',
  DISCIPLINE: '违纪清退',
  TRANSFER: '工作调动',
  CLOSURE: '关闭业务',
  OTHER: '其他',
};

/**
 * 角色层级（数值越大层级越高）。
 * 用于校验 `targetRole` 必须严格低于 `fromRole`：
 *  USER(0) < SERVICE_PROVIDER(1) < AGENT(2) < ADMIN(3)。
 */
export const ROLE_LEVEL: Record<string, number> = {
  USER: 0,
  SERVICE_PROVIDER: 1,
  AGENT: 2,
  ADMIN: 3,
};

/** 校验降级目标合法：targetRole 必须严格低于 fromRole 且均为已知角色 */
export function isValidDowngradeTarget(fromRole: string, targetRole: string): boolean {
  const from = ROLE_LEVEL[fromRole];
  const to = ROLE_LEVEL[targetRole];
  if (from === undefined || to === undefined) return false;
  return to < from;
}

/**
 * 受保护的来源角色：不允许通过降级管线撤销（复核 P2）。
 * 管理员（ADMIN）权限的变更须由总台账户管理直接处理，避免降级管线被用作越权撤销管理员的通道。
 */
export const DOWNGRADE_PROTECTED_ROLES: string[] = ['ADMIN'];

/** 校验来源角色可被降级 */
export function isDowngradeSourceAllowed(fromRole: string): boolean {
  return !DOWNGRADE_PROTECTED_ROLES.includes(fromRole);
}

/** RoleHistory 动作码 */
export type RoleHistoryAction =
  | 'GRANT'
  | 'REVOKE'
  | 'UPGRADE'
  | 'DOWNGRADE'
  | 'SUSPEND'
  | 'RESTORE';
