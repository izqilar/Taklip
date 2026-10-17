import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  HttpException,
  InternalServerErrorException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { GuestListService } from '../guest-list/guest-list.service';
import { InvitationService } from '../invitation/invitation.service';
import type { JwtUser } from '../common/types/jwt-user';
import type { ElementBindings } from '@h5design/core';

/** 合法成员类型（圈层维度） */
const MEMBER_TYPES = ['CLIENT', 'GUEST_LIST', 'BATCH_PROJECT'] as const;
type MemberType = (typeof MEMBER_TYPES)[number];

/**
 * 服务商营销分组服务（2026-10-12，规范 §营销分组）
 *
 * 分组是服务商「圈层运营」的维度载体，可把客户(CLIENT) / 名单(GUEST_LIST) /
 * 批量请柬项目(BATCH_PROJECT) 圈进同一个分组做统一触达。
 *
 * 归属口径（2026-10-17 缺陷 2 修复）：providerId = 数据作用域 orgId，
 * 与名单/项目侧同一把尺（guestLists.resolveScope）：
 *  - SP 主账号：orgId = 自身 User.id；
 *  - SP 员工（role='USER' + staff[PROVIDER]）：orgId = 雇佣组织 id；
 *  - ADMIN 监督窗口携带 subject：显式以 ORG 归属锁定被视察 SP（orgId = subject）。
 */
@Injectable()
export class MarketingGroupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly guestLists: GuestListService,
    private readonly invitation: InvitationService,
  ) {}

  /**
   * 作用域解析（2026-10-17 修复缺陷 2）：原 resolveProviderId 只做
   * `subject && role==='ADMIN' ? subject : user.id`，SP 员工会把自己的
   * user.id 当 orgId，与雇佣组织的名单/项目（orgId=雇佣组织 id）永久失配。
   * 现委托 guestLists.resolveScope（guest-list.service.ts:94）统一解析；
   * ADMIN 带 subject 时显式传 ownerType='ORG'，使 orgId 锁定为被视察 SP
   * （resolveScope 对缺省 ownerType 走 SELF 分支，ADMIN 的 orgId 会恒为 null）。
   */
  resolveOrgId(user: JwtUser, subject?: string): string {
    const scope = this.guestLists.resolveScope(
      user,
      user.role === 'ADMIN' && subject ? 'ORG' : undefined,
      undefined,
      subject,
    );
    if (!scope.orgId) {
      throw new ForbiddenException({ code: 'FORBIDDEN_SCOPE', message: '无权访问营销分组（非服务商作用域）' });
    }
    return scope.orgId;
  }

  /** 分组列表（按 sortOrder 升序，附成员计数） */
  async list(providerId: string) {
    const rows = await this.prisma.marketingGroup.findMany({
      where: { providerId },
      orderBy: { sortOrder: 'asc' },
      include: { _count: { select: { members: true } } },
    });
    return rows.map((g) => ({
      id: g.id,
      name: g.name,
      description: g.description,
      scene: g.scene,
      sortOrder: g.sortOrder,
      memberCount: g._count.members,
      updatedAt: g.updatedAt,
    }));
  }

  /** 新建分组（name 非空校验） */
  async create(
    providerId: string,
    dto: { name?: string; description?: string | null; scene?: string | null; sortOrder?: number },
  ) {
    const name = dto.name?.trim();
    if (!name) {
      throw new BadRequestException({ code: 'INVALID_PARAMS', message: 'name 必填' });
    }
    return this.prisma.marketingGroup.create({
      data: {
        providerId,
        name,
        description: dto.description ?? null,
        scene: dto.scene ?? null,
        sortOrder: dto.sortOrder ?? 0,
      },
    });
  }

  /**
   * 分组详情：附成员，逐成员 best-effort 回填 label。
   * CLIENT→ProviderClient.name；GUEST_LIST→GuestList.name；
   * BATCH_PROJECT→`请柬项目 ${templateId}`（取不到回退 memberId）。
   */
  async get(providerId: string, id: string) {
    const group = await this.prisma.marketingGroup.findFirst({
      where: { id, providerId },
      include: { members: { orderBy: { sortOrder: 'asc' } } },
    });
    if (!group) throw new NotFoundException({ code: 'NOT_FOUND', message: '分组不存在' });
    const members = await this.resolveLabels(group.members);
    return { ...group, members };
  }

  /** 更新分组 */
  async update(
    providerId: string,
    id: string,
    dto: { name?: string; description?: string | null; scene?: string | null; sortOrder?: number },
  ) {
    const group = await this.prisma.marketingGroup.findFirst({
      where: { id, providerId },
      select: { id: true },
    });
    if (!group) throw new NotFoundException({ code: 'NOT_FOUND', message: '分组不存在' });
    return this.prisma.marketingGroup.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        ...(dto.scene !== undefined ? { scene: dto.scene } : {}),
        ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
      },
    });
  }

  /** 删除分组（成员级联） */
  async remove(providerId: string, id: string) {
    const group = await this.prisma.marketingGroup.findFirst({
      where: { id, providerId },
      select: { id: true },
    });
    if (!group) throw new NotFoundException({ code: 'NOT_FOUND', message: '分组不存在' });
    await this.prisma.marketingGroup.delete({ where: { id } });
    return { id };
  }

  /**
   * 批量添加成员（2026-10-17 修复缺陷 3）：写成员表之前校验三项——
   * ① 成员 id 真实存在；② 作用域自洽（CLIENT→providerId、GUEST_LIST/BATCH_PROJECT→orgId）；
   * ③ GuestList 未软删（deletedAt:null；ProviderClient/BatchRenderProject 模型无该字段，跳过）。
   * 校验不通过的成员剔除并在 skipped 中返回原因，不再写库（原实现对查不到的 id
   * 用 memberId 兜底写入，任意字符串均可入成员表）。
   * 存活成员逐条解析 label（同 get），createMany + skipDuplicates（postgres 支持）去重。
   */
  async addMembers(
    providerId: string,
    id: string,
    members: { memberType: string; memberId: string }[],
  ) {
    const group = await this.prisma.marketingGroup.findFirst({
      where: { id, providerId },
      select: { id: true },
    });
    if (!group) throw new NotFoundException({ code: 'NOT_FOUND', message: '分组不存在' });

    const valid = members.filter(
      (m) => m && MEMBER_TYPES.includes(m.memberType as MemberType) && m.memberId,
    );

    // 按类型聚合 memberId，批量查表：既回填 label，也作为存在性/作用域/软删校验
    const byType: Record<string, string[]> = {};
    for (const m of valid) {
      (byType[m.memberType] ??= []).push(m.memberId);
    }
    const maps: Record<string, Record<string, string>> = {};
    for (const [type, ids] of Object.entries(byType)) {
      const uniq = [...new Set(ids)];
      if (type === 'CLIENT') {
        const rows = await this.prisma.providerClient.findMany({
          where: { id: { in: uniq }, providerId },
          select: { id: true, name: true },
        });
        maps[type] = Object.fromEntries(rows.map((r) => [r.id, r.name]));
      } else if (type === 'GUEST_LIST') {
        const rows = await this.prisma.guestList.findMany({
          where: { id: { in: uniq }, orgId: providerId, deletedAt: null },
          select: { id: true, name: true },
        });
        maps[type] = Object.fromEntries(rows.map((r) => [r.id, r.name]));
      } else if (type === 'BATCH_PROJECT') {
        const rows = await this.prisma.batchRenderProject.findMany({
          where: { id: { in: uniq }, orgId: providerId },
          select: { id: true, templateId: true },
        });
        maps[type] = Object.fromEntries(rows.map((r) => [r.id, `请柬项目 ${r.templateId}`]));
      }
    }

    // maps 命中 = 存在 + 作用域自洽 +（名单）未软删；查不到的一律剔除，不写库
    const skipped: { memberType: string; memberId: string; reason: string }[] = [];
    const data: { groupId: string; memberType: string; memberId: string; label: string }[] = [];
    for (const m of valid) {
      const label = maps[m.memberType]?.[m.memberId];
      if (label === undefined) {
        skipped.push({
          memberType: m.memberType,
          memberId: m.memberId,
          reason: '成员不存在、已删除或不在当前服务商作用域',
        });
        continue;
      }
      data.push({ groupId: id, memberType: m.memberType, memberId: m.memberId, label });
    }
    if (data.length === 0) {
      return { count: 0, skipped };
    }
    const result = await this.prisma.marketingGroupMember.createMany({
      data,
      skipDuplicates: true,
    });
    return { count: result.count, skipped };
  }

  /** 批量移除成员 */
  async removeMembers(providerId: string, id: string, memberIds: string[]) {
    const group = await this.prisma.marketingGroup.findFirst({
      where: { id, providerId },
      select: { id: true },
    });
    if (!group) throw new NotFoundException({ code: 'NOT_FOUND', message: '分组不存在' });
    const result = await this.prisma.marketingGroupMember.deleteMany({
      where: { groupId: id, id: { in: memberIds } },
    });
    return { count: result.count };
  }

  /**
   * 按分组一键生成（策划文档 §3.2）：把分组内 GUEST_LIST 成员展开成一次批量请柬生成。
   *
   * 契约：POST /api/marketing-groups/:id/generate
   *   body { templateId, ownerType: 'ORG'|'CLIENT', clientId?, subject? }
   *   成功 200 { projectId, jobId, rendered, skippedLists, newCycle? }
   *
   * 执行顺序（写死，第 0 步是全方案最关键的一步）：
   * -1) ADMIN+subject 身份改写（effectiveUser，对标 invitation.controller.ts:50-56）：监督窗口下以被视察 SP 身份解析作用域；
   *  0) 已绑定项目：**归属预检（绑定模板）→ 请求模板归属校验 → 模板比对**（顺序不可颠倒：
   *     若模板已被删/转他人，先比对会走到「模板已变更」而掩盖「模板已失效」这个更严重的事实；
   *     且 setSelection 完全不看 templateId，跳过预检会静默用旧模板出图、不报错、不新建、不退额度）；
   *  1) 解析 scope（ownerType 由 body 显式声明，CLIENT 必须带 clientId）；
   *  2) 展开 GUEST_LIST 成员（作用域条件与 ownerType 一致；CLIENT/BATCH_PROJECT 成员本期不参与生成）；
   *  3) 跨名单取全部 recordId（并集去重）；
   *  4) createProject（仅首次，成功后立即写回分组）→ setSelection（全量并集）→ batchGenerate(PAID)；
   *  5) 下游错误形状全部转成人话（如 EMPTY_SELECTION → EMPTY_GROUP「请先添加成员」）。
   */
  async generate(
    user: JwtUser,
    id: string,
    body: { templateId?: string; ownerType?: string; clientId?: string; subject?: string },
  ) {
    // ── 参数校验 ──
    const templateId = body.templateId?.trim();
    if (!templateId) {
      throw new BadRequestException({ code: 'INVALID_PARAMS', message: '请选择请柬模板' });
    }
    const ownerType = body.ownerType;
    if (ownerType !== 'ORG' && ownerType !== 'CLIENT') {
      throw new BadRequestException({ code: 'INVALID_PARAMS', message: 'ownerType 须为 ORG 或 CLIENT' });
    }
    const clientId = body.clientId?.trim() || undefined;
    if (ownerType === 'CLIENT' && !clientId) {
      throw new BadRequestException({ code: 'INVALID_PARAMS', message: '代客生成必须指定客户（clientId）' });
    }

    // ── 身份改写（对标 invitation.controller.ts:50-56 的 effectiveUser 口径）──
    // ADMIN 在「用户视角」监督窗口代 SP 发起生成：必须把身份改写为被视察 SP，
    // 否则 resolveScope 的 userId 恒为 ADMIN 自身 → 模板归属校验
    // （Project.userId === scope.userId）与 createProject 的落主张全部错位，
    // 表现为恒 400 TEMPLATE_INVALID。resolveOrgId 内部对 ADMIN+subject 已显式
    // 走 ORG 锁定 orgId，不受本次改写影响。
    const effectiveUser: JwtUser =
      user.role === 'ADMIN' && body.subject ? { ...user, id: body.subject } : user;

    // ── 第 1 步：作用域 ──
    const orgId = this.resolveOrgId(effectiveUser, body.subject);
    const scope = this.guestLists.resolveScope(effectiveUser, ownerType, clientId, body.subject);

    // ── 分组归属（必须落在当前服务商作用域内）──
    const group = await this.prisma.marketingGroup.findFirst({
      where: { id, providerId: orgId },
      select: { id: true, projectId: true },
    });
    if (!group) throw new NotFoundException({ code: 'NOT_FOUND', message: '分组不存在' });

    // ── 第 0 步：已绑定项目的「归属预检 → 模板比对」（顺序不可颠倒）──
    let boundProject: { id: string; listId: string } | null = null;
    if (group.projectId) {
      let p;
      try {
        p = await this.invitation.mustGetProject(scope, group.projectId);
      } catch (err) {
        if (err instanceof NotFoundException) {
          throw new NotFoundException({ code: 'NOT_FOUND', message: '分组绑定的项目不存在或已无权访问' });
        }
        throw err;
      }
      // 归属预检①：绑定项目的模板（镜像 InvitationService.mustGetOwnedTemplate：Project.userId === scope.userId）。
      // 先校验归属再比对：模板被删/转他人时，若先比对会误报「模板已变更」，掩盖「模板已失效」。
      const boundTpl = await this.prisma.project.findFirst({
        where: { id: p.templateId, userId: scope.userId },
        select: { id: true },
      });
      if (!boundTpl) {
        throw new BadRequestException({ code: 'TEMPLATE_INVALID', message: '模板不存在或已失效' });
      }
      // 归属预检②：请求的模板（与 createProject 内部 mustGetOwnedTemplate 同口径，
      // 保证「请求的模板不存在/不属于本人」也走 TEMPLATE_INVALID 而非 TEMPLATE_CHANGED）
      const reqTpl = await this.prisma.project.findFirst({
        where: { id: templateId, userId: scope.userId },
        select: { id: true },
      });
      if (!reqTpl) {
        throw new BadRequestException({ code: 'TEMPLATE_INVALID', message: '模板不存在或已失效' });
      }
      // 模板比对：默认拒绝 + 提示新建分组，绝不静默沿用旧模板
      if (p.templateId !== templateId) {
        throw new BadRequestException({ code: 'TEMPLATE_CHANGED', message: '该分组已绑定其他模板，请新建分组' });
      }
      boundProject = { id: p.id, listId: p.listId };
    } else {
      // 未绑定：请求模板归属校验（createProject 内部也会校验，这里提前到人话错误码）
      const reqTpl = await this.prisma.project.findFirst({
        where: { id: templateId, userId: scope.userId },
        select: { id: true },
      });
      if (!reqTpl) {
        throw new BadRequestException({ code: 'TEMPLATE_INVALID', message: '模板不存在或已失效' });
      }
    }

    // ── 第 2 步：展开 GUEST_LIST 成员（CLIENT/BATCH_PROJECT 成员本期不参与生成）──
    const members = await this.prisma.marketingGroupMember.findMany({
      where: { groupId: id, memberType: 'GUEST_LIST' },
      select: { memberId: true, label: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    if (members.length === 0) {
      const total = await this.prisma.marketingGroupMember.count({ where: { groupId: id } });
      throw new BadRequestException({
        code: 'EMPTY_GROUP',
        message: total > 0 ? '当前分组无可生成的宾客名单' : '请先添加成员',
      });
    }
    // 作用域条件必须与 ownerType 一致（镜像 guest-list.service.ts listWhere）
    const listScope =
      scope.ownerType === 'CLIENT'
        ? { ownerType: 'CLIENT', orgId: scope.orgId, clientId: scope.clientId }
        : { ownerType: 'ORG', orgId: scope.orgId, clientId: null };

    const skippedLists: { id: string; name: string; reason: string }[] = [];
    const listIds: string[] = [];
    for (const m of members) {
      const list = await this.prisma.guestList.findFirst({
        where: { id: m.memberId, deletedAt: null, ...listScope },
        select: { id: true },
      });
      if (list) {
        listIds.push(m.memberId);
      } else {
        skippedLists.push({ id: m.memberId, name: m.label ?? m.memberId, reason: '名单不在所选作用域或已删除' });
      }
    }
    const uniqueListIds = [...new Set(listIds)];
    if (uniqueListIds.length === 0) {
      throw new BadRequestException({ code: 'EMPTY_GROUP', message: '当前分组无可生成的宾客名单' });
    }
    // 主名单 = 第一个通过校验的成员
    const primaryListId = uniqueListIds[0];

    // ── 第 3 步：取全部 recordId（跨名单并集，主名单优先、按 seq 稳定排序）──
    const recordRows = await this.prisma.guestRecord.findMany({
      where: { listId: { in: uniqueListIds }, deletedAt: null },
      select: { id: true, listId: true },
      orderBy: { seq: 'asc' },
    });
    const idsByList = new Map<string, string[]>();
    for (const r of recordRows) {
      const arr = idsByList.get(r.listId) ?? [];
      arr.push(r.id);
      idsByList.set(r.listId, arr);
    }
    const allRecordIds = [...new Set(uniqueListIds.flatMap((lid) => idsByList.get(lid) ?? []))];
    if (allRecordIds.length === 0) {
      throw new BadRequestException({ code: 'EMPTY_GROUP', message: '请先添加成员' });
    }

    // ── 第 4 步：串联（全部调现成方法；各方法内部自有事务与 advisory lock，不另包事务）──
    let projectId: string;
    let projectListId: string;
    let newCycle = false;
    try {
      if (boundProject) {
        // 后续：跳过 createProject，直接沿用已绑定项目
        projectId = boundProject.id;
        projectListId = boundProject.listId;
      } else {
        // 首次：createProject 可能因 (scope,templateId,listId) 判重返回既有项目，
        // 先探测一次以判定本次是否真新建（newCycle 语义 = 新建了项目/新周期）
        const existing = await this.prisma.batchRenderProject.findFirst({
          where: {
            ownerType: scope.ownerType,
            orgId: scope.orgId,
            clientId: scope.ownerType === 'CLIENT' ? scope.clientId : null,
            templateId,
            listId: primaryListId,
          },
          select: { id: true },
        });
        newCycle = !existing;
        const p = await this.invitation.createProject(scope, templateId, primaryListId);
        projectId = p.id;
        projectListId = p.listId;
        // 写回分组：createProject 成功后立即执行
        await this.prisma.marketingGroup.update({ where: { id }, data: { projectId } });
      }
      // 提交全量并集（不是本次新增）：快照已锁定记录恒在并集中，不会被判「移除已锁定记录」
      await this.invitation.setSelection(scope, projectId, projectListId, allRecordIds);
      const r = await this.invitation.batchGenerate(scope, { projectId, mode: 'PAID' });
      const jobId = (r as { jobId?: string | null }).jobId ?? null;
      const rendered = (r as { total?: number }).total ?? 0;
      return { projectId, jobId, rendered, skippedLists, ...(newCycle ? { newCycle: true } : {}) };
    } catch (err) {
      throw this.toGenerateError(err);
    }
  }

  /**
   * 分组字段预检（策划文档 §3.6 / 决策 9：放行+提示，只警告不阻断）。
   *
   * 契约：POST /api/marketing-groups/:id/precheck
   *   body { templateId, ownerType: 'ORG'|'CLIENT', clientId?, subject? }
   *   200 { source: 'template'|'registry', lists: [{listId,listName,total,missing:[{key,label}],emptyHits:[{key,label,rows}]}], skippedLists }
   *   失败码同 generate：TEMPLATE_INVALID / TEMPLATE_CHANGED / EMPTY_GROUP / INVALID_PARAMS。
   *
   * 口径三段式（缺一不可）：模板变量经映射后落到名单字段 key，
   *  ① 主：list.columnDefs；② 兜：columnDefs 为空 → 记录 data 并集推导；
   *  ③ 末：模板零变量定义 → PlaceholderRegistry（scope='record' 且 requiredDef=true）。
   * 缺失/空值只警告不阻断，按名单分行返回。ADMIN+subject 身份改写已先行（effectiveUser，同 generate）。
   * 与 generate 的差异：不建项目、不改分组绑定、不扣额度，纯只读预检。
   */
  async precheck(
    user: JwtUser,
    id: string,
    body: { templateId?: string; ownerType?: string; clientId?: string; subject?: string },
  ) {
    // ── 参数校验（与 generate 逐行一致）──
    const templateId = body.templateId?.trim();
    if (!templateId) {
      throw new BadRequestException({ code: 'INVALID_PARAMS', message: '请选择请柬模板' });
    }
    const ownerType = body.ownerType;
    if (ownerType !== 'ORG' && ownerType !== 'CLIENT') {
      throw new BadRequestException({ code: 'INVALID_PARAMS', message: 'ownerType 须为 ORG 或 CLIENT' });
    }
    const clientId = body.clientId?.trim() || undefined;
    if (ownerType === 'CLIENT' && !clientId) {
      throw new BadRequestException({ code: 'INVALID_PARAMS', message: '代客生成必须指定客户（clientId）' });
    }

    // ── 身份改写（对标 invitation.controller.ts:50-56 的 effectiveUser 口径，同 generate）──
    const effectiveUser: JwtUser =
      user.role === 'ADMIN' && body.subject ? { ...user, id: body.subject } : user;

    // ── 第 1 步：作用域 ──
    const orgId = this.resolveOrgId(effectiveUser, body.subject);
    const scope = this.guestLists.resolveScope(effectiveUser, ownerType, clientId, body.subject);

    // ── 分组归属（必须落在当前服务商作用域内）──
    const group = await this.prisma.marketingGroup.findFirst({
      where: { id, providerId: orgId },
      select: { id: true, projectId: true },
    });
    if (!group) throw new NotFoundException({ code: 'NOT_FOUND', message: '分组不存在' });

    // ── 第 0 步：模板归属校验 + 绑定项目映射采集（顺序同 generate，不可颠倒）──
    const opts: { variableMapping?: Record<string, string>; elementBindings?: ElementBindings } = {};
    if (group.projectId) {
      let p;
      try {
        p = await this.invitation.mustGetProject(scope, group.projectId);
      } catch (err) {
        if (err instanceof NotFoundException) {
          throw new NotFoundException({ code: 'NOT_FOUND', message: '分组绑定的项目不存在或已无权访问' });
        }
        throw err;
      }
      // 归属预检①：绑定项目的模板（先校验归属再比对，掩盖「模板已失效」）
      const boundTpl = await this.prisma.project.findFirst({
        where: { id: p.templateId, userId: scope.userId },
        select: { id: true },
      });
      if (!boundTpl) {
        throw new BadRequestException({ code: 'TEMPLATE_INVALID', message: '模板不存在或已失效' });
      }
      // 归属预检②：请求的模板
      const reqTpl = await this.prisma.project.findFirst({
        where: { id: templateId, userId: scope.userId },
        select: { id: true },
      });
      if (!reqTpl) {
        throw new BadRequestException({ code: 'TEMPLATE_INVALID', message: '模板不存在或已失效' });
      }
      // 模板比对：分组绑定其他模板 → 拒绝（与 generate 同口径）
      if (p.templateId !== templateId) {
        throw new BadRequestException({ code: 'TEMPLATE_CHANGED', message: '该分组已绑定其他模板，请新建分组' });
      }
      // 绑定项目的 variableMapping / elementBindings 必须参与预检（mustGetProject 返回整行，已含两字段），
      // 否则已自定义映射的分组会按原始变量 key 误报缺失
      opts.variableMapping = (p.variableMapping ?? {}) as Record<string, string>;
      opts.elementBindings = p.elementBindings as unknown as ElementBindings;
    } else {
      // 未绑定：只做请求模板归属校验，opts 传空（恒等映射）
      const reqTpl = await this.prisma.project.findFirst({
        where: { id: templateId, userId: scope.userId },
        select: { id: true },
      });
      if (!reqTpl) {
        throw new BadRequestException({ code: 'TEMPLATE_INVALID', message: '模板不存在或已失效' });
      }
    }

    // ── 第 2 步：展开 GUEST_LIST 成员（与 generate 逐行一致）──
    const members = await this.prisma.marketingGroupMember.findMany({
      where: { groupId: id, memberType: 'GUEST_LIST' },
      select: { memberId: true, label: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    if (members.length === 0) {
      const total = await this.prisma.marketingGroupMember.count({ where: { groupId: id } });
      throw new BadRequestException({
        code: 'EMPTY_GROUP',
        message: total > 0 ? '当前分组无可生成的宾客名单' : '请先添加成员',
      });
    }
    // 作用域条件必须与 ownerType 一致（镜像 guest-list.service.ts listWhere）
    const listScope =
      scope.ownerType === 'CLIENT'
        ? { ownerType: 'CLIENT', orgId: scope.orgId, clientId: scope.clientId }
        : { ownerType: 'ORG', orgId: scope.orgId, clientId: null };

    const skippedLists: { id: string; name: string; reason: string }[] = [];
    const listIds: string[] = [];
    for (const m of members) {
      const list = await this.prisma.guestList.findFirst({
        where: { id: m.memberId, deletedAt: null, ...listScope },
        select: { id: true },
      });
      if (list) {
        listIds.push(m.memberId);
      } else {
        skippedLists.push({ id: m.memberId, name: m.label ?? m.memberId, reason: '名单不在所选作用域或已删除' });
      }
    }
    const uniqueListIds = [...new Set(listIds)];
    if (uniqueListIds.length === 0) {
      throw new BadRequestException({ code: 'EMPTY_GROUP', message: '当前分组无可生成的宾客名单' });
    }

    // ── 第 3 步：字段预检（只警告不阻断，结果按名单分行）──
    const r = await this.invitation.precheckFields(scope, templateId, uniqueListIds, opts);
    return { ...r, skippedLists };
  }

  /**
   * 第 5 步：把下游错误形状转成人话（硬要求：禁止把原始错误码/英文文案直接抛给用户）。
   * 402 QUOTA_EXCEEDED 保留响应体 remaining（前端用于引导购买）。
   */
  private toGenerateError(err: unknown): unknown {
    if (err instanceof HttpException) {
      const res = err.getResponse();
      const code = typeof res === 'object' && res !== null ? (res as { code?: string }).code : undefined;
      const remaining =
        typeof res === 'object' && res !== null ? (res as { remaining?: number }).remaining : undefined;
      switch (code) {
        case 'EMPTY_SELECTION':
          // 首渲空勾选：转成 EMPTY_GROUP，不把原文抛给用户
          return new BadRequestException({ code: 'EMPTY_GROUP', message: '请先添加成员' });
        case 'QUOTA_EXCEEDED':
          return new HttpException(
            { code: 'QUOTA_EXCEEDED', message: '渲染次数不足，请先购买', remaining },
            402,
          );
        case 'PROJECT_FROZEN':
          return new ConflictException({ code: 'PROJECT_FROZEN', message: '项目已冻结' });
        case 'RENDER_IN_PROGRESS':
          return new ConflictException({ code: 'RENDER_IN_PROGRESS', message: '有渲染任务正在进行，请稍后再试' });
        case 'NOT_FOUND':
          return new NotFoundException({ code: 'NOT_FOUND', message: '资源不存在或不在当前作用域' });
        case 'INVALID_SELECTION':
          return new BadRequestException({ code: 'INVALID_SELECTION', message: '勾选数据不合法' });
        case 'RENDERED_RECORD_IMMUTABLE':
          return new ConflictException({
            code: 'RENDERED_RECORD_IMMUTABLE',
            message: '已生成的宾客不可从名单中移除，请新建分组',
          });
        default:
          return new HttpException(
            { code: code ?? 'GENERATE_FAILED', message: '生成未能完成，请稍后再试' },
            err.getStatus() >= 400 && err.getStatus() < 600 ? err.getStatus() : 500,
          );
      }
    }
    console.error('[marketing-group.generate] 未预期错误', err);
    return new InternalServerErrorException({ code: 'GENERATE_FAILED', message: '生成失败，请稍后再试' });
  }

  /**
   * 候选成员（限 ~200）：按 memberType 返回 [{id,label}]。
   * CLIENT→ProviderClient；GUEST_LIST→GuestList(orgId, 未软删)；BATCH_PROJECT→BatchRenderProject(orgId)。
   * 2026-10-17 修复缺陷 4：三分支均补稳定排序 createdAt desc + id asc，
   * 保证 take:200 截断结果可复现；GuestList 分支补 deletedAt:null 软删过滤
   * （ProviderClient/BatchRenderProject 模型无 deletedAt 字段，不做过软删过滤）。
   */
  async candidates(providerId: string, memberType?: string) {
    if (!memberType || !MEMBER_TYPES.includes(memberType as MemberType)) {
      throw new BadRequestException({ code: 'INVALID_PARAMS', message: 'memberType 非法' });
    }
    if (memberType === 'CLIENT') {
      const rows = await this.prisma.providerClient.findMany({
        where: { providerId },
        select: { id: true, name: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: 200,
      });
      return rows.map((r) => ({ id: r.id, label: r.name }));
    }
    if (memberType === 'GUEST_LIST') {
      const rows = await this.prisma.guestList.findMany({
        where: { orgId: providerId, deletedAt: null },
        select: { id: true, name: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: 200,
      });
      return rows.map((r) => ({ id: r.id, label: r.name }));
    }
    // BATCH_PROJECT
    const rows = await this.prisma.batchRenderProject.findMany({
      where: { orgId: providerId },
      select: { id: true, templateId: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: 200,
    });
    return rows.map((r) => ({ id: r.id, label: `请柬项目 ${r.templateId}` }));
  }

  /** best-effort 回填成员 label（逐成员，按类型批量查表） */
  private async resolveLabels(members: { id: string; groupId: string; memberType: string; memberId: string; label: string | null; sortOrder: number; createdAt: Date }[]) {
    if (members.length === 0) return members;
    const byType: Record<string, string[]> = {};
    for (const m of members) {
      (byType[m.memberType] ??= []).push(m.memberId);
    }
    const maps: Record<string, Record<string, string>> = {};
    for (const [type, ids] of Object.entries(byType)) {
      const uniq = [...new Set(ids)];
      if (type === 'CLIENT') {
        const rows = await this.prisma.providerClient.findMany({
          where: { id: { in: uniq } },
          select: { id: true, name: true },
        });
        maps[type] = Object.fromEntries(rows.map((r) => [r.id, r.name]));
      } else if (type === 'GUEST_LIST') {
        const rows = await this.prisma.guestList.findMany({
          where: { id: { in: uniq } },
          select: { id: true, name: true },
        });
        maps[type] = Object.fromEntries(rows.map((r) => [r.id, r.name]));
      } else if (type === 'BATCH_PROJECT') {
        const rows = await this.prisma.batchRenderProject.findMany({
          where: { id: { in: uniq } },
          select: { id: true, templateId: true },
        });
        maps[type] = Object.fromEntries(rows.map((r) => [r.id, `请柬项目 ${r.templateId}`]));
      }
    }
    return members.map((m) => ({
      ...m,
      label: m.label ?? maps[m.memberType]?.[m.memberId] ?? m.memberId,
    }));
  }
}
