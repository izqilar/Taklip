import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import type { Prisma } from '../../prisma/prisma-client';
import type { Role, UserStatus, ProviderStatus } from '../../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { ContributionService } from '../contribution/contribution.service';
import { AuthService } from '../auth/auth.service';
import { WalletService } from '../wallet/wallet.service';
import { RegionService } from '../region/region.service';
import { AuditService } from '../audit/audit.service';
import type { JwtUser } from '../common/types/jwt-user';
import * as bcrypt from 'bcrypt';
import { isValidIdCard } from '../auth/auth.service';
import { isDerivedCertValidityWrite } from '../policy/cert-validity-guard';
import {
  UpdateFeeConfigDto,
  CreatePlaceholderDto,
  UpdatePlaceholderDto,
  AdminUpdateUserProfileDto,
  AdminResetPasswordDto,
} from './dto/admin.dto';
import { invalidateAgentResolution } from '../qualification/agent-resolution.cache';

/** 与 AuthService 同口径的密码盐轮数（两处必须一致，否则校验成本漂移） */
const PASSWORD_SALT_ROUNDS = 10;

/** 手机号脱敏：审计快照不留明文 PII 副本 */
const maskPhoneForAudit = (v?: string | null) =>
  !v || v.length < 7 ? (v ?? '') : `${v.slice(0, 3)}****${v.slice(-4)}`;

/** 平台分账费率全局单例行的固定主键 */
const FEE_CONFIG_ID = 'default';

const userListSelect = {
  id: true,
  phone: true,
  nickname: true,
  avatar: true,
  realName: true,
  bio: true,
  email: true,
  role: true,
  serviceRoles: true,
  pendingServiceRoles: true,
  providerStatus: true,
  status: true,
  regionId: true,
  regionPath: true,
  agentId: true,
  vipLevel: true,
  locale: true,
  wxOpenid: true,
  createdAt: true,
  providerWallet: { select: { balance: true, totalIncome: true, withdrawn: true } },
  region: { select: { id: true, code: true, name: true, regionPath: true } },
  agent: { select: { id: true, nickname: true, phone: true } },
} as const;

/**
 * 用户详情（监督镜像）选择集：在列表选择集之上补齐「四类角色个人资料字段规范」
 * 要求的资质与资产字段，供运营端「用户资料」抽屉渲染与「账户详情」一致的四分区。
 * 注意：证件号属敏感信息，仅详情返回，不进列表接口。
 */
const userDetailSelect = {
  ...userListSelect,
  idCard: true,
  // 证件影像（人像面 / 国徽面）：账户详情「身份认证资料」区块展示
  idCardFront: true,
  idCardBack: true,
  realNameStatus: true,
  realNameVerifiedAt: true,
  lastLoginAt: true,
  points: true,
  totalSpent: true,
  userBalance: true,
  followingProviderCount: true,
  updatedAt: true,
  // 「账户详情」公共板块对齐 web 用户视角：补齐身份认证资料 / 基础数据所需的身份字段。
  // 这些字段 /auth/me 已在 selectUser 中返回，这里仅对「视察他人」详情补齐，不改业务逻辑。
  gender: true,
  nation: true,
  idCardBirthDate: true,
  idCardAddress: true,
  contactAddress: true,
  // 「身份认证资料」有效期至 / 长期有效：与 web 端同表字段，视察他人详情也要下发
  idCardExpire: true,
  idCardLongTerm: true,
  // 会员态（预备 / 正式）用于基础数据「认证状态」展示，与 web 同口径
  memberState: true,
  memberStateUpdatedAt: true,
  locale: true,
  registrationRole: true,
  identityMaterialVerified: true,
  identityMaterialCheckStatus: true,
  identityMaterialCheckMessage: true,
  providerWallet: { select: { balance: true, frozen: true, totalIncome: true, withdrawn: true } },
} as const;

/**
 * 回收站（僵尸用户）列表选择集：在列表选择集之上补充 zombieAt（进入回收站时间），
 * 供运营端「回收站·僵尸用户」列表渲染「回收时间」一列。
 */
const zombieListSelect = { ...userListSelect, zombieAt: true } as const;

/** 回收站用户详情选择集：在详情选择集之上补充 zombieAt */
const zombieDetailSelect = { ...userDetailSelect, zombieAt: true } as const;

/**
 * 证件号脱敏（审查 L4）：保留前 4 位与后 4 位，中间以 * 填充，
 * 既满足「核对身份」所需的可见片段，又避免完整身份证号在运营端界面/响应中明文暴露。
 */
export function maskIdCard(idCard: string): string {
  const v = idCard.trim();
  if (v.length <= 8) return v.slice(0, 2) + '*'.repeat(Math.max(v.length - 2, 1));
  return v.slice(0, 4) + '*'.repeat(v.length - 8) + v.slice(-4);
}

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authService: AuthService,
    private readonly walletService: WalletService,
    private readonly regionService: RegionService,
    private readonly audit: AuditService,
    private readonly contribution: ContributionService,
  ) {}

  /** 用户列表：合并数据作用域（ADMIN 全量 / AGENT 辖区） */
  async listUsers(params: {
    page?: number;
    pageSize?: number;
    role?: Role;
    keyword?: string;
    regionPath?: string;
    scope: Prisma.UserWhereInput;
  }) {
    const page = params.page && params.page > 0 ? params.page : 1;
    const pageSize = Math.min(params.pageSize && params.pageSize > 0 ? params.pageSize : 20, 100);
    // 回收站用户（isZombie）不出现在正常用户管理中，避免「已删除」记录与活跃用户混淆
    const where: Prisma.UserWhereInput = { ...params.scope, isZombie: false };

    if (params.role) where.role = params.role;
    if (params.regionPath) {
      where.regionPath = { startsWith: params.regionPath };
    }
    if (params.keyword) {
      const kw = params.keyword;
      // 关键字跨字段检索：用户ID / 手机号 / 昵称 / 姓名。
      // 昵称、姓名、ID 均按不区分大小写匹配（Prisma mode:'insensitive' → Postgres ILIKE），
      // 否则输入小写 "aygulum" 无法匹配库中 "Aygulum"；手机号为数字，无需 insensitive。
      where.OR = [
        { id: { contains: kw, mode: 'insensitive' } },
        { phone: { contains: kw } },
        { nickname: { contains: kw, mode: 'insensitive' } },
        { realName: { contains: kw, mode: 'insensitive' } },
      ];
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        select: userListSelect,
      }),
      this.prisma.user.count({ where }),
    ]);

    return { items, total, page, pageSize };
  }

  /** 用户详情：受数据作用域约束（辖区外返回 404）。附带角色衍生指标，供四分区「账户详情」渲染。
   * @param viewerRole 调用者角色：仅 ADMIN 可见完整证件号；AGENT 等其他角色返回掩码后的 idCard（审查 L4）。
   */
  async getUserById(id: string, scope: Prisma.UserWhereInput, viewerRole?: string) {
    const user = await this.prisma.user.findFirst({
      where: { id, ...scope, isZombie: false },
      select: userDetailSelect,
    });
    if (!user) throw new NotFoundException('用户不存在或不在你的管辖范围');
    const roleExtra = await this.authService.buildRoleExtra(user);
    // 最小权限：证件号属敏感信息，仅总台管理员可见明文；代理商等次级监督角色返回掩码。
    const maskedIdCard =
      viewerRole === 'ADMIN' || !user.idCard ? user.idCard : maskIdCard(user.idCard);
    return { ...user, idCard: maskedIdCard, ...roleExtra };
  }

  /**
   * 超级管理员代管编辑任意账号档案（运营端四视角「账户详情」全内容可编辑）。
   *
   * 权限模型：
   * - 仅 ADMIN（超级管理员，数据作用域 ALL）可调用；AGENT 等次级监督角色一律 403；
   * - 目标为 ADMIN 账号时拒绝——管理员自身资料走 `PATCH /api/auth/me`（保留「本人操作」语义，
   *   避免代管通道变成绕过原密码校验的后门）；
   * - 脱敏字段（手机号 / 身份证号）在此可写：界面展示仍按脱敏口径，但超管有权修改真实值。
   *
   * 数据一致性：
   * - 唯一性（phone / email / nickname）先自查 → 409，避免 P2002 冒成 500；
   * - 身份证号走与注册同源的 `isValidIdCard` 验真；
   * - 证件三件套（号 / 人像面 / 国徽面）任一值变化 → 撤销 `identityMaterialVerified`
   *   （与 /auth/me、/user/profile/complete 三处写入同口径，防止「校验通过后换图」绕过准入）；
   * - regionId 由服务端派生 regionPath，绝不接受前端自断言路径。
   *
   * 留痕：只把「发生变化的字段」写入审计，且手机号 / 证件号在快照中脱敏，
   * 避免审计表成为 PII 明文的第二份副本。
   */
  async updateUserProfile(operator: JwtUser, targetId: string, dto: AdminUpdateUserProfileDto) {
    if (operator.role !== 'ADMIN') {
      throw new ForbiddenException('仅超级管理员可代管编辑账户资料');
    }
    const reason = (dto.reason ?? '').trim();
    if (!reason) throw new BadRequestException('请填写编辑理由（审计留痕必填）');

    const target = await this.prisma.user.findFirst({
      where: { id: targetId, isZombie: false },
      select: {
        id: true,
        role: true,
        phone: true,
        nickname: true,
        email: true,
        realName: true,
        bio: true,
        locale: true,
        gender: true,
        nation: true,
        idCard: true,
        idCardFront: true,
        idCardBack: true,
        idCardBirthDate: true,
        idCardAddress: true,
        idCardExpire: true,
        idCardLongTerm: true,
        contactAddress: true,
        avatar: true,
        vipLevel: true,
        regionId: true,
        identityMaterialVerified: true,
        identityMaterialVerifiedAt: true,
        identityMaterialCheckStatus: true,
        identityMaterialCheckMessage: true,
      },
    });
    if (!target) throw new NotFoundException('目标账号不存在或已进入回收站');
    if (target.role === 'ADMIN') {
      throw new ForbiddenException('管理员账号不支持代管编辑，请由本人在「账户详情」中修改');
    }

    // —— 唯一性自查（phone / email / nickname 均有唯一索引）——
    if (dto.phone !== undefined && dto.phone !== target.phone) {
      const phone = dto.phone.trim();
      if (phone !== '' && !/^1[3-9]\d{9}$/.test(phone)) {
        throw new BadRequestException('手机号格式不正确（11 位，1 开头）');
      }
      const dup = phone ? await this.prisma.user.findUnique({ where: { phone } }) : null;
      if (dup && dup.id !== targetId) throw new ConflictException('手机号已被占用');
    }
    if (dto.email !== undefined && dto.email !== target.email) {
      const email = dto.email.trim();
      if (email !== '' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new BadRequestException('邮箱格式不正确');
      }
      const dup = email ? await this.prisma.user.findUnique({ where: { email } }) : null;
      if (dup && dup.id !== targetId) throw new ConflictException('该邮箱已被注册');
    }
    if (dto.nickname !== undefined && dto.nickname !== target.nickname) {
      const nickname = dto.nickname.trim();
      if (nickname !== '') {
        const dup = await this.prisma.user.findUnique({ where: { nickname } });
        if (dup && dup.id !== targetId) throw new ConflictException('该昵称已被占用');
      }
    }

    // —— 身份证号验真（与注册 / 自助编辑同一算法）——
    if (dto.idCard !== undefined && dto.idCard !== '' && dto.idCard !== target.idCard) {
      if (!isValidIdCard(dto.idCard)) {
        throw new BadRequestException('身份证号校验失败：应为 18 位，且校验位不正确');
      }
    }

    // —— 所在地：服务端派生 regionPath ——
    let regionUpdate: Record<string, unknown> = {};
    if (dto.regionId !== undefined) {
      const rid = dto.regionId.trim();
      if (rid === '') {
        regionUpdate = { region: { disconnect: true }, regionPath: null };
      } else {
        const region = await this.prisma.region.findUnique({
          where: { id: rid },
          select: { id: true, regionPath: true, code: true },
        });
        if (!region) throw new BadRequestException('所选所在地不存在，请重新选择');
        regionUpdate = {
          region: { connect: { id: region.id } },
          regionPath: region.regionPath ?? region.code,
        };
      }
    }

    // —— 变化字段收集（审计只留变化项）——
    const changes: string[] = [];
    const data: Record<string, unknown> = {};
    const assign = (key: string, next: unknown, prev: unknown, transform?: (v: string) => string | null) => {
      if (next === undefined) return;
      const nv = typeof next === 'string' && transform ? transform(next) : next;
      if ((nv ?? '') === (prev ?? '')) return;
      data[key] = nv;
      changes.push(key);
    };
    assign('nickname', dto.nickname, target.nickname, (v) => (v.trim() === '' ? null : v.trim()));
    assign('realName', dto.realName, target.realName, (v) => v.trim());
    assign('email', dto.email, target.email, (v) => (v.trim() === '' ? null : v.trim()));
    assign('phone', dto.phone, target.phone, (v) => (v.trim() === '' ? null : v.trim()));
    assign('bio', dto.bio, target.bio);
    assign('locale', dto.locale, target.locale);
    assign('gender', dto.gender, target.gender);
    assign('nation', dto.nation, target.nation);
    assign('idCardBirthDate', dto.idCardBirthDate, target.idCardBirthDate);
    assign('idCardAddress', dto.idCardAddress, target.idCardAddress);
    assign('contactAddress', dto.contactAddress, target.contactAddress);
    assign('idCard', dto.idCard, target.idCard, (v) => v.trim().toUpperCase());
    assign('idCardFront', dto.idCardFront, target.idCardFront);
    assign('idCardBack', dto.idCardBack, target.idCardBack);
    assign('idCardExpire', dto.idCardExpire, target.idCardExpire);
    assign('idCardLongTerm', dto.idCardLongTerm, target.idCardLongTerm);
    assign('avatar', dto.avatar, target.avatar);
    assign('vipLevel', dto.vipLevel, target.vipLevel);
    Object.assign(data, regionUpdate);
    if (dto.regionId !== undefined && (dto.regionId.trim() || null) !== (target.regionId ?? null)) {
      changes.push('regionId');
    }

    if (changes.length === 0) {
      // 无实际变更：直接回读，避免产生空审计噪声
      return this.getUserById(targetId, {}, operator.role);
    }

    // 证件材料任一变化 → 撤销「材料合法性校验通过」结论（值变化才撤销）
    // 有效期 / 长期有效：按证件号推导出的值属系统回填，不算材料变更；手工改成别的日期仍撤销。
    const expireChanged = changes.includes('idCardExpire') || changes.includes('idCardLongTerm');
    const expireDerived = expireChanged && isDerivedCertValidityWrite(
      dto.idCard !== undefined ? dto.idCard : target.idCard,
      dto.idCardExpire,
      dto.idCardLongTerm,
    );
    const materialChanged = ['idCard', 'idCardFront', 'idCardBack'].some((k) => changes.includes(k))
      || (expireChanged && !expireDerived);
    if (materialChanged) {
      data.identityMaterialVerified = false;
      data.identityMaterialVerifiedAt = null;
      data.identityMaterialCheckStatus = 'NONE';
      data.identityMaterialCheckMessage = null;
      changes.push('identityMaterialVerified(revoked)');
    }

    const updated = await this.prisma.user.update({
      where: { id: targetId },
      data,
      select: userDetailSelect,
    });

    await this.audit.log({
      actor: operator,
      action: 'ACCOUNT_PROFILE_EDIT',
      targetType: 'USER',
      targetId,
      reason,
      before: {
        changedFields: changes,
        phone: maskPhoneForAudit(target.phone),
        idCard: target.idCard ? maskIdCard(target.idCard) : null,
      },
      after: {
        changedFields: changes,
        phone: maskPhoneForAudit(updated.phone),
        idCard: updated.idCard ? maskIdCard(updated.idCard) : null,
        vipLevel: updated.vipLevel,
        regionId: updated.regionId,
      },
    });

    const roleExtra = await this.authService.buildRoleExtra(updated);
    // 与 getUserById 一致：ADMIN 视角返回证件号明文，便于继续编辑
    const masked = operator.role === 'ADMIN' || !updated.idCard ? updated.idCard : maskIdCard(updated.idCard);
    return { ...updated, idCard: masked, ...roleExtra };
  }

  /**
   * 超级管理员重置他人登录密码（账户详情「账号安全 · 登录密码」的脱敏项可操作入口）。
   *
   * 安全约束：
   * - 仅 ADMIN 可调用；目标为 ADMIN 时拒绝（管理员密码只能由本人 `change-password` 改，
   *   否则任一管理员可劫持另一管理员账号）；
   * - 新密码走 bcrypt（与 AuthService 同轮数），明文不落库、不写审计；
   * - 审计只记「谁在何时重置了谁」，不含密码内容。
   */
  async adminResetPassword(operator: JwtUser, targetId: string, dto: AdminResetPasswordDto) {
    if (operator.role !== 'ADMIN') {
      throw new ForbiddenException('仅超级管理员可重置他人密码');
    }
    const reason = (dto.reason ?? '').trim();
    if (!reason) throw new BadRequestException('请填写重置理由（审计留痕必填）');
    if (!dto.newPassword || dto.newPassword.length < 6) {
      throw new BadRequestException('新密码至少 6 位');
    }

    const target = await this.prisma.user.findFirst({
      where: { id: targetId, isZombie: false },
      select: { id: true, role: true, nickname: true, phone: true },
    });
    if (!target) throw new NotFoundException('目标账号不存在或已进入回收站');
    if (target.role === 'ADMIN') {
      throw new ForbiddenException('管理员密码只能由本人修改，不支持代管重置');
    }

    await this.prisma.user.update({
      where: { id: targetId },
      data: { password: await bcrypt.hash(dto.newPassword, PASSWORD_SALT_ROUNDS) },
    });

    await this.audit.log({
      actor: operator,
      action: 'ACCOUNT_PASSWORD_RESET',
      targetType: 'USER',
      targetId,
      reason,
      before: { nickname: target.nickname, phone: maskPhoneForAudit(target.phone) },
      after: { password: '***' },
    });

    return { ok: true, id: targetId };
  }

  /** 启用/禁用账号（ADMIN 专用）。禁止禁用自己以免锁死。 */
  async setUserStatus(operatorId: string, targetId: string, status: UserStatus) {
    if (operatorId === targetId && status === 'DISABLED') {
      throw new BadRequestException('不能禁用自己的账号');
    }
    const target = await this.prisma.user.findUnique({ where: { id: targetId } });
    if (!target) throw new NotFoundException('目标用户不存在');
    return this.prisma.user.update({
      where: { id: targetId },
      data: { status },
      select: userListSelect,
    });
  }

  /** 分配角色（ADMIN 专用）。禁止自改角色、禁止降级管理员。 */
  async assignRole(operatorId: string, targetId: string, role: Role) {
    if (operatorId === targetId) {
      throw new ForbiddenException('不能修改自己的角色');
    }
    const target = await this.prisma.user.findUnique({ where: { id: targetId } });
    if (!target) throw new NotFoundException('目标用户不存在');
    if (target.role === 'ADMIN') {
      throw new ForbiddenException('管理员角色不可被修改');
    }
    // 角色管理管线（P1/P5）：禁止将任何人（含自己）提升为 ADMIN，防越权自升（见 docs/role-management-pipeline.md §4.3）
    if (role === 'ADMIN') {
      throw new BadRequestException('禁止将用户提升为管理员');
    }
    const updated = await this.prisma.user.update({
      where: { id: targetId },
      data: { role },
      select: userListSelect,
    });
    // 角色变更会改变「ACTIVE 代理商」集合，失效归属解析缓存（TTL 兜底，旧值最多残留 60s）
    if (target.role === 'AGENT' || role === 'AGENT') {
      invalidateAgentResolution();
    }
    return updated;
  }

  /**
   * 服务商资质审核队列：按 providerStatus 筛选（对齐侧栏「入驻审核」角标），受辖区约束
   * 返回字段附带 regionNamePath（省/市/区中文名称路径），便于前端直接渲染。
   */
  async listProviderReview(scope: Prisma.UserWhereInput, providerStatus?: string) {
    const where: Prisma.UserWhereInput = { ...scope, role: 'SERVICE_PROVIDER' };
    if (providerStatus) (where as Record<string, unknown>).providerStatus = providerStatus;
    const rows = await this.prisma.user.findMany({
      where,
      select: {
        id: true,
        phone: true,
        nickname: true,
        realName: true,
        role: true,
        serviceRoles: true,
        pendingServiceRoles: true as true,
        providerStatus: true,
        providerTier: true,
        regionId: true,
        regionPath: true,
        region: { select: { id: true, name: true, regionPath: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    // 解析区域名称路径并附在每条记录上，避免前端二次查树
    const enriched = await Promise.all(
      rows.map(async (r) => ({
        ...r,
        regionNamePath: await this.regionService.getNamePathByCodePath(r.regionPath),
      })),
    );
    return enriched;
  }

  /** 校验目标用户是否落在操作者辖区内（AGENT 必须、ADMIN 跳过） */
  private assertWithinScope(operator: JwtUser, target: { regionPath?: string | null }) {
    if (operator.role === 'AGENT' && operator.regionPath) {
      if (!target.regionPath || !target.regionPath.startsWith(operator.regionPath)) {
        throw new ForbiddenException('该服务商不在你的管辖范围内');
      }
    }
  }

  /** 批准服务商资质/扩展业务。支持两种待审形态：
   *  1) 初始入驻审核：providerStatus === PENDING（或 REJECTED 后重新申请）→ APPROVED
   *  2) 已入驻服务商扩展业务：pendingServiceRoles 非空 → 合并进 serviceRoles
   * 幂等：已通过且无待扩展业务则 409（STATE_CONFLICT）。
   */
  async approveProvider(operator: JwtUser, targetId: string, reason?: string) {
    const target = await this.prisma.user.findUnique({ where: { id: targetId } });
    if (!target) throw new NotFoundException('目标用户不存在');
    if (target.role !== 'SERVICE_PROVIDER') {
      throw new BadRequestException('仅服务商存在待审业务');
    }
    this.assertWithinScope(operator, target);

    const isInitial = target.providerStatus === 'PENDING';
    const isRejected = target.providerStatus === 'REJECTED';
    const hasPending = (target.pendingServiceRoles ?? []).length > 0;

    if (!isInitial && !isRejected && !hasPending) {
      throw new ConflictException('该服务商暂无待审业务，无法重复审批（STATE_CONFLICT）');
    }

    const mergedRoles = hasPending
      ? Array.from(new Set([...(target.serviceRoles ?? []), ...(target.pendingServiceRoles ?? [])]))
      : target.serviceRoles ?? [];

    const before = {
      providerStatus: target.providerStatus,
      serviceRoles: target.serviceRoles,
      pendingServiceRoles: target.pendingServiceRoles,
    };

    const updated = await this.prisma.user.update({
      where: { id: targetId },
      data: {
        providerStatus: 'APPROVED' as ProviderStatus,
        serviceRoles: mergedRoles,
        pendingServiceRoles: [],
      },
      select: {
        id: true,
        providerStatus: true,
        serviceRoles: true,
        pendingServiceRoles: true,
      },
    });

    await this.audit.log({
      actor: operator,
      action: 'PROVIDER_APPROVE',
      targetType: 'USER',
      targetId,
      reason: reason ?? null,
      before,
      after: {
        providerStatus: updated.providerStatus,
        serviceRoles: updated.serviceRoles,
        pendingServiceRoles: updated.pendingServiceRoles,
      },
    });

    return updated;
  }

  /**
   * 驳回服务商资质/扩展业务。
   *  1) 初始入驻审核 PENDING → REJECTED，并清空 serviceRoles / pendingServiceRoles
   *  2) 已入驻扩展业务 → 仅清空 pendingServiceRoles，保留已有 serviceRoles
   * 幂等：已驳回且无待扩展业务则 409（STATE_CONFLICT）。
   * reason 为审核意见，当前 User 模型无对应持久化列，仅作审计入参。
   */
  async rejectProvider(operator: JwtUser, targetId: string, reason?: string) {
    const target = await this.prisma.user.findUnique({ where: { id: targetId } });
    if (!target) throw new NotFoundException('目标用户不存在');
    if (target.role !== 'SERVICE_PROVIDER') {
      throw new BadRequestException('仅服务商存在待审业务');
    }
    this.assertWithinScope(operator, target);

    const isInitial = target.providerStatus === 'PENDING';
    const hasPending = (target.pendingServiceRoles ?? []).length > 0;

    if (!isInitial && target.providerStatus === 'REJECTED' && !hasPending) {
      throw new ConflictException('该服务商暂无待审业务，无法重复驳回（STATE_CONFLICT）');
    }

    const before = {
      providerStatus: target.providerStatus,
      serviceRoles: target.serviceRoles,
      pendingServiceRoles: target.pendingServiceRoles,
    };

    const data: Prisma.UserUpdateInput = isInitial
      ? {
          providerStatus: 'REJECTED' as ProviderStatus,
          serviceRoles: [],
          pendingServiceRoles: [],
        }
      : { pendingServiceRoles: [] };

    const updated = await this.prisma.user.update({
      where: { id: targetId },
      data,
      select: {
        id: true,
        providerStatus: true,
        serviceRoles: true,
        pendingServiceRoles: true,
      },
    });

    await this.audit.log({
      actor: operator,
      action: 'PROVIDER_REJECT',
      targetType: 'USER',
      targetId,
      reason: reason ?? null,
      before,
      after: {
        providerStatus: updated.providerStatus,
        serviceRoles: updated.serviceRoles,
        pendingServiceRoles: updated.pendingServiceRoles,
      },
    });

    return updated;
  }

  /**
   * 编辑服务商资料：对齐运营端「服务商管理·编辑」弹窗。
   * - 可改：nickname（服务商名称）、regionId（绑定辖区）、providerStatus（资质状态）
   * - 受辖区约束（AGENT 必须落在自身 regionPath 下；ADMIN 跳过）
   * - regionId 通过 RegionService 校验存在性，并同步写入 regionPath
   * - reason 为编辑理由（运营端强制留痕），写入审计日志
   */
  async updateProviderReview(
    operator: JwtUser,
    targetId: string,
    dto: {
      nickname?: string;
      regionId?: string;
      providerStatus?: ProviderStatus;
      reason?: string;
    },
  ) {
    const target = await this.prisma.user.findUnique({ where: { id: targetId } });
    if (!target) throw new NotFoundException('服务商不存在');
    if (target.role !== 'SERVICE_PROVIDER') {
      throw new BadRequestException('该用户不是服务商');
    }
    this.assertWithinScope(operator, target);

    if (!dto.reason || !dto.reason.trim()) {
      throw new BadRequestException('编辑理由不能为空');
    }

    const before = {
      nickname: target.nickname,
      providerStatus: target.providerStatus,
      regionId: target.regionId,
      regionPath: target.regionPath,
    };

    const data: Prisma.UserUpdateInput = {};
    if (dto.nickname !== undefined) data.nickname = dto.nickname;
    if (dto.providerStatus !== undefined) data.providerStatus = dto.providerStatus;
    if (dto.regionId !== undefined) {
      const region = await this.regionService.getById(dto.regionId);
      if (!region) throw new BadRequestException('所选区域不存在');
      data.region = { connect: { id: region.id } };
      data.regionPath = region.regionPath;
    }

    const updated = await this.prisma.user.update({
      where: { id: targetId },
      data,
      select: {
        id: true,
        phone: true,
        nickname: true,
        realName: true,
        role: true,
        serviceRoles: true,
        pendingServiceRoles: true,
        providerStatus: true,
        regionId: true,
        regionPath: true,
      },
    });

    await this.audit.log({
      actor: operator,
      action: 'PROVIDER_EDIT',
      targetType: 'USER',
      targetId,
      reason: dto.reason.trim(),
      before,
      after: {
        nickname: updated.nickname,
        providerStatus: updated.providerStatus,
        regionId: updated.regionId,
        regionPath: updated.regionPath,
      },
    });

    const regionNamePath = await this.regionService.getNamePathByCodePath(updated.regionPath);
    return { ...updated, regionNamePath };
  }

  /**
   * 删除服务商账号（总台「服务商管理·删除」，用于清理僵尸用户 / 错误账户记录）。
   *
   * 安全策略：
   *  - 仅总台超级管理员可调用（控制器 @Roles('ADMIN')）；运维管理员（只读）侧
   *    按钮为前端禁用态，不会发出请求。AGENT 调用时叠加辖区校验，越界即 403。
   *  - 禁止删除：当前登录账号自身 / ADMIN 角色账号 / 非服务商账号。
   *  - **业务留痕闸门**：存在订单、合同、提现记录、钱包流水/余额、名下下级账号时拒绝，
   *    提示改用「禁用」—— 僵尸用户与错误账户本就不该有这些留痕，避免破坏资金与法律追溯链。
   *  - 通过闸门后，在单个事务内按依赖顺序清理该账号的个人数据再删账号；
   *    若仍触发外键约束（P2003），事务整体回滚并回 409，绝不产生「半删除」脏状态。
   */
  async deleteProviderAccount(operator: JwtUser, targetId: string, reason?: string) {
    const target = await this.prisma.user.findUnique({
      where: { id: targetId },
      select: {
        id: true,
        phone: true,
        nickname: true,
        realName: true,
        role: true,
        serviceRoles: true,
        pendingServiceRoles: true,
        providerStatus: true,
        regionId: true,
        regionPath: true,
        status: true,
      },
    });
    if (!target) throw new NotFoundException('服务商不存在');
    if (target.id === operator.id) throw new BadRequestException('不能删除当前登录账号');
    if (target.role === 'ADMIN') throw new ForbiddenException('管理员账号不可删除');
    if (target.role !== 'SERVICE_PROVIDER') {
      throw new BadRequestException('该用户不是服务商（本入口仅清理服务商账号）');
    }
    this.assertWithinScope(operator, target);

    // —— 业务留痕闸门 ——
    const [orders, contracts, withdrawals, walletLogs, wallet, subordinates] =
      await this.prisma.$transaction([
        this.prisma.templateOrder.count({
          where: { OR: [{ buyerId: targetId }, { template: { authorId: targetId } }] },
        }),
        this.prisma.providerContract.count({ where: { providerId: targetId } }),
        this.prisma.withdrawal.count({ where: { providerId: targetId } }),
        this.prisma.walletLog.count({ where: { userId: targetId } }),
        this.prisma.providerWallet.findUnique({ where: { providerId: targetId } }),
        this.prisma.user.count({ where: { agentId: targetId } }),
      ]);
    const blockers: string[] = [];
    if (orders) blockers.push(`成交/购买订单 ${orders} 笔`);
    if (contracts) blockers.push(`合同 ${contracts} 份`);
    if (withdrawals) blockers.push(`提现记录 ${withdrawals} 条`);
    if (walletLogs) blockers.push(`钱包流水 ${walletLogs} 条`);
    if (
      wallet &&
      (wallet.balance !== 0 || wallet.frozen !== 0 || wallet.totalIncome !== 0 || wallet.withdrawn !== 0)
    ) {
      blockers.push('钱包存在余额 / 收益');
    }
    if (subordinates) blockers.push(`名下 ${subordinates} 个下级账号`);
    if (blockers.length) {
      throw new ConflictException(
        `该账号存在业务留痕（${blockers.join('、')}），不可物理删除；请改用「禁用」以保留追溯链`,
      );
    }

    const before = {
      phone: target.phone,
      nickname: target.nickname,
      realName: target.realName,
      providerStatus: target.providerStatus,
      regionId: target.regionId,
      regionPath: target.regionPath,
      serviceRoles: target.serviceRoles,
      pendingServiceRoles: target.pendingServiceRoles,
      accountStatus: target.status,
    };

    await this.cascadeDeleteUserData(targetId);

    await this.audit.log({
      actor: operator,
      action: 'PROVIDER_DELETE',
      targetType: 'USER',
      targetId,
      reason: reason?.trim() || '总台删除服务商账号',
      before,
      after: null,
    });

    return { id: targetId, deleted: true, phone: target.phone, nickname: target.nickname };
  }

  /**
   * 级联物理删除某用户及其全部从属数据（在单个事务内按依赖顺序清理，无业务留痕则不留孤儿行）。
   * 被「服务商管理·删除」(deleteProviderAccount，经业务留痕闸门后) 与「回收站·彻底删除」(purgeZombieUser) 复用。
   * 若仍触发外键约束（P2003），事务整体回滚并抛 409，绝不产生「半删除」脏状态。
   */
  private async cascadeDeleteUserData(targetId: string) {
    try {
      await this.prisma.$transaction(async (tx) => {
        // 依赖顺序：先叶子（级联由 Project→ProjectVersion 承担）后主体
        await tx.messageRead.deleteMany({ where: { userId: targetId } });
        await tx.review.deleteMany({
          where: { OR: [{ userId: targetId }, { providerId: targetId }] },
        });
        await tx.ticket.deleteMany({
          where: { OR: [{ reporterId: targetId }, { targetId }, { assigneeId: targetId }] },
        });
        await tx.message.deleteMany({
          where: { OR: [{ authorId: targetId }, { recipientId: targetId }] },
        });
        await tx.templateAppeal.deleteMany({ where: { providerId: targetId } });
        await tx.project.deleteMany({ where: { userId: targetId } });
        await tx.asset.deleteMany({ where: { userId: targetId } });
        await tx.template.deleteMany({ where: { authorId: targetId } });
        await tx.qualificationApplication.deleteMany({ where: { userId: targetId } });
        await tx.userCoupon.deleteMany({ where: { userId: targetId } });
        await tx.teamJoinApplication.deleteMany({ where: { userId: targetId } });
        // 服务商自有的无外键附属数据（不留孤儿行）
        await tx.providerSchedule.deleteMany({ where: { providerId: targetId } });
        await tx.providerLicense.deleteMany({ where: { providerId: targetId } });
        await tx.providerClientReach.deleteMany({ where: { providerId: targetId } });
        await tx.providerClient.deleteMany({ where: { providerId: targetId } });
        await tx.withdrawal.deleteMany({ where: { providerId: targetId } });
        await tx.walletLog.deleteMany({ where: { userId: targetId } });
        await tx.providerWallet.deleteMany({ where: { providerId: targetId } });
        // 员工档案属「组织资产」：仅解绑 userId，不删除档案本身
        await tx.orgStaff.updateMany({ where: { userId: targetId }, data: { userId: null } });
        // 合同：已生效态已在 purge 闸门硬阻塞；此处清理其余失效态（VOIDED/EXPIRED/TERMINATED/未生效）
        await tx.providerContract.deleteMany({ where: { providerId: targetId } });
        // 订单：已支付态已在闸门硬阻塞；此处清理退款 / 其他失效态
        await tx.templateOrder.deleteMany({
          where: { OR: [{ buyerId: targetId }, { template: { authorId: targetId } }] },
        });
        // 显式解绑下级账号归属（原 SET NULL 无审计，此处先记录再解绑）
        await tx.user.updateMany({ where: { agentId: targetId }, data: { agentId: null } });
        await tx.user.delete({ where: { id: targetId } });
      });
    } catch (e: any) {
      // P2003 = 外键约束：仍有业务数据引用该账号。事务已整体回滚，无脏数据。
      if (e?.code === 'P2003') {
        throw new ConflictException('该账号仍被其他业务数据引用，无法删除；请改用「禁用」');
      }
      throw e;
    }
  }

  /**
   * 软删除用户至回收站（总台「用户管理·删除」）：标记 isZombie=true，记录 zombieAt，并停用账号。
   * 不物理删除任何数据，保留完整追溯链；后续可从回收站「激活」恢复原数据，或「彻底删除」物理清除。
   * 仅 ADMIN（含具备 user:delete 权限的运维管理员）可调，控制器 @Roles('ADMIN') 已拦截。
   */
  async softDeleteUser(operator: JwtUser, targetId: string, reason?: string) {
    if (operator.id === targetId) throw new BadRequestException('不能删除当前登录账号');
    const target = await this.prisma.user.findUnique({
      where: { id: targetId },
      select: {
        id: true,
        phone: true,
        nickname: true,
        realName: true,
        role: true,
        status: true,
        isZombie: true,
        providerStatus: true,
        regionId: true,
        regionPath: true,
        serviceRoles: true,
        pendingServiceRoles: true,
      },
    });
    if (!target) throw new NotFoundException('目标用户不存在');
    if (target.isZombie) throw new BadRequestException('该用户已在回收站中');
    if (target.role === 'ADMIN') throw new ForbiddenException('管理员账号不可删除');

    const before = {
      phone: target.phone,
      nickname: target.nickname,
      realName: target.realName,
      role: target.role,
      status: target.status,
    };

    await this.prisma.user.update({
      where: { id: targetId },
      data: { isZombie: true, zombieAt: new Date(), status: 'DISABLED' },
    });

    await this.audit.log({
      actor: operator,
      action: 'USER_SOFT_DELETE',
      targetType: 'USER',
      targetId,
      reason: reason?.trim() || '用户管理删除至回收站',
      before,
      after: { isZombie: true, status: 'DISABLED', zombieAt: new Date().toISOString() },
    });

    return { id: targetId, zombie: true, status: 'DISABLED' };
  }

  /** 回收站：僵尸用户列表（isZombie=true），按回收时间倒序 */
  async listZombieUsers(params: { page?: number; pageSize?: number; keyword?: string }) {
    const page = params.page && params.page > 0 ? params.page : 1;
    const pageSize = Math.min(params.pageSize && params.pageSize > 0 ? params.pageSize : 20, 100);
    const where: Prisma.UserWhereInput = { isZombie: true };
    if (params.keyword) {
      const kw = params.keyword;
      where.OR = [
        { phone: { contains: kw } },
        { nickname: { contains: kw } },
        { realName: { contains: kw } },
      ];
    }
    const [items, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { zombieAt: 'desc' },
        select: zombieListSelect,
      }),
      this.prisma.user.count({ where }),
    ]);
    return { items, total, page, pageSize };
  }

  /** 回收站：僵尸用户详情（受 isZombie 约束，正常用户管理接口不可见） */
  async getZombieUserById(id: string, viewerRole?: string) {
    const user = await this.prisma.user.findFirst({
      where: { id, isZombie: true },
      select: zombieDetailSelect,
    });
    if (!user) throw new NotFoundException('回收站中不存在该用户');
    const roleExtra = await this.authService.buildRoleExtra(user);
    const maskedIdCard =
      viewerRole === 'ADMIN' || !user.idCard ? user.idCard : maskIdCard(user.idCard);
    // 业务留痕盘点（供详情页「留痕清单」面板与按钮禁用态使用）
    const footprints = await this.collectUserFootprints(user.id);
    return { ...user, idCard: maskedIdCard, ...roleExtra, footprints };
  }

  /**
   * 回收站：激活（恢复原数据）。将 isZombie 复位、状态置 ACTIVE，用户重新回到正常用户管理列表。
   * 对应「若该用户后续重新注册，可激活此前删除的僵尸用户记录恢复原数据」——直接恢复原记录而非新建重复账号。
   */
  async activateZombieUser(operator: JwtUser, targetId: string, reason?: string) {
    const target = await this.prisma.user.findUnique({ where: { id: targetId } });
    if (!target) throw new NotFoundException('用户不存在');
    if (!target.isZombie) throw new BadRequestException('该用户不在回收站中，无需激活');
    if (operator.id === targetId) throw new BadRequestException('不能激活当前登录账号');

    const before = { isZombie: true, status: target.status };
    await this.prisma.user.update({
      where: { id: targetId },
      data: { isZombie: false, zombieAt: null, status: 'ACTIVE' },
    });

    await this.audit.log({
      actor: operator,
      action: 'USER_RESTORE',
      targetType: 'USER',
      targetId,
      reason: reason?.trim() || '回收站激活·恢复原数据',
      before,
      after: { isZombie: false, status: 'ACTIVE' },
    });

    return { id: targetId, restored: true, status: 'ACTIVE' };
  }

  /**
   * 统一盘点用户业务留痕（单一真值），供「回收站·彻底删除」与僵尸详情复用。
   * - blockers：有资金 / 法律追溯价值的硬阻塞项（已生效合同、已支付订单、非零钱包、进行中提现），Purge 一律拒绝并提示明细。
   * - cleanable：已失效留痕（作废/到期/终止/未生效合同、已退款订单、名下下级账号），随级联清理；
   *   其中合同/订单在删除前序列化进审计快照，保留追溯链。
   */
  private async collectUserFootprints(targetId: string) {
    const [contracts, orders, wallet, withdrawals, subordinates] = await this.prisma.$transaction([
      this.prisma.providerContract.findMany({ where: { providerId: targetId } }),
      this.prisma.templateOrder.findMany({
        where: { OR: [{ buyerId: targetId }, { template: { authorId: targetId } }] },
      }),
      this.prisma.providerWallet.findUnique({ where: { providerId: targetId } }),
      this.prisma.withdrawal.findMany({ where: { providerId: targetId } }),
      this.prisma.user.findMany({
        where: { agentId: targetId },
        select: { id: true, phone: true, nickname: true },
      }),
    ]);

    const blockers: Array<{
      kind: 'contract' | 'order' | 'wallet' | 'withdrawal' | 'subordinate';
      ref: string;
      stage?: string;
      status?: string;
      amount?: number;
    }> = [];
    const cleanable: Array<{ kind: string; ref: string; snapshot: any }> = [];

    for (const c of contracts) {
      if (c.signStage === 'EFFECTIVE') {
        blockers.push({ kind: 'contract', ref: c.contractNo, stage: c.signStage });
      } else {
        cleanable.push({ kind: 'contract', ref: c.contractNo, snapshot: c });
      }
    }
    for (const o of orders) {
      if (o.status === 'paid') {
        blockers.push({ kind: 'order', ref: o.orderNo ?? o.id, status: o.status, amount: o.amount });
      } else {
        cleanable.push({ kind: 'order', ref: o.orderNo ?? o.id, snapshot: o });
      }
    }
    if (
      wallet &&
      (wallet.balance !== 0 || wallet.frozen !== 0 || wallet.totalIncome !== 0 || wallet.withdrawn !== 0)
    ) {
      blockers.push({ kind: 'wallet', ref: 'wallet', amount: wallet.balance });
    }
    for (const w of withdrawals) {
      // 进行中（pending）或已打款（paid）提现 → 硬阻塞；failed 视为失效留痕可清理
      if (w.status === 'pending' || w.status === 'paid') {
        blockers.push({ kind: 'withdrawal', ref: w.id, status: w.status });
      }
    }
    for (const s of subordinates) {
      cleanable.push({ kind: 'subordinate', ref: s.phone ?? s.nickname ?? s.id, snapshot: s });
    }
    return { blockers, cleanable };
  }

  /**
   * 回收站：彻底删除（物理清除）。仅针对回收站内用户。
   * 采用「状态分级闸门 + 归档式级联清理」：
   *  - 已生效合同 / 已支付订单 / 非零钱包 / 进行中提现 属有资金或法律价值的留痕，一律硬阻塞并附明细（409），避免破坏追溯链；
   *  - 失效态留痕（VOIDED/EXPIRED/TERMINATED/未生效合同、已退款订单、名下下级归属）随级联清理，合同/订单删除前先归档快照；
   *  - 仍受外键兜底保护：若 cascade 后仍有未预料引用，事务回滚并报 409，绝不产生「半删除」脏状态。
   */
  async purgeZombieUser(operator: JwtUser, targetId: string, reason?: string) {
    const target = await this.prisma.user.findUnique({
      where: { id: targetId },
      select: {
        id: true,
        phone: true,
        nickname: true,
        realName: true,
        role: true,
        status: true,
        isZombie: true,
        providerStatus: true,
        regionId: true,
        regionPath: true,
        serviceRoles: true,
        pendingServiceRoles: true,
      },
    });
    if (!target) throw new NotFoundException('用户不存在');
    if (!target.isZombie) throw new BadRequestException('仅回收站内的用户可被彻底删除');
    if (operator.id === targetId) throw new BadRequestException('不能删除当前登录账号');
    if (target.role === 'ADMIN') throw new ForbiddenException('管理员账号不可删除');

    // 状态分级闸门：有资金 / 法律价值的留痕硬阻塞并附明细
    const { blockers, cleanable } = await this.collectUserFootprints(targetId);
    if (blockers.length) {
      throw new ConflictException({
        code: 'PURGE_BLOCKED',
        messageKey: 'pages.purge.blocked',
        blockers,
      });
    }

    const before = {
      phone: target.phone,
      nickname: target.nickname,
      realName: target.realName,
      role: target.role,
      status: target.status,
      // 失效留痕随级联清理前先归档快照（合同/订单含完整凭证，便于追溯）
      cleanableFootprints: cleanable.map((c) => ({ kind: c.kind, ref: c.ref, snapshot: c.snapshot })),
    };

    await this.cascadeDeleteUserData(targetId);

    await this.audit.log({
      actor: operator,
      action: 'USER_PURGE',
      targetType: 'USER',
      targetId,
      reason: reason?.trim() || '回收站彻底删除',
      before,
      after: null,
    });

    return { id: targetId, purged: true };
  }

  /** 角色管理管线：当前操作者可做的权限摘要，供 Refine accessControlProvider 使用 */
  getPermissions(role: Role): string[] {
    if (role === 'ADMIN') {
      return [
        'user:read',
        'user:update',
        'user:role',
        'user:delete',
        'provider:review',
        'agent:manage',
        'region:read',
        'wallet:read',
        'wallet:manage',
        'order:read',
      ];
    }
    if (role === 'AGENT') {
      return ['user:read', 'provider:review', 'region:read'];
    }
    return [];
  }

  // —— 支付闭环（管理员侧） ——

  /** 提现记录列表（全量，支持状态筛选） */
  async listWithdrawals(params: { status?: string; skip?: number; take?: number }) {
    const where: Prisma.WithdrawalWhereInput = {};
    if (params.status) where.status = params.status;
    const [items, total] = await this.prisma.$transaction([
      this.prisma.withdrawal.findMany({
        where,
        skip: params.skip ?? 0,
        take: params.take ?? 50,
        orderBy: { createdAt: 'desc' },
        include: {
          provider: {
            select: { id: true, nickname: true, phone: true, avatar: true },
          },
        },
      }),
      this.prisma.withdrawal.count({ where }),
    ]);
    // walletId 为纯字符串引用（不再走 wallet 关系）；按 ownerType 补查对应钱包余额
    const providerIds = items
      .filter((it: any) => it.ownerType !== 'AGENT' && it.providerId)
      .map((it: any) => it.providerId);
    const agentIds = items
      .filter((it: any) => it.ownerType === 'AGENT' && it.agentId)
      .map((it: any) => it.agentId);
    const [pWallets, aWallets] = await this.prisma.$transaction([
      this.prisma.providerWallet.findMany({
        where: { providerId: { in: providerIds } },
        select: { providerId: true, balance: true },
      }),
      this.prisma.agentWallet.findMany({
        where: { agentId: { in: agentIds } },
        select: { agentId: true, balance: true },
      }),
    ]);
    const pMap = new Map(pWallets.map((w: any) => [w.providerId, w.balance]));
    const aMap = new Map(aWallets.map((w: any) => [w.agentId, w.balance]));
    const itemsWithWallet = items.map((it: any) => ({
      ...it,
      walletBalanceCents:
        it.ownerType === 'AGENT' ? (aMap.get(it.agentId) ?? 0) : (pMap.get(it.providerId) ?? 0),
    }));
    return { items: itemsWithWallet, total };
  }

  /** 批准提现（调用 WalletService 业务规则，并写审计留痕） */
  async approveWithdrawal(operator: JwtUser, id: string, reason?: string) {
    const w = await this.prisma.withdrawal.findUnique({ where: { id } });
    const before = w ? { status: w.status, amount: w.amount } : undefined;
    const updated = await this.walletService.approveWithdrawal(id, operator);
    await this.audit.log({
      actor: operator,
      action: 'WITHDRAWAL_APPROVE',
      targetType: 'WITHDRAWAL',
      targetId: id,
      reason: reason ?? null,
      before,
      after: { status: (updated as any)?.status },
    });
    return updated;
  }

  /** 驳回提现（调用 WalletService 业务规则，回退余额，并写审计留痕） */
  async rejectWithdrawal(operator: JwtUser, id: string, reason?: string) {
    const w = await this.prisma.withdrawal.findUnique({ where: { id } });
    const before = w ? { status: w.status, amount: w.amount } : undefined;
    const updated = await this.walletService.rejectWithdrawal(id, operator, reason ?? null);
    await this.audit.log({
      actor: operator,
      action: 'WITHDRAWAL_REJECT',
      targetType: 'WITHDRAWAL',
      targetId: id,
      reason: reason ?? null,
      before,
      after: { status: (updated as any)?.status },
    });
    return updated;
  }

  /** 审计留痕列表（ADMIN 查看，可按 targetType/targetId/action 过滤） */
  async listAuditLogs(params: {
    targetType?: string;
    targetId?: string;
    action?: string;
    take?: number;
  }) {
    const where: Prisma.AuditLogWhereInput = {};
    if (params.targetType) where.targetType = params.targetType;
    if (params.targetId) where.targetId = params.targetId;
    if (params.action) where.action = params.action;
    return this.prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: params.take ?? 100,
    });
  }

  /** 订单列表（全量，支持状态/模板/买家筛选） */
  async listOrders(params: {
    status?: string;
    buyerId?: string;
    templateId?: string;
    skip?: number;
    take?: number;
  }) {
    const where: Prisma.TemplateOrderWhereInput = {};
    if (params.status) where.status = params.status;
    if (params.buyerId) where.buyerId = params.buyerId;
    if (params.templateId) where.templateId = params.templateId;
    const [items, total] = await this.prisma.$transaction([
      this.prisma.templateOrder.findMany({
        where,
        skip: params.skip ?? 0,
        take: params.take ?? 50,
        orderBy: { createdAt: 'desc' },
        include: {
          buyer: { select: { id: true, nickname: true, phone: true } },
          template: { select: { id: true, name: true, category: true, cover: true } },
        },
      }),
      this.prisma.templateOrder.count({ where }),
    ]);
    return { items, total };
  }

  /** 管理后台数据看板汇总 */
  async getStats() {
    const [users, providers, agents, orders, pendingWithdrawals] = await this.prisma.$transaction([
      this.prisma.user.count(),
      this.prisma.user.count({ where: { role: 'SERVICE_PROVIDER' } }),
      this.prisma.user.count({ where: { role: 'AGENT' } }),
      this.prisma.templateOrder.count(),
      this.prisma.withdrawal.count({ where: { status: 'pending' } }),
    ]);

    // 平台总流水与已提现汇总（聚合钱包/订单）
    const [{ _sum: revenueSum }] = await this.prisma.$transaction([
      this.prisma.templateOrder.aggregate({ _sum: { amount: true, platformFee: true } }),
    ]);
    const [{ _sum: withdrawnSum }] = await this.prisma.$transaction([
      this.prisma.providerWallet.aggregate({ _sum: { withdrawn: true } }),
    ]);
    const totalRevenueCents = revenueSum.amount ?? 0;
    const platformFeeCents = revenueSum.platformFee ?? 0;
    const totalWithdrawnCents = withdrawnSum.withdrawn ?? 0;

    return {
      users,
      providers,
      agents,
      orders,
      pendingWithdrawals,
      totalRevenueCents,
      platformFeeCents,
      totalWithdrawnCents,
    };
  }

  /* ══════════════════ 财务中心 · 分账费率 ══════════════════
   * 全局单例配置（id 恒为 'default'），承载运营端「分账费率」页。
   * 三方比例恒等式：platformRate + agentRate + providerRate = 100
   * —— providerRate 不接收前端入参，由服务端推导，避免被手工写歪。
   */

  /**
   * 读取分账费率。首次访问时以 Prisma 默认值即时建行，
   * 保证前端表单永远有初始值（无需手工 seed）。
   */
  async getFeeConfig() {
    const existing = await this.prisma.platformFeeConfig.findUnique({
      where: { id: FEE_CONFIG_ID },
    });
    if (existing) return existing;
    return this.prisma.platformFeeConfig.create({ data: { id: FEE_CONFIG_ID } });
  }

  /**
   * 更新分账费率（只更新传入字段）。
   * 校验：① 平台抽成 + 代理商分账 ≤ 100（否则服务商分账为负）
   *      ② 类目费率覆盖值必须是 0-100 的整数百分比
   */
  async updateFeeConfig(operator: JwtUser, dto: UpdateFeeConfigDto) {
    const current = await this.getFeeConfig();

    const platformRate = dto.platformRate ?? current.platformRate;
    const agentRate = dto.agentRate ?? current.agentRate;
    if (platformRate + agentRate > 100) {
      throw new BadRequestException('平台抽成与代理商分账之和不能超过 100%');
    }
    if (platformRate + agentRate < 0) {
      throw new BadRequestException('分账比例不能为负数');
    }
    const providerRate = 100 - platformRate - agentRate;

    if (dto.categoryRates) {
      const invalid = Object.entries(dto.categoryRates).filter(
        ([, v]) => typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 100,
      );
      if (invalid.length) {
        throw new BadRequestException('类目费率必须为 0-100 的整数百分比');
      }
    }

    const before = {
      platformRate: current.platformRate,
      agentRate: current.agentRate,
      providerRate: current.providerRate,
      settlePeriod: current.settlePeriod,
      minWithdrawCents: current.minWithdrawCents,
    };

    const updated = await this.prisma.platformFeeConfig.update({
      where: { id: FEE_CONFIG_ID },
      data: {
        platformRate,
        agentRate,
        providerRate,
        ...(dto.settlePeriod ? { settlePeriod: dto.settlePeriod } : {}),
        ...(dto.categoryRates
          ? { categoryRates: dto.categoryRates as Prisma.InputJsonValue }
          : {}),
        ...(dto.minWithdrawCents !== undefined
          ? { minWithdrawCents: dto.minWithdrawCents }
          : {}),
        updatedBy: operator.id,
      },
    });

    await this.audit.log({
      actor: operator,
      action: 'FEE_CONFIG_UPDATE',
      targetType: 'PLATFORM_FEE_CONFIG',
      targetId: FEE_CONFIG_ID,
      reason: '总台更新平台分账费率',
      before,
      after: {
        platformRate: updated.platformRate,
        agentRate: updated.agentRate,
        providerRate: updated.providerRate,
        settlePeriod: updated.settlePeriod,
        minWithdrawCents: updated.minWithdrawCents,
      },
    });

    return updated;
  }

  /**
   * 手动触发全量贡献等级重算（ADMIN 调用）。
   * 日常由 ContributionService 的每日批跑自动覆盖；此入口用于运营即时校准。
   */
  async recomputeTiers() {
    return this.contribution.recomputeAll();
  }

  /** 查询某用户的贡献指标明细 + 当前档位（只读，供运营端贡献卡展示） */
  async getTierMetrics(id: string) {
    return this.contribution.getTierBreakdown(id);
  }

  // ===================== 占位符注册表（v2 占位符管理 · 2026-10-10）=====================
  // 运营端「系统设置 → 占位符管理」独占配置唯一真相源。语义层用「占位符」组织字段，
  // 底层仍映射 binding.key，渲染内核（personalizeSchema）零改动；编辑器只绑定、不创建。

  /**
   * 列表（支持 type/scope/keyword 过滤）。keyword 跨 key 与多语言标签模糊匹配，不区分大小写。
   * 注册表体量小（数十行），统一在内存中做关键字过滤再分页，避免 JSONB 文本匹配复杂度。
   */
  async listPlaceholders(params: {
    type?: string;
    scope?: string;
    keyword?: string;
    page?: number;
    pageSize?: number;
  }) {
    const where: Prisma.PlaceholderRegistryWhereInput = {};
    if (params.type) where.type = params.type as any;
    if (params.scope) where.scope = params.scope as any;

    let all = await this.prisma.placeholderRegistry.findMany({
      where,
      // 序号是运营端可维护的展示序（1..N 唯一连续）；createdAt 仅作同序兜底
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });

    if (params.keyword) {
      const kw = params.keyword.toLowerCase();
      all = all.filter(
        (p) =>
          p.key.toLowerCase().includes(kw) ||
          (p.label ?? '').toLowerCase().includes(kw),
      );
    }

    const total = all.length;
    const page = params.page && params.page > 0 ? params.page : 1;
    const pageSize = Math.min(params.pageSize && params.pageSize > 0 ? params.pageSize : 9999, 9999);
    const items = all.slice((page - 1) * pageSize, page * pageSize);
    return { items, total, page, pageSize };
  }

  /** 新建占位符：key 唯一 + ASCII 校验；已存在则冲突。 */
  async createPlaceholder(dto: CreatePlaceholderDto) {
    const key = (dto.key ?? '').trim();
    if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key)) {
      throw new BadRequestException('变量名（key）须为 ASCII 字母/数字/下划线，且以字母开头');
    }
    const exists = await this.prisma.placeholderRegistry.findUnique({ where: { key } });
    if (exists) throw new ConflictException('该变量名已存在');

    // 序号：默认追加到末尾（max+1）；显式传入则先落末尾再按插入式重排
    const maxAgg = await this.prisma.placeholderRegistry.aggregate({ _max: { sortOrder: true } });
    const nextOrder = (maxAgg._max.sortOrder ?? 0) + 1;

    const created = await this.prisma.placeholderRegistry.create({
      data: {
        key,
        type: dto.type,
        label: dto.label ?? '',
        hint: dto.hint ?? '',
        defaultValue: dto.defaultValue ?? '',
        scope: dto.scope ?? 'batch',
        requiredDef: dto.requiredDef ?? false,
        status: dto.status ?? 'visible',
        sortOrder: nextOrder,
      },
    });

    if (dto.sortOrder !== undefined && dto.sortOrder !== nextOrder) {
      return this.reorderPlaceholder(created.id, dto.sortOrder);
    }
    return created;
  }

  /** 编辑占位符：key 不可改；仅更新传入字段。传 sortOrder 时按插入式重排。 */
  async updatePlaceholder(id: string, dto: UpdatePlaceholderDto) {
    const existing = await this.prisma.placeholderRegistry.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('占位符不存在');

    const data: Prisma.PlaceholderRegistryUpdateInput = {};
    if (dto.type !== undefined) data.type = dto.type;
    if (dto.label !== undefined) data.label = dto.label;
    if (dto.hint !== undefined) data.hint = dto.hint;
    if (dto.defaultValue !== undefined) data.defaultValue = dto.defaultValue;
    if (dto.scope !== undefined) data.scope = dto.scope;
    if (dto.requiredDef !== undefined) data.requiredDef = dto.requiredDef;
    if (dto.status !== undefined) data.status = dto.status;

    const updated = Object.keys(data).length
      ? await this.prisma.placeholderRegistry.update({ where: { id }, data })
      : existing;

    // 序号变更：插入式重排（B→3：B 落第 3 位，原第 3 位及其后依次后移一位）
    if (dto.sortOrder !== undefined && dto.sortOrder !== existing.sortOrder) {
      return this.reorderPlaceholder(id, dto.sortOrder);
    }
    return updated;
  }

  /** 删除占位符：系统内置（legacy）不可删，防断渲染；删除后重排序号保持连续。 */
  async deletePlaceholder(id: string) {
    const existing = await this.prisma.placeholderRegistry.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('占位符不存在');
    if (existing.legacy) throw new BadRequestException('系统内置占位符不可删除');
    await this.prisma.placeholderRegistry.delete({ where: { id } });
    await this.normalizePlaceholderOrder();
    return { success: true };
  }

  // ───────────── 占位符序号：插入式重排（1..N 唯一连续）─────────────

  /**
   * 把某条占位符移动到目标序号（插入式）。
   *
   * 实现要点：
   *  - 事务 + `pg_advisory_xact_lock` 串行化并发重排（事务级锁，提交即释放）；
   *  - 两段式写序号：先整体抬高 1000000 避开 `sort_order` 唯一索引的瞬时冲突，再逐行落最终值；
   *  - 位置越界钳制到 [1, N]，保证序号恒为 1..N 连续。
   */
  private async reorderPlaceholder(id: string, position: number) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('placeholder_registry_order'))`;

      const rows = await tx.placeholderRegistry.findMany({
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: { id: true },
      });
      const ids = rows.map((r) => r.id);
      const from = ids.indexOf(id);
      if (from < 0) throw new NotFoundException('占位符不存在');

      const to = Math.min(Math.max(Math.trunc(position), 1), ids.length) - 1;
      if (to !== from) {
        ids.splice(from, 1);
        ids.splice(to, 0, id);
      }
      await this.writePlaceholderOrder(tx, ids);

      return tx.placeholderRegistry.findUnique({ where: { id } });
    });
  }

  /** 按当前序号顺序整体重编号（删除后消除空档，保持 1..N 连续）。 */
  private async normalizePlaceholderOrder() {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('placeholder_registry_order'))`;
      const rows = await tx.placeholderRegistry.findMany({
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: { id: true },
      });
      await this.writePlaceholderOrder(tx, rows.map((r) => r.id));
    });
  }

  /** 两段式落序号：先整体抬高，再逐行写最终 1..N（规避唯一索引瞬时冲突）。 */
  private async writePlaceholderOrder(tx: Prisma.TransactionClient, ids: string[]) {
    await tx.$executeRaw`UPDATE "PlaceholderRegistry" SET "sort_order" = "sort_order" + 1000000`;
    for (let i = 0; i < ids.length; i++) {
      await tx.$executeRaw`UPDATE "PlaceholderRegistry" SET "sort_order" = ${i + 1} WHERE id = ${ids[i]}`;
    }
  }
}
