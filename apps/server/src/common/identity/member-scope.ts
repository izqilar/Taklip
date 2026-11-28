/**
 * 成员业务数据作用域辅助（入团用户身份改造 v2.1.0 · M-06 的最小落地）。
 *
 * 背景：运营端既有业务端点按**平台角色**推导数据边界（`req.user.id` / `regionPath`）。
 * 入团用户的平台身份是 USER，若直接放行会把「组织 id」错取成「个人 userId」（查空）
 * 或丢掉辖区过滤（越权）。本模块把 `ActiveContext` 归一为「组织 + 数据范围」，
 * 供各域查询构造处消费，避免每个控制器各自判断。
 *
 * 🔴 红线：
 *  - 只在 `grantState=GRANTED` 且 `accountStatus=ACTIVE` 时返回作用域（未授权成员拿不到任何团队数据）；
 *  - 只返回**本层组织**的 orgId，不跨组织（R-05 / R-12）；
 *  - `dataScope=self|service` 这类「仅本人」范围暂以哨兵辖区收窄为「查空」，
 *    宁可返回空列表也不放大可见范围（fail-closed，待各域补 self 级过滤）。
 */
import type { JwtUser } from '../types/jwt-user';
import type { PrismaService } from '../../prisma/prisma.service';

/** 「仅本人」哨兵：没有任何真实 regionPath 会等于它 → 查询结果为空 */
export const NO_SCOPE_SENTINEL = '__member_self__';

export interface MemberOrgScope {
  orgType: 'PROVIDER' | 'AGENT' | 'CONSOLE';
  orgId: string;
  dataScope: string;
  funcPerms: string[];
  /** 组织内部门 id（dept/deptAndBelow 数据范围依据；软引用，可为空） */
  deptId?: string | null;
}

/**
 * 取当前请求的成员组织作用域；非成员 / 未授权 / 非 ACTIVE 返回 null。
 *
 * 数据来自 `req.user.activeContext`（jwt.strategy 每请求重算，授权撤销即时失效）。
 */
export function memberOrgScope(user: JwtUser | undefined | null): MemberOrgScope | null {
  const ctx = user?.activeContext;
  if (!ctx) return null;
  if (ctx.accountStatus !== 'ACTIVE') return null;
  if (ctx.grantState !== 'GRANTED') return null;
  return {
    orgType: ctx.orgType,
    orgId: ctx.orgId,
    dataScope: ctx.dataScope,
    funcPerms: ctx.funcPerms ?? [],
    deptId: ctx.deptId ?? null,
  };
}

/** 该成员的 dataScope 是否属「仅本人 / 仅服务域」（不允许看到组织全域列表） */
export function isSelfOnlyScope(dataScope: string | null | undefined): boolean {
  return dataScope === 'self' || dataScope === 'service';
}

/**
 * 是否属「收窄档」（本轮 dept 档位新增）。
 *
 * 🔴 D2 决策：dept / deptAndBelow 的业务域 where 尚未接入，闸门层必须复用现有
 * 「哨兵查空」兜底，禁止落入 orgId / regionPath 的全域分支（否则加档即越权）。
 * 这是**复用**既有 fail-closed 机制，不改 NO_SCOPE_SENTINEL 语义、不动 self/service 行为。
 */
export function isRestrictedScope(dataScope: string | null | undefined): boolean {
  return isSelfOnlyScope(dataScope) || dataScope === 'dept' || dataScope === 'deptAndBelow';
}

/** 成员是否具备某功能权限点（供业务端点做细粒度门禁时复用） */
export function memberHasPerm(user: JwtUser | undefined | null, perm: string): boolean {
  const s = memberOrgScope(user);
  return !!s && s.funcPerms.includes(perm);
}

/**
 * 成员个人关联 id（M-21 档 B）：self/service 档用「与我关联」的字段接真。
 *
 * 平台身份上成员是 USER，`user.id` 即其个人 userId，可用于 `authorId` / `userId` /
 * `assigneeId` / `handlerId` 这类**个人关联字段**的过滤。无此类字段的域（订单 / 客户 /
 * 提现）不得使用本值放宽，仍维持哨兵查空（D-12 / R-14）。
 */
export function personalScopeId(user: JwtUser | undefined | null): string | null {
  const s = memberOrgScope(user);
  if (!s) return null;
  return isSelfOnlyScope(s.dataScope) ? (user?.id ?? null) : s.orgId;
}

/**
 * 关联人匹配 where 片段工厂（M-21 档 B / R-14 的单一真源）。
 *
 * 只做「关联人匹配」这一件事（§10.4：抽象不过度）：
 *  - self / service → `{ <field>: 个人 userId }`（有该关联字段的域才用）；
 *  - provider / region / agent / all → 返回 null，由调用方按组织 / 辖区口径自行过滤
 *    （组织级过滤不是本工厂职责，避免把域差异硬塞进来）。
 *
 * 调用方必须在拿到 null 时按本域的组织 / 辖区规则构造 where，不可直接放行全量。
 *
 * @param user  当前请求用户（含 activeContext）
 * @param field 该域的个人关联字段名（如 'assigneeId' / 'authorId' / 'userId'）
 * @returns Prisma where 片段；null 表示本档不走个人关联
 */
export function scopeWhere(
  user: JwtUser | undefined | null,
  field: string,
): Record<string, string> | null {
  const s = memberOrgScope(user);
  if (!s) return null;
  if (!isSelfOnlyScope(s.dataScope)) return null;
  const pid = user?.id;
  return pid ? { [field]: pid } : { [field]: NO_SCOPE_SENTINEL };
}

/* ────────────────── 部门档（dept / deptAndBelow）────────────────── */

/** 是否属部门档（本轮新增两档） */
export function isDeptScope(dataScope: string | null | undefined): boolean {
  return dataScope === 'dept' || dataScope === 'deptAndBelow';
}

/**
 * 解析部门档可见的部门 id 集合（D1 成员域闭环的 where 依据）。
 *
 * - `dept`         → 仅本部门 [deptId]；
 * - `deptAndBelow` → 本部门 + 所有后代部门（沿 `OrgDept.ancestors` 精确 segment 匹配，
 *                    不用 LIKE 前缀，避免 dept_1 误命中 dept_10）。
 *
 * 🔴 软引用可为空：deptId 缺失时返回 null，调用方必须转成哨兵查空（fail-closed，不放大到组织全域）。
 */
export async function deptAncestorIds(
  prisma: PrismaService,
  orgType: string,
  orgId: string,
  deptId: string | null | undefined,
  dataScope: string,
): Promise<string[] | null> {
  if (!isDeptScope(dataScope)) return null;
  if (!deptId) return null; // 无部门 → fail-closed
  if (dataScope === 'dept') return [deptId];

  // deptAndBelow：查本组织全部部门，按祖先链精确匹配后代
  const depts = await prisma.orgDept.findMany({
    where: { orgType, orgId },
    select: { id: true, ancestors: true },
  });
  const ids = new Set<string>([deptId]);
  for (const d of depts) {
    if (!d.ancestors) continue;
    if (d.ancestors.split(',').includes(deptId)) ids.add(d.id);
  }
  return Array.from(ids);
}

/**
 * 成员台账 `OrgStaff` 的部门 where 片段（D1=A 的唯一真实落点）。
 *
 * 返回 `{ deptId: { in: [...] } }`；无部门/无法解析时返回 `{ deptId: NO_SCOPE_SENTINEL }` 查空。
 * 非部门档返回 null（调用方维持原行为）。
 */
export async function deptWhere(
  prisma: PrismaService,
  orgType: string,
  orgId: string,
  deptId: string | null | undefined,
  dataScope: string,
): Promise<{ deptId: string | { in: string[] } } | null> {
  if (!isDeptScope(dataScope)) return null;
  const ids = await deptAncestorIds(prisma, orgType, orgId, deptId, dataScope);
  return ids && ids.length ? { deptId: { in: ids } } : { deptId: NO_SCOPE_SENTINEL };
}
