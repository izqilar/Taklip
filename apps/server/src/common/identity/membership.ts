/**
 * 团队成员身份判定单一真值源（入团用户身份改造，文档 v2.1.0 §3.2 / §4.1）。
 *
 * 回答三个问题：
 *  1) 该用户是否有「有效团队成员身份」？（resolveMembership / resolveMembershipAny）
 *  2) 其授权态是什么？（deriveGrantState → UNSET / GRANTED / REVOKED）
 *  3) 会话级活动上下文是什么？（buildActiveContext → ActiveContext）
 *
 * 判定口径（与 docs/入团用户身份改造-标准化开发文档.md v2.1.0 一致）：
 *  - 准入只看 `accountStatus === 'ACTIVE'`；`PENDING` 可认证但不得进工作台（M-10 / R-04）；
 *  - `DISABLED` / `EXITED` 完全不参与（D-09）；
 *  - 一个账号全局至多一条「有效」成员关系（ACTIVE / PENDING，由 partial unique index 兜底）；
 *  - 存量多团队未清理前，按层级优先级 CONSOLE > AGENT > PROVIDER 取最高层一条，
 *    保证落点 / 准入判定确定（与存量清理口径一致）。
 *
 * 🔴 授权态为**逻辑推导态**，不新增物理列（D-03 / M-03）：
 *  - GRANTED = ACTIVE ∩ 岗位在标准池内 ∩ funcPerms 非空
 *  - UNSET   = ACTIVE 但岗位为空或 funcPerms 为空
 *  - REVOKED = 曾 GRANTED 后被高管撤销（清 funcPerms + 写 STAFF_GRANT_REVOKED 审计）；
 *    撤销事实由审计反查（withRevokedState），仅登录 / 权限摘要这类低频路径消费，
 *    请求级门禁只关心「是否 GRANTED」，不为此多查一次库。
 *
 * 纯函数（只依赖 PrismaService），与 staff-context.loadStaffContext 同构，
 * 不引入 Nest 模块依赖，规避 AuthModule / StaffModule 循环依赖。
 */
import type { PrismaService } from '../../prisma/prisma.service';
import type {
  ActiveContext,
  GrantState,
  JwtUser,
  StaffMembership,
} from '../types/jwt-user';
import { ORG_LAYER_RANK, staffRoleMetaOf, staffRolePool, type OrgType } from '@h5design/core';

/** 层级优先级：数值越大层级越高（全域 > 区域 > 单组织）；真源在 @h5design/core */
export { ORG_LAYER_RANK };

/** 有效成员状态：仅 ACTIVE 参与准入与落点（EXITED / DISABLED 为历史态） */
export const ACTIVE_MEMBER_STATUS = 'ACTIVE';

/** 「有效成员」状态集合：单团队唯一约束覆盖 ACTIVE + PENDING（D-06 / R-07） */
export const LIVE_MEMBER_STATUSES = ['ACTIVE', 'PENDING'] as const;

/** 授权撤销审计动作（staff.service.revokeGrant 写入，授权态反查依据） */
export const GRANT_AUDIT_ACTION = 'STAFF_GRANT';
export const GRANT_REVOKE_AUDIT_ACTION = 'STAFF_GRANT_REVOKED';

/**
 * 岗位是否属于该层标准池（R-09 授权只能取池内岗位）。
 *
 * 两段判定（避免误伤存量）：
 *  1) 该层岗位池命中（PROVIDER 依赖 serviceType，池是动态的）；
 *  2) 平台岗位字典命中（`staffRoleMetaOf`，覆盖 PROVIDER 各工种岗位 —— 摄影师等岗位
 *     在无 serviceType 时不在兜底池内，但确属标准字典，不能因缺工种被判未授权）。
 *
 * @param orgType 组织层
 * @param staffRole 成员岗位
 * @param serviceType 服务商层工种（决定岗位池，可空）
 */
export function isStandardStaffRole(
  orgType: string,
  staffRole: string | null | undefined,
  serviceType?: string | null,
): boolean {
  const role = (staffRole ?? '').toString().trim();
  if (!role) return false;
  const org = orgType as OrgType;
  if (org !== 'PROVIDER' && org !== 'AGENT' && org !== 'CONSOLE') return false;
  if (staffRolePool(org, serviceType ?? null).includes(role)) return true;
  return !!staffRoleMetaOf(org, role);
}

/**
 * 推导逻辑授权态（文档 §3.2）。
 *
 * 仅 `ACTIVE` 下有业务意义；非 ACTIVE 一律返回 UNSET（工作台准入由 accountStatus 先否决）。
 */
export function deriveGrantState(
  m: { orgType: string; accountStatus: string; staffRole: string; funcPerms: string[] } | null | undefined,
): GrantState {
  if (!m) return 'UNSET';
  if (m.accountStatus !== ACTIVE_MEMBER_STATUS) return 'UNSET';
  if (!(m.staffRole ?? '').toString().trim()) return 'UNSET';
  if (!(m.funcPerms ?? []).length) return 'UNSET';
  if (!isStandardStaffRole(m.orgType, m.staffRole)) return 'UNSET';
  return 'GRANTED';
}

/**
 * 构建会话级活动上下文（仅 ACTIVE 成员）。
 *
 * @returns 非 ACTIVE（含 PENDING）或无成员时返回 null —— 此时不得进任何成员工作台。
 */
export function buildActiveContext(
  user: Pick<JwtUser, 'role'>,
  m: StaffMembership | null | undefined,
  grantState?: GrantState,
): ActiveContext | null {
  if (!m) return null;
  if (m.accountStatus !== ACTIVE_MEMBER_STATUS) return null;
  return {
    role: user.role,
    sid: m.sid,
    orgType: m.orgType,
    orgId: m.orgId,
    staffRole: m.staffRole,
    funcPerms: m.funcPerms ?? [],
    dataScope: m.dataScope,
    deptId: m.deptId ?? null,
    grantState: grantState ?? deriveGrantState(m),
    accountStatus: m.accountStatus,
  };
}

/** 取层级最高的一条成员关系（单团队下即唯一一条） */
function topMembership(rows: StaffMembership[]): StaffMembership | null {
  if (rows.length === 0) return null;
  return rows
    .slice()
    .sort((a, b) => (ORG_LAYER_RANK[b.orgType] ?? 0) - (ORG_LAYER_RANK[a.orgType] ?? 0))[0];
}

/**
 * 解析用户当前唯一有效团队成员身份（仅 ACTIVE）；无则返回 null。
 *
 * @param prisma PrismaService 实例
 * @param userId 平台账号 id（不是 OrgStaff.id）
 */
export async function resolveMembership(
  prisma: PrismaService,
  userId: string | undefined | null,
): Promise<StaffMembership | null> {
  return resolveMembershipAny(prisma, userId, false);
}

/**
 * 解析用户当前唯一「有效」成员关系（ACTIVE；可选含 PENDING）。
 *
 * - `includePending=false`（默认）：稳定成员身份，准入 / 落点用；
 * - `includePending=true`：登录 / 权限摘要用 —— PENDING 成员须能通过认证并落到
 *   等待授权页（M-10 / R-04），故登录侧需要看到「在途加入」这一事实。
 */
export async function resolveMembershipAny(
  prisma: PrismaService,
  userId: string | undefined | null,
  includePending: boolean,
): Promise<StaffMembership | null> {
  if (!userId) return null;
  const rows = await prisma.orgStaff.findMany({
    where: {
      userId,
      accountStatus: includePending
        ? { in: [...LIVE_MEMBER_STATUSES] }
        : ACTIVE_MEMBER_STATUS,
    },
    select: {
      id: true,
      orgType: true,
      orgId: true,
      staffRole: true,
      funcPerms: true,
      dataScope: true,
      deptId: true,
      accountStatus: true,
    },
  });
  const top = topMembership(
    rows.map((r) => ({
      sid: r.id,
      orgType: r.orgType as StaffMembership['orgType'],
      orgId: r.orgId,
      staffRole: r.staffRole,
      funcPerms: r.funcPerms,
      dataScope: r.dataScope,
      deptId: r.deptId,
      accountStatus: r.accountStatus,
    })),
  );
  return top;
}

/**
 * 反查授权撤销审计，把「曾授权后被撤销」区分为 REVOKED（文档 §3.2 第三行）。
 *
 * 只在登录 / `/auth/access` 这类低频路径调用；请求级门禁不查审计（见文件头说明）。
 *
 * @param base 纯逻辑推导态
 * @param sid  OrgStaff.id（审计 targetId）
 */
export async function withRevokedState(
  prisma: PrismaService,
  base: GrantState,
  sid: string | undefined | null,
): Promise<GrantState> {
  if (base === 'GRANTED' || !sid) return base;
  const last = await prisma.auditLog.findFirst({
    where: {
      targetType: 'ORG_STAFF',
      targetId: sid,
      action: { in: [GRANT_AUDIT_ACTION, GRANT_REVOKE_AUDIT_ACTION] },
    },
    orderBy: { createdAt: 'desc' },
    select: { action: true },
  });
  return last?.action === GRANT_REVOKE_AUDIT_ACTION ? 'REVOKED' : base;
}

/** 列表页授权态视图（M-23 / E-26）：含逻辑态与最近授权 / 撤销时间 */
export interface GrantStateView {
  grantState: GrantState;
  grantedAt: Date | null;
  revokedAt: Date | null;
}

/**
 * 批量派生授权态（列表专用，M-23）。
 *
 * 语义与 `withRevokedState` 完全一致，但用**一次** AuditLog `in` 查询覆盖整页，
 * 避免逐行 `findFirst` 的 N+1：
 *  - `base=GRANTED`（当前 funcPerms 非空且岗位标准）→ 恒 GRANTED，不被历史 REVOKE 降级；
 *  - `base=UNSET` → 取该成员最近一条 STAFF_GRANT / STAFF_GRANT_REVOKED，
 *    若为 REVOKED 则标 REVOKED，否则维持 UNSET；
 *  - 顺带回填最近一次授权 / 撤销时间（供列表展示，均为 null 表示无记录）。
 *
 * @param rows 当前页成员行（至少含 id 与 deriveGrantState 所需字段）
 */
export async function deriveGrantStateViews(
  prisma: PrismaService,
  rows: ReadonlyArray<{
    id: string;
    orgType: string;
    accountStatus: string;
    staffRole: string;
    funcPerms: string[];
  }>,
): Promise<Map<string, GrantStateView>> {
  const result = new Map<string, GrantStateView>();
  const ids: string[] = [];
  for (const r of rows) {
    result.set(r.id, { grantState: deriveGrantState(r), grantedAt: null, revokedAt: null });
    ids.push(r.id);
  }
  if (!ids.length) return result;

  const logs = await prisma.auditLog.findMany({
    where: {
      targetType: 'ORG_STAFF',
      targetId: { in: ids },
      action: { in: [GRANT_AUDIT_ACTION, GRANT_REVOKE_AUDIT_ACTION] },
    },
    orderBy: { createdAt: 'desc' },
    select: { targetId: true, action: true, createdAt: true },
  });
  const decided = new Set<string>();
  for (const log of logs) {
    const view = result.get(log.targetId);
    if (!view) continue;
    // 最近一条审计决定 base=UNSET 的成员是否 REVOKED（与 withRevokedState 同口径）
    if (!decided.has(log.targetId)) {
      if (view.grantState !== 'GRANTED' && log.action === GRANT_REVOKE_AUDIT_ACTION) {
        view.grantState = 'REVOKED';
      }
      decided.add(log.targetId);
    }
    if (log.action === GRANT_AUDIT_ACTION && view.grantedAt === null) view.grantedAt = log.createdAt;
    if (log.action === GRANT_REVOKE_AUDIT_ACTION && view.revokedAt === null) view.revokedAt = log.createdAt;
  }
  return result;
}
