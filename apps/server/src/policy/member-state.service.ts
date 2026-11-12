import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Role } from '../../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { AccessPolicyService, type PolicySubject } from './access-policy.service';
import {
  COMMON_REQUIRED_FIELDS,
  COMPLETE_PROFILE_PATH,
  HIGH_RISK_FEATURE_KEYS,
  MEMBER_STATE,
  MEMBER_STATE_LABEL,
  ROLE_REQUIRED_FIELDS,
  type RequiredFieldDef,
} from './member-state.constants';

/** 转正校验所需的用户资料快照 */
export interface ProfileSnapshot {
  id: string;
  role: Role;
  nickname: string | null;
  phone: string | null;
  password: string | null;
  email: string | null;
  realName: string | null;
  contactAddress: string | null;
  regionId: string | null;
  regionPath: string | null;
  memberState: number;
  memberStateUpdatedAt: Date | null;
  stateVersion: number;
  registrationRole: Role | null;
  identityMaterialVerified: boolean;
  identityMaterialCheckStatus: string | null;
  identityMaterialCheckMessage: string | null;
}

export interface MissingField extends RequiredFieldDef {
  sectionLabel: string;
}

const SECTION_LABEL: Record<RequiredFieldDef['section'], string> = {
  basic: '基础数据',
  security: '账号安全',
  region: '归属（所在地）与作用域',
};

/**
 * 会员状态流转的**统一入口**。
 * 任何对 memberState / memberLevel 的写入都必须经过这里，禁止业务代码直接 update。
 * 状态变更使用 `updateMany + stateVersion` 做 CAS 乐观锁，防止并发请求互相覆盖。
 */
@Injectable()
export class MemberStateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: AccessPolicyService,
  ) {}

  /** 注册时初始化为预备会员（显式写状态时间与版本，便于迁移幂等与审计） */
  async initialize(userId: string, role: Role) {
    const now = new Date();
    await this.prisma.user.updateMany({
      where: { id: userId, memberState: MEMBER_STATE.PRE_ACTIVE, stateVersion: 0 },
      data: {
        memberState: MEMBER_STATE.PRE_ACTIVE,
        memberStateUpdatedAt: now,
        stateVersion: 0,
        registrationRole: role,
        memberLevel: 'PROVISIONAL',
        formalizedAt: null,
        identityMaterialCheckStatus: 'NONE',
      },
    });
    return this.snapshot(userId);
  }

  /** 转正必填项计算：基础数据 / 账号安全 / 归属与作用域（按角色），不含身份认证资料 */
  computeMissing(user: ProfileSnapshot): MissingField[] {
    const defs = [...COMMON_REQUIRED_FIELDS, ...(ROLE_REQUIRED_FIELDS[user.role] ?? [])];
    const record = user as unknown as Record<string, unknown>;
    return defs
      .filter((def) => {
        const value = record[def.field];
        return value === null || value === undefined || String(value).trim() === '';
      })
      .map((def) => ({ ...def, sectionLabel: SECTION_LABEL[def.section] }));
  }

  /**
   * 统一转正入口（乐观锁 CAS）。
   * 仅当行仍处于 PRE_ACTIVE 且版本未变时才置 ACTIVE；零命中说明状态已被其它请求改写，
   * 抛 409 MEMBER_STATE_CONFLICT，由调用方重新读取快照，避免并发覆盖。
   */
  async activate(userId: string, expectedVersion: number) {
    const now = new Date();
    const res = await this.prisma.user.updateMany({
      where: {
        id: userId,
        memberState: MEMBER_STATE.PRE_ACTIVE,
        stateVersion: expectedVersion,
      },
      data: {
        memberState: MEMBER_STATE.ACTIVE,
        memberStateUpdatedAt: now,
        stateVersion: { increment: 1 },
        memberLevel: 'FORMAL',
        formalizedAt: now,
      },
    });
    if (res.count === 0) {
      throw new ConflictException({
        code: 'MEMBER_STATE_CONFLICT',
        message: '会员状态已被其它操作更新，请刷新后重试',
      });
    }
    return this.snapshot(userId);
  }

  /** 统一回退入口（运营端撤销转正 / 测试复位），同样递增版本 */
  async resetToPreActive(userId: string, _reason?: string) {
    const now = new Date();
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        memberState: MEMBER_STATE.PRE_ACTIVE,
        memberStateUpdatedAt: now,
        stateVersion: { increment: 1 },
        memberLevel: 'PROVISIONAL',
        formalizedAt: null,
      },
    });
    return this.snapshot(userId);
  }

  /** 读取资料快照（含转正缺失项） */
  async snapshot(userId: string): Promise<ProfileSnapshot> {
    const row = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true, role: true, nickname: true, phone: true, password: true,
        email: true, realName: true, contactAddress: true,
        regionId: true, regionPath: true,
        memberState: true, memberStateUpdatedAt: true, stateVersion: true,
        registrationRole: true,
        identityMaterialVerified: true,
        identityMaterialCheckStatus: true,
        identityMaterialCheckMessage: true,
      },
    });
    if (!row) throw new NotFoundException('用户不存在');
    return row as ProfileSnapshot;
  }

  /** 前端刷新权限用：状态摘要 + 展示层能力矩阵 + 缺失项 */
  async membership(userId: string) {
    const user = await this.snapshot(userId);
    const missing = this.computeMissing(user);
    const subject: PolicySubject = {
      id: user.id,
      role: user.role,
      memberState: user.memberState,
      identityMaterialVerified: user.identityMaterialVerified,
    };
    return {
      memberState: user.memberState,
      memberStateLabel: MEMBER_STATE_LABEL[user.memberState] ?? '未知',
      memberStateUpdatedAt: user.memberStateUpdatedAt,
      stateVersion: user.stateVersion,
      role: user.role,
      registrationRole: user.registrationRole,
      identityMaterialVerified: user.identityMaterialVerified,
      identityMaterialCheckStatus: user.identityMaterialCheckStatus,
      identityMaterialCheckMessage: user.identityMaterialCheckMessage,
      missing,
      canActivate: user.memberState === MEMBER_STATE.PRE_ACTIVE && missing.length === 0,
      capabilities: this.policy.capabilities(subject),
      highRiskFeatureKeys: HIGH_RISK_FEATURE_KEYS,
      guide: COMPLETE_PROFILE_PATH,
    };
  }
}
