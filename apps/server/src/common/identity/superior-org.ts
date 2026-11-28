/**
 * 「账户详情 · 归属与作用域」派生字段（2026-11-26）。
 *
 * 需求：
 *  1) 所在省/市/区域回填展示完整路径（省 / 市 / 区），不再只显示辖区名；
 *  2) 「登录层级」改为「所属主管部门」，按平台治理规则由 region 自动匹配：
 *     - 城市只有一个独立代理商、辖区只有一个独立服务商；
 *     - 辖区普通用户 → 归属该辖区的服务商；
 *     - 城市服务商 → 归属该城市的代理商；
 *     - 代理商 / 管理员 → 管理总台（无上级组织）。
 *
 * 🔴 不读 User.agentId：存量数据存在错指（示例服务商 dev_user_004 的 agentId 指向
 *    达坂城区代理商 test_agent_x，与其所在城市乌鲁木齐的代理商不符）。归属一律按
 *    regionPath 现算，与资格管线 resolveAgentId 的最长前缀口径一致。
 */

import type { PrismaClient } from '../../../prisma/prisma-client';

export interface SuperiorOrg {
  /** 主管部门名称（昵称优先，回落真实姓名） */
  name: string;
  /** 主管部门联系电话（可选） */
  phone: string | null;
  /** 主管部门角色（SERVICE_PROVIDER / AGENT） */
  role: 'SERVICE_PROVIDER' | 'AGENT' | null;
  /** 主管部门所在区域的完整名称路径 */
  regionNamePath: string | null;
}

export interface SuperiorInfo {
  /** 用户所在区域的完整名称路径：新疆维吾尔自治区 / 乌鲁木齐市 / 水磨沟区 */
  regionNamePath: string | null;
  /** 所属主管部门；代理商 / 管理员为 null（界面显示「管理总台」） */
  superiorOrg: SuperiorOrg | null;
}

type Resolver = (regionPath: string | null | undefined) => Promise<string | null>;

/**
 * 把 regionPath（code 链，如 65/6501/650105）解析为完整名称路径。
 * 与 RegionService.getNamePathByCodePath 同源；此处做成纯函数避免模块循环依赖。
 */
async function resolveRegionNamePath(
  prisma: PrismaClient,
  regionPath: string | null | undefined,
): Promise<string | null> {
  if (!regionPath) return null;
  const codes = regionPath.split('/').filter(Boolean);
  if (!codes.length) return null;
  const rows = await prisma.region.findMany({
    where: { code: { in: codes } },
    select: { code: true, name: true, level: true },
    orderBy: { level: 'asc' },
  });
  return rows.length ? rows.map((r) => r.name).join(' / ') : null;
}

/**
 * 计算「所属主管部门」与完整区域路径。
 * @param prisma Prisma 客户端（由调用方注入）
 * @param user 只需 role / regionPath
 * @param resolveAgentId 城市代理商解析器（与资格管线同源的最长前缀匹配）
 */
export async function resolveSuperiorInfo(
  prisma: PrismaClient,
  user: { role?: string | null; regionPath?: string | null },
  resolveAgentId: Resolver,
): Promise<SuperiorInfo> {
  const regionPath = user.regionPath ?? null;
  const regionNamePath = await resolveRegionNamePath(prisma, regionPath);
  const result: SuperiorInfo = { regionNamePath, superiorOrg: null };
  if (!regionPath) return result;

  const toOrg = (
    u: { nickname: string | null; realName: string | null; phone: string | null; regionPath: string | null } | null,
    role: SuperiorOrg['role'],
  ): SuperiorOrg | null =>
    u
      ? {
          name: u.nickname || u.realName || u.phone || '未命名',
          phone: u.phone,
          role,
          regionNamePath: null, // 由调用方按需补齐；主管部门自身路径在下方单独解析
        }
      : null;

  if (user.role === 'USER') {
    // 辖区普通用户 → 该辖区服务商（精确 regionPath；ACTIVE + APPROVED；多个取最新创建）
    const providers = await prisma.user.findMany({
      where: { role: 'SERVICE_PROVIDER', status: 'ACTIVE', providerStatus: 'APPROVED', regionPath },
      select: { id: true, nickname: true, realName: true, phone: true, regionPath: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    });
    const org = toOrg(providers[0] ?? null, 'SERVICE_PROVIDER');
    if (org) {
      org.regionNamePath = await resolveRegionNamePath(prisma, providers[0].regionPath);
      result.superiorOrg = org;
    }
  } else if (user.role === 'SERVICE_PROVIDER') {
    // 城市服务商 → 该城市代理商（最长前缀匹配；与资格管线 resolveAgentId 同源）
    const agentId = await resolveAgentId(regionPath);
    if (agentId) {
      const agent = await prisma.user.findUnique({
        where: { id: agentId },
        select: { nickname: true, realName: true, phone: true, regionPath: true },
      });
      const org = toOrg(agent, 'AGENT');
      if (org) {
        org.regionNamePath = await resolveRegionNamePath(prisma, agent?.regionPath);
        result.superiorOrg = org;
      }
    }
  }
  // AGENT / ADMIN：管理总台，无上级组织 → superiorOrg = null
  return result;
}
