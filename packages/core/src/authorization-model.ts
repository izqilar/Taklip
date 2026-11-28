/**
 * 运营端权限分配模块 · 前后端共享模型（方案 v1.0 §4）
 *
 * 铁律：
 *  - 本文件只放**纯类型 / 纯常量 / 纯函数**，禁止 import Prisma / NestJS / 任何 IO。
 *  - 三层差异的真源全部在 `staff-roles.ts`（岗位池 / 权限池 / 红线 / 数据范围），
 *    本文件只复用其 `OrgType`，不复制任何数据（防漂移 R-A04~R-A06）。
 *  - 与「加入团队申请管线」通过 staffId 锚点 + member:accepted 事件解耦，
 *    本文件不 import qualification/*。
 */

import type { OrgType } from './staff-roles';

export type AuthorizationOrgType = OrgType;

/** 统一规则编号（方案 §3，实施逐条绑定断言） */
export const AUTHORIZATION_RULE_IDS = [
  'R-A01', 'R-A02', 'R-A03', 'R-A04', 'R-A05', 'R-A06',
  'R-A07', 'R-A08', 'R-A09', 'R-A10', 'R-A11', 'R-A12',
  'R-A13', 'R-A14', 'R-A15', 'R-A16', 'R-A17', 'R-A18',
] as const;
export type AuthorizationRuleId = (typeof AUTHORIZATION_RULE_IDS)[number];

/** 逻辑授权态（与 membership.GrantState 同构，不落物理列） */
export type GrantStateValue = 'UNSET' | 'GRANTED' | 'REVOKED';

/** 审计动作（沿用既有口径） */
export type GrantAuditAction = 'STAFF_GRANT' | 'STAFF_GRANT_REVOKED';

/** 授权来源（区分入口，过渡期双审计用） */
export type GrantSource = 'manual' | 'postJoin' | 'restore' | 'editDrawer';

/** 操作者摘要：controller 从 req.user 投影，模块不依赖 NestJS Request */
export interface GrantActor {
  id: string;
  role: string;
  /** ADMIN 视察代操作时 req.user.role 被改写，originalRole 才是平台原生角色（R-A08 / S8） */
  originalRole?: string | null;
  isAdmin: boolean;
  isOwner: boolean;
  /** 成员功能权限；授权权判定用（当前 team:manage 恒不在池 ⇒ 成员恒 false，R-A07） */
  perms?: string[];
}

/** 成员当前快照：command 层读库后填入，使 resolve 保持无 IO */
export interface GrantCurrent {
  accountStatus: string;
  staffRole: string;
  dataScope: string;
  funcPerms: string[];
  serviceType?: string | null;
}

/** 纯决策输入 */
export interface GrantInput {
  actor: GrantActor;
  orgType: OrgType;
  orgId: string;
  staffId: string;
  /** 缺省：沿用 current.staffRole */
  role?: string;
  /** grant 必填非空；restore / normalizeEdit 可空 */
  perms?: string[];
  /** 缺省：沿用 current.dataScope；非法回落 self */
  scope?: string;
  /** 仅 PROVIDER 参与岗位池联动 */
  serviceType?: string | null;
  source: GrantSource;
  current?: GrantCurrent;
  idempotencyKey?: string;
}

/** 单条违规 */
export interface GrantViolation {
  /** 规则编号（如 R-A05），便于前端精准提示与断言 */
  code: AuthorizationRuleId | 'FORBIDDEN' | 'NOT_FOUND' | 'INVALID';
  field: string;
  message: string;
}

/** 纯决策输出 */
export interface GrantDecision {
  ok: boolean;
  role: string;
  perms: string[];
  scope: string;
  grantState: GrantStateValue;
  violations: GrantViolation[];
  audit: {
    action: GrantAuditAction;
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    source: GrantSource;
  };
  idempotencyKey?: string;
}

/** 三层统一配置真源（server 侧 AUTHORIZATION_PROFILES 实现此形状，全部引用 core） */
export interface AuthorizationProfile {
  orgType: OrgType;
  rolePool: (serviceType?: string | null) => string[];
  permPool: () => string[];
  forbiddenPerms: string[];
  scopeValues: string[];
  defaultRole: string;
  defaultScopeOf: (role: string, serviceType?: string | null) => string;
  ownerRole: string;
  eligibleStatuses: string[];
  /** CONSOLE=true：acceptJoinAll 可代任意组织审批（治理兜底） */
  crossOrgApprove: boolean;
  /** 全 false：授权固定本组织（R-A03） */
  crossOrgGrant: false;
  /** P2 扩展开关，本期恒 false（R-A07） */
  canDelegate: false;
}

/** 默认岗位（R-A11）：CONSOLE 严禁 rolePool[0]=超级管理员 */
export const DEFAULT_STAFF_ROLE: Readonly<Record<OrgType, string>> = {
  PROVIDER: '执行专员',
  AGENT: '客服专员',
  CONSOLE: '客服/工单',
};

/** getOptions 返回（Q6：前端候选项走后端接口，避免前端打包 Prisma 依赖） */
export interface AuthorizationOptions {
  orgType: OrgType;
  roles: string[];
  perms: string[];
  scopes: string[];
  defaultRole: string;
  defaultScope: string;
  forbiddenPerms: string[];
}

/**
 * 成员菜单可见性真源（运营端资源名 → 功能权限点）。
 *
 * 🔴 单一契约：`accessControlProvider.can()`、`LayerSider` 与 `@h5design/member-workspace`
 * 必须共同消费本表，杜绝「菜单可见但接口 403」或「接口已授权但菜单不显示」的漂移。
 * - `null` = 登录且为对应层成员即可见（如成员工作台 / 流转中心）；
 * - 字符串 = 权限点（岗位池键），`/auth/access` 下发的 alias 兼容键也可命中；
 * - 未登记 = 拒绝（fail-closed）。
 */
export const MEMBER_MENU_PERMS: Readonly<Record<OrgType, Readonly<Record<string, string | null>>>> = {
  CONSOLE: {
    'admin/member': null,
    'admin/flow-tickets': null,
    'admin/users': 'user:view',
    'admin/provider-review': 'provider:review',
    'admin/qualifications': 'qualification:manage',
    'admin/templates': 'template:review',
    'admin/wallets': 'finance:view',
    'admin/withdrawals': 'withdrawal:review',
    'admin/feedback': 'feedback:handle',
    'admin/messages': 'message:send',
    'admin/team': 'team:manage',
  },
  AGENT: {
    'agent/member': null,
    'agent/flow-tickets': null,
    'agent/users': 'user:view',
    'agent/providers': 'provider:review',
    'agent/qualification': 'provider:qualification',
    'agent/orders': 'order:view',
    'agent/settle': 'finance:view',
    'agent/feedback': 'feedback:handle',
    'agent/messages': 'message:send',
    'agent/team': 'team:manage',
  },
  PROVIDER: {
    'sp/member': null,
    'provider/member': null,
    'sp/orders': 'order:view',
    'sp/templates': 'template:publish',
    'sp/works': 'content:offline',
    'sp/qualification': 'qualification:manage',
    'sp/messages': 'message:send',
    'sp/team': 'team:manage',
    'provider/team': 'team:manage',
  },
};

/**
 * 读取成员菜单权限点。
 * @returns undefined = 未登记（调用方 fail-closed）；null = 登录即可见；string = 所需权限点。
 */
export function memberMenuPerm(
  orgType: string | null | undefined,
  resourceOrPath: string | null | undefined,
): string | null | undefined {
  if (!orgType || !resourceOrPath) return undefined;
  const table = MEMBER_MENU_PERMS[orgType as OrgType];
  if (!table) return undefined;
  const key = String(resourceOrPath).split('?')[0].replace(/^\/+/, '');
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

/** 幂等键：cycle 由该 staffId 的授权类审计记录数派生，防重复点击（S7） */
export function authorizationIdempotencyKey(
  action: 'GRANT' | 'REVOKE',
  staffId: string,
  cycle: number,
): string {
  return `${action}:${staffId}:v${cycle}`;
}

/** 事件契约：管线 → 模块（只读消费，模块不回写申请状态） */
export interface MemberAcceptedEvent {
  type: 'member:accepted';
  staffId: string;
  orgType: OrgType;
  orgId: string;
  staffRole: string;
  serviceType?: string | null;
}

/** 事件契约：模块 → 外部（当前仅作扩展点，无订阅方写库） */
export interface MemberGrantedEvent {
  type: 'member:granted';
  staffId: string;
  orgType: OrgType;
  orgId: string;
  grantState: 'GRANTED';
}
export interface MemberRevokedEvent {
  type: 'member:revoked';
  staffId: string;
  orgType: OrgType;
  orgId: string;
  grantState: 'REVOKED';
}
