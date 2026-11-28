/**
 * 组织与权限治理服务（阶段二·字典化 / 阶段三·模板化 / 阶段四·组织化）
 *
 * 关联文档：docs/组织与权限治理改造方案.md
 *
 * 🔴 红线（贯穿）：
 *  - L0 身份内核不动：不改 User.role，不改 grantState 推导，成员永不推导 ADMIN；
 *  - 岗位/权限/数据范围的合法性校验一律走 @h5design/core 纯函数（与授权闸门同口径），
 *    本服务不另建校验规则（防双真源漂移 R-A04~R-A06）；
 *  - 模板保存必须过 core 校验（checkFuncPerms / validDataScope / isStandardStaffRole），
 *    红线权限（team:manage 等）不得落库；
 *  - 部门删除前检查成员 / 子部门引用，有引用则拒绝（防数据孤儿）。
 */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { JwtUser } from '../common/types/jwt-user';
import { deriveGrantState } from '../common/identity/membership';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AuthorizationCommandService } from './authorization-command.service';
import {
  STAFF_ROLE_TEMPLATES,
  TEAM_SVC_META,
  PROVIDER_COMMON_ROLES,
  staffRoleMetaOf,
  checkFuncPerms,
  templateScopeToMemberScope,
  validDataScope,
  type OrgType,
} from '@h5design/core';

@Injectable()
export class OrgGovernanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly authorization: AuthorizationCommandService,
  ) {}

  /* ══════════════════ 组织治理写门禁（v1.2 分层下沉安全边界）══════════════════
   * 🔴 端点 orgType/orgId 由前端传入，必须在服务层校验操作者是否有权管理该组织，
   *    不能信任客户端参数。判定口径与 OrgAccessGuard / authorization.command 同源：
   *      1) ADMIN（含视察窗口 originalRole=ADMIN）恒放行（平台级跨组织治理）；
   *      2) 组织拥有者（legacy 角色 PROVIDER→SERVICE_PROVIDER / AGENT→AGENT）仅可管理自身 orgId；
   *      3) 员工（USER 身份 + OrgStaff 成员）须 ACTIVE ∩ 层匹配 ∩ GRANTED ∩ 持 team:manage。
   *    岗位字典写由 controller 的 @Roles('ADMIN') 单独守；本门禁仅覆盖组织级资源（模板/部门/批量授予）。
   */
  private ownerRoleOf(orgType: string): 'SERVICE_PROVIDER' | 'AGENT' | 'ADMIN' | null {
    if (orgType === 'PROVIDER') return 'SERVICE_PROVIDER';
    if (orgType === 'AGENT') return 'AGENT';
    if (orgType === 'CONSOLE') return 'ADMIN';
    return null;
  }

  /** 断言操作者可管理指定组织；否则抛 403。返回该操作者的有效 orgId（供查询收窄）。 */
  private assertOrgManager(actor: JwtUser, orgType: string, orgId: string | null | undefined): string {
    const isAdmin = actor?.originalRole === 'ADMIN' || actor?.role === 'ADMIN';
    if (!isAdmin) {
      const ownerRole = this.ownerRoleOf(orgType);
      const isOwner = !!ownerRole && (actor?.role === ownerRole || actor?.originalRole === ownerRole) && actor.id === orgId;
      let granted = false;
      if (!isOwner) {
        const member = (actor?.staff ?? []).find((s) => s.orgType === orgType && s.orgId === orgId);
        granted = !!member && deriveGrantState(member) === 'GRANTED' && (member.funcPerms ?? []).includes('team:manage');
      }
      if (!isOwner && !granted) {
        throw new ForbiddenException('无权管理该组织：仅限本组织拥有者或持有团队管理权限的有效成员');
      }
    }
    if (!orgId) throw new ForbiddenException('缺少组织标识 orgId');
    return orgId;
  }

  /**
   * 岗位字典「分层新建」写门禁（v1.4）：
   *  - ADMIN（含视察窗口 originalRole=ADMIN）可创建任意层岗位（总台原有能力不变）；
   *  - 代理商拥有者 / ACTIVE∩GRANTED 且持 team:manage 的 AGENT 成员 → 仅可建 AGENT 岗位；
   *  - 服务商拥有者 / ACTIVE∩GRANTED 且持 team:manage 的 PROVIDER 成员 → 仅可建 PROVIDER 岗位。
   * 🔴 不信任前端传入的 orgType：越层一律 403（代理商不能建服务商/总台岗，反之亦然）。
   *    岗位字典无 orgId（平台级共享），故此处只校验「层」，不校验具体组织。
   */
  private assertPostLayerManager(actor: JwtUser, orgType: string): void {
    const isAdmin = actor?.originalRole === 'ADMIN' || actor?.role === 'ADMIN';
    if (isAdmin) return;
    const ownerRole = this.ownerRoleOf(orgType);
    if (!ownerRole || ownerRole === 'ADMIN') {
      throw new ForbiddenException('无权创建该组织层的岗位');
    }
    // 拥有者：平台角色必须正好等于目标层的拥有者角色（AGENT→AGENT，PROVIDER→SERVICE_PROVIDER）
    const isOwner = (actor?.role === ownerRole || actor?.originalRole === ownerRole);
    if (isOwner) return;
    // 成员：须 ACTIVE ∩ 层匹配 ∩ GRANTED ∩ team:manage
    const member = (actor?.staff ?? []).find(
      (s) => s.orgType === orgType && deriveGrantState(s) === 'GRANTED' && (s.funcPerms ?? []).includes('team:manage'),
    );
    if (!member) {
      throw new ForbiddenException('仅本组织拥有者或持有团队管理权限的有效成员可新建本层岗位');
    }
  }

  /** 按操作者身份收窄组织级读范围：ADMIN 可用请求 orgId，其余强制锁定到自身 orgId（fail-closed）。 */
  private scopeReadOrg(actor: JwtUser, orgType: string, requestedOrgId: string | null | undefined): string | undefined {
    const isAdmin = actor?.originalRole === 'ADMIN' || actor?.role === 'ADMIN';
    if (isAdmin) return requestedOrgId ?? undefined;
    const ownerRole = this.ownerRoleOf(orgType);
    let ownOrgId: string | null = null;
    if (ownerRole && (actor?.role === ownerRole || actor?.originalRole === ownerRole)) {
      ownOrgId = actor.id;
    } else {
      const member = (actor?.staff ?? []).find((s) => s.orgType === orgType && deriveGrantState(s) === 'GRANTED');
      ownOrgId = member?.orgId ?? null;
    }
    if (!ownOrgId) throw new ForbiddenException('无权读取该组织治理数据');
    // 请求了别的组织 → 拒绝（不静默降级，便于审计发现越权尝试）
    if (requestedOrgId && requestedOrgId !== ownOrgId) throw new ForbiddenException('无权读取其它组织的数据');
    return ownOrgId;
  }

  /**
   * 组织级操作日志（只读）：治理类审计按「targetId 反查本组织实体」收窄，无需给 AuditLog 加列。
   * 覆盖 targetType：ROLE_TEMPLATE / ORG_DEPT / ORG_STAFF（模板/部门/成员授权与员工操作）。
   * 岗位字典（ORG_POST）为平台级字典，其变更不属于组织私有日志，不在此端点展示。
   * 🔴 组织归属：ADMIN 可用请求 orgId；下层强制锁定自身 orgId（scopeReadOrg）。
   */
  async listOrgAuditLogs(actor: JwtUser, orgType: string, orgId: string, take = 100) {
    const scoped = this.scopeReadOrg(actor, orgType, orgId);
    const oid = scoped ?? orgId;
    if (!oid) return [];
    const [templates, depts, staff] = await this.prisma.$transaction([
      this.prisma.staffRoleTemplate.findMany({ where: { orgId: oid }, select: { id: true } }),
      this.prisma.orgDept.findMany({ where: { orgId: oid }, select: { id: true } }),
      this.prisma.orgStaff.findMany({ where: { orgId: oid }, select: { id: true } }),
    ]);
    const byType: Record<string, string[]> = {
      ROLE_TEMPLATE: templates.map((r) => r.id),
      ORG_DEPT: depts.map((r) => r.id),
      ORG_STAFF: staff.map((r) => r.id),
    };
    const ors = Object.entries(byType)
      .filter(([, ids]) => ids.length > 0)
      .map(([targetType, ids]) => ({ targetType, targetId: { in: ids } }));
    if (!ors.length) return [];
    return this.prisma.auditLog.findMany({
      where: { OR: ors },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(Number(take) || 100, 1), 500),
    });
  }

  /* ══════════════════ 阶段二：岗位字典 ══════════════════ */

  /**
   * 种子：把 core 代码常量里的内置岗位 seed 到 DB（幂等）。
   *
   * 🔴 code 编码规则：`{orgType}::{role}`，工种专属岗位再加一层 `{orgType}::{serviceType}::{role}`。
   *    name 仍为纯岗位名（授权校验 staffRole 用的是 name，与 code 无关）。
   *
   * 🔴 去重治理（2026-11-20，岗位字典「一类一项」）：
   *    早期版本把通用管理岗（负责人/客服专员/店长调度/财务专员）随 6 工种各生成一条
   *    （24 条冗余），又给 12 个工种专属专业岗各生成一条通用条（12 条冗余），共 36 条重复。
   *    使用侧（staffRoleMetaOf / teamRolesOf / 授权校验）全按纯岗位名消费、工种维度对权限零影响，
   *    故改造为：通用管理岗仅通用条（serviceType=null）、专业岗仅带工种条。
   *    PROVIDER 目标 53 → 17 条；新环境 seed 只产出 27 条（AGENT 5 + CONSOLE 5 + PROVIDER 17）。
   *
   * 已存在则跳过（缺失才插入）：尊重运营对 sort/status 的后台调整，seed 不覆盖、不复活停用条。
   */
  async seedPosts() {
    let inserted = 0;
    const items: Array<{ code: string; name: string; orgType: OrgType; serviceType: string | null; sort: number; perms: string[]; dataScope: string }> = [];

    // 通用管理岗：跨工种通用，只保留通用条（serviceType=null），不随工种展开。
    const genericManagerRoles = new Set<string>(['负责人', '客服专员', ...PROVIDER_COMMON_ROLES]);
    // 工种专属专业岗：出现在某工种 roles 且非通用管理岗 → 只保留带工种条，不生成通用条。
    const svcSpecificRoles = new Set<string>();
    for (const meta of Object.values(TEAM_SVC_META)) {
      for (const role of meta.roles) {
        if (!genericManagerRoles.has(role)) svcSpecificRoles.add(role);
      }
    }

    // 1) AGENT / CONSOLE 全部 + PROVIDER 通用管理岗与兜底岗（来自 STAFF_ROLE_TEMPLATES）。
    //    PROVIDER 层跳过「工种专属专业岗」的通用条，避免与带工种条重复。
    for (const t of STAFF_ROLE_TEMPLATES) {
      if (t.org === 'PROVIDER' && svcSpecificRoles.has(t.role)) continue;
      items.push({
        code: `${t.org}::${t.role}`, name: t.role, orgType: t.org,
        serviceType: null, sort: 0, perms: t.perms ?? [], dataScope: t.dataScope ?? 'self',
      });
    }
    // 2) PROVIDER 工种专属专业岗：仅带工种条（PROVIDER::{svc}::{role}），通用管理岗不再随工种展开。
    for (const [svc, meta] of Object.entries(TEAM_SVC_META)) {
      let s = 0;
      for (const role of meta.roles) {
        if (genericManagerRoles.has(role)) continue;
        const m = staffRoleMetaOf('PROVIDER', role);
        items.push({
          code: `PROVIDER::${svc}::${role}`, name: role, orgType: 'PROVIDER', serviceType: svc,
          sort: s++, perms: m?.perms ?? [], dataScope: m?.dataScope ?? 'self',
        });
      }
    }

    for (const it of items) {
      const exists = await this.prisma.orgPost.findUnique({ where: { code: it.code }, select: { id: true } });
      if (exists) continue; // 缺失才插入：尊重运营对 sort/status 的调整
      await this.prisma.orgPost.create({
        data: { ...it, builtin: true, status: 'ACTIVE', remark: '代码真源 seed' },
      });
      inserted++;
    }
    return { total: items.length, inserted, skipped: items.length - inserted };
  }

  /** 岗位列表（可按层/工种/状态过滤） */
  async listPosts(orgType?: string, serviceType?: string, status?: string) {
    const where: any = {};
    if (orgType) where.orgType = orgType;
    if (serviceType) where.serviceType = serviceType;
    if (status && status !== 'ALL') where.status = status;
    return this.prisma.orgPost.findMany({ where, orderBy: [{ sort: 'asc' }, { code: 'asc' }] });
  }

  /** 新建岗位：权限配置单一真源=角色管理，岗位不再承载 perms 业务校验。
   *  🔴 v1.6：
   *   - 岗位编码不再由前端传入，后端按 `${层代号}::${名称}` 隐式生成（层代号 PROVIDER→SP，与 seed 一致），
   *     写入 org_post.code，列表「岗位编码」字段直接消费该列；前端不信任任何 code 入参。
   *   - 排序字段/重排端点已移除，sort 走 DB 默认（列表按 code 稳定排序）。
   *   - 来源（builtin）按「创建者身份」判定：超级管理员（含视察窗口 originalRole=ADMIN）在管理总台创建 → 内置；
   *     代理商/服务商视角下其他身份（拥有者/授权成员）创建 → 自定义。与岗位自身 orgType 无关。
   */
  async createPost(actor: JwtUser, dto: {
    name: string; orgType: OrgType; dataScope?: string; remark?: string;
  }) {
    const name = (dto.name ?? '').toString().trim();
    if (!name) throw new BadRequestException('岗位名称必填');
    if (!['PROVIDER', 'AGENT', 'CONSOLE'].includes(dto.orgType)) throw new BadRequestException('组织层不合法');
    // 🔴 分层新建门禁：按 JWT 身份校验有权创建该层岗位（不信任前端 orgType），越层 403
    this.assertPostLayerManager(actor, dto.orgType);
    const dataScope = (dto.dataScope ?? 'self').toString().trim() || 'self';
    if (!validDataScope(dto.orgType, dataScope)) throw new BadRequestException(`数据范围不合法：${dataScope}`);
    // 🔴 岗位编码隐式生成：PROVIDER 层代号为 SP，其余原样；与 seedPosts 的 `{层}::{角色}` 规则一致。
    const tag = dto.orgType === 'PROVIDER' ? 'SP' : dto.orgType;
    const code = `${tag}::${name}`;
    // 🔴 来源判定：只看创建者是否为超级管理员，与组织层（orgType）无关。
    const isSuperAdmin = actor?.originalRole === 'ADMIN' || actor?.role === 'ADMIN';
    try {
      const row = await this.prisma.orgPost.create({
        data: {
          code, name, orgType: dto.orgType,
          perms: [], dataScope,
          builtin: isSuperAdmin, status: 'ACTIVE', remark: dto.remark ?? null,
        },
      });
      await this.audit.log({
        actor, action: 'ORG_POST_CREATE', targetType: 'ORG_POST', targetId: row.id,
        after: { code, name, orgType: dto.orgType, dataScope, builtin: isSuperAdmin },
      });
      return row;
    } catch (e: any) {
      if (e?.code === 'P2002') throw new ConflictException('岗位名称在当前组织层已存在（编码由名称自动生成）');
      throw e;
    }
  }

  /** 更新岗位（内置岗位不可改 code；status/name/dataScope 可改；权限不再由岗位承载）
   *  🔴 v1.6：排序字段已移除，updatePost 不再接受/写入 sort。 */
  async updatePost(actor: JwtUser, id: string, dto: {
    name?: string; status?: string; dataScope?: string; remark?: string;
  }) {
    const cur = await this.prisma.orgPost.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('岗位不存在');
    const data: any = {};
    if (dto.name !== undefined) data.name = (dto.name ?? '').trim() || cur.name;
    if (dto.status !== undefined) {
      if (!['ACTIVE', 'DISABLED'].includes(dto.status)) throw new BadRequestException('岗位状态不合法');
      data.status = dto.status;
    }
    if (dto.dataScope !== undefined) {
      if (!validDataScope(cur.orgType as OrgType, dto.dataScope)) throw new BadRequestException('数据范围不合法');
      data.dataScope = dto.dataScope;
    }
    if (dto.remark !== undefined) data.remark = dto.remark ?? null;
    const row = await this.prisma.orgPost.update({ where: { id }, data });
    await this.audit.log({
      actor, action: 'ORG_POST_UPDATE', targetType: 'ORG_POST', targetId: id,
      before: { name: cur.name, status: cur.status },
      after: { name: row.name, status: row.status },
    });
    return row;
  }

  /** 删除岗位（内置岗位不可删除，只能停用） */
  async deletePost(actor: JwtUser, id: string) {
    const cur = await this.prisma.orgPost.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('岗位不存在');
    if (cur.builtin) throw new BadRequestException('内置岗位不可删除，仅可停用');
    // 检查是否有成员正在使用该岗位
    const used = await this.prisma.orgStaff.count({ where: { staffRole: cur.name } });
    if (used > 0) throw new ConflictException(`仍有 ${used} 名成员使用该岗位，不可删除`);
    await this.prisma.orgPost.delete({ where: { id } });
    await this.audit.log({
      actor, action: 'ORG_POST_DELETE', targetType: 'ORG_POST', targetId: id,
      before: { code: cur.code, name: cur.name },
    });
    return { ok: true };
  }

  /* ══════════════════ 阶段三：角色模板 ══════════════════ */

  /** 模板列表（组织级读收窄：下层仅可见本组织；ADMIN 可跨组织） */
  async listTemplates(actor: JwtUser, orgType?: string, orgId?: string, status?: string) {
    const where: any = {};
    if (orgType) where.orgType = orgType;
    // 🔴 组织级读收窄：非 ADMIN 强制锁定到自身 orgId（请求了别的组织则 403）
    if (orgType) {
      const scoped = this.scopeReadOrg(actor, orgType, orgId);
      if (scoped) where.orgId = scoped;
    } else if (orgId) {
      // 缺 orgType 时无法判定层，为防越权：非 ADMIN 直接拒绝
      const isAdmin = actor?.originalRole === 'ADMIN' || actor?.role === 'ADMIN';
      if (!isAdmin) throw new ForbiddenException('按组织查询模板需同时提供组织层 orgType');
      where.orgId = orgId;
    }
    if (status && status !== 'ALL') where.status = status;
    return this.prisma.staffRoleTemplate.findMany({ where, orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }] });
  }

  /**
   * 校验模板内容（红线闸门）：与授权闸门同口径的 core 纯函数校验。
   * 🔴 角色管理 v2：岗位已移出角色链路，模板只承载「权限子集 + 数据范围」；
   *    返回规范化后的 { perms, dataScope }。
   */
  private validateTemplate(orgType: OrgType, perms: string[], dataScope: string) {
    const chk = checkFuncPerms(orgType, perms);
    if (!chk.ok) throw new BadRequestException(`模板权限越权：${chk.illegal.join('、')}（含红线禁止项）`);
    if (!chk.value.length) throw new BadRequestException('模板功能权限不能为空');
    // 🔴 模板层两档特殊值：`custom` 仅承载权限树；`all` 表示当前层级全部可用数据权限，
    //    二者都不进 core 运行时白名单（避免员工/岗位下拉出现越层选项）；
    //    授予成员时统一由 templateScopeToMemberScope 收窄（all→本层、custom→self，fail-closed）。
    if (dataScope !== 'custom' && dataScope !== 'all' && !validDataScope(orgType, dataScope)) {
      throw new BadRequestException(`数据范围不合法：${dataScope}`);
    }
    return { perms: [...new Set(chk.value)], dataScope };
  }

  /** 新建模板（过红线闸门；isDefault 全局互斥：角色列表至多一个默认） */
  async createTemplate(actor: JwtUser, dto: {
    orgType: OrgType; orgId?: string | null; name: string;
    serviceType?: string | null; funcPerms: string[]; dataScope: string;
    isDefault?: boolean; status?: string; remark?: string;
  }) {
    const name = (dto.name ?? '').trim();
    if (!name) throw new BadRequestException('模板名称必填');
    if (!['PROVIDER', 'AGENT', 'CONSOLE'].includes(dto.orgType)) throw new BadRequestException('组织层不合法');
    // v2.1：表单状态滑块对新建同样生效（默认启用，显式停用则落库为 DISABLED）
    if (dto.status !== undefined && !['ACTIVE', 'DISABLED'].includes(dto.status)) {
      throw new BadRequestException('模板状态不合法');
    }
    // 🔴 组织归属门禁（v1.2）：平台预置模板（orgId 为空）仅 ADMIN 可建，其余锁定到操作者组织
    if (dto.orgId) this.assertOrgManager(actor, dto.orgType, dto.orgId);
    else if (actor?.role !== 'ADMIN' && actor?.originalRole !== 'ADMIN') {
      throw new ForbiddenException('仅平台管理员可创建全局预置模板');
    }
    // 🔴 应用级同名校验：PostgreSQL 的 unique 索引对 orgId=NULL（平台预置模板）不生效，
    //    必须在此显式校验，否则平台上可存在多条同名预置模板（R-A 模板治理）。
    const dupName = await this.prisma.staffRoleTemplate.findFirst({
      where: { orgType: dto.orgType, orgId: dto.orgId ?? null, name },
      select: { id: true },
    });
    if (dupName) throw new ConflictException('该组织下模板名称已存在');
    // 🔴 「权限域」下拉已从角色表单移除：dataScope 缺失时按最小范围 self 兜底，
    //    权限范围统一由 funcPerms（红线树）承载；存量模板仍保留其原值。
    const v = this.validateTemplate(dto.orgType, dto.funcPerms ?? [], dto.dataScope ?? 'self');
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        if (dto.isDefault) {
          // 🔴 v2：整个角色列表只允许一个默认角色（跨组织层互斥）
          await tx.staffRoleTemplate.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
        }
        return tx.staffRoleTemplate.create({
          data: {
            orgType: dto.orgType, orgId: dto.orgId ?? null, name,
            // DB 列保留兼容存量数据；岗位已不参与角色链路，新建恒空串
            staffRole: '',
            serviceType: dto.orgType === 'PROVIDER' ? (dto.serviceType ?? null) : null,
            funcPerms: v.perms, dataScope: v.dataScope,
            isDefault: !!dto.isDefault, status: dto.status === 'DISABLED' ? 'DISABLED' : 'ACTIVE', remark: dto.remark ?? null,
          },
        });
      });
      await this.audit.log({
        actor, action: 'ROLE_TEMPLATE_CREATE', targetType: 'ROLE_TEMPLATE', targetId: row.id,
        after: { name, orgType: dto.orgType, perms: v.perms, dataScope: v.dataScope },
      });
      return row;
    } catch (e: any) {
      if (e?.code === 'P2002') throw new ConflictException('该组织下模板名称已存在');
      throw e;
    }
  }

  /** 更新模板（过红线闸门；v2.3：编辑态组织层可改，源层与目标层双重门禁） */
  async updateTemplate(actor: JwtUser, id: string, dto: {
    name?: string; orgType?: string; orgId?: string | null; serviceType?: string | null; funcPerms?: string[];
    dataScope?: string; isDefault?: boolean; status?: string; remark?: string;
  }) {
    const cur = await this.prisma.staffRoleTemplate.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('模板不存在');
    const isAdmin = actor?.originalRole === 'ADMIN' || actor?.role === 'ADMIN';
    // 🔴 组织归属门禁：以库中记录的 orgType/orgId 为准，不信任前端入参
    if (cur.orgId) this.assertOrgManager(actor, cur.orgType, cur.orgId);
    else if (!isAdmin) throw new ForbiddenException('仅平台管理员可修改全局预置模板');

    const orgType = dto.orgType ?? cur.orgType;
    if (!['PROVIDER', 'AGENT', 'CONSOLE'].includes(orgType)) throw new BadRequestException('组织层不合法');
    // 表单无 orgId 控件：未显式传则沿用库中归属；跨层时按目标层再过一次写门禁，禁止借改层越权。
    const orgId = dto.orgId !== undefined ? dto.orgId : cur.orgId;
    const layerChanged = orgType !== cur.orgType;
    if (layerChanged) {
      if (orgId) this.assertOrgManager(actor, orgType, orgId);
      else if (!isAdmin) throw new ForbiddenException('仅平台管理员可跨组织层修改全局预置模板');
    }
    const name = dto.name !== undefined ? (dto.name ?? '').trim() || cur.name : cur.name;
    if (layerChanged || name !== cur.name) {
      const dup = await this.prisma.staffRoleTemplate.findFirst({
        where: { orgType, orgId: orgId ?? null, name }, select: { id: true },
      });
      if (dup && dup.id !== id) throw new ConflictException('该组织下模板名称已存在');
    }

    const perms = dto.funcPerms ?? cur.funcPerms;
    const scope = dto.dataScope ?? cur.dataScope;
    const v = this.validateTemplate(orgType as OrgType, perms, scope);
    // 🔴 岗位不参与角色链路：不接收、不回写 staffRole（存量列值原样保留）
    const data: any = { orgType, orgId: orgId ?? null, funcPerms: v.perms, dataScope: v.dataScope };
    data.name = name;
    if (dto.serviceType !== undefined) data.serviceType = orgType === 'PROVIDER' ? (dto.serviceType ?? null) : null;
    else if (layerChanged && orgType !== 'PROVIDER') data.serviceType = null;
    if (dto.status !== undefined) {
      if (!['ACTIVE', 'DISABLED'].includes(dto.status)) throw new BadRequestException('模板状态不合法');
      data.status = dto.status;
    }
    if (dto.remark !== undefined) data.remark = dto.remark ?? null;
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        if (dto.isDefault) {
          // 🔴 v2：整个角色列表只允许一个默认角色（跨组织层互斥）
          await tx.staffRoleTemplate.updateMany({
            where: { isDefault: true, id: { not: id } },
            data: { isDefault: false },
          });
          data.isDefault = true;
        } else if (dto.isDefault === false) {
          data.isDefault = false;
        }
        return tx.staffRoleTemplate.update({ where: { id }, data });
      });
      await this.audit.log({
        actor, action: 'ROLE_TEMPLATE_UPDATE', targetType: 'ROLE_TEMPLATE', targetId: id,
        before: { name: cur.name, orgType: cur.orgType, orgId: cur.orgId, perms: cur.funcPerms },
        after: { name: row.name, orgType: row.orgType, orgId: row.orgId, perms: row.funcPerms },
      });
      return row;
    } catch (e: any) {
      if (e?.code === 'P2002') throw new ConflictException('该组织下模板名称已存在');
      throw e;
    }
  }

  /** 删除模板（被 OrgStaff.templateId 引用时提示；不做物理删除清理，保留引用留痕） */
  async deleteTemplate(actor: JwtUser, id: string) {
    const cur = await this.prisma.staffRoleTemplate.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('模板不存在');
    if (cur.orgId) this.assertOrgManager(actor, cur.orgType, cur.orgId);
    else if (actor?.role !== 'ADMIN' && actor?.originalRole !== 'ADMIN') {
      throw new ForbiddenException('仅平台管理员可删除全局预置模板');
    }
    const used = await this.prisma.orgStaff.count({ where: { templateId: id } });
    if (used > 0) throw new ConflictException(`已有 ${used} 名成员的最近授权引用该模板，建议停用而非删除`);
    await this.prisma.staffRoleTemplate.delete({ where: { id } });
    await this.audit.log({
      actor, action: 'ROLE_TEMPLATE_DELETE', targetType: 'ROLE_TEMPLATE', targetId: id,
      before: { name: cur.name },
    });
    return { ok: true };
  }

  /** 取某组织的默认模板（acceptJoin 自动预填用） */
  async defaultTemplateOf(orgType: OrgType, orgId: string | null, serviceType?: string | null) {
    return this.prisma.staffRoleTemplate.findFirst({
      where: {
        orgType, status: 'ACTIVE', isDefault: true,
        OR: [{ orgId }, { orgId: null }],
        ...(orgType === 'PROVIDER' && serviceType ? { OR: [{ serviceType }, { serviceType: null }] } : {}),
      },
      orderBy: [{ orgId: 'desc' }, { createdAt: 'desc' }],
    });
  }

  /**
   * 批量授予（阶段三）：按模板把岗位/权限/数据范围授予多名成员。
   * 🔴 逐条走 authorization.command.grant（resolve → 事务写 + 审计 + 幂等），
   *    不绕过闸门直连 update；单条失败不阻断其余，逐条回报结果。
   */
  async batchGrant(actor: JwtUser, orgType: OrgType, orgId: string, staffIds: string[], templateId: string) {
    // 🔴 组织归属门禁：批量授予是高危写操作，必须先验证操作者可管理目标组织
    this.assertOrgManager(actor, orgType, orgId);
    const tpl = await this.prisma.staffRoleTemplate.findFirst({ where: { id: templateId, status: 'ACTIVE' } });
    if (!tpl) throw new NotFoundException('模板不存在或已停用');
    if (tpl.orgType !== orgType) throw new BadRequestException('模板与当前组织层不匹配');
    const ids = Array.from(new Set(staffIds.filter((x) => typeof x === 'string' && x))).slice(0, 200);
    if (!ids.length) throw new BadRequestException('请选择要授予的成员');

    const results: Array<{ staffId: string; ok: boolean; name?: string; error?: string }> = [];
    for (const sid of ids) {
      const member = await this.prisma.orgStaff.findFirst({
        where: { id: sid, orgType, orgId }, select: { name: true, staffRole: true },
      });
      if (!member) { results.push({ staffId: sid, ok: false, error: '成员不存在或无权操作' }); continue; }
      try {
        const r = await this.authorization.grant(actor, orgType, orgId, sid, {
          // 🔴 v2：岗位归成员档案，角色模板只授权限；沿用成员当前岗位过授权闸门。
          //    模板 `all`=本层全部（AGENT→agent / PROVIDER→provider），`custom` 收窄 self。
          staffRole: member.staffRole, funcPerms: tpl.funcPerms,
          dataScope: templateScopeToMemberScope(orgType, tpl.dataScope),
          serviceType: tpl.serviceType ?? undefined,
          idempotencyKey: `BATCH_GRANT:${templateId}:${sid}`,
        });
        // 记录本次使用的模板（审计留痕，不落 grantState）
        await this.prisma.orgStaff.update({ where: { id: sid }, data: { templateId } });
        results.push({ staffId: sid, ok: true, name: member.name });
      } catch (e: any) {
        results.push({ staffId: sid, ok: false, name: member.name, error: e?.message ?? '授权失败' });
      }
    }
    const succeeded = results.filter((r) => r.ok).length;
    return { total: ids.length, succeeded, failed: ids.length - succeeded, results };
  }

  /* ══════════════════ 阶段四：组织部门树 ══════════════════ */

  async listDepts(actor: JwtUser, orgType: string, orgId: string) {
    // 🔴 组织级读收窄
    const scoped = this.scopeReadOrg(actor, orgType, orgId);
    return this.prisma.orgDept.findMany({
      where: { orgType, orgId: scoped ?? orgId },
      orderBy: [{ orderNum: 'asc' }, { name: 'asc' }],
    });
  }

  /**
   * 全平台部门树一次性取数（v2.2 性能优化，ADMIN-only 由 controller RolesGuard 守）。
   * 🔴 原实现前端要 1 次 agents + 1 次 users + N 次 depts（严格模式下翻倍），
   *    且 /admin/agents 内部逐条 enrichNamePath+enrichMetrics 再打 ~3N 条 SQL；
   *    这里改为 4 条批量查询并行，只取平台树真正用到的字段，区域名称由前端用 code 链自行解析。
   *    区域只回传相关省份（level=1 + 代理商/服务商涉及省份），不下发 3351 行全量。
   */
  async platformTreeData() {
    const [agents, providers, depts, regions] = await Promise.all([
      this.prisma.user.findMany({
        where: { role: 'AGENT' },
        select: { id: true, nickname: true, realName: true, phone: true, status: true, regionPath: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.user.findMany({
        where: { role: 'SERVICE_PROVIDER' },
        select: { id: true, nickname: true, realName: true, phone: true, status: true, regionPath: true, agentId: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.orgDept.findMany({
        where: { orgType: 'AGENT' },
        select: { id: true, orgId: true, parentId: true, name: true, orderNum: true, leader: true, phone: true, status: true, createdAt: true },
        orderBy: [{ orderNum: 'asc' }, { name: 'asc' }],
      }),
      this.prisma.region.findMany({
        select: { code: true, name: true, level: true, parentId: true, regionPath: true },
      }),
    ]);

    const involvedProvinces = new Set<string>();
    for (const u of [...agents, ...providers]) {
      const province = (u.regionPath ?? '').split('/').filter(Boolean)[0];
      if (province) involvedProvinces.add(province);
    }
    const regionRows = regions.filter((r) => {
      const province = (r.regionPath ?? r.code).split('/').filter(Boolean)[0];
      return r.level === 1 || involvedProvinces.has(province);
    });
    return { agents, providers, depts, regions: regionRows };
  }

  /** 部门管理字段校验（标准化开发文档 v1.1 §8）：负责人姓名 / 电话 / 邮箱 / 备注。
   *  🔴 userId 不落库：负责人选中态的 userId 仅前端持有供邮箱联动，部门表无此列、DTO 不接收。 */
  private normalizeDeptProfile(dto: { leader?: string | null; phone?: string | null; email?: string | null; remark?: string | null }) {
    const clean = (v: unknown, max: number): string | null => {
      if (v === undefined || v === null) return null;
      const s = String(v).trim();
      if (!s) return null;
      if (s.length > max) throw new BadRequestException(`字段长度不能超过 ${max} 个字符`);
      return s;
    };
    const leader = clean(dto.leader, 50);
    const phone = clean(dto.phone, 20);
    const email = clean(dto.email, 100);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('部门邮箱格式不正确');
    const remark = clean(dto.remark, 500);
    return { leader, phone, email, remark };
  }

  async createDept(actor: JwtUser, dto: {
    orgType: string; orgId: string; parentId?: string | null; name: string; orderNum?: number;
    leaderStaffId?: string | null; leader?: string | null; phone?: string | null; email?: string | null; remark?: string | null;
  }) {
    const name = (dto.name ?? '').trim();
    if (!name) throw new BadRequestException('部门名称必填');
    if (name.length > 50) throw new BadRequestException('部门名称长度不能超过 50 个字符');
    // 🔴 组织归属门禁
    this.assertOrgManager(actor, dto.orgType, dto.orgId);
    // 计算 ancestors
    let ancestors = '';
    if (dto.parentId) {
      const parent = await this.prisma.orgDept.findFirst({ where: { id: dto.parentId, orgType: dto.orgType, orgId: dto.orgId } });
      if (!parent) throw new NotFoundException('上级部门不存在');
      ancestors = parent.ancestors ? `${parent.ancestors},${parent.id}` : parent.id;
    }
    const profile = this.normalizeDeptProfile(dto);
    try {
      const row = await this.prisma.orgDept.create({
        data: {
          orgType: dto.orgType, orgId: dto.orgId, parentId: dto.parentId ?? null,
          ancestors, name, orderNum: dto.orderNum ?? 0, leaderStaffId: dto.leaderStaffId ?? null,
          ...profile,
          status: 'ACTIVE',
        },
      });
      await this.audit.log({
        actor, action: 'ORG_DEPT_CREATE', targetType: 'ORG_DEPT', targetId: row.id,
        after: { name, orgType: dto.orgType, orgId: dto.orgId, parentId: dto.parentId, ancestors, ...profile },
      });
      return row;
    } catch (e: any) {
      if (e?.code === 'P2002') throw new ConflictException('同级部门名称已存在');
      throw e;
    }
  }

  async updateDept(actor: JwtUser, id: string, dto: {
    name?: string; orderNum?: number; parentId?: string | null; leaderStaffId?: string | null;
    leader?: string | null; phone?: string | null; email?: string | null; remark?: string | null; status?: string;
  }) {
    const cur = await this.prisma.orgDept.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('部门不存在');
    this.assertOrgManager(actor, cur.orgType, cur.orgId);
    const data: any = {};
    if (dto.name !== undefined) {
      const n = (dto.name ?? '').trim();
      if (!n) throw new BadRequestException('部门名称必填');
      if (n.length > 50) throw new BadRequestException('部门名称长度不能超过 50 个字符');
      data.name = n;
    }
    if (dto.orderNum !== undefined) data.orderNum = Number(dto.orderNum) || 0;
    if (dto.leaderStaffId !== undefined) data.leaderStaffId = dto.leaderStaffId ?? null;
    // 负责人/电话/邮箱/备注：白名单写入 + 格式校验（userId 不落库）
    if (dto.leader !== undefined || dto.phone !== undefined || dto.email !== undefined || dto.remark !== undefined) {
      const profile = this.normalizeDeptProfile({
        leader: dto.leader !== undefined ? dto.leader : cur.leader,
        phone: dto.phone !== undefined ? dto.phone : cur.phone,
        email: dto.email !== undefined ? dto.email : cur.email,
        remark: dto.remark !== undefined ? dto.remark : cur.remark,
      });
      Object.assign(data, profile);
    }
    if (dto.status !== undefined) {
      if (!['ACTIVE', 'DISABLED'].includes(dto.status)) throw new BadRequestException('部门状态不合法');
      data.status = dto.status;
    }
    // 🔴 上级部门变更 + 防环：新父不得为自身或自身子孙（按 ancestors 前缀判定）
    if (dto.parentId !== undefined && dto.parentId !== cur.parentId) {
      let ancestors = '';
      if (dto.parentId) {
        if (dto.parentId === id) throw new BadRequestException('上级部门不能是自己');
        const parent = await this.prisma.orgDept.findFirst({
          where: { id: dto.parentId, orgType: cur.orgType, orgId: cur.orgId },
        });
        if (!parent) throw new NotFoundException('上级部门不存在');
        // 自身子孙判定：父的 ancestors 路径含自身 id → 会把自身挂到后代下，形成环
        const parentPath = parent.ancestors ? `${parent.ancestors},${parent.id}` : parent.id;
        if (parentPath.split(',').includes(id)) throw new BadRequestException('上级部门不能是自己的下级部门');
        ancestors = parentPath;
      }
      data.parentId = dto.parentId ?? null;
      data.ancestors = ancestors;
      // 若改了父，需级联刷新所有子孙的 ancestors（保持 dept/deptAndBelow 真源一致）
      const descendants = await this.prisma.orgDept.findMany({
        where: { orgType: cur.orgType, orgId: cur.orgId, ancestors: { contains: id } },
      });
      const oldPrefix = cur.ancestors ? `${cur.ancestors},${cur.id}` : cur.id;
      const newPrefix = ancestors ? `${ancestors},${id}` : id;
      for (const d of descendants) {
        await this.prisma.orgDept.update({
          where: { id: d.id },
          data: { ancestors: d.ancestors.startsWith(oldPrefix) ? newPrefix + d.ancestors.slice(oldPrefix.length) : d.ancestors },
        });
      }
    }
    const row = await this.prisma.orgDept.update({ where: { id }, data });
    await this.audit.log({
      actor, action: 'ORG_DEPT_UPDATE', targetType: 'ORG_DEPT', targetId: id,
      before: { name: cur.name, status: cur.status, parentId: cur.parentId },
      after: { name: row.name, status: row.status, parentId: row.parentId, leader: row.leader, phone: row.phone, email: row.email, remark: row.remark },
    });
    return row;
  }

  /**
   * 部门同级拖拽排序（标准化开发文档 v1.3 §7.7）
   * 🔴 仅批量更新 orderNum，不改 parentId/ancestors——跨级调整统一走编辑表单（复用防环+子孙级联）。
   * 🔴 校验：assertOrgManager 写门禁 + 全部同组织 + 全部同级（parentId 一致）+ orderNum 非负整数。
   */
  async reorderDepts(actor: JwtUser, dto: {
    orgType: string; orgId: string; items: { id: string; orderNum: number }[];
  }) {
    this.assertOrgManager(actor, dto.orgType, dto.orgId);
    const items = Array.isArray(dto.items) ? dto.items : [];
    if (!items.length) throw new BadRequestException('排序项不能为空');
    const ids = items.map((i) => String(i.id));
    if (new Set(ids).size !== ids.length) throw new BadRequestException('排序项存在重复部门');
    const rows = await this.prisma.orgDept.findMany({ where: { id: { in: ids } } });
    if (rows.length !== ids.length) throw new BadRequestException('部分部门不存在');
    if (rows.some((r) => r.orgType !== dto.orgType || r.orgId !== dto.orgId)) {
      throw new BadRequestException('排序项存在跨组织部门');
    }
    const firstParent = rows[0].parentId ?? null;
    if (rows.some((r) => (r.parentId ?? null) !== firstParent)) {
      throw new BadRequestException('仅支持同一上级下的同级排序');
    }
    const byId = new Map(rows.map((r) => [r.id, r]));
    const normalized = items.map((i) => {
      const n = Number(i.orderNum);
      if (!Number.isInteger(n) || n < 0) throw new BadRequestException('排序值必须为非负整数');
      return { id: String(i.id), orderNum: n };
    });
    const before = normalized.map((i) => ({ id: i.id, orderNum: byId.get(i.id)!.orderNum }));
    await this.prisma.$transaction(
      normalized.map((i) => this.prisma.orgDept.update({ where: { id: i.id }, data: { orderNum: i.orderNum } })),
    );
    await this.audit.log({
      actor, action: 'ORG_DEPT_REORDER', targetType: 'ORG_DEPT', targetId: dto.orgId,
      before: { items: before },
      after: { items: normalized, orgType: dto.orgType, orgId: dto.orgId, parentId: firstParent },
    });
    return { total: normalized.length };
  }

  /**
   * 员工候选（部门管理 · 负责人/联系电话组合框 + 邮箱联动，标准化开发文档 v1.1 §6.3）
   * 返回 { name, userId, email, phone, orgType, orgId }，姓名/手机号源 OrgStaff.name/phone，邮箱源 OrgStaff.userId → User.email。
   * 🔴 D1-a 可见范围（fail-closed）：
   *   - ADMIN（含 originalRole）：可见三端（CONSOLE/PROVIDER/AGENT）全部有效员工；
   *   - 下层（拥有者 / GRANTED 成员）：仅本组织（orgType + orgId），经 scopeReadOrg 收窄。
   * 🔴 phone 为部门表单「联系电话」组合框下拉候选业务字段（与姓名同源 OrgStaff）；仍禁返回 funcPerms 等权限字段。
   */
  async staffCandidates(actor: JwtUser, orgType?: string, orgId?: string) {
    const isAdmin = actor?.originalRole === 'ADMIN' || actor?.role === 'ADMIN';
    let where: any;
    if (isAdmin) {
      // 总台：可按请求 orgType/orgId 进一步收窄（可选）；未给则全平台
      where = { accountStatus: 'ACTIVE' };
      if (orgType) where.orgType = orgType;
      if (orgId) where.orgId = orgId;
    } else {
      // 下层：强制按自身组织锁定（复用 scopeReadOrg 的收窄语义，拒绝跨组织请求）
      const resolvedType = orgType ?? (actor?.role === 'AGENT' || actor?.originalRole === 'AGENT' ? 'AGENT' : 'PROVIDER');
      const scopedId = this.scopeReadOrg(actor, resolvedType, orgId);
      where = { orgType: resolvedType, orgId: scopedId, accountStatus: 'ACTIVE' };
    }
    const rows = await this.prisma.orgStaff.findMany({
      where,
      select: { name: true, userId: true, phone: true, orgType: true, orgId: true },
      orderBy: { name: 'asc' },
    });
    // userId → email：批量查 User，仅取 email 非空者；userId 为空（纯通讯录项）则 email=null
    const userIds = Array.from(new Set(rows.map((r) => r.userId).filter(Boolean) as string[]));
    const users = userIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, email: true } })
      : [];
    const emailById = new Map(users.map((u) => [u.id, u.email ?? null]));
    // 同名去重（跨组织同名保留多条以便区分归属；前端 label 展示组织）
    return rows.map((r) => ({
      name: r.name,
      userId: r.userId ?? null,
      email: r.userId ? emailById.get(r.userId) ?? null : null,
      phone: r.phone ?? '',
      orgType: r.orgType,
      orgId: r.orgId,
    }));
  }

  /**
   * 部门表单「上级部门」树组织上下文（三视角统一，2026-11-26）。
   * 返回：
   *  - orgName：当前组织昵称（二级虚拟节点文案）。CONSOLE 固定「庆柬云」；AGENT=代理商自己；PROVIDER=服务商自己。
   *  - agentId / agentName：服务商所属代理商（保留兼容；v2.8 起二级改用 orgName=服务商自己昵称）。
   * 🔴 下层按 JWT scopeReadOrg 强制收窄，越权 orgId 直接拒绝；昵称只取收窄后的本组织账号。
   */
  async deptOrgContext(actor: JwtUser, orgType?: string, orgId?: string) {
    const isAdmin = actor?.originalRole === 'ADMIN' || actor?.role === 'ADMIN';
    let resolvedType: string;
    let scopedId: string | null | undefined;
    if (isAdmin) {
      resolvedType = orgType ?? 'CONSOLE';
      scopedId = orgId;
    } else {
      resolvedType = orgType ?? (actor?.role === 'AGENT' || actor?.originalRole === 'AGENT' ? 'AGENT' : 'PROVIDER');
      scopedId = this.scopeReadOrg(actor, resolvedType, orgId);
    }
    const base = {
      orgType: resolvedType, orgId: scopedId ?? null,
      orgName: null as string | null,
      agentId: null as string | null, agentName: null as string | null,
    };
    // 总台：二级虚拟节点固定「庆柬云」（orgId=console 非用户账号，无需查库）
    if (resolvedType === 'CONSOLE') {
      return { ...base, orgName: '庆柬云' };
    }
    if (!scopedId) return base;
    // 代理商 / 服务商：昵称取当前组织账号（scope 已收窄，杜绝越权读到他人昵称）
    const org = await this.prisma.user.findUnique({
      where: { id: scopedId }, select: { nickname: true, realName: true, phone: true, agentId: true },
    });
    const orgName = org?.nickname || org?.realName || org?.phone || null;
    if (resolvedType !== 'PROVIDER' || !org?.agentId) {
      return { ...base, orgName };
    }
    const agent = await this.prisma.user.findUnique({
      where: { id: org.agentId }, select: { nickname: true, realName: true, phone: true },
    });
    return {
      ...base,
      orgName,
      agentId: org.agentId,
      agentName: agent?.nickname || agent?.realName || agent?.phone || null,
    };
  }

  /** 删除部门：有子部门或成员引用则拒绝（D6 决策） */
  async deleteDept(actor: JwtUser, id: string) {
    const cur = await this.prisma.orgDept.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('部门不存在');
    this.assertOrgManager(actor, cur.orgType, cur.orgId);
    const childCount = await this.prisma.orgDept.count({ where: { parentId: id } });
    if (childCount > 0) throw new ConflictException(`存在 ${childCount} 个子部门，请先删除子部门`);
    const memberCount = await this.prisma.orgStaff.count({ where: { deptId: id } });
    if (memberCount > 0) throw new ConflictException(`仍有 ${memberCount} 名成员归属该部门，请先调岗`);
    await this.prisma.orgDept.delete({ where: { id } });
    await this.audit.log({
      actor, action: 'ORG_DEPT_DELETE', targetType: 'ORG_DEPT', targetId: id,
      before: { name: cur.name },
    });
    return { ok: true };
  }
}
