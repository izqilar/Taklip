/**
 * @OrgAccess() 装饰器 — 标记路由「允许哪些组织层进入」（P1 员工登录门控）。
 *
 * 设计动机（docs/平台角色边界规范化.md §3.2 / §10.1）：
 *   员工沿用现有 USER 平台身份，靠 OrgStaff 成员关系提权进入对应层控制台。
 *   因此单纯按 User.role 的 RolesGuard 会拒绝 USER 身份的员工 —— 需要一套
 *   「legacy 角色 或 有效员工关系」二选一的门控。
 *
 * 用法：
 *   @OrgAccess('PROVIDER')                                  // 读：本层 legacy 角色 或 任意 ACTIVE 员工
 *   @OrgAccess('PROVIDER', { requirePerm: 'team:manage' })  // 写：本层 legacy 角色 或 持有该权限的员工
 *   @UseGuards(OrgAccessGuard)
 *
 * 由 OrgAccessGuard 读取此元数据执行判定。
 */
import { SetMetadata } from '@nestjs/common';

export type OrgLayer = 'PROVIDER' | 'AGENT' | 'CONSOLE';

export interface OrgAccessMeta {
  layer: OrgLayer;
  /** 需要的员工功能权限（写操作通常传 team:manage）。省略则任意 ACTIVE 员工即可。 */
  requirePerm?: string;
  /**
   * 需要的数据范围（M-22 / D3）：'all' 表示仅 dataScope=all 的成员可进入。
   * 用于防止 self/service 岗位的 CONSOLE 成员借白名单读端点看到全平台明细。
   * legacy 角色 / ADMIN 不受此限制（拥有者天然全量）。
   */
  requireScope?: 'all';
}

export const ORG_ACCESS_KEY = 'orgAccess';
export const OrgAccess = (layer: OrgLayer, opts?: { requirePerm?: string; requireScope?: 'all' }) =>
  SetMetadata(ORG_ACCESS_KEY, {
    layer,
    requirePerm: opts?.requirePerm,
    requireScope: opts?.requireScope,
  } as OrgAccessMeta);

/**
 * @AllowSelfWrite() — self/service 数据范围的成员写操作豁免口子（M-21 档 A / R-14）。
 *
 * 档 A 的集中规则：成员 dataScope ∈ {self, service} 时，非 GET（写）操作一律 403，
 * 因为 self/service 的业务数据尚未逐域接真，写操作会带「查空哨兵」造脏数据。
 * 个别端点若确认写操作不依赖 subjectId（如纯本人资料更新），可标注本装饰器豁免。
 * 默认（无标注）= 不豁免 = self/service 成员不可写。
 */
export const ALLOW_SELF_WRITE_KEY = 'allowSelfWrite';
export const AllowSelfWrite = () => SetMetadata(ALLOW_SELF_WRITE_KEY, true);
