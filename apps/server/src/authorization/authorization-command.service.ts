/**
 * 权限分配 · 写命令层（方案 §4.3 / R-A18）。
 *
 * 唯一授权写路径：事务内更新 OrgStaff（staffRole/funcPerms/dataScope/serviceType）+ 写授权审计。
 * 三控制器 grant/revoke、staff.service.update 授权字段段全部委托本服务，杜绝第三入口。
 *
 * 幂等键不新增物理列：写入 AuditLog.after.idempotencyKey；重复键命中则 duplicated=true，不重复写。
 * 撤销态由 withRevokedState 审计反查（P5/R-A15），command 不推导 REVOKED，只记 REVOKED 审计。
 *
 * 与加入团队申请管线零耦合：不 import qualification/*。
 */

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { JwtUser } from '../common/types/jwt-user';
import type { OrgType } from '@h5design/core';
import {
  authorizationIdempotencyKey,
  type GrantActor,
  type GrantDecision,
  type GrantInput,
  type GrantViolation,
  type GrantSource,
} from '@h5design/core';
import { GRANT_AUDIT_ACTION, GRANT_REVOKE_AUDIT_ACTION } from '../common/identity/membership';
import { AuthorizationPolicyService } from './authorization-policy.service';

export interface CommandGrantDto {
  staffRole?: string;
  funcPerms?: string[];
  dataScope?: string;
  serviceType?: string;
  idempotencyKey?: string;
}

export interface CommandResult {
  item: Record<string, unknown>;
  decision: GrantDecision & { duplicated?: boolean };
}

@Injectable()
export class AuthorizationCommandService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly policy: AuthorizationPolicyService,
  ) {}

  /** 授权：resolve → 事务写 OrgStaff + STAFF_GRANT 审计 */
  async grant(
    actor: JwtUser,
    orgType: OrgType,
    orgId: string,
    staffId: string,
    dto: CommandGrantDto,
  ): Promise<CommandResult> {
    const row = await this.member(orgType, orgId, staffId);
    const input = this.buildInput(actor, orgType, orgId, staffId, 'manual', row, dto);
    return this.apply(input, {
      staffRole: input.role,
      funcPerms: input.perms,
      dataScope: input.scope,
      ...(orgType === 'PROVIDER' ? { serviceType: input.serviceType ?? row.serviceType ?? null } : {}),
    }, GRANT_AUDIT_ACTION, dto.idempotencyKey);
  }

  /** 撤销授权：前置 GRANTED 校验 → 清 funcPerms + STAFF_GRANT_REVOKED 审计 */
  async revoke(
    actor: JwtUser,
    orgType: OrgType,
    orgId: string,
    staffId: string,
    reason?: string,
    idempotencyKey?: string,
  ): Promise<CommandResult> {
    const row = await this.member(orgType, orgId, staffId);
    // 前置：当前必须 GRANTED（岗位在池 + funcPerms 非空 + ACTIVE）
    const cur = this.snapshot(row);
    const before = this.policy.resolve({
      actor: this.projectActor(actor, orgType),
      orgType, orgId, staffId,
      source: 'manual',
      current: cur,
      role: cur.staffRole,
      perms: cur.funcPerms,
      scope: cur.dataScope,
      idempotencyKey,
    });
    if (before.grantState !== 'GRANTED') {
      throw new BadRequestException('该成员当前无有效授权，无需撤销');
    }
    return this.apply({
      actor: this.projectActor(actor, orgType),
      orgType, orgId, staffId,
      source: 'manual',
      current: cur,
      role: cur.staffRole,
      perms: [],
      scope: cur.dataScope,
      idempotencyKey,
    }, { funcPerms: [] }, GRANT_REVOKE_AUDIT_ACTION, idempotencyKey, reason, 'REVOKED');
  }

  /**
   * 编辑抽屉路径（Q3 收敛）：只做裁决，不直接写库 ——
   * staff.service.update 合并非授权字段后一次性 update，并复用 decision.audit 口径。
   * 这样编辑抽屉与 grant 共用同一套规则裁决（R-A18），但保留原 update 的双审计兼容。
   */
  normalizeEdit(
    actor: JwtUser,
    orgType: OrgType,
    orgId: string,
    staffId: string,
    row: Record<string, any>,
    dto: { staffRole?: string; teamRole?: string; funcPerms?: string[]; dataScope?: string; serviceType?: string },
  ): GrantDecision {
    return this.policy.normalizeEdit(this.buildInput(actor, orgType, orgId, staffId, 'editDrawer', row, {
      staffRole: dto.staffRole ?? dto.teamRole,
      funcPerms: dto.funcPerms,
      dataScope: dto.dataScope,
      serviceType: dto.serviceType,
    }));
  }

  /** 读取候选数据（P3 options 端点复用同一 policy） */
  getOptions(orgType: string, serviceType?: string | null) {
    return this.policy.getOptions(orgType, serviceType);
  }

  /** 待授权提示文案（acceptJoin 只读消费，不改 JOIN 状态） */
  describePendingGrant(orgType: string, role: string) {
    return this.policy.describePendingGrant(orgType, role);
  }

  // ────────────────────────── 内部 ──────────────────────────

  /** 事务执行：写 OrgStaff + 审计（幂等键命中则短路） */
  private async apply(
    input: GrantInput,
    updateData: Record<string, unknown>,
    action: typeof GRANT_AUDIT_ACTION | typeof GRANT_REVOKE_AUDIT_ACTION,
    suppliedKey?: string,
    reason?: string,
    forcedGrantState?: 'REVOKED',
  ): Promise<CommandResult> {
    const decision = this.policy.resolve({ ...input, source: action === GRANT_REVOKE_AUDIT_ACTION ? 'restore' : input.source });
    if (!decision.ok) throw this.violationError(decision.violations);
    // 撤销后 funcPerms 被清空，base 推导为 UNSET；但语义态是 REVOKED（审计反查口径），故强制覆盖。
    if (forcedGrantState) {
      decision.grantState = forcedGrantState;
      decision.audit.after.grantState = forcedGrantState;
    }

    // 幂等：显式键命中既有审计 → duplicated，不重复写
    const key = suppliedKey ?? authorizationIdempotencyKey(
      action === GRANT_REVOKE_AUDIT_ACTION ? 'REVOKE' : 'GRANT',
      input.staffId,
      (await this.grantCycle(input.staffId)) + 1,
    );
    if (suppliedKey && (await this.keyExists(input.staffId, suppliedKey))) {
      const row = await this.member(input.orgType, input.orgId, input.staffId);
      return { item: this.toItem(row, decision), decision: { ...decision, duplicated: true } };
    }

    // 🔴 落库以 policy 决策为准（R-A18 / E-A19）：alias 归一化、红线裁剪、scope 回落都体现在 decision，
    // 不能写调用方传入的原始 dto 值，否则会出现「决策通过但落库未归一化」的漂移。
    if (!forcedGrantState) {
      updateData = {
        ...updateData,
        staffRole: decision.role,
        funcPerms: decision.perms,
        dataScope: decision.scope,
        ...(input.orgType === 'PROVIDER' ? { serviceType: decision.audit.after.serviceType ?? null } : {}),
      };
    }

    const [, updated] = await this.prisma.$transaction([
      this.prisma.orgStaff.update({ where: { id: input.staffId }, data: updateData as any }),
      this.prisma.auditLog.create({
        data: {
          actorId: input.actor.id,
          actorRole: input.actor.role,
          action,
          targetType: 'ORG_STAFF',
          targetId: input.staffId,
          reason: reason ?? null,
          before: decision.audit.before as any,
          after: { ...decision.audit.after, idempotencyKey: key } as any,
        },
      }),
    ]);
    return {
      item: this.toItem(updated, decision),
      decision: { ...decision, idempotencyKey: key },
    };
  }

  /** 读取成员（受 orgType + orgId 双重约束） */
  private async member(orgType: OrgType, orgId: string, staffId: string): Promise<Record<string, any>> {
    const row = await this.prisma.orgStaff.findFirst({ where: { id: staffId, orgType, orgId } });
    if (!row) throw new NotFoundException('成员不存在或无权操作');
    return row as unknown as Record<string, any>;
  }

  private snapshot(row: Record<string, any>) {
    return {
      accountStatus: String(row.accountStatus ?? ''),
      staffRole: String(row.staffRole ?? ''),
      dataScope: String(row.dataScope ?? 'self'),
      funcPerms: Array.isArray(row.funcPerms) ? row.funcPerms : [],
      serviceType: row.serviceType ?? null,
    };
  }

  private buildInput(
    actor: JwtUser,
    orgType: OrgType,
    orgId: string,
    staffId: string,
    source: GrantSource,
    row: Record<string, any>,
    dto: CommandGrantDto | { staffRole?: string; funcPerms?: string[]; dataScope?: string; serviceType?: string },
  ): GrantInput {
    return {
      actor: this.projectActor(actor, orgType),
      orgType, orgId, staffId, source,
      role: dto.staffRole,
      perms: dto.funcPerms,
      scope: dto.dataScope,
      serviceType: dto.serviceType,
      current: this.snapshot(row),
      idempotencyKey: 'idempotencyKey' in dto ? dto.idempotencyKey : undefined,
    };
  }

  /**
   * 投影操作者：ADMIN（含视察 originalRole）恒 isAdmin；
   * owner 平台角色按层映射（PROVIDER→SERVICE_PROVIDER / AGENT→AGENT / CONSOLE→ADMIN）。
   * 成员候选 perms 取 activeContext.funcPerms（当前无 team:manage ⇒ 授权权不可下放 R-A07）。
   */
  private projectActor(user: JwtUser, orgType: OrgType): GrantActor {
    const ownerRole = orgType === 'PROVIDER' ? 'SERVICE_PROVIDER' : orgType === 'AGENT' ? 'AGENT' : 'ADMIN';
    const isAdmin = user.role === 'ADMIN' || user.originalRole === 'ADMIN';
    const role = String(user.role ?? '');
    const original = user.originalRole ? String(user.originalRole) : null;
    return {
      id: user.id,
      role,
      originalRole: original,
      isAdmin,
      isOwner: role === ownerRole || original === ownerRole,
      perms: user.activeContext?.funcPerms ?? [],
    };
  }

  /** 该 staffId 授权类审计条数（幂等 cycle 派生） */
  private async grantCycle(staffId: string): Promise<number> {
    return this.prisma.auditLog.count({
      where: { targetType: 'ORG_STAFF', targetId: staffId, action: { in: [GRANT_AUDIT_ACTION, GRANT_REVOKE_AUDIT_ACTION] } },
    });
  }

  private async keyExists(staffId: string, key: string): Promise<boolean> {
    const logs = await this.prisma.auditLog.findMany({
      where: { targetType: 'ORG_STAFF', targetId: staffId, action: { in: [GRANT_AUDIT_ACTION, GRANT_REVOKE_AUDIT_ACTION] } },
      select: { after: true },
    });
    return logs.some((l) => {
      const after = l.after as Record<string, unknown> | null;
      return !!after && after.idempotencyKey === key;
    });
  }

  private violationError(violations: GrantViolation[]): BadRequestException | ForbiddenException {
    const forbidden = violations.find((v) => v.code === 'FORBIDDEN' || v.code === 'R-A07' && v.field === 'actor');
    const msg = violations.map((v) => `${v.field}: ${v.message}`).join('；');
    return forbidden ? new ForbiddenException(msg) : new BadRequestException(msg);
  }

  /** 与 staff.service.toView 同构的响应（补 teamRole 别名 + grantState），前端零感知 */
  private toItem(row: Record<string, any>, decision: GrantDecision) {
    return {
      id: row.id,
      orgType: row.orgType,
      orgId: row.orgId,
      userId: row.userId,
      memberNo: row.memberNo,
      name: row.name,
      phone: row.phone,
      accountStatus: row.accountStatus,
      staffRole: row.staffRole,
      teamRole: row.staffRole,
      duties: row.duties ?? [],
      funcPerms: row.funcPerms ?? [],
      dataScope: row.dataScope,
      serviceType: row.serviceType ?? null,
      personality: row.personality ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      grantState: decision.grantState,
    };
  }
}
