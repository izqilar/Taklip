/**
 * 成员工作台落点 / 活动上下文真源（入团用户身份改造 v2.1.0，文档 §3.3）。
 *
 * 前后端共用一份表，杜绝「服务端给一个落点、前端再算一个落点」的双轨漂移：
 *  - 服务端 `common/identity/role-home.ts` 直接 re-export 本文件的表；
 *  - 运营端 `@h5design/member-workspace` / authProvider 也消费同一份表。
 *
 * 关键边界（R-02 / R-06）：
 *  - 成员落**成员工作台**（精简工作台，数据源与拥有者经营总览分离），
 *    **绝不落** `/admin/dashboard`、`/agent/dashboard`、`/sp/studio`；
 *  - 未授权（UNSET / REVOKED）或待接收（PENDING）落等待授权页，零团队数据。
 */

/** 组织层类型（与 staff-roles.ts::OrgType 同构） */
export type MemberOrgType = 'PROVIDER' | 'AGENT' | 'CONSOLE';

/** 逻辑授权态（不落物理列，由岗位 + 功能权限 + 撤销审计推导） */
export type GrantState = 'UNSET' | 'GRANTED' | 'REVOKED';

/** 层级优先级：全域 > 区域 > 单组织（存量多团队未清理前取最高层，保证判定确定） */
export const ORG_LAYER_RANK: Record<MemberOrgType, number> = {
  CONSOLE: 3,
  AGENT: 2,
  PROVIDER: 1,
};

/** 三层成员工作台路由 */
export const MEMBER_HOME_PATH: Record<MemberOrgType, string> = {
  PROVIDER: '/sp/member',
  AGENT: '/agent/member',
  CONSOLE: '/admin/member',
};

/** 等待授权页路由（UNSET / REVOKED / PENDING 共用，不返回任何团队业务数据） */
export const WAITING_GRANT_PATH = '/member/waiting';

/** 成员关系最小形状（登录响应 / `/auth/access` 的 membership 字段） */
export interface MemberRelationLite {
  orgType: MemberOrgType;
  accountStatus: string;
  grantState?: GrantState;
}

/**
 * 计算入团用户在运营端的落点（判定优先级见文档 §3.4）。
 *
 * @returns 目标路径；无成员返回 null（纯 USER，应拒绝运营端登录）
 */
export function memberLandingPath(
  m: MemberRelationLite | null | undefined,
  grantState?: GrantState | null,
): string | null {
  if (!m) return null;
  if (m.accountStatus !== 'ACTIVE') return WAITING_GRANT_PATH;
  const state = grantState ?? m.grantState ?? 'UNSET';
  if (state !== 'GRANTED') return WAITING_GRANT_PATH;
  return MEMBER_HOME_PATH[m.orgType] ?? null;
}

/** 该层成员是否可以进入成员工作台（仅供前端展示判定，服务端门禁为最终真值） */
export function canEnterMemberWorkspace(
  m: MemberRelationLite | null | undefined,
  grantState?: GrantState | null,
): boolean {
  if (!m || m.accountStatus !== 'ACTIVE') return false;
  return (grantState ?? m.grantState ?? 'UNSET') === 'GRANTED';
}
