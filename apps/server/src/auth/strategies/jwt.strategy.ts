import { ExtractJwt, Strategy } from 'passport-jwt';
import { PassportStrategy } from '@nestjs/passport';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { loadStaffContext } from '../../console/staff-context';
import { buildActiveContext, ORG_LAYER_RANK } from '../../common/identity/membership';
import { JWT_SECRET } from '../jwt-secrets';

interface JwtPayload {
  sub: string;
  phone: string;
  /** P1：组织内员工上下文快照（每次请求仍重算，这里仅作下游服务可读副本） */
  staff?: import('../../common/types/jwt-user').StaffMembership[];
}

interface UserRow {
  id: string;
  phone: string | null;
  nickname: string | null;
  avatar: string | null;
  vipLevel: number | null;
  locale: string | null;
  role: import('../../../prisma/prisma-client').Role;
  serviceRoles: import('../../../prisma/prisma-client').ServiceRole[] | null;
  providerStatus: import('../../../prisma/prisma-client').ProviderStatus | null;
  regionId: string | null;
  agentId: string | null;
  regionPath: string | null;
  status: import('../../../prisma/prisma-client').UserStatus;
  memberState: number;
  memberStateUpdatedAt: Date | null;
  stateVersion: number;
  registrationRole: import('../../../prisma/prisma-client').Role | null;
  identityMaterialVerified: boolean;
  identityMaterialCheckStatus: string | null;
  realName: string | null;
  bio: string | null;
  email: string | null;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(private readonly prisma: PrismaService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: JWT_SECRET,
    });
  }

  async validate(payload: JwtPayload) {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        phone: true,
        nickname: true,
        avatar: true,
        vipLevel: true,
        locale: true,
        role: true,
        serviceRoles: true,
        providerStatus: true,
        // —— 角色管理管线（P0）：区域维度注入 req.user ——
        regionId: true,
        agentId: true,
        regionPath: true,
        status: true,
        // —— 注册管线：每次请求重读会员状态 / 身份材料状态，供统一策略层消费 ——
        memberState: true,
        memberStateUpdatedAt: true,
        stateVersion: true,
        registrationRole: true,
        identityMaterialVerified: true,
        identityMaterialCheckStatus: true,
        realName: true,
        bio: true,
        email: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException('用户不存在');
    }

    // ⚠️ R-05 / R-06（P1）：账户被停用（User.status === DISABLED）必须真生效，
    // 此前 jwt.strategy 不校验，停用员工仍能凭旧 JWT 登录，红线形同虚设。
    if (user.status === 'DISABLED') {
      throw new UnauthorizedException('账户已被停用');
    }

    // P1：注入组织内员工上下文（仅 ACTIVE；DISABLED 成员已被 loadStaffContext 剔除）。
    // 每次请求重算，避免旧 JWT 携带已失效的员工关系。
    const staff = await loadStaffContext(this.prisma, user.id);

    // 🔴 活动组织上下文（文档 v2.1.0 §3.1 / M-05）：
    // 由成员关系派生，作为工作台呈现与数据边界的唯一判定源。单团队约束下至多一条；
    // 存量多团队未清理前取层级最高一条（与 resolveMembership 同口径，避免判定漂移）。
    const top = staff.length
      ? staff.slice().sort((a, b) => (ORG_LAYER_RANK[b.orgType] ?? 0) - (ORG_LAYER_RANK[a.orgType] ?? 0))[0]
      : null;
    const activeContext = buildActiveContext({ role: user.role }, top) ?? undefined;

    return {
      id: user.id,
      phone: user.phone,
      nickname: user.nickname,
      avatar: user.avatar,
      vipLevel: user.vipLevel ?? 0,
      locale: user.locale,
      role: user.role,
      serviceRoles: user.serviceRoles ?? [],
      providerStatus: user.providerStatus ?? undefined,
      regionId: user.regionId,
      agentId: user.agentId,
      regionPath: user.regionPath,
      status: user.status,
      memberState: user.memberState,
      memberStateUpdatedAt: user.memberStateUpdatedAt,
      stateVersion: user.stateVersion,
      registrationRole: user.registrationRole,
      identityMaterialVerified: user.identityMaterialVerified,
      identityMaterialCheckStatus: user.identityMaterialCheckStatus,
      realName: user.realName,
      bio: user.bio,
      email: user.email,
      staff,
      activeContext,
    };
  }
}
