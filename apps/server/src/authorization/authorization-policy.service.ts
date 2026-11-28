/**
 * 权限分配 · 纯规则层（方案 §4.4）。
 *
 * 铁律：本服务**无任何 IO**（不注入 Prisma / Audit，不读库、不写库），
 * 只做「按 §2.6 优先级规范化 + 冲突裁决」，可被单测直接调用。
 * 写操作（事务 + 审计 + 幂等）在 authorization-command.service.ts。
 *
 * 与加入团队申请管线零耦合：不 import qualification/*，只接收 command 层传入的成员快照。
 */

import { Injectable } from '@nestjs/common';
import {
  checkFuncPerms,
  canonicalPerms,
  expandPermAliases,
  staffRolePool,
  type OrgType,
  type AuthorizationOptions,
} from '@h5design/core';
import {
  deriveGrantState,
  isStandardStaffRole,
} from '../common/identity/membership';
import { profileOf } from './authorization-profile';
import type {
  GrantInput,
  GrantDecision,
  GrantViolation,
  GrantStateValue,
} from '@h5design/core';

/** grant 语义要求 funcPerms 非空的来源 */
const NONEMPTY_PERM_SOURCES = new Set(['manual', 'postJoin']);

@Injectable()
export class AuthorizationPolicyService {
  /**
   * 纯决策：按 P0~P7 优先级规范化输入并裁决。
   * 返回的 perms 已去重、已裁红线（不在 permPool 即拒绝，非静默丢弃）。
   */
  resolve(input: GrantInput): GrantDecision {
    const violations: GrantViolation[] = [];
    const profile = profileOf(input.orgType);

    // ── 前置：层配置存在（orgType 非法） ──
    if (!profile) {
      violations.push({ code: 'INVALID', field: 'orgType', message: `未知的团队层：${input.orgType}` });
      return this.emptyDecision(input, violations);
    }

    const cur = input.current;
    const before = {
      staffRole: cur?.staffRole ?? null,
      funcPerms: cur?.funcPerms ?? [],
      dataScope: cur?.dataScope ?? null,
      grantState: cur ? deriveGrantState(cur as any) : 'UNSET',
    };

    // ── P0：操作者授权权（owner / ADMIN 恒放行；成员凭 team:manage 委托位，当前恒无） ──
    const actorAdmin = !!input.actor.isAdmin || input.actor.originalRole === 'ADMIN';
    const actorHasDelegation = (input.actor.perms ?? []).includes('team:manage');
    if (!(actorAdmin || input.actor.isOwner || actorHasDelegation)) {
      violations.push({
        code: 'FORBIDDEN',
        field: 'actor',
        message: '仅团队所有者 / 平台管理员可分配权限（授权权不可下放，R-A07）',
      });
    }

    // ── P1：成员状态（R-A16） ──
    if (!cur) {
      violations.push({ code: 'NOT_FOUND', field: 'staffId', message: '成员不存在或无权操作' });
    } else if (!profile.eligibleStatuses.includes(cur.accountStatus)) {
      violations.push({
        code: 'R-A16',
        field: 'accountStatus',
        message: `仅 ${profile.eligibleStatuses.join('/')} 成员可授权，当前 ${cur.accountStatus}`,
      });
    }

    // ── R-A04/R-A17：岗位命中 profile.rolePool ∪ staffRoleMetaOf（与 membership::isStandardStaffRole 同口径） ──
    // PROVIDER 按 serviceType 联动；meta 兜底兼容历史档案（如「执行专员」在 serviceType 池外但在 meta 内）。
    const serviceType = input.orgType === 'PROVIDER'
      ? ((input.serviceType ?? cur?.serviceType ?? '') || '').toString().trim() || null
      : null;
    const role = ((input.role ?? cur?.staffRole ?? '') || '').toString().trim();
    const rolePool = staffRolePool(input.orgType as OrgType, serviceType);
    if (!role) {
      violations.push({ code: 'R-A04', field: 'staffRole', message: '岗位不能为空' });
    } else if (!isStandardStaffRole(input.orgType, role, serviceType ?? undefined)) {
      const custom = !rolePool.includes(role);
      violations.push({
        code: 'R-A17',
        field: 'staffRole',
        message: custom
          ? `岗位「${role}」非标准池岗位，无法授权（请先在员工角色页修正岗位）`
          : `岗位不合法：${input.orgType} 层可选 ${rolePool.join('、')}`,
      });
    }

    // ── R-A06/P6：dataScope 白名单；缺省沿用当前值 ──
    // manual/postJoin（显式授权/审批）非法值直接拒绝（400，保持既有 E-06 行为）；
    // editDrawer（编辑抽屉）非法值回落 self 并记告警（兼容 D4 过渡）。
    const rawScope = ((input.scope ?? cur?.dataScope ?? 'self') || 'self').toString().trim() || 'self';
    const scope = profile.scopeValues.includes(rawScope) ? rawScope : 'self';
    let scopeSoft = false;
    if (scope !== rawScope) {
      scopeSoft = input.source === 'editDrawer';
      violations.push({
        code: 'R-A06',
        field: 'dataScope',
        message: scopeSoft
          ? `数据范围「${rawScope}」不在 ${input.orgType} 层白名单，已回落 self`
          : `数据范围不合法：${rawScope} 不在 ${input.orgType} 层白名单`,
      });
    }

    // ── R-A05/P3：funcPerms 非空 + ⊆ permPool，红线项显式拒绝 ──
    // 输入先做 alias 归一化（user:read→user:view 等），落库统一为岗位池键（E-A19 / R-A14）。
    const rawPerms = canonicalPerms(
      Array.isArray(input.perms) ? input.perms.filter((p): p is string => typeof p === 'string') : [],
    );
    if (NONEMPTY_PERM_SOURCES.has(input.source) && rawPerms.length === 0) {
      violations.push({
        code: 'R-A10',
        field: 'funcPerms',
        message: '功能权限不能为空，否则成员仍无法进入工作台',
      });
    }
    const chk = checkFuncPerms(input.orgType, rawPerms);
    if (!chk.ok) {
      // 区分红线项（forbiddenPerms）与普通越权，给出更精准的 code 便于 E-A06~E-A08 断言
      const redline = chk.illegal.filter((p) => profile.forbiddenPerms.includes(p));
      const outside = chk.illegal.filter((p) => !profile.forbiddenPerms.includes(p));
      if (redline.length) {
        violations.push({
          code: redline.includes('team:manage') ? 'R-A07' : 'R-A05',
          field: 'funcPerms',
          message: `不可授予的权限：${redline.join('、')}（红线禁止，R-03）`,
        });
      }
      if (outside.length) {
        violations.push({
          code: 'R-A05',
          field: 'funcPerms',
          message: `功能权限越权：${outside.join('、')} 不在 ${input.orgType} 层可分配权限池内`,
        });
      }
    }

    // 落库值：permPool 内去重（红线已裁）。alias 补齐仅用于输出展示，不改落库键（R-A14 / S6）。
    const perms = [...new Set(chk.value)];
    const aliasExpanded = expandPermAliases(perms);

    // ── grantState 推导（base）；撤销态反查在 command 层按审计记录覆盖（P5/R-A15） ──
    const grantState: GrantStateValue = deriveGrantState({
      orgType: input.orgType,
      accountStatus: cur?.accountStatus ?? 'INACTIVE',
      staffRole: role,
      funcPerms: perms,
    }) as GrantStateValue;

    // 仅 editDrawer 来源的 R-A06 为软告警（回落 self）；显式授权来源非法 scope 直接拒绝。
    const ok = violations.every((v) => v.code === 'R-A06' && scopeSoft);

    const after = {
      staffRole: role,
      funcPerms: perms,
      funcPermsAliases: aliasExpanded,
      dataScope: scope,
      serviceType,
      grantState,
      source: input.source,
    };

    return {
      ok,
      role,
      perms,
      scope,
      grantState,
      violations,
      audit: {
        action: 'STAFF_GRANT',
        before,
        after,
        source: input.source,
      },
      idempotencyKey: input.idempotencyKey,
    };
  }

  /** 编辑抽屉路径（Q3 收敛）：复用 resolve，但允许 perm 为空（即撤销语义的编辑） */
  normalizeEdit(input: GrantInput): GrantDecision {
    return this.resolve({ ...input, source: 'editDrawer' });
  }

  /** 前端候选数据（Q6）：三层 roles/perms/scopes/default，全部来自 core 真源 */
  getOptions(orgType: string, serviceType?: string | null): AuthorizationOptions | null {
    const profile = profileOf(orgType);
    if (!profile) return null;
    const roles = profile.rolePool(serviceType ?? null);
    return {
      orgType: profile.orgType,
      roles,
      perms: profile.permPool(),
      scopes: [...profile.scopeValues],
      defaultRole: profile.defaultRole,
      defaultScope: profile.defaultScopeOf(profile.defaultRole, serviceType ?? null),
      forbiddenPerms: [...profile.forbiddenPerms],
    };
  }

  /**
   * 审批通过后的待授权提示文案（解耦边界的「预设契约」）。
   * 模块只读消费审批结果，生成文案；不写库、不改申请状态。
   */
  describePendingGrant(orgType: string, role: string): { title: string; body: string } {
    const profile = profileOf(orgType);
    const scope = profile?.defaultScopeOf(role) ?? 'self';
    return {
      title: '入团申请已通过',
      body: `您已加入团队，当前岗位：${role || '待定'}，数据范围：${scope}。岗位授权尚未分配，请联系团队管理员在「员工角色」完成授权后进入工作台。`,
    };
  }

  /** 空决策（orgType 非法等早退路径） */
  private emptyDecision(input: GrantInput, violations: GrantViolation[]): GrantDecision {
    return {
      ok: false,
      role: '',
      perms: [],
      scope: 'self',
      grantState: 'UNSET',
      violations,
      audit: {
        action: 'STAFF_GRANT',
        before: {},
        after: { source: input.source },
        source: input.source,
      },
    };
  }
}
