/**
 * OrgAccessGuard — 组织层进入门控（P1 员工登录核心 guard）。
 *
 * 判定（文档 §3.2 / §9 / §10.1）：
 *   满足任一即放行 ——
 *   1) legacy 角色命中：PROVIDER 层 → SERVICE_PROVIDER/ADMIN；AGENT 层 → AGENT/ADMIN；
 *      CONSOLE 层 → ADMIN（这些角色天然是该组织的拥有者 / 视察者，拥有完整权限）；
 *   2) 有效员工关系：req.user.staff 中含 orgType === layer 的 ACTIVE 成员
 *      - 无 requirePerm → 任意 ACTIVE 员工可进入（读操作）
 *      - 有 requirePerm → 该员工 funcPerms 必须含该权限（写操作，落实 R-03 防自我提权）
 *
 * 与 RolesGuard 的差异：RolesGuard 只看 User.role，会把 USER 身份的员工挡在门外；
 * 本 guard 额外消费 req.user.staff（由 jwt.strategy 实时注入的 OrgStaff 上下文），
 * 即「guard 消费权限」。
 *
 * 🔴 团队成员准入（入团用户身份改造 2026-11-19，文档 §10）：
 *  「有没有资格进这一层」的准入判断收敛到私有方法 checkMembershipAdmission()，
 *  与后续的「归属哪个组织 + 岗位权限点」构成三段式，不新增 Guard 类（守卫数量不变）。
 *  命中的成员关系写入 req.user.membership 供下游复用。
 *
 * 注意：DISSCOPE / 数据范围在 StaffService 内按层白名单校验，本 guard 只负责「能否进入该层」。
 */
import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ORG_ACCESS_KEY,
  ALLOW_SELF_WRITE_KEY,
  type OrgAccessMeta,
  type OrgLayer,
} from '../decorators/org-access.decorator';
import type { Role } from '../../../prisma/prisma-client';
import type { JwtUser, StaffMembership } from '../types/jwt-user';
import { buildActiveContext, deriveGrantState } from '../identity/membership';
import { isSelfOnlyScope } from '../identity/member-scope';

/** 各层 legacy 角色白名单（拥有者 / 平台视察者） */
const LEGACY_ROLES: Record<OrgLayer, Role[]> = {
  PROVIDER: ['SERVICE_PROVIDER', 'ADMIN'],
  AGENT: ['AGENT', 'ADMIN'],
  CONSOLE: ['ADMIN'],
};

@Injectable()
export class OrgAccessGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const meta = this.reflector.getAllAndOverride<OrgAccessMeta>(ORG_ACCESS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    // 未标注 @OrgAccess → 不归本 guard 管辖，交由其它守卫 / 公开策略处理
    if (!meta) return true;

    const req = context.switchToHttp().getRequest<{ user?: JwtUser; method?: string }>();
    const user = req.user;
    if (!user || !user.id) {
      throw new UnauthorizedException('需要登录后访问');
    }

    // M-21 档 A：self/service 数据范围的成员写操作豁免口子（默认不放行）
    const allowSelfWrite = this.reflector.getAllAndOverride<boolean>(ALLOW_SELF_WRITE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    // ① 团队成员准入（含授权态 / requirePerm 校验）：收敛到单一方法
    const membership = this.checkMembershipAdmission(user, meta.layer, meta.requirePerm, {
      method: req.method,
      allowSelfWrite: !!allowSelfWrite,
      requireScope: meta.requireScope,
    });
    // 命中的成员关系写入 req.user.membership（兼容既有 consumer），
    // 同时建立 req.user.activeContext —— 工作台呈现与数据边界的唯一判定源（R-03）。
    if (membership) {
      user.membership = membership;
      user.activeContext = buildActiveContext(user, membership) ?? undefined;
    }
    return true;
  }

  /**
   * 团队成员准入判断（文档 §10 三段式的第 ① 段；requirePerm 岗位权限点校验随此一并完成）。
   *
   * 放行优先级：
   *  0) ADMIN / 视察窗口 originalRole=ADMIN → 恒放行（平台级全权）。注意 ADMIN-only 能力
   *     （如用户画像字典）由 RolesGuard 独立守，本放行不授予 ADMIN-only 能力（D-04 解耦）。
   *  1) legacy 角色命中（组织拥有者）→ 放行，不受 requirePerm 限制。
   *  2) 有效成员关系（仅 ACTIVE）：命中 orgType===layer → 校验 requirePerm 后放行，
   *     返回该成员供写入 req.user.membership。
   * 否则抛 403。
   *
   * @returns 命中的成员关系；ADMIN/legacy 放行但无成员上下文时返回 undefined（不写 membership）。
   */
  private checkMembershipAdmission(
    user: JwtUser,
    layer: OrgLayer | undefined,
    requirePerm: string | undefined,
    writeCtx?: { method?: string; allowSelfWrite?: boolean; requireScope?: 'all' },
  ): StaffMembership | undefined {
    // 0) 平台超级管理员：所有角色层恒有全权管理与编辑权限，不受 requirePerm 限制。
    //    视察窗口下 InspectSubjectGuard 会把 role 改写为被视察对象，originalRole 仍为 ADMIN，据此放行。
    if (user.originalRole === 'ADMIN' || user.role === 'ADMIN') {
      return undefined;
    }

    // 1) legacy 角色命中 → 放行（拥有者拥有完整权限，不受 requirePerm 限制）
    if (layer && LEGACY_ROLES[layer]?.includes(user.role)) {
      return undefined;
    }

    // 2) 有效员工关系（仅 ACTIVE；DISABLED/EXITED 已被 loadStaffContext 剔除）
    const memberships = user.staff ?? [];
    const inLayer = memberships.filter((m) => m.orgType === layer);
    if (inLayer.length === 0) {
      throw new ForbiddenException('权限不足：你不是该组织的有效成员');
    }
    // 单团队约束下至多一条；取首条（层级最高由 loadStaffContext 顺序决定，P3 后必然唯一）
    const member = inLayer[0];
    // 3) 授权门禁（文档 v2.1.0 §3.2 / R-02）：进入工作台的充要条件是
    //    ACTIVE 成员 ∩ 层匹配 ∩ grantState=GRANTED，缺一拒绝。
    //    未授权 / 已撤销成员可完成认证，但任何运营端业务端点恒 403（R-04）。
    if (deriveGrantState(member) !== 'GRANTED') {
      throw new ForbiddenException('权限不足：团队岗位授权待分配或已撤销，请联系团队管理员');
    }
    // 4) M-21 档 A（R-14）：self/service 范围的成员不可执行写操作。
    //    这两档业务数据尚未逐域接真，写操作会带「查空哨兵」造脏数据；统一在此拦截，
    //    个别纯本人写端点可加 @AllowSelfWrite() 豁免。GET / HEAD / OPTIONS 不受限。
    if (!writeCtx?.allowSelfWrite && isSelfOnlyScope(member.dataScope)) {
      const m = (writeCtx?.method ?? '').toUpperCase();
      if (m && !['GET', 'HEAD', 'OPTIONS'].includes(m)) {
        throw new ForbiddenException('权限不足：当前岗位数据范围为本人，不可执行写操作，请联系团队管理员调整岗位');
      }
    }
    if (requirePerm) {
      const ok = (member.funcPerms ?? []).includes(requirePerm);
      if (!ok) {
        // R-03：写操作需 team:manage 等所有者权限，员工默认不具备
        throw new ForbiddenException(`权限不足：需要组织权限 ${requirePerm}`);
      }
    }
    // 5) M-22 / D3：requireScope='all' 的端点仅 dataScope=all 成员可进。
    //    self/service 岗位即便有 perm 也不放行（这些端点是全平台明细，无逐域过滤）。
    if (writeCtx?.requireScope === 'all' && member.dataScope !== 'all') {
      throw new ForbiddenException('权限不足：该数据需全平台数据范围（dataScope=all）');
    }
    return member;
  }
}

/**
 * 解析「当前操作者在其员工关系中所属某层的组织 id」。
 *
 * - legacy 拥有者（SERVICE_PROVIDER / AGENT / ADMIN）本身即组织，返回 null（由调用方用
 *   subjectId / req.user.id / CONSOLE_ORG_ID 取组织 id）；
 * - 员工（USER 身份）返回其 OrgStaff 成员关系中匹配 layer 的 orgId，供 team 列表按正确
 *   组织查询；无匹配则返回 null（guard 会先拦截，此处兜底）。
 */
export function staffOrgIdOf(user: JwtUser | undefined, layer: OrgLayer): string | null {
  if (!user) return null;
  const m = (user.staff ?? []).find((s) => s.orgType === layer);
  return m?.orgId ?? null;
}
