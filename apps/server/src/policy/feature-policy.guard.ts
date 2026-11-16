import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { JWT_SECRET } from '../auth/jwt-secrets';
import { AccessPolicyService, type PolicySubject } from './access-policy.service';
import { REQUIRE_FEATURE_KEY } from './require-feature.decorator';

interface HttpRequestLike {
  path: string;
  method: string;
  headers: Record<string, string | string[] | undefined>;
  user?: { id?: string };
}

/**
 * 全局功能策略守卫（APP_GUARD，注册于 PolicyModule）。
 *
 * 为什么是全局守卫：所有有偿 / 高风险端点由此一处按配置化清单匹配，
 * 业务 controller / service 内**不得**散落 memberState 判断，新增功能只需登记清单。
 *
 * 执行顺序说明：全局守卫先于控制器级 AuthGuard('jwt')，此时 req.user 通常尚未注入。
 * 因此这里自行验签 accessToken 并回查数据库的最新状态（避免旧 JWT 内的过期画像）；
 * 无 token / 验签失败 / 账户停用一律放行，交给后续鉴权链输出标准 401，
 * 本守卫只负责「已认证用户的会员态与身份材料态」判定，不替代鉴权、也不会放行伪造令牌。
 */
@Injectable()
export class FeaturePolicyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    private readonly policy: AccessPolicyService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;

    const req = context.switchToHttp().getRequest<HttpRequestLike>();
    const path = String(req.path ?? '').split('?')[0];
    const explicit = this.reflector.getAllAndOverride<string>(REQUIRE_FEATURE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const rule = explicit
      ? this.policy.findFeatureByKey(explicit)
      : this.policy.resolveFeature(req.method, path);
    if (!rule) return true; // 非有偿 / 非高风险功能：普通浏览、资料完善、登录鉴权

    let userId = req.user?.id;
    if (!userId) {
      const header = req.headers?.authorization;
      if (typeof header !== 'string' || !header.startsWith('Bearer ')) return true;
      try {
        const payload = this.jwtService.verify<{ sub?: string }>(header.slice(7), {
          secret: JWT_SECRET,
        });
        userId = payload?.sub;
      } catch {
        return true; // 无效令牌由后续 AuthGuard 处理
      }
    }
    if (!userId) return true;

    // 每次请求回查 DB：状态可能被并发转正 / 材料校验改写，不能以 JWT 快照为准
    const row = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        role: true,
        status: true,
        memberState: true,
        identityMaterialVerified: true,
      },
    });
    if (!row || row.status === 'DISABLED') return true;

    // 动态授权维：查询该用户当前有效的经营许可（仅 grantable 能力会由 evaluate 采信）。
    // 有效期、状态在此过滤；辖区覆盖在数据层收敛（grant.scopeRegionPath 由申请审批时锁定）。
    const now = new Date();
    const grants = await this.prisma.userFeatureGrant.findMany({
      where: {
        userId: row.id,
        status: 'ACTIVE',
        OR: [{ validUntil: null }, { validUntil: { gt: now } }],
      },
      select: { featureKey: true },
    });

    const subject: PolicySubject = {
      id: row.id,
      role: row.role,
      memberState: row.memberState,
      identityMaterialVerified: row.identityMaterialVerified,
      grants: grants.map((g) => g.featureKey),
    };
    const decision = this.policy.evaluate(subject, rule);
    if (!decision.allowed) {
      // 抛对象而非字符串：前端 client.ts 按 body.code 消费，字符串会被 Nest 包成无 code 的 403
      throw new ForbiddenException({
        code: decision.code,
        message: decision.message,
        feature: decision.feature,
        memberState: subject.memberState,
        identityMaterialVerified: subject.identityMaterialVerified,
        guide: decision.guide,
      });
    }
    return true;
  }
}
