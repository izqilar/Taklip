/**
 * JwtUser — JWT 策略 (jwt.strategy.ts) validate() 返回的已认证用户画像。
 *
 * 该类型被 DataScopeInterceptor、各管理控制器、accessControlProvider 等共用，
 * 作为「当前操作者」的统一形状。角色管理管线（P0）在其中注入了区域维度字段：
 * regionId / agentId / regionPath / status。
 */
import type { Role, ServiceRole, ProviderStatus, UserStatus } from '../../../prisma/prisma-client';

export interface JwtUser {
  id: string;
  phone?: string | null;
  nickname?: string | null;
  avatar?: string | null;
  vipLevel?: number;
  locale?: string | null;
  role: Role;
  /**
   * 视察窗口（InspectSubjectGuard）把 role 改写为被视察对象前的**原始登录角色**。
   * 改写的目的是让数据作用域等价于「被视察者自己登录」，但它不应剥夺登录者
   * 原有的平台权限：超级管理员对 PROVIDER / AGENT / CONSOLE 所有组织层恒有全权。
   * OrgAccessGuard 据此放行；未进入视察窗口时该字段缺失，判定完全走 role。
   */
  originalRole?: Role;
  serviceRoles?: ServiceRole[];
  pendingServiceRoles?: ServiceRole[];
  providerStatus?: ProviderStatus;
  // —— 角色管理管线（P0）区域维度 ——
  regionId?: string | null;
  agentId?: string | null;
  regionPath?: string | null;
  status: UserStatus;
  // —— 注册管线：会员状态与身份认证材料状态（统一策略层三维中的两维）——
  memberState?: number;
  memberStateUpdatedAt?: Date | null;
  stateVersion?: number;
  registrationRole?: Role | null;
  identityMaterialVerified?: boolean;
  identityMaterialCheckStatus?: string | null;
  realName?: string | null;
  bio?: string | null;
  email?: string | null;
  // —— 角色管理管线（P1）组织内员工上下文 ——
  // 仅含 ACTIVE 成员关系（DISABLED 已被剔除，R-05/R-06）。
  // 员工沿用 USER 平台身份，靠此数组「组织成员关系」提权进入对应层控制台。
  staff?: StaffMembership[];
  // —— 团队成员准入（入团用户身份改造 2026-11-19）：
  // OrgAccessGuard 准入判断命中的当前层成员关系（单团队下至多一条），供下游复用，
  // 避免重复查库与判定漂移。未被守卫管辖的路由此字段可能缺失。
  membership?: StaffMembership;
  // —— 活动组织上下文（文档 v2.1.0 §3.1 / M-05）：
  // 会话级「工作台呈现与数据边界的唯一判定源」，由授权门禁建立（仅 ACTIVE 成员）。
  // 与 membership 并存：membership 供既有 consumer 兼容，activeContext 供新链路消费。
  activeContext?: ActiveContext;
}

/**
 * 逻辑授权态（文档 v2.1.0 §3.2 / D-03）。
 *
 * 🔴 不落物理列，由 `staffRole` / `funcPerms` / 授权撤销审计推导：
 *  - UNSET    ACTIVE 成员但岗位为空或 funcPerms 为空（含从未授权、被撤销后清空但无审计）
 *  - GRANTED  ACTIVE 且岗位在标准池内且 funcPerms 非空
 *  - REVOKED  曾 GRANTED，高管执行撤销授权（清 funcPerms + 写 STAFF_GRANT_REVOKED 审计）
 */
export type GrantState = 'UNSET' | 'GRANTED' | 'REVOKED';

/** 组织层类型（与 packages/core staff-roles.ts::OrgType 同构） */
export type MemberOrgType = 'PROVIDER' | 'AGENT' | 'CONSOLE';

/**
 * 活动组织上下文（会话级，文档 §3.1）。
 *
 * `role` 是平台身份（恒为登录账号的 User.role），不是成员被「提权」后的角色 ——
 * R-01：平台角色与组织成员身份永不互相推导。
 */
export interface ActiveContext {
  role: Role;
  /** OrgStaff.id，单团队约束下唯一 */
  sid: string;
  orgType: MemberOrgType;
  orgId: string;
  staffRole: string;
  funcPerms: string[];
  dataScope: string;
  /** 组织内部门 id（dept/deptAndBelow 数据范围的 where 依据；软引用，可为空） */
  deptId?: string | null;
  grantState: GrantState;
  /** 成员关系物理态：ACTIVE / PENDING（DISABLED / EXITED 不会进入上下文） */
  accountStatus: string;
}

/**
 * 组织内员工成员关系（注入 JWT / req.user，P1）。
 * 由 jwt.strategy + auth.service 在登录 / 每次请求时从 OrgStaff 实时计算。
 */
export interface StaffMembership {
  sid: string; // OrgStaff.id
  orgType: 'PROVIDER' | 'AGENT' | 'CONSOLE';
  orgId: string;
  staffRole: string;
  funcPerms: string[];
  dataScope: string;
  /** 组织内部门 id（dept/deptAndBelow 数据范围依据；软引用，可为空） */
  deptId?: string | null;
  accountStatus: string;
}
