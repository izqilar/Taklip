import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { APPLICANT_IDENTITY_INCOMPLETE_MESSAGE } from '../policy/member-state.constants';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { JwtUser } from '../common/types/jwt-user';
import { CreateStaffDto, UpdateStaffDto } from './dto/staff.dto';
import {
  checkFuncPerms,
  staffPermPool,
  staffRoleMetaOf,
  staffRolePool,
  teamRolesOf,
  templateScopeToMemberScope,
  validDataScope,
  type OrgType,
} from '@h5design/core';
import { TeamJoinPipelineService } from '../qualification/team-join-pipeline.service';
import { joinAppCode } from '../qualification/join-app-code';
import type { ActorRole } from '@h5design/qualification';
import { AuthorizationCommandService } from '../authorization/authorization-command.service';
import { OrgGovernanceService } from '../authorization/org-governance.service';
import {
  deriveGrantState,
  deriveGrantStateViews,
  GRANT_AUDIT_ACTION,
  GRANT_REVOKE_AUDIT_ACTION,
  isStandardStaffRole,
  withRevokedState,
} from '../common/identity/membership';
import { deptWhere, isDeptScope, memberOrgScope, NO_SCOPE_SENTINEL } from '../common/identity/member-scope';

/**
 * 组织内员工（OrgStaff）服务 —— 一表承载 服务商 / 代理商 / 总台 三层。
 *
 * 职责边界：
 *  - 归属隔离：所有查询都带 `{ id, orgType, orgId }`，跨组织 / 跨层拿不到数据
 *  - 白名单校验：`dataScope` 按层白名单、`funcPerms` 按层权限池 + 红线裁剪（文档 §9）
 *  - 契约兼容：`/api/provider/team` 的响应字段仍带 `teamRole`（= staffRole 别名），
 *    前端列表/详情零感知（文档 §4.2）
 *
 * 关联文档：`docs/平台角色边界规范化.md`
 */

/** 对外响应：补 teamRole 别名，与 OrgStaff.staffRole 同源，前端列表/详情零感知（文档 §4.2） */
export interface StaffView {
  id: string;
  orgType: string;
  orgId: string;
  userId: string | null;
  memberNo: string;
  name: string;
  phone: string;
  accountStatus: string;
  /** 退出 / 停用时间（软失效留痕，D-06）；有效成员为 null */
  exitedAt?: Date | null;
  serviceType: string | null;
  staffRole: string;
  /** 契约别名 = staffRole（前端列表 / 详情沿用旧字段名） */
  teamRole: string;
  duties: string[];
  funcPerms: string[];
  dataScope: string;
  personality: string | null;
  /** 承担角色多选（staff_role_template.id[]）；权限单一真源=角色管理 */
  templateId?: string | null;
  templateIds?: string[];
  createdAt: Date;
  updatedAt: Date;
  /** 逻辑授权态（M-23 / 不落物理列）：UNSET / GRANTED / REVOKED */
  grantState?: 'UNSET' | 'GRANTED' | 'REVOKED';
  /** 最近一次授权 / 撤销时间（审计反查，列表展示用） */
  grantedAt?: Date | null;
  revokedAt?: Date | null;
}

type StaffRow = {
  id: string;
  orgType: string;
  orgId: string;
  userId: string | null;
  memberNo: string;
  name: string;
  phone: string;
  accountStatus: string;
  exitedAt?: Date | null;
  serviceType: string | null;
  staffRole: string;
  duties: string[];
  funcPerms: string[];
  dataScope: string;
  personality: string | null;
  templateId?: string | null;
  templateIds?: string[];
  createdAt: Date;
  updatedAt: Date;
};

const toView = (r: StaffRow): StaffView => ({ ...r, teamRole: r.staffRole });

// 入团改造：accountStatus 新增 EXITED（软退出，D-06 历史可追溯）
const ACCOUNT_STATUS = ['ACTIVE', 'PENDING', 'DISABLED', 'EXITED'];

/**
 * 申请方身份认证资料完整性（与账户详情 / 身份认证资料九字段同一真源口径）。
 * 判定「是否可进入入团审批」只看资料是否齐全 + 影像是否在位，不强制要求
 * identityMaterialVerified（OCR 合法性校验旗标）——资料齐全即可由审批方在详情页核验。
 * 返回缺失项的中文标签数组，空数组代表资料完整。
 */
function missingIdentityMaterial(u: {
  realName?: string | null; nickname?: string | null; idCard?: string | null;
  gender?: string | null; nation?: string | null; idCardAddress?: string | null;
  idCardExpire?: string | null; idCardLongTerm?: boolean | null;
  idCardFront?: string | null; idCardBack?: string | null;
}): string[] {
  const filled = (v?: string | null) => !!String(v ?? '').trim();
  const missing: string[] = [];
  if (!filled(u.realName) && !filled(u.nickname)) missing.push('姓名');
  if (!filled(u.idCard)) missing.push('证件号码');
  if (!filled(u.gender) || u.gender === 'U') missing.push('性别');
  if (!filled(u.nation)) missing.push('民族');
  if (!filled(u.idCardAddress)) missing.push('证件住址');
  if (!u.idCardLongTerm && !filled(u.idCardExpire)) missing.push('证件有效期');
  if (!filled(u.idCardFront)) missing.push('身份证人像面');
  if (!filled(u.idCardBack)) missing.push('身份证国徽面');
  return missing;
}

/**
 * 生成工号 MT-XXXX（本组织内按现有最大编号自增）。
 *
 * ⚠️ `OrgStaff.memberNo` 是**全局唯一**（@unique），而编号是按组织内最大值算的，
 * 因此不同组织会算出同一个号（如服务商已有 MT-1001，代理商新建也算出 MT-1001）
 * → Prisma P2002 → 500。这里在组织内基线之上继续递增，直到全局空闲。
 */
async function nextMemberNo(prisma: PrismaService, orgType: OrgType, orgId: string): Promise<string> {
  const rows = await prisma.orgStaff.findMany({
    where: { orgType, orgId },
    select: { memberNo: true },
  });
  let max = 1000;
  for (const m of rows) {
    const n = parseInt((m.memberNo || '').replace(/\D/g, ''), 10);
    if (!isNaN(n) && n > max) max = n;
  }
  let no = 'MT-' + String(max + 1);
  // 全局唯一兜底：被其它组织占用则继续 +1
  for (let guard = 0; guard < 1000; guard++) {
    const clash = await prisma.orgStaff.findUnique({ where: { memberNo: no }, select: { id: true } });
    if (!clash) return no;
    const n = parseInt(no.replace(/\D/g, ''), 10) || 0;
    no = 'MT-' + String(n + 1);
  }
  // 极端情况下（编号被大量占用）退化为时间戳后缀
  return 'MT-' + Date.now().toString().slice(-6);
}

@Injectable()
export class StaffService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly teamJoinPipeline: TeamJoinPipelineService,
    private readonly authorization: AuthorizationCommandService,
    private readonly governance: OrgGovernanceService,
  ) {}

  /**
   * 成员台账列表（阶段一·台账化）。
   *
   * 在原有分页列表基础上补齐管理者视角的多维筛选：q（姓名/手机号/工号）、
   * accountStatus、staffRole、grantState（逻辑授权态，须派生后过滤）。
   *
   * 🔴 grantState 是逻辑推导态（含审计反查的 REVOKED），无法下推到 SQL where，
   *    故采用「DB 条件过滤 → 批量派生授权态 → 内存过滤 grantState → 内存分页」。
   *    组织成员量级有限（每组织数十~数百），加 take 上限防超大组织拖垮查询。
   *    未指定 grantState 时仍走原分页路径，返回结构与旧调用方（roles.tsx）完全兼容。
   */
  async list(
    orgType: OrgType,
    orgId: string,
    page = 1,
    pageSize = 20,
    opts?: { q?: string; accountStatus?: string; staffRole?: string; grantState?: string; deptId?: string; actor?: JwtUser },
  ) {
    const p = Math.max(1, Number(page) || 1);
    const ps = Math.min(Math.max(1, Number(pageSize) || 20), 100);

    // 🔴 软失效默认不可见（D-06 保留审计链，不做物理删除）：
    //    EXITED 是「移除成员」后的历史留痕态，员工列表 / 员工管理默认不展示，
    //    让「确认删除后记录真正从列表消失」成立；成员台账等需查历史时，
    //    显式传 accountStatus=EXITED / ALL 即覆盖本默认（见下方 opts.accountStatus 分支）。
    const where: any = { orgType, orgId };
    if (!opts?.accountStatus) where.accountStatus = { not: 'EXITED' };

    // 🔴 D1=A：部门档成员查成员台账时，按本部门 / 本部门及以下真实收窄（唯一真实 where 落点）。
    //    仅对「本层 + 部门档」的有效成员生效；拥有者 / ADMIN / 其他档维持原边界。
    const ms = memberOrgScope(opts?.actor);
    if (ms && ms.orgType === orgType && isDeptScope(ms.dataScope)) {
      const deptFilter = await deptWhere(this.prisma, orgType, orgId, ms.deptId, ms.dataScope);
      if (deptFilter) {
        // 与前端显式 deptId 条件取交集：若两者冲突则查空（NO_SCOPE_SENTINEL 天然不命中）
        if (opts?.deptId && opts.deptId !== 'ALL') {
          const inIds = deptFilter.deptId && typeof deptFilter.deptId === 'object' ? deptFilter.deptId.in : null;
          where.deptId = inIds && inIds.includes(opts.deptId) ? opts.deptId : NO_SCOPE_SENTINEL;
        } else {
          where.deptId = deptFilter.deptId;
        }
      }
    }
    if (opts?.q && opts.q.trim()) {
      const q = opts.q.trim();
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { phone: { contains: q } },
        { memberNo: { contains: q, mode: 'insensitive' } },
      ];
    }
    if (opts?.accountStatus && opts.accountStatus !== 'ALL') where.accountStatus = opts.accountStatus;
    if (opts?.staffRole && opts.staffRole !== 'ALL') where.staffRole = opts.staffRole;
    if (opts?.deptId && opts.deptId !== 'ALL') where.deptId = opts.deptId;

    // 无授权态筛选：保留原 DB 分页路径（零回归）
    if (!opts?.grantState || opts.grantState === 'ALL') {
      const [rows, total] = await this.prisma.$transaction([
        this.prisma.orgStaff.findMany({
          where,
          skip: (p - 1) * ps,
          take: ps,
          orderBy: { createdAt: 'desc' },
        }),
        this.prisma.orgStaff.count({ where }),
      ]);
      const staffRows = rows as StaffRow[];
      const states = await deriveGrantStateViews(this.prisma, staffRows);
      const items = staffRows.map((r) => ({
        ...toView(r),
        grantState: states.get(r.id)?.grantState ?? deriveGrantState(r),
        grantedAt: states.get(r.id)?.grantedAt ?? null,
        revokedAt: states.get(r.id)?.revokedAt ?? null,
      }));
      return { items, total, page: p, pageSize: ps };
    }

    // 授权态筛选：全量匹配（上限 2000）→ 派生 → 内存过滤 → 内存分页
    const rows = (await this.prisma.orgStaff.findMany({
      where,
      take: 2000,
      orderBy: { createdAt: 'desc' },
    })) as StaffRow[];
    const states = await deriveGrantStateViews(this.prisma, rows);
    const enriched = rows.map((r) => ({
      ...toView(r),
      grantState: states.get(r.id)?.grantState ?? deriveGrantState(r),
      grantedAt: states.get(r.id)?.grantedAt ?? null,
      revokedAt: states.get(r.id)?.revokedAt ?? null,
    }));
    const filtered = enriched.filter((r) => r.grantState === opts.grantState);
    const total = filtered.length;
    return { items: filtered.slice((p - 1) * ps, (p - 1) * ps + ps), total, page: p, pageSize: ps };
  }

  /** 单条（受 orgType + orgId 双重约束） */
  async one(orgType: OrgType, orgId: string, id: string) {
    const row = (await this.prisma.orgStaff.findFirst({ where: { id, orgType, orgId } })) as StaffRow | null;
    if (!row) throw new NotFoundException('成员不存在或无权操作');
    const grantState = await withRevokedState(this.prisma, deriveGrantState(row), row.id);
    return { ...toView(row), grantState };
  }

  /**
   * 校验「归属部门 / 承担角色」引用属于当前组织（RBAC 重构：员工管理字段落库）。
   * 复用 OrgStaff.deptId / templateId / templateIds 列，不新增关联表；跨组织引用一律 400，
   * 防止通过员工表单挂载别的组织的部门或角色模板（数据边界不变）。
   * 🔴 承担角色多选：逐项校验归属，去重后落库；templateId 保留首项兼容旧视图。
   */
  private async resolveStaffRefs(
    orgType: OrgType,
    orgId: string,
    deptId?: string,
    templateId?: string,
    templateIds?: string[],
  ): Promise<{ deptId: string | null; templateId: string | null; templateIds: string[] }> {
    let dept: string | null = null;
    if (deptId) {
      const d = await this.prisma.orgDept.findFirst({
        where: { id: deptId, orgType, orgId }, select: { id: true },
      });
      if (!d) throw new BadRequestException('归属部门不属于当前组织');
      dept = d.id;
    }
    const ids = Array.from(new Set(
      [...(Array.isArray(templateIds) ? templateIds : []), ...(templateId ? [templateId] : [])].filter(Boolean),
    ));
    const valid: string[] = [];
    for (const id of ids) {
      // 平台预置模板 orgId=null 对本层所有组织可见（与 listTemplates / defaultTemplateOf 同口径）
      const t = await this.prisma.staffRoleTemplate.findFirst({
        where: { id, orgType, OR: [{ orgId }, { orgId: null }] }, select: { id: true },
      });
      if (!t) throw new BadRequestException('承担角色不属于当前组织');
      valid.push(t.id);
    }
    return { deptId: dept, templateId: valid[0] ?? null, templateIds: valid };
  }

  /**
   * 新建。
   * `dataScope` 非法 → 400；`funcPerms` 越权 → 400（不静默丢弃，
   * 否则调用方会误以为授权成功）。
   */
  async create(actor: JwtUser, orgType: OrgType, orgId: string, dto: CreateStaffDto) {
    const name = (dto.name ?? '').toString().trim();
    const phone = (dto.phone ?? '').toString().trim();
    if (!name) throw new BadRequestException('成员姓名必填');
    if (!/^\d{11}$/.test(phone)) throw new BadRequestException('手机号须为 11 位数字');

    const staffRole = ((dto.staffRole ?? dto.teamRole) ?? '').toString().trim();
    if (!staffRole) throw new BadRequestException('岗位必填');
    // 🔴 标准岗位枚举（D-02）：岗位必须属于该层岗位池，拒绝自填自由文本。
    //    PROVIDER 层岗位随 serviceType 变化，用 staffRolePool(org, serviceType) 取池。
    const svcForPool = orgType === 'PROVIDER' ? (dto.serviceType ?? '').toString().trim() || null : null;
    const rolePool = staffRolePool(orgType, svcForPool);
    if (rolePool.length && !rolePool.includes(staffRole)) {
      throw new BadRequestException(`岗位不合法：${orgType} 层可选 ${rolePool.join('、')}`);
    }

    const accountStatus = ACCOUNT_STATUS.includes(dto.accountStatus ?? '') ? dto.accountStatus! : 'ACTIVE';

    // 数据范围白名单（按层）
    const dataScope = (dto.dataScope ?? '').toString().trim() || 'self';
    if (!validDataScope(orgType, dataScope)) {
      throw new BadRequestException(
        `数据范围不合法：${orgType} 层可选 ${this.scopeHint(orgType)}`,
      );
    }

    // 功能权限池 + 红线裁剪
    const chk = checkFuncPerms(orgType, dto.funcPerms);
    if (!chk.ok) {
      throw new BadRequestException(`功能权限越权：${chk.illegal.join('、')} 不在 ${orgType} 层可分配权限池内`);
    }

    const serviceType = orgType === 'PROVIDER' ? (dto.serviceType ?? '').toString().trim() || null : null;

    // P1（K-07）：邀请绑定已有账号 —— 按手机号匹配存量 User，命中则绑定 userId。
    // 不为员工新建 User（会撞 phone @unique）。未命中则 userId 留空（纯通讯录项，
    // 待对方注册后用 bindUser 补链，见下方 bindUser）。
    const existingUser = await this.prisma.user.findUnique({ where: { phone }, select: { id: true } });

    // RBAC 重构：归属部门 / 承担角色复用现有列，按组织归属校验（防跨组织挂载）
    const refs = await this.resolveStaffRefs(orgType, orgId, dto.deptId, dto.templateId, dto.templateIds);

    const baseData = {
      orgType,
      orgId,
      userId: existingUser?.id ?? null,
      name,
      phone,
      accountStatus,
      serviceType,
      staffRole,
      duties: Array.isArray(dto.duties) ? dto.duties.filter((d) => typeof d === 'string') : [],
      funcPerms: chk.value,
      dataScope,
      personality: dto.personality ?? null,
      deptId: refs.deptId,
      templateId: refs.templateId,
      templateIds: refs.templateIds,
    };

    // 工号 member_no 全局唯一，但按组织内基线自增；历史残留成员可能占用同一编号 → P2002。
    // 对 member_no 冲突重算重试（最多 5 次），仅 phone 冲突为真实业务冲突（直接 400）。
    let created: StaffRow | undefined;
    for (let attempt = 0; attempt < 5; attempt++) {
      const memberNo = await nextMemberNo(this.prisma, orgType, orgId);
      try {
        created = (await this.prisma.orgStaff.create({ data: { ...baseData, memberNo } })) as StaffRow;
        break;
      } catch (e: any) {
        const target = Array.isArray(e?.meta?.target) ? e.meta.target.join(',') : String(e?.meta?.target ?? '');
        if (e?.code === 'P2002' && target.includes('phone')) {
          throw new BadRequestException('该手机号已存在于员工名录');
        }
        if (e?.code === 'P2002' && target.includes('member_no')) {
          continue; // 工号冲突：重算后重试
        }
        throw e;
      }
    }
    if (!created) throw new BadRequestException('工号生成冲突，请稍后重试');
    const view = toView(created);
    await this.audit.log({
      actor,
      action: 'STAFF_CREATE',
      targetType: 'ORG_STAFF',
      targetId: view.id,
      after: {
        name: view.name,
        phone: view.phone,
        accountStatus: view.accountStatus,
        staffRole: view.staffRole,
        dataScope: view.dataScope,
        funcPerms: view.funcPerms,
      },
    });
    return view;
  }

  /** 更新（含停用：accountStatus=DISABLED） */
  async update(actor: JwtUser, orgType: OrgType, orgId: string, id: string, dto: UpdateStaffDto) {
    const cur = (await this.prisma.orgStaff.findFirst({ where: { id, orgType, orgId } })) as StaffRow | null;
    if (!cur) throw new NotFoundException('成员不存在或无权操作');

    const data: Record<string, unknown> = {};

    if (dto.name !== undefined) {
      const v = (dto.name ?? '').toString().trim();
      if (!v) throw new BadRequestException('成员姓名不能为空');
      data.name = v;
    }
    if (dto.phone !== undefined) {
      const v = (dto.phone ?? '').toString().trim();
      if (!/^\d{11}$/.test(v)) throw new BadRequestException('手机号须为 11 位数字');
      data.phone = v;
    }
    if (dto.accountStatus !== undefined) {
      if (!ACCOUNT_STATUS.includes(dto.accountStatus)) throw new BadRequestException('账号状态不合法');
      data.accountStatus = dto.accountStatus;
      // 🔴 软退出留痕（D-06）：切到失效态写 exitedAt，切回有效态清空。
      if (['DISABLED', 'EXITED'].includes(dto.accountStatus)) {
        data.exitedAt = new Date();
      } else {
        data.exitedAt = null;
      }
    }
    // R-A18：授权字段（岗位/工种/数据范围/功能权限）的校验与规范化统一委托模块 policy 层。
    // 编辑抽屉路径允许 funcPerms 为空（即撤销语义），但岗位/范围/红线仍按统一规则裁决。
    const grantFieldsTouched =
      dto.staffRole !== undefined || dto.teamRole !== undefined ||
      dto.funcPerms !== undefined || dto.dataScope !== undefined;

    // 🔴 MT-1007 根因：编辑抽屉把表单回显的授权字段一并 PATCH 回来（**值并未改变**），
    //   update() 只要「字段出现」就触发授权裁决，而裁决的状态门禁读旧快照 cur（DISABLED），
    //   于是「只改账号状态」也被拦为「仅 ACTIVE 成员可授权，当前 DISABLED」。
    //   修复两要点：
    //   ① 授权字段值与库中**实质相同**（纯回显）→ 视为未发生授权变更：保留原值、跳过裁决，
    //      状态更新（ACTIVE/PENDING）不再被授权门禁误拦。
    //   ② 授权字段**确有变化** → 仍过 policy，但用本次目标状态 data.accountStatus 覆盖快照，
    //      使状态更新与授权校验使用一致的最新状态（不再被旧停用状态阻断）；
    //      R-A16（非 ACTIVE 不可新授权）语义不变：给 PENDING/DISABLED 成员真提权仍被拒绝。
    const sameList = (a: unknown, b: unknown) => {
      const na = Array.isArray(a) ? [...a].map(String).sort() : [];
      const nb = Array.isArray(b) ? [...b].map(String).sort() : [];
      return na.length === nb.length && na.every((x, i) => x === nb[i]);
    };
    const nextRole = (dto.staffRole ?? dto.teamRole) as string | undefined;
    const grantUnchanged =
      (nextRole === undefined || (nextRole ?? '') === (cur.staffRole ?? '')) &&
      (dto.funcPerms === undefined || sameList(dto.funcPerms, cur.funcPerms)) &&
      (dto.dataScope === undefined || (dto.dataScope ?? '') === (cur.dataScope ?? '')) &&
      (dto.serviceType === undefined || (dto.serviceType ?? '') === (cur.serviceType ?? ''));

    let grantDecision: ReturnType<AuthorizationCommandService['normalizeEdit']> | undefined;
    if (grantFieldsTouched && !grantUnchanged) {
      // 授权确有变更：用本次目标状态裁决（含 R-A16 状态门禁），避免旧状态误判。
      const mergedCurrent = {
        ...cur,
        accountStatus: (data.accountStatus as string | undefined) ?? cur.accountStatus,
      };
      grantDecision = this.authorization.normalizeEdit(actor, orgType, orgId, id, mergedCurrent, {
        staffRole: dto.staffRole ?? dto.teamRole,
        funcPerms: dto.funcPerms,
        dataScope: dto.dataScope,
        serviceType: dto.serviceType,
      });
      if (!grantDecision.ok) {
        const msg = grantDecision.violations.map((v) => `${v.field}: ${v.message}`).join('；');
        throw new BadRequestException(msg);
      }
      data.staffRole = grantDecision.role;
      data.funcPerms = grantDecision.perms;
      data.dataScope = grantDecision.scope;
      if (orgType === 'PROVIDER' && dto.serviceType !== undefined) {
        data.serviceType = (dto.serviceType ?? '').toString().trim() || null;
      }
    }
    // grantUnchanged（纯回显）时不写授权字段：保留库中原值，既无冗余裁决也不破坏授权数据。
    if (dto.duties !== undefined) {
      data.duties = Array.isArray(dto.duties) ? dto.duties.filter((d) => typeof d === 'string') : [];
    }
    if (dto.personality !== undefined) data.personality = dto.personality ?? null;
    // RBAC 重构：归属部门 / 承担角色（多选）按组织归属校验（空数组=清空）
    if (dto.deptId !== undefined || dto.templateId !== undefined || dto.templateIds !== undefined) {
      const refs = await this.resolveStaffRefs(orgType, orgId, dto.deptId, dto.templateId, dto.templateIds);
      if (dto.deptId !== undefined) data.deptId = refs.deptId;
      if (dto.templateIds !== undefined || dto.templateId !== undefined) {
        data.templateIds = refs.templateIds;
        data.templateId = refs.templateId;
      }
    }

    const beforeState = deriveGrantState(cur);
    const updated = (await this.prisma.orgStaff.update({ where: { id }, data })) as StaffRow;
    const view = toView(updated);
    const afterState = deriveGrantState(updated);
    await this.audit.log({
      actor,
      action: 'STAFF_UPDATE',
      targetType: 'ORG_STAFF',
      targetId: id,
      before: {
        name: cur.name,
        phone: cur.phone,
        accountStatus: cur.accountStatus,
        staffRole: cur.staffRole,
        dataScope: cur.dataScope,
        funcPerms: cur.funcPerms,
      },
      after: {
        name: view.name,
        phone: view.phone,
        accountStatus: view.accountStatus,
        staffRole: view.staffRole,
        dataScope: view.dataScope,
        funcPerms: view.funcPerms,
      },
    });
    // M-23 / E-27 + R-A18：编辑抽屉改授权字段时补写 STAFF_GRANT，审计前后快照复用模块 decision 口径，
    // 避免「编辑补权限后审计链断裂」与「两套审计格式漂移」。过渡期保留 STAFF_UPDATE + STAFF_GRANT 双审计。
    if (grantDecision) {
      await this.audit.log({
        actor,
        action: GRANT_AUDIT_ACTION,
        targetType: 'ORG_STAFF',
        targetId: id,
        reason: `source=editDrawer`,
        before: grantDecision.audit.before,
        after: {
          ...grantDecision.audit.after,
          grantState: afterState,
        },
      });
    }
    return { ...view, grantState: await withRevokedState(this.prisma, afterState, id) };
  }

  /** 授权候选项（Q6）：委托模块 getOptions，三控制器经本服务转发，避免重复注入 */
  authorizationOptions(orgType: OrgType, serviceType?: string | null) {
    return this.authorization.getOptions(orgType, serviceType);
  }

  /**
   * 授权（文档 v2.1.0 M-04 / D-02）：给有效成员分配标准岗位与功能权限，使授权态变 GRANTED。
   *
   * 与 `update()` 的差异：本方法只做「授权」这一件事，且**强制**校验：
   *  - 成员必须是 ACTIVE（PENDING / EXITED / DISABLED 不可授权）；
   *  - 岗位必须在该层标准池内（R-09，杜绝自提权）；
   *  - funcPerms 非空且全部在层权限池内（`checkFuncPerms` 已裁红线项）；
   *  - dataScope 取 `validDataScope` 白名单。
   *
   * 授权态为逻辑推导（不落物理列），故这里只写 `staffRole` / `funcPerms` / `dataScope`，
   * 并留 STAFF_GRANT 审计作为「授权发生」的追溯依据。
   */
  async grant(
    actor: JwtUser,
    orgType: OrgType,
    orgId: string,
    id: string,
    dto: { staffRole?: string; funcPerms?: string[]; dataScope?: string; serviceType?: string },
  ) {
    // R-A18：授权写路径唯一 —— 委托 authorization 模块的 command 层（resolve → 事务写 + 审计 + 幂等）。
    // 本方法保留原签名与返回形状，三控制器零改动；规则裁决与审计口径全部收敛到模块。
    const result = await this.authorization.grant(actor, orgType, orgId, id, dto);
    return { ...result.item, grantState: result.decision.grantState, duplicated: result.decision.duplicated };
  }

  /**
   * 撤销授权（文档 v2.1.0 M-04 / R-08）：清空功能权限，保留成员关系与岗位用于追溯。
   *
   * 撤销后授权态为 REVOKED（由 STAFF_GRANT_REVOKED 审计反查区分 UNSET），
   * 该成员立即失去工作台准入（服务端按请求推导，无需等令牌过期）。
   */
  async revokeGrant(
    actor: JwtUser,
    orgType: OrgType,
    orgId: string,
    id: string,
    reason?: string,
  ) {
    // R-A18：委托授权模块 command 层执行撤销（前置 GRANTED 校验 + 事务清权限 + 审计）。
    const result = await this.authorization.revoke(actor, orgType, orgId, id, reason);
    return { ...result.item, grantState: result.decision.grantState, duplicated: result.decision.duplicated };
  }

  /**
   * 移除团队成员（🔴 入团改造 D-06：软失效而非物理删除）。
   *
   * 旧实现物理 delete 会切断「谁在何时以哪个团队身份操作过」的审计链；现改为置 EXITED
   * + exitedAt 留痕，功能上等同移除资格（不参与 ACTIVE 判定 / 单团队唯一约束），
   * 但历史 OrgStaff 记录与关联业务数据可追溯，且允许该用户日后重新入团。
   */
  async remove(actor: JwtUser, orgType: OrgType, orgId: string, id: string) {
    const cur = await this.prisma.orgStaff.findFirst({ where: { id, orgType, orgId } });
    if (!cur) throw new NotFoundException('成员不存在或无权操作');
    await this.audit.log({
      actor,
      action: 'STAFF_REMOVE',
      targetType: 'ORG_STAFF',
      targetId: id,
      before: {
        name: cur.name,
        phone: cur.phone,
        accountStatus: cur.accountStatus,
        staffRole: cur.staffRole,
        orgType: cur.orgType,
        orgId: cur.orgId,
      },
      after: { accountStatus: 'EXITED' },
    });
    await this.prisma.orgStaff.update({
      where: { id },
      data: { accountStatus: 'EXITED', exitedAt: new Date() },
    });
    return { ok: true };
  }

  /**
   * P1（K-07）：邀请绑定已有账号。
   *
   * 场景：管理员先用手机号「邀请」一名员工（此时该手机号可能尚未注册，userId 为空）；
   * 员工随后自行注册 / 登录后，调用本方法按手机号把已存在的 User 绑到该成员关系上，
   * 使其登录即获得组织上下文（req.user.staff）。
   *
   * 若成员已绑定（userId 非空且匹配）则幂等返回；若目标手机号对应的 User 不存在则抛 400。
   */
  async bindUser(actor: JwtUser, orgType: OrgType, orgId: string, id: string) {
    const cur = (await this.prisma.orgStaff.findFirst({ where: { id, orgType, orgId } })) as StaffRow | null;
    if (!cur) throw new NotFoundException('成员不存在或无权操作');

    const user = await this.prisma.user.findUnique({ where: { phone: cur.phone }, select: { id: true, status: true } });
    if (!user) {
      throw new BadRequestException('该手机号尚未注册账号，无法绑定；请先让成员注册后再绑定');
    }
    // 若账号本身被停用，绑定也无意义（登录会被 jwt.strategy 拒绝），给出明确提示。
    if (user.status === 'DISABLED') {
      throw new BadRequestException('该账号已被停用，无法绑定为员工');
    }

    const updated = (await this.prisma.orgStaff.update({
      where: { id },
      data: { userId: user.id },
    })) as StaffRow;
    const view = toView(updated);
    await this.audit.log({
      actor,
      action: 'STAFF_BIND',
      targetType: 'ORG_STAFF',
      targetId: id,
      before: { userId: cur.userId },
      after: { userId: view.userId },
    });
    return view;
  }

  /**
   * 员工操作时间线（P3 可视化数据层）。
   * 按成员隔离：仅返回 targetType=ORG_STAFF 且 targetId=该成员的记录，
   * 由调用方（三台 console 的 OrgAccess 守卫）保证只查本组织成员。
   */
  async listAudit(id: string, take = 100) {
    return this.prisma.auditLog.findMany({
      where: { targetType: 'ORG_STAFF', targetId: id },
      orderBy: { createdAt: 'desc' },
      take,
    });
  }

  /**
   * 岗位池查询接口（供前端按需拉取，也便于 E2E 断言真值源一致）。
   * 服务商层随 serviceType 联动；代理/总台层为静态池。
   */
  rolePool(orgType: OrgType, serviceType?: string) {
    return {
      orgType,
      serviceType: serviceType ?? null,
      roles: staffRolePool(orgType, serviceType),
      permPool: staffPermPool(orgType),
      providerRoles: orgType === 'PROVIDER' ? teamRolesOf(serviceType) : undefined,
    };
  }

  private scopeHint(orgType: OrgType): string {
    return orgType === 'PROVIDER' ? 'self / service / provider'
      : orgType === 'AGENT' ? 'self / region / agent'
      : 'self / all';
  }

  /* ══════════════════ 加入申请（用户主动入职隧道 · JOIN）══════════════════
   *
   * 与「入驻」（QualificationApplication，由总台 ADMIN 审批、会变更 User.role）区分：
   * 本隧道的申请人**始终是普通用户**，只是获得组织内员工关系（OrgStaff）。
   *
   * 流程：用户 POST /api/user/join-applications → 本组织「团队管理」队列
   *      → 拥有者 accept（生成 OrgStaff，默认岗位来自岗位池首项，细粒度权限留待「员工角色」页编辑）
   *      → 拥有者 reject（填拒绝详情 → 原样投递到用户「业务消息」）
   *
   * 审批粒度：单人审批（目标团队拥有者）—— 决策 4。
   * ═══════════════════════════════════════════════════════════════════════ */

  /** 本组织的申请员工消息队列（默认仅 PENDING，status=ALL 查全部历史） */
  async listJoinQueue(orgType: OrgType, orgId: string, status = 'PENDING') {
    const where =
      status && status !== 'ALL' ? { orgType, orgId, status } : { orgType, orgId };
    const rows = await this.prisma.teamJoinApplication.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: {
        user: { select: { id: true, nickname: true, realName: true, phone: true, avatar: true, role: true } },
      },
    });
    return {
      items: rows.map((r) => ({ ...r, code: joinAppCode(r.createdAt, r.id) })),
      total: rows.length,
    };
  }

  /** 单条申请（受组织归属约束） */
  async oneJoin(orgType: OrgType, orgId: string, id: string) {
    const app = await this.prisma.teamJoinApplication.findFirst({
      where: { id, orgType, orgId },
      include: {
        // 审批「申请详情 · 资质信息」只读展示申请人身份认证资料（与账户详情同一 User 表真源）。
        user: {
          select: {
            id: true, nickname: true, realName: true, phone: true, avatar: true, role: true,
            gender: true, nation: true, idCard: true, idCardBirthDate: true,
            idCardAddress: true, idCardExpire: true, idCardLongTerm: true,
            idCardFront: true, idCardBack: true,
          },
        },
      },
    });
    if (!app) throw new NotFoundException('申请不存在或无权操作');
    return { ...app, code: joinAppCode(app.createdAt, app.id) };
  }

  /**
   * 接收：把申请转为团队成员档案。
   * 默认岗位 = 该层岗位池首项（服务商层随 serviceType 联动），并带出岗位模板的
   * 默认职责 / 功能权限 / 数据范围；拥有者可传 staffRole 覆盖，细粒度权限随后在
   * 「员工角色」页编辑 —— 决策 3（定岗在审批侧）。
   */
  async acceptJoin(
    actor: JwtUser,
    orgType: OrgType,
    orgId: string,
    orgName: string,
    id: string,
    opts?: { staffRole?: string; serviceType?: string },
  ) {
    const app = await this.prisma.teamJoinApplication.findFirst({ where: { id, orgType, orgId } });
    if (!app) throw new NotFoundException('申请不存在或无权操作');
    if (app.status !== 'PENDING') throw new BadRequestException('该申请已处理，无法重复操作');

    const applicant = await this.prisma.user.findUnique({
      where: { id: app.userId },
      select: {
        id: true, nickname: true, realName: true, phone: true, status: true, role: true,
        // 入团审批的风险对象是申请方：校验其身份认证资料完整性（九字段口径）。
        gender: true, nation: true, idCard: true, idCardBirthDate: true,
        idCardAddress: true, idCardExpire: true, idCardLongTerm: true,
        idCardFront: true, idCardBack: true,
      },
    });
    if (!applicant) throw new NotFoundException('申请人账号不存在');
    if (applicant.status === 'DISABLED') throw new BadRequestException('该账号已被停用，无法接收');

    // 🔴 申请方身份资料完整性校验（入团审批的真实风险点）：
    //   全局 ACCEPT_ORDER 已改为只覆盖真正的订单接单，不再校验审批方自己的证件；
    //   此处改为校验**申请方**资料是否齐全合法——齐全（含正反面影像 + 关键字段）方可接收。
    //   不齐 → 403 + APPLICANT_IDENTITY_INCOMPLETE，由运营端弹「申请方认证资料不全」简单弹窗，
    //   审批方驳回并按补充资料模板回执给申请方（补资料是申请方的事，不引导审批方去完善）。
    const missing = missingIdentityMaterial(applicant);
    if (missing.length > 0) {
      throw new ForbiddenException({
        code: 'APPLICANT_IDENTITY_INCOMPLETE',
        message: APPLICANT_IDENTITY_INCOMPLETE_MESSAGE,
        missing,
      });
    }

    // 🔴 单团队约束（入团改造 D-01）：接收前检查该用户全局是否已有有效成员关系。
    //    原仅查同组织（防重复接收）；现扩展为全局——若已加入其它团队（ACTIVE/PENDING）则拒绝。
    const existed = await this.prisma.orgStaff.findFirst({
      where: { userId: applicant.id, accountStatus: { in: ['ACTIVE', 'PENDING'] } },
      select: { id: true, orgType: true, orgId: true, memberNo: true },
    });
    if (existed) {
      if (existed.orgType === orgType && existed.orgId === orgId) {
        throw new BadRequestException('该用户已是本团队成员');
      }
      throw new ConflictException('该用户已加入其他团队，无法重复接收');
    }

    const serviceType = orgType === 'PROVIDER' ? (opts?.serviceType ?? '').toString().trim() || null : null;
    const rolePool = staffRolePool(orgType, serviceType);
    // 默认岗位（决策 3：定岗在审批侧）。
    //  - PROVIDER/AGENT：取「执行专员 / 客服专员」这类最小权限内置岗位作为兜底；
    //  - CONSOLE：取权限最小、数据范围为 self 的「客服/工单」作为兜底，
    //    严禁使用 rolePool[0]（CONSOLE 池首位为「超级管理员」，默认带 role:manage / settings:manage，会造成默认越权）；
    // 随后由拥有者在「员工角色」页按实际情况调整。
    const safeFallback =
      orgType === 'CONSOLE'
        ? '客服/工单'
        : ['执行专员', '客服专员'].find((r) => rolePool.includes(r));
    const defaultRole = (safeFallback && rolePool.includes(safeFallback) ? safeFallback : rolePool[0]) ?? '成员';
    const requestedRole = (opts?.staffRole ?? '').toString().trim();
    // 🔴 标准岗位枚举（D-02）：审批侧指定的岗位须在标准池内，拒绝自填自由文本。
    if (requestedRole && rolePool.length && !rolePool.includes(requestedRole)) {
      throw new BadRequestException(`岗位不合法：${orgType} 层可选 ${rolePool.join('、')}`);
    }
    let staffRole = requestedRole || defaultRole;
    if (!staffRole) throw new BadRequestException('岗位不能为空');
    let meta = staffRoleMetaOf(orgType, staffRole);
    let dataScope =
      meta?.dataScope && validDataScope(orgType, meta.dataScope) ? meta.dataScope : 'self';
    let templateId: string | null = null;

    // 阶段三·模板化：若审批侧未显式指定岗位，且该组织配置了「默认角色模板」，
    // 则用模板预填数据范围 / templateId（审计留痕）。
    // 🔴 角色管理 v2：岗位归成员档案，不再由模板预填（模板 staffRole 列仅兼容存量）。
    // 🔴 红线：funcPerms 仍强制留空 —— 接收只建立 ACTIVE 成员（UNSET），
    //    绝不因模板预填而自动授予功能权限（D-02/M-07 显式授权门禁不破）。
    if (!requestedRole) {
      try {
        const tpl = await this.governance.defaultTemplateOf(orgType, orgId, serviceType);
        if (tpl) {
          // 模板 `all` 收窄到本层（AGENT→agent / PROVIDER→provider），`custom` 收窄 self
          dataScope = templateScopeToMemberScope(orgType, tpl.dataScope);
          templateId = tpl.id;
        }
      } catch {
        // 模板预填是增强项，失败不影响入团主链（降级为原默认岗位）
      }
    }

    let created: StaffRow | undefined;
    for (let attempt = 0; attempt < 5; attempt++) {
      const memberNo = await nextMemberNo(this.prisma, orgType, orgId);
      try {
        created = (await this.prisma.orgStaff.create({
          data: {
            orgType,
            orgId,
            userId: applicant.id,
            memberNo,
            name: applicant.realName || applicant.nickname || '未命名成员',
            phone: applicant.phone ?? '',
            accountStatus: 'ACTIVE',
            serviceType,
            staffRole,
            duties: meta?.duties ?? [],
            // 🔴 授权门禁（文档 v2.1.0 D-02 / M-07）：接收只建立「ACTIVE 成员」身份，
            // **不自动授予功能权限** —— 新建档案的授权态为 UNSET，成员登录运营端落
            // 等待授权页（零团队数据），须由组织高管在「员工角色」显式授权（grant）后才
            // 进入成员工作台。历史档案（funcPerms 非空）按 D-08 规则判为 GRANTED，不受影响。
            funcPerms: [],
            dataScope,
            // 阶段三：默认模板预填的留痕（不影响授权态，funcPerms 仍为空）
            templateId,
            // 用户自述的申请说明落到「特长 / 画像」，便于拥有者后续调整岗位时参考
            personality: app.reason,
          },
        })) as StaffRow;
        break;
      } catch (e: any) {
        const target = Array.isArray(e?.meta?.target) ? e.meta.target.join(',') : String(e?.meta?.target ?? '');
        if (e?.code === 'P2002') {
          // 工号撞号 → 换号重试（既有策略）
          if (target.includes('member_no')) continue;
          // 同组织内成员唯一（orgType/orgId/userId）冲突：并发双审 / 重复接收时落败方命中。
          // 属「已处理」语义 —— 抛 409，避免唯一约束冲突被冒泡成 500。
          if (target.includes('user_id') || target.includes('org_id')) {
            throw new ConflictException('该申请已处理或该用户已是本团队成员');
          }
        }
        throw e;
      }
    }
    if (!created) throw new BadRequestException('工号生成冲突，请稍后重试');

    // 收编统一管线（U5）：经 TeamJoinPipelineService.transition 完成状态更新 + 流转留痕 + 幂等键，
    // 与资格申请 / 降级管线同构，杜绝裸 update({status})；并发双审由条件更新 + 唯一索引兜底。
    await this.teamJoinPipeline.transition({
      applicationId: app.id,
      action: 'JOIN_ACCEPT',
      actor: { id: actor.id, role: actor.role as ActorRole, name: actor.realName ?? null },
      expectStatus: ['PENDING'],
      toStatus: 'APPROVED',
      data: { status: 'APPROVED', reviewerId: actor.id, reviewedAt: new Date(), staffId: created.id },
      idempotencyKey: `JOIN_ACCEPT:${app.id}`,
    });

    await this.audit.log({
      actor,
      action: 'JOIN_ACCEPT',
      targetType: 'ORG_STAFF',
      targetId: created.id,
      after: {
        fromApplication: app.id,
        userId: applicant.id,
        staffRole,
        dataScope,
        accountStatus: 'ACTIVE',
        // 逻辑授权态（不落物理列）：接收即 UNSET，等待高管授权（文档 §3.2）
        grantState: 'UNSET',
      },
    });

    // 预设契约（方案 §0）：审批结论只读消费，待授权文案由授权模块统一生成，
    // 本服务不写 funcPerms、不感知授权结果，两个模块通过 staffId 锚点解耦。
    const pending = this.authorization.describePendingGrant(orgType, staffRole);
    await this.notifyJoinResult(
      actor,
      applicant.id,
      pending.title,
      `您申请加入「${orgName}」已通过。${pending.body}`,
    );

    return toView(created);
  }

  /** 拒绝：必填拒绝详情，内容原样以业务消息投递给申请人 */
  async rejectJoin(
    actor: JwtUser,
    orgType: OrgType,
    orgId: string,
    orgName: string,
    id: string,
    reviewNote: string,
  ) {
    const note = (reviewNote ?? '').toString().trim();
    if (!note) throw new BadRequestException('请填写拒绝详情');

    const app = await this.prisma.teamJoinApplication.findFirst({ where: { id, orgType, orgId } });
    if (!app) throw new NotFoundException('申请不存在或无权操作');
    if (app.status !== 'PENDING') throw new BadRequestException('该申请已处理，无法重复操作');

    // 收编统一管线（U5）：拒绝同样经管线，保证留痕与幂等一致
    await this.teamJoinPipeline.transition({
      applicationId: app.id,
      action: 'JOIN_REJECT',
      actor: { id: actor.id, role: actor.role as ActorRole, name: actor.realName ?? null },
      reason: note,
      expectStatus: ['PENDING'],
      toStatus: 'REJECTED',
      data: { status: 'REJECTED', reviewerId: actor.id, reviewedAt: new Date(), reviewNote: note },
      idempotencyKey: `JOIN_REJECT:${app.id}`,
    });
    const updated = await this.prisma.teamJoinApplication.findUnique({ where: { id: app.id } });

    await this.audit.log({
      actor,
      action: 'JOIN_REJECT',
      targetType: 'TEAM_JOIN_APPLICATION',
      targetId: app.id,
      after: { userId: app.userId, status: 'REJECTED', reviewNote: note },
    });

    await this.notifyJoinResult(
      actor,
      app.userId,
      '加入团队申请未通过',
      `您申请加入「${orgName}」未通过。拒绝详情：${note}`,
    );

    return updated;
  }

  /* ═══════════════════════════════════════════════════════════════════════
   * 总台（CONSOLE）跨组织「加入团队」申请监察台
   *
   * 与 SP/AGENT 的「本组织队列」对照：CONSOLE 是平台治理视角（ALL 作用域），
   * 既全量监察所有服务商/代理商的加入申请（可代目标组织执行接收/拒绝，治理升级），
   * 也承接用户「加入管理总台团队」的申请（TeamJoinApplication.orgType = CONSOLE，orgId 固定 'console'）。
   *
   * 列表/详情只读；接收/拒绝复用既有 acceptJoin/rejectJoin（按申请记录的
   * orgType/orgId 落到对应组织，落库 OrgStaff + 流转留痕与 SP/AGENT 完全一致）。
   * ═══════════════════════════════════════════════════════════════════════ */

  /** 目标组织名称（PROVIDER/AGENT 的 orgId 即对应 User.id；CONSOLE 为虚拟组织，固定显示「管理总台」） */
  private async resolveOrgName(orgType: string, orgId: string): Promise<string> {
    if (orgType === 'CONSOLE') return '管理总台';
    const u = await this.prisma.user.findUnique({
      where: { id: orgId },
      select: { nickname: true, realName: true },
    });
    return u?.realName || u?.nickname || orgId;
  }

  /** 跨组织全量队列（支持 orgType / status / 关键字过滤），并解析目标组织名 */
  async listJoinQueueAll(opts: { orgType?: string; status?: string; q?: string }) {
    const where: any = {};
    if (opts.orgType && (opts.orgType === 'PROVIDER' || opts.orgType === 'AGENT' || opts.orgType === 'CONSOLE')) {
      where.orgType = opts.orgType;
    }
    if (opts.status && opts.status !== 'ALL') where.status = opts.status;
    if (opts.q && opts.q.trim()) {
      const q = opts.q.trim();
      where.user = {
        OR: [
          { realName: { contains: q } },
          { nickname: { contains: q } },
          { phone: { contains: q } },
        ],
      };
    }
    const rows = await this.prisma.teamJoinApplication.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 300,
      include: {
        user: { select: { id: true, nickname: true, realName: true, phone: true, avatar: true, role: true } },
      },
    });
    const items: any[] = rows.map((r) => ({ ...r, code: joinAppCode(r.createdAt, r.id) }));
    const orgIds = Array.from(new Set(items.map((i) => i.orgId)));
    if (orgIds.length) {
      const orgs = await this.prisma.user.findMany({
        where: { id: { in: orgIds } },
        select: { id: true, nickname: true, realName: true },
      });
      const nameMap = new Map(orgs.map((o) => [o.id, o.realName || o.nickname || o.id]));
      for (const it of items) {
        // CONSOLE 为虚拟组织（orgId='console' 非真实 User），固定显示「管理总台」，不走 user 反查
        it.orgName = it.orgType === 'CONSOLE' ? '管理总台' : (nameMap.get(it.orgId) ?? it.orgId);
      }
    }
    return { items, total: items.length };
  }

  /** 单条申请（不受组织归属约束，总台全量可见） */
  async oneJoinAll(id: string) {
    const app = await this.prisma.teamJoinApplication.findFirst({
      where: { id },
      include: {
        // 与组织层 oneJoin 同口径：审批详情读同一份 User 身份资料，禁止另建材料副本。
        user: {
          select: {
            id: true, nickname: true, realName: true, phone: true, avatar: true, role: true,
            gender: true, nation: true, idCard: true, idCardBirthDate: true,
            idCardAddress: true, idCardExpire: true, idCardLongTerm: true,
            idCardFront: true, idCardBack: true,
          },
        },
      },
    });
    if (!app) throw new NotFoundException('申请不存在或无权操作');
    const orgName = await this.resolveOrgName(app.orgType, app.orgId);
    return { ...app, code: joinAppCode(app.createdAt, app.id), orgName };
  }

  /** 接收（治理升级）：代目标组织执行，落到申请记录的 orgType/orgId */
  async acceptJoinAll(actor: JwtUser, id: string, opts?: { staffRole?: string; serviceType?: string }) {
    const app = await this.prisma.teamJoinApplication.findFirst({ where: { id } });
    if (!app) throw new NotFoundException('申请不存在');
    const orgName = await this.resolveOrgName(app.orgType, app.orgId);
    return this.acceptJoin(actor, app.orgType as OrgType, app.orgId, orgName, id, opts);
  }

  /** 拒绝（治理升级）：代目标组织执行 */
  async rejectJoinAll(actor: JwtUser, id: string, reviewNote: string) {
    const app = await this.prisma.teamJoinApplication.findFirst({ where: { id } });
    if (!app) throw new NotFoundException('申请不存在');
    const orgName = await this.resolveOrgName(app.orgType, app.orgId);
    return this.rejectJoin(actor, app.orgType as OrgType, app.orgId, orgName, id, reviewNote);
  }

  /**
   * 申请回执：以「指定接收人」消息投递（MessageScope=USER），
   * 用户在 web 端「业务消息」详情页可见，且与 messagePending 角标口径一致。
   */
  private async notifyJoinResult(actor: JwtUser, userId: string, title: string, content: string) {
    await this.prisma.message.create({
      data: {
        type: 'NOTICE',
        scope: 'USER',
        title,
        content,
        status: 'PUBLISHED',
        authorId: actor.id,
        authorRole: actor.role as any,
        recipientId: userId,
      },
    });
  }
}

