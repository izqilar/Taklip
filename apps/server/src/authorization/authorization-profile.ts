/**
 * 三层权限分配配置真源（方案 §4.2）。
 *
 * 铁律：所有字段**引用** `@h5design/core` 既有真源函数，不复制任何池/红线/scope 数据，
 * 这是防止与入团身份改造漂移的关键（R-A04~R-A06）。
 *
 * 与加入团队申请管线完全解耦：本文件不 import qualification/*。
 */

import {
  staffRolePool,
  staffPermPool,
  staffRoleMetaOf,
  STAFF_FORBIDDEN_PERMS,
  SCOPE_BY_ORG,
  DEFAULT_STAFF_ROLE,
  type OrgType,
  type AuthorizationProfile,
} from '@h5design/core';

/** 岗位 meta 推导 dataScope，非法回落 self（R-A12，与 acceptJoin 同口径） */
function scopeOfRole(org: OrgType, role: string): string {
  const meta = staffRoleMetaOf(org, role);
  return meta?.dataScope && SCOPE_BY_ORG[org].includes(meta.dataScope) ? meta.dataScope : 'self';
}

/**
 * AUTHORIZATION_PROFILES：三层差异的唯一抽象点。
 * - PROVIDER 岗位池随 serviceType 联动；AGENT/CONSOLE 静态。
 * - crossOrgApprove 仅 CONSOLE=true（acceptJoinAll 代目标组织审批，治理兜底）。
 * - crossOrgGrant / canDelegate 恒 false（R-A03 / R-A07，本期不启用）。
 */
export const AUTHORIZATION_PROFILES: Readonly<Record<OrgType, AuthorizationProfile>> = {
  PROVIDER: {
    orgType: 'PROVIDER',
    rolePool: (serviceType?: string | null) => staffRolePool('PROVIDER', serviceType),
    permPool: () => staffPermPool('PROVIDER'),
    forbiddenPerms: [...STAFF_FORBIDDEN_PERMS.PROVIDER],
    scopeValues: [...SCOPE_BY_ORG.PROVIDER],
    defaultRole: DEFAULT_STAFF_ROLE.PROVIDER,
    defaultScopeOf: (role: string) => scopeOfRole('PROVIDER', role),
    ownerRole: 'SERVICE_PROVIDER',
    eligibleStatuses: ['ACTIVE'],
    crossOrgApprove: false,
    crossOrgGrant: false,
    canDelegate: false,
  },
  AGENT: {
    orgType: 'AGENT',
    rolePool: () => staffRolePool('AGENT'),
    permPool: () => staffPermPool('AGENT'),
    forbiddenPerms: [...STAFF_FORBIDDEN_PERMS.AGENT],
    scopeValues: [...SCOPE_BY_ORG.AGENT],
    defaultRole: DEFAULT_STAFF_ROLE.AGENT,
    defaultScopeOf: (role: string) => scopeOfRole('AGENT', role),
    ownerRole: 'AGENT',
    eligibleStatuses: ['ACTIVE'],
    crossOrgApprove: false,
    crossOrgGrant: false,
    canDelegate: false,
  },
  CONSOLE: {
    orgType: 'CONSOLE',
    rolePool: () => staffRolePool('CONSOLE'),
    permPool: () => staffPermPool('CONSOLE'),
    forbiddenPerms: [...STAFF_FORBIDDEN_PERMS.CONSOLE],
    scopeValues: [...SCOPE_BY_ORG.CONSOLE],
    defaultRole: DEFAULT_STAFF_ROLE.CONSOLE,
    defaultScopeOf: (role: string) => scopeOfRole('CONSOLE', role),
    ownerRole: 'ADMIN',
    eligibleStatuses: ['ACTIVE'],
    crossOrgApprove: true,
    crossOrgGrant: false,
    canDelegate: false,
  },
};

/** 取层配置；orgType 非法返回 undefined（调用方按 404/400 处理） */
export function profileOf(orgType: string | undefined | null): AuthorizationProfile | undefined {
  if (!orgType) return undefined;
  return (AUTHORIZATION_PROFILES as Record<string, AuthorizationProfile>)[orgType];
}
