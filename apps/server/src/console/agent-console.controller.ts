import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  BadRequestException,
  ConflictException,
  NotFoundException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { OrgAccess } from '../common/decorators/org-access.decorator';
import { OrgAccessGuard, staffOrgIdOf } from '../common/guards/org-access.guard';
import { isRestrictedScope, memberOrgScope, NO_SCOPE_SENTINEL } from '../common/identity/member-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { JwtUser } from '../common/types/jwt-user';
import { bucketMonthly, since180 } from './chart-util';
import { StaffService } from './staff.service';
import { CreateStaffDto, UpdateStaffDto } from './dto/staff.dto';
import { TemplateService } from '../template/template.service';
import { PublishService } from '../publish/publish.service';
import { QualificationPipelineService } from '../qualification/qualification-pipeline.service';
import type { StageCheckInput } from '../qualification/qualification-pipeline.service';
import { qualificationConfig as qualificationCfg } from '../qualification/qualification.config';
import { AuditService } from '../audit/audit.service';
import { RecruitLeadFlowMirrorService, composeRecruitTodoTitle, recruitSubject } from './recruit-flow-mirror.service';
import { WithdrawalFlowMirrorService } from '../wallet/withdrawal-flow-mirror.service';
import { composeWithdrawalTodoTitle } from '../wallet/withdrawal-notice';

type ReqUser = Express.Request & { user: JwtUser };

/**
 * P1：解析代理商「我的团队」接口所用组织 id。
 * - 员工（USER 身份 + AGENT 成员关系）：取其在 OrgStaff 上绑定的代理商 orgId；
 * - legacy 拥有者（AGENT）/ ADMIN 视察：自身即组织（无 subject 机制时回退 req.user.id）。
 */
const agentTeamOrg = (req: ReqUser, subject?: string): string => {
  // 视察视角：ADMIN 选定某代理商后，团队组织落到被视察代理商
  if (subject && req.user.role === 'ADMIN') return subject;
  if (req.user.role === 'USER') {
    const oid = staffOrgIdOf(req.user, 'AGENT');
    if (!oid) throw new ForbiddenException('非该代理商成员');
    return oid;
  }
  return req.user.id;
};

const userSelect = {
  id: true,
  phone: true,
  nickname: true,
  avatar: true,
  realName: true,
  role: true,
  serviceRoles: true,
  pendingServiceRoles: true,
  providerStatus: true,
  status: true,
  regionId: true,
  regionPath: true,
  agentId: true,
  createdAt: true,
} as const;

/**
 * 代理商中心（AGENT 辖区视角）作用域端点。
 * 辖区匹配沿用国标 regionPath 前缀链（与 DataScopeInterceptor 一致）。
 * 复用现有 /api/tickets、/api/messages 的按角色作用域逻辑覆盖反馈/消息页，
 * 本控制器只负责代理商独有的「辖区用户/服务商/订单/结算/看板」。
 */
@Controller('api/agent')
@UseGuards(AuthGuard('jwt'))
export class AgentConsoleController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly staff: StaffService,
    private readonly template: TemplateService,
    private readonly publish: PublishService,
    private readonly qualificationPipeline: QualificationPipelineService,
    private readonly audit: AuditService,
    private readonly recruitMirror: RecruitLeadFlowMirrorService,
    private readonly withdrawalMirror: WithdrawalFlowMirrorService,
  ) {}

  /** 把 JWT 用户转成镜像留痕操作人（含展示名 / 辖区） */
  private mirrorOp(user: JwtUser): {
    id: string;
    role: string;
    name: string | null;
    regionPath: string | null;
  } {
    return {
      id: user.id,
      role: String(user.role),
      name: user.realName || user.nickname || null,
      regionPath: user.regionPath ?? null,
    };
  }

  /** 把 JWT 用户转成管线操作人（含展示名快照） */
  private toActor(user: JwtUser): { id: string; role: 'USER' | 'AGENT' | 'ADMIN'; name: string | null } {
    const role = (['ADMIN', 'AGENT'] as string[]).includes(String(user.role))
      ? (String(user.role) as 'ADMIN' | 'AGENT')
      : 'USER';
    return { id: user.id, role, name: user.realName || user.nickname || null };
  }

  /** 辖区前缀匹配条件；ADMIN（无 regionPath）返回 undefined → 全量 */
  private regionPrefix(user: JwtUser): { startsWith: string } | undefined {
    return user.role === 'AGENT' && user.regionPath
      ? { startsWith: user.regionPath }
      : undefined;
  }

  /**
   * 视察视角作用域解析（对标 provider-console 的 subjectId）：
   * ADMIN 带 ?subject=<代理商id> 时按被视察代理商的辖区(regionPath)/组织(id)收敛，
   * 否则取自身辖区。被视察对象必须是有效代理商且已配置辖区，否则拒绝（避免数据越权泄漏）。
   */
  private async resolveAgentScope(
    req: ReqUser,
    subject?: string,
  ): Promise<{ regionPath?: string; orgId: string }> {
    // 🔴 入团用户（文档 v2.1.0 M-06）：已授权 AGENT 成员按其**组织**收敛数据边界。
    //  - orgId 取成员所属代理商（不是个人 userId，否则全部查空 / 错档）；
    //  - 辖区取该代理商 owner 的 regionPath（与拥有者同一辖区，不跨组织）；
    //  - dataScope 属「仅本人 / 服务域」时用哨兵辖区收窄为查空（fail-closed，
    //    待该域补 self 级过滤后再放开）。
    const memberScope = memberOrgScope(req.user);
    if (memberScope?.orgType === 'AGENT') {
      const owner = await this.prisma.user.findUnique({
        where: { id: memberScope.orgId },
        select: { regionPath: true },
      });
      return {
        // dept/deptAndBelow 的业务域 where 未接真（D2）：与 self/service 同走查空哨兵，
        // 禁止落入 owner.regionPath 辖区全域分支（否则加档即越权）。
        regionPath: isRestrictedScope(memberScope.dataScope)
          ? NO_SCOPE_SENTINEL
          : owner?.regionPath ?? undefined,
        orgId: memberScope.orgId,
      };
    }
    if (subject && req.user.role === 'ADMIN') {
      const agent = await this.prisma.user.findUnique({
        where: { id: subject },
        select: { id: true, role: true, regionPath: true },
      });
      if (!agent || agent.role !== 'AGENT') {
        throw new ForbiddenException('被视察对象不是有效代理商');
      }
      if (!agent.regionPath) {
        throw new ForbiddenException('被视察代理商未配置辖区');
      }
      return { regionPath: agent.regionPath, orgId: agent.id };
    }
    const rp = this.regionPrefix(req.user);
    return { regionPath: rp?.startsWith, orgId: req.user.id };
  }

  /** 辖区概览：注册用户 / 服务商 / 订单 / 反馈 + 流水汇总 */
  @Get('dashboard')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async dashboard(@Req() req: ReqUser, @Query('subject') subject?: string) {
    const scope = await this.resolveAgentScope(req, subject);
    const rp = scope.regionPath ? { startsWith: scope.regionPath } : undefined;
    const userWhere = rp ? { regionPath: rp } : {};
    const orderWhere = rp ? { buyer: { regionPath: rp } } : {};
    const [
      users,
      providers,
      orderTotal,
      dealOrders,
      refundedOrders,
      refundAgg,
      tickets,
      revenue,
      catAgg,
      revRows,
    ] = await this.prisma.$transaction([
      this.prisma.user.count({ where: { ...userWhere, role: 'USER' } }),
      this.prisma.user.count({ where: { ...userWhere, role: 'SERVICE_PROVIDER' } }),
      this.prisma.templateOrder.count({ where: orderWhere }),
      this.prisma.templateOrder.count({ where: { ...orderWhere, status: 'paid' } }),
      this.prisma.templateOrder.count({ where: { ...orderWhere, status: 'refunded' } }),
      // 辖区退款聚合（金额 + 抽成）：退款率(金额口径) 与辖区流水净额
      this.prisma.templateOrder.aggregate({
        where: { ...orderWhere, status: 'refunded' },
        _sum: { amount: true, platformFee: true },
      }),
      this.prisma.ticket.count({ where: rp ? { regionPath: rp } : {} }),
      this.prisma.templateOrder.aggregate({
        where: orderWhere,
        _sum: { amount: true, platformFee: true },
      }),
      // 图表①：辖区服务商发布的服务按类别占比（findMany + 内存聚合，规避 groupBy 类型约束）
      this.prisma.template.findMany({
        where: rp ? { author: { regionPath: { startsWith: rp.startsWith } } } : {},
        select: { category: true },
      }),
      // 图表②：近 180 天辖区流水（按自然月聚合）
      this.prisma.templateOrder.findMany({
        where: rp
          ? { buyer: { regionPath: rp }, createdAt: { gte: since180() } }
          : { createdAt: { gte: since180() } },
        select: { amount: true, createdAt: true },
        take: 2000,
      }),
    ]);
    const catMap = new Map<string, number>();
    for (const t of catAgg) {
      const c = t.category || '未分类';
      catMap.set(c, (catMap.get(c) ?? 0) + 1);
    }
    const serviceCategoryShare = [...catMap.entries()].map(([category, count]) => ({
      category,
      count,
    }));
    const totalPayCents = revenue._sum.amount ?? 0;
    const refundCents = refundAgg._sum.amount ?? 0;
    // 辖区流水 = 总支付 − 退款（净额，退单冲减）
    const totalRevenueCents = Math.max(0, totalPayCents - refundCents);
    const platformFeeCents = Math.max(
      0,
      (revenue._sum.platformFee ?? 0) - (refundAgg._sum.platformFee ?? 0),
    );
    return {
      users,
      providers,
      orderTotal,
      dealOrders,
      refundedOrders,
      dealRate: orderTotal ? Math.round((dealOrders / orderTotal) * 1000) / 10 : 0,
      returnRate: orderTotal ? Math.round((refundedOrders / orderTotal) * 1000) / 10 : 0,
      refundRate: totalPayCents ? Math.round((refundCents / totalPayCents) * 1000) / 10 : 0,
      tickets,
      totalRevenueCents,
      platformFeeCents,
      serviceCategoryShare,
      monthlyRevenue: bucketMonthly(
        revRows.map((r) => ({ amount: r.amount, date: r.createdAt })),
      ),
    };
  }

  /** 辖区用户（role=USER） */
  @Get('users')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async users(
    @Req() req: ReqUser,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('keyword') keyword?: string,
    @Query('subject') subject?: string,
  ) {
    const scope = await this.resolveAgentScope(req, subject);
    const rp = scope.regionPath ? { startsWith: scope.regionPath } : undefined;
    const where: any = { role: 'USER', ...(rp ? { regionPath: rp } : {}) };
    if (keyword) {
      where.OR = [
        { phone: { contains: keyword } },
        { nickname: { contains: keyword } },
      ];
    }
    const p = page ? Number(page) : 1;
    const ps = Math.min(pageSize ? Number(pageSize) : 20, 100);
    const [items, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        skip: (p - 1) * ps,
        take: ps,
        orderBy: { createdAt: 'desc' },
        select: userSelect,
      }),
      this.prisma.user.count({ where }),
    ]);
    return { items, total, page: p, pageSize: ps };
  }

  /** 辖区服务商（role=SERVICE_PROVIDER） */
  @Get('providers')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async providers(
    @Req() req: ReqUser,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('keyword') keyword?: string,
    @Query('subject') subject?: string,
  ) {
    const scope = await this.resolveAgentScope(req, subject);
    const rp = scope.regionPath ? { startsWith: scope.regionPath } : undefined;
    const where: any = { role: 'SERVICE_PROVIDER', ...(rp ? { regionPath: rp } : {}) };
    if (keyword) {
      where.OR = [
        { phone: { contains: keyword } },
        { nickname: { contains: keyword } },
        { realName: { contains: keyword } },
      ];
    }
    const p = page ? Number(page) : 1;
    const ps = Math.min(pageSize ? Number(pageSize) : 20, 100);
    const [items, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        skip: (p - 1) * ps,
        take: ps,
        orderBy: { createdAt: 'desc' },
        select: userSelect,
      }),
      this.prisma.user.count({ where }),
    ]);
    return { items, total, page: p, pageSize: ps };
  }

  /** 辖区订单（买家落在辖区） */
  @Get('orders')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async orders(
    @Req() req: ReqUser,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('status') status?: string,
    @Query('subject') subject?: string,
  ) {
    const scope = await this.resolveAgentScope(req, subject);
    const rp = scope.regionPath ? { startsWith: scope.regionPath } : undefined;
    const where: any = rp ? { buyer: { regionPath: rp } } : {};
    if (status) where.status = status;
    const p = page ? Number(page) : 1;
    const ps = Math.min(pageSize ? Number(pageSize) : 10, 100);
    const [items, total] = await this.prisma.$transaction([
      this.prisma.templateOrder.findMany({
        where,
        skip: (p - 1) * ps,
        take: ps,
        orderBy: { createdAt: 'desc' },
        include: {
          buyer: { select: { id: true, nickname: true, phone: true, regionPath: true } },
          template: { select: { id: true, name: true, category: true, cover: true } },
        },
      }),
      this.prisma.templateOrder.count({ where }),
    ]);
    return { items, total, page: p, pageSize: ps };
  }

  /* ══════════════════ 内容审核 · 模板审核（红线闸口 · 代理一审） ══════════════════
   * 服务商提交模板 → PENDING → 代理商辖区一审（AGENT）→ APPROVED 公开；
   * 总台(ADMIN) 通过 ?subject= 视察辖区抽检，或直接走 /api/templates 总台端点。
   */

  /** 辖区待审模板（PENDING） */
  @Get('templates/pending')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async templatesPending(@Req() req: ReqUser, @Query('subject') subject?: string) {
    const scope = await this.resolveAgentScope(req, subject);
    return this.template.listAgentPending(scope.regionPath);
  }

  /** 辖区模板审核台（全状态，支持 status / keyword / 分页） */
  @Get('templates')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async templates(
    @Req() req: ReqUser,
    @Query('status') status?: string,
    @Query('keyword') keyword?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('subject') subject?: string,
  ) {
    const scope = await this.resolveAgentScope(req, subject);
    const p = page ? Number(page) : 1;
    const ps = Math.min(pageSize ? Number(pageSize) : 20, 100);
    return this.template.listAgentAll(scope.regionPath, status, keyword, (p - 1) * ps, ps);
  }

  /** 代理商一审 / 总台抽检：通过或驳回（驳回须带红线类别） */
  @Patch('templates/:id/review')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async reviewTemplate(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Body() body: { decision: 'APPROVED' | 'REJECTED'; reviewNote?: string; redlineCategory?: string },
    @Query('subject') subject?: string,
  ) {
    const scope = await this.resolveAgentScope(req, subject);
    return this.template.agentReview(id, body.decision, body.reviewNote, req.user.id, scope.regionPath, body.redlineCategory);
  }

  /* ══════════════════ 内容审核 · 作品(服务)审核（红线闸口 · 代理一审） ════════════════
   * 服务商发布作品 → reviewStatus=review_pending（不公开）→ 代理商辖区一审 → approved 公开。
   */

  /** 辖区待审作品（服务商发布，reviewStatus=review_pending） */
  @Get('projects/pending')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async projectsPending(@Req() req: ReqUser, @Query('subject') subject?: string) {
    const scope = await this.resolveAgentScope(req, subject);
    return this.publish.listAgentPendingProjects(scope.regionPath);
  }

  /** 辖区作品审核台（仅服务商作品，按 reviewStatus 过滤 + 分页） */
  @Get('projects')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async projects(
    @Req() req: ReqUser,
    @Query('status') status?: string,
    @Query('keyword') keyword?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('subject') subject?: string,
  ) {
    const scope = await this.resolveAgentScope(req, subject);
    const p = page ? Number(page) : 1;
    const ps = Math.min(pageSize ? Number(pageSize) : 20, 100);
    return this.publish.listAgentAllProjects(scope.regionPath, status, keyword, (p - 1) * ps, ps);
  }

  /** 代理商一审作品：通过或驳回（驳回须带红线类别） */
  @Patch('projects/:id/review')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async reviewProject(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Body() body: { decision: 'APPROVED' | 'REJECTED'; reviewNote?: string; redlineCategory?: string },
    @Query('subject') subject?: string,
  ) {
    const scope = await this.resolveAgentScope(req, subject);
    return this.publish.agentReviewProject(id, body.decision, body.reviewNote, req.user.id, scope.regionPath, body.redlineCategory);
  }

  /* ══════════════════ 我的团队（OrgStaff · orgType=AGENT） ══════════════════
   * 与服务商层同构：岗位池来自 STAFF_ROLE_POOLS.AGENT（无工种联动），
   * 数据范围白名单 self / region / agent，权限池按 agent 层域 + 红线裁剪。
   */

  @Get('team')
  @OrgAccess('AGENT')
  @UseGuards(OrgAccessGuard)
  async team(
    @Req() req: ReqUser,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('subject') subject?: string,
    @Query('q') q?: string,
    @Query('accountStatus') accountStatus?: string,
    @Query('staffRole') staffRole?: string,
    @Query('grantState') grantState?: string,
    @Query('deptId') deptId?: string,
  ) {
    return this.staff.list('AGENT', agentTeamOrg(req, subject), page ? Number(page) : 1, pageSize ? Number(pageSize) : 20,
      { q, accountStatus, staffRole, grantState, deptId, actor: req.user });
  }

  @Get('team/role-pool')
  @OrgAccess('AGENT')
  @UseGuards(OrgAccessGuard)
  async teamRolePool() {
    return this.staff.rolePool('AGENT');
  }

  /* ───────── 加入申请队列（用户「资格申请」JOIN 隧道 · 拥有者审批台）─────────
   * 与服务商侧完全对齐：申请人始终是普通用户，接收后成为本代理商团队成员。
   */

  @Get('team/join-applications')
  @OrgAccess('AGENT', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  async listJoinApplications(
    @Req() req: ReqUser,
    @Query('status') status?: string,
    @Query('subject') subject?: string,
  ) {
    // 视察视角：ADMIN 选定某代理商后，队列必须按被视察代理商的 orgId 查（与 provider 侧同口径）。
    // 历史缺陷：端点未声明/透传 subject，withSubject 注入的 ?subject= 被忽略 → orgId 回落 ADMIN 自己 → 恒空。
    return this.staff.listJoinQueue('AGENT', agentTeamOrg(req, subject), status ?? 'PENDING');
  }

  @Get('team/join-applications/:id')
  @OrgAccess('AGENT', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  async oneJoinApplication(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Query('subject') subject?: string,
  ) {
    return this.staff.oneJoin('AGENT', agentTeamOrg(req, subject), id);
  }

  @Post('team/join-applications/:id/accept')
  @OrgAccess('AGENT', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  async acceptJoinApplication(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Body() body: { staffRole?: string },
    @Query('subject') subject?: string,
  ) {
    const orgId = agentTeamOrg(req, subject);
    const name = await this.orgDisplayName(orgId);
    return this.staff.acceptJoin(req.user, 'AGENT', orgId, name, id, body);
  }

  @Post('team/join-applications/:id/reject')
  @OrgAccess('AGENT', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  async rejectJoinApplication(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Body() body: { reviewNote?: string },
    @Query('subject') subject?: string,
  ) {
    const orgId = agentTeamOrg(req, subject);
    const name = await this.orgDisplayName(orgId);
    return this.staff.rejectJoin(req.user, 'AGENT', orgId, name, id, body?.reviewNote ?? '');
  }

  /** 团队展示名（用于给申请人投递回执消息） */
  private async orgDisplayName(orgId: string): Promise<string> {
    const u = await this.prisma.user.findUnique({
      where: { id: orgId },
      select: { nickname: true, realName: true, phone: true },
    });
    if (!u) return '该团队';
    return u.realName || u.nickname || (u.phone ? `${u.phone.slice(0, 3)}****${u.phone.slice(-4)}` : '该团队');
  }

  @Post('team')
  @OrgAccess('AGENT', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  async createStaff(@Req() req: ReqUser, @Body() dto: CreateStaffDto) {
    return this.staff.create(req.user, 'AGENT', agentTeamOrg(req), dto);
  }

  @Post('team/:id/bind')
  @OrgAccess('AGENT', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  async bindStaff(@Req() req: ReqUser, @Param('id') id: string) {
    return this.staff.bindUser(req.user, 'AGENT', agentTeamOrg(req), id);
  }

  @Patch('team/:id')
  @OrgAccess('AGENT', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  async updateStaff(@Req() req: ReqUser, @Param('id') id: string, @Body() dto: UpdateStaffDto) {
    return this.staff.update(req.user, 'AGENT', agentTeamOrg(req), id, dto);
  }

  @Delete('team/:id')
  @OrgAccess('AGENT', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  async deleteStaff(@Req() req: ReqUser, @Param('id') id: string) {
    return this.staff.remove(req.user, 'AGENT', agentTeamOrg(req), id);
  }

  /** 授权候选项（Q6）：三层岗位/权限/范围/默认，来自 core 真源，前端授权抽屉统一消费 */
  @Get('authorization/options')
  @OrgAccess('AGENT', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  authorizationOptions(@Query('serviceType') serviceType?: string) {
    return this.staff.authorizationOptions('AGENT', serviceType);
  }

  /** 授权：为有效成员分配岗位 / 功能权限 / 数据范围（授权态 → GRANTED） */
  @Post('team/:id/grant')
  @OrgAccess('AGENT', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  async grantStaff(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Body() body: { staffRole?: string; funcPerms?: string[]; dataScope?: string; serviceType?: string },
  ) {
    return this.staff.grant(req.user, 'AGENT', agentTeamOrg(req), id, body ?? {});
  }

  /** 撤销授权：清空功能权限并留痕（授权态 → REVOKED，立即失去工作台准入） */
  @Post('team/:id/grant/revoke')
  @OrgAccess('AGENT', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  async revokeStaffGrant(@Req() req: ReqUser, @Param('id') id: string, @Body() body: { reason?: string }) {
    return this.staff.revokeGrant(req.user, 'AGENT', agentTeamOrg(req), id, body?.reason);
  }

  /** 员工操作时间线（P3 可视化）：仅本组织成员可见，受 OrgAccess 保护 */
  @Get('team/:id/audit-logs')
  @OrgAccess('AGENT', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  async teamMemberAudit(@Req() req: ReqUser, @Param('id') id: string, @Query('take') take?: string) {
    return this.staff.listAudit(id, take ? Number(take) : 100);
  }

  /** 辖区结算汇总（聚合辖区服务商钱包） */
  @Get('wallet')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async wallet(@Req() req: ReqUser, @Query('subject') subject?: string) {
    const scope = await this.resolveAgentScope(req, subject);
    const rp = scope.regionPath ? { startsWith: scope.regionPath } : undefined;
    const where = rp ? { provider: { regionPath: rp } } : {};
    const [count, agg] = await this.prisma.$transaction([
      this.prisma.providerWallet.count({ where }),
      this.prisma.providerWallet.aggregate({
        where,
        _sum: { balance: true, totalIncome: true, withdrawn: true },
      }),
    ]);
    return {
      providerCount: count,
      balanceCents: agg._sum.balance ?? 0,
      totalIncomeCents: agg._sum.totalIncome ?? 0,
      withdrawnCents: agg._sum.withdrawn ?? 0,
    };
  }

  /** 代理商「我的钱包」：自有可分账资金概览（SELF，仅本人，不得被辖区他人看到，R5） */
  @Get('wallet-own')
  @Roles('AGENT')
  @UseGuards(RolesGuard)
  async walletOwn(@Req() req: ReqUser) {
    const agentId = req.user.id; // SELF 收敛
    const wallet = await this.prisma.agentWallet.findUnique({ where: { agentId } });
    const logCount = await this.prisma.agentWalletLog.count({ where: { agentId } });
    const fee = await this.loadAgentFeeConfig();
    return {
      balanceCents: wallet?.balance ?? 0,
      frozenCents: wallet?.frozen ?? 0,
      totalIncomeCents: wallet?.totalIncome ?? 0,
      withdrawnCents: wallet?.withdrawn ?? 0,
      logCount,
      agentRate: fee.agentRate,
      minWithdrawCents: fee.minWithdrawCents,
    };
  }

  /** 自有流水，分页 + type 过滤（SETTLE_IN/WITHDRAW/WITHDRAW_FAIL/ADJUST） */
  @Get('wallet-own/logs')
  @Roles('AGENT')
  @UseGuards(RolesGuard)
  async walletOwnLogs(
    @Req() req: ReqUser,
    @Query('type') type?: string,
    @Query('page') page?: string,
    @Query('take') take?: string,
  ) {
    const agentId = req.user.id;
    const takeN = Math.min(Number(take) || 20, 100);
    const pageN = Math.max(Number(page) || 1, 1);
    const skipN = (pageN - 1) * takeN;
    const where = { agentId, ...(type ? { type } : {}) };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.agentWalletLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: skipN,
        take: takeN,
      }),
      this.prisma.agentWalletLog.count({ where }),
    ]);
    return { items, total, page: pageN, take: takeN };
  }

  /**
   * 结算单（落地 settlePeriod）：把代理商 SETTLE_IN 入账流水按结算周期聚合成结算单。
   * 只读聚合，不触碰资金；随 PlatformFeeConfig.settlePeriod 切换 MONTH/HALF_MONTH/WEEK。
   */
  @Get('wallet-own/settlements')
  @Roles('AGENT')
  @UseGuards(RolesGuard)
  async walletOwnSettlements(@Req() req: ReqUser) {
    const agentId = req.user.id;
    const { settlePeriod } = await this.loadSettleConfig();
    const period = settlePeriod || 'MONTH';
    const logs = await this.prisma.agentWalletLog.findMany({
      where: { agentId, type: 'SETTLE_IN' },
      orderBy: { createdAt: 'asc' },
      select: { amount: true, createdAt: true },
    });
    const buckets = new Map<string, { grossCents: number; count: number; start: Date; end: Date }>();
    for (const log of logs) {
      const { key, start, end } = this.settlementBucket(log.createdAt, period);
      const b = buckets.get(key) ?? { grossCents: 0, count: 0, start, end };
      b.grossCents += log.amount;
      b.count += 1;
      buckets.set(key, b);
    }
    const now = new Date();
    const items = Array.from(buckets.entries())
      .map(([key, b]) => ({
        period: key,
        periodType: period,
        grossCents: b.grossCents,
        count: b.count,
        startAt: b.start,
        endAt: b.end,
        status: b.end < now ? 'SETTLED' : 'OPEN',
      }))
      .sort((a, b) => (a.startAt < b.startAt ? 1 : -1));
    return { items, periodType: period };
  }

  /**
   * 发起提现申请。
   * 校验最低门槛与余额，冻结对应额度并写 WITHDRAW 流水。
   * P3 开关 FEATURE_AGENT_WITHDRAW（默认关）：开启后同步写入 Withdrawal 表
   * （ownerType=AGENT，reviewStage=AGENT_PASSED 直接进入总台终审，U4 单级），
   * 关闭时维持 P2 行为（仅冻结 + 流水占位，不入审）。
   */
  @Post('wallet-own/withdraw')
  @Roles('AGENT')
  @UseGuards(RolesGuard)
  async walletOwnWithdraw(@Req() req: ReqUser, @Body() body: { amount?: number }) {
    const agentId = req.user.id;
    const amount = Math.round(Number(body?.amount));
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('提现金额无效');
    }
    const fee = await this.loadAgentFeeConfig();
    if (fee.minWithdrawCents > 0 && amount < fee.minWithdrawCents) {
      throw new BadRequestException(`提现金额低于最低门槛 ${fee.minWithdrawCents} 分`);
    }
    const withdrawEnabled =
      process.env.FEATURE_AGENT_WITHDRAW === '1' ||
      process.env.FEATURE_AGENT_WITHDRAW === 'true';
    const result = await this.prisma.$transaction(async (tx) => {
      const wallet = await tx.agentWallet.findUnique({ where: { agentId } });
      const balance = wallet?.balance ?? 0;
      if (balance < amount) {
        throw new BadRequestException('余额不足');
      }
      const updated = await tx.agentWallet.update({
        where: { agentId },
        data: {
          balance: { decrement: amount },
          frozen: { increment: amount },
        },
      });
      // P3：写 Withdrawal（ownerType=AGENT），待总台终审放款
      let withdrawalId: string | null = null;
      if (withdrawEnabled) {
        const wd = await tx.withdrawal.create({
          data: {
            ownerType: 'AGENT',
            agentId,
            walletId: wallet!.id,
            amount,
            currency: 'CNY',
            status: 'pending',
            reviewStage: 'AGENT_PASSED', // 自有提现一审由自己发起，直接进总台终审（U4 单级）
          },
        });
        withdrawalId = wd.id;
        // 同事务镜像投影（资金零触碰：仅投影状态，绝不动 balance/frozen）
        await this.withdrawalMirror.mirror(
          tx,
          {
            id: wd.id,
            ownerType: 'AGENT',
            providerId: null,
            agentId,
            amount,
            status: wd.status,
            reviewStage: wd.reviewStage,
            regionPath: req.user.regionPath ?? null,
            initiatorId: agentId,
            initiatorRole: 'AGENT',
            titleHint: composeWithdrawalTodoTitle({ amount, ownerType: 'AGENT' }),
          },
          this.mirrorOp(req.user),
        );
      }
      const log = await tx.agentWalletLog.create({
        data: {
          agentId,
          type: 'WITHDRAW',
          amount: -amount,
          balanceAfter: updated.balance,
          refType: 'WITHDRAWAL',
          refId: withdrawalId,
          note: withdrawEnabled ? '提现申请（已入 Withdrawal，待总台终审）' : 'P2 提现申请（冻结，待 P3 终审放款）',
        },
      });
      return { balanceAfter: updated.balance, frozen: updated.frozen, logId: log.id, withdrawalId };
    });
    return result;
  }

  /** 读取代理商钱包相关配置（PlatformFeeConfig 单例，带兜底） */
  private async loadAgentFeeConfig(): Promise<{
    agentRate: number;
    minWithdrawCents: number;
  }> {
    try {
      const cfg = await this.prisma.platformFeeConfig.findUnique({
        where: { id: 'default' },
      });
      if (cfg) {
        return { agentRate: cfg.agentRate, minWithdrawCents: cfg.minWithdrawCents };
      }
    } catch {
      // 配置表缺失时安全回落
    }
    return { agentRate: 0, minWithdrawCents: 0 };
  }

  /** 读取结算周期配置（PlatformFeeConfig 单例，带兜底 MONTH） */
  private async loadSettleConfig(): Promise<{ settlePeriod: string }> {
    try {
      const cfg = await this.prisma.platformFeeConfig.findUnique({ where: { id: 'default' } });
      if (cfg) return { settlePeriod: cfg.settlePeriod || 'MONTH' };
    } catch {
      // 配置表缺失时安全回落
    }
    return { settlePeriod: 'MONTH' };
  }

  /** 按结算周期把时间戳归入周期桶，返回桶 key 与 [start, end) 边界（UTC） */
  private settlementBucket(d: Date, period: string): { key: string; start: Date; end: Date } {
    const dt = new Date(d);
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth();
    if (period === 'WEEK') {
      const day = dt.getUTCDay(); // 0=Sun..6=Sat
      const diffToMon = (day + 6) % 7;
      const start = new Date(Date.UTC(y, m, dt.getUTCDate() - diffToMon, 0, 0, 0));
      const end = new Date(Date.UTC(y, m, dt.getUTCDate() - diffToMon + 7, 0, 0, 0));
      const wk = Math.ceil((dt.getUTCDate() - diffToMon) / 7);
      return { key: `${y}-W${wk}`, start, end };
    }
    if (period === 'HALF_MONTH') {
      const half = dt.getUTCDate() <= 15 ? 1 : 2;
      const startDay = half === 1 ? 1 : 16;
      const endDay = half === 1 ? 15 : new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
      const start = new Date(Date.UTC(y, m, startDay, 0, 0, 0));
      const end = new Date(Date.UTC(y, m, endDay, 0, 0, 0));
      return { key: `${y}-${String(m + 1).padStart(2, '0')}-H${half}`, start, end };
    }
    // 默认 MONTH
    const start = new Date(Date.UTC(y, m, 1, 0, 0, 0));
    const end = new Date(Date.UTC(y, m + 1, 0, 0, 0, 0));
    return { key: `${y}-${String(m + 1).padStart(2, '0')}`, start, end };
  }

  /* ══════════════════ 辖区业务申请（入驻审批 · 代理一审） ══════════════════
   * 用户「入驻」资格升级隧道：FIRST_PENDING（待初审）→ FIRST_PASSED（待补资料）
   * → FINAL_PENDING（待终审）→ APPROVED（变更平台身份）。
   * 代理商只做「代理一审」（FIRST_PENDING → FIRST_PASSED / REJECTED），**不触碰身份变更**；
   * 身份变更（role 落地）仅总台 ADMIN 终审（final）环节执行。辖区按申请 regionPath 收敛。
   */

  /** 辖区资格申请队列（只读，regionPath 前缀收敛） */
  @Get('qualifications')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async qualifications(
    @Req() req: ReqUser,
    @Query('status') status?: string,
    @Query('kind') kind?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('subject') subject?: string,
  ) {
    const scope = await this.resolveAgentScope(req, subject);
    const rp = scope.regionPath ? { startsWith: scope.regionPath } : undefined;
    if (req.user.role === 'AGENT' && !scope.regionPath) return { items: [], total: 0 };
    const where: any = rp ? { regionPath: rp } : {};
    // 显式传 status 时按传入值过滤；不再无条件排除 WITHDRAWN —— 交由下方可见性条件统一裁决，
    // 否则「上层已审理过、后被撤回」的单会被顶层 status 过滤一并误杀，审批留痕随之上层不可见。
    if (status) where.status = status;
    // 撤回后上层不可见：仅隐藏「从未被上层审理过就被申请人撤回」的单；
    // 上层曾作出裁定（通过 / 驳回 / 打回）的单即便最终撤回，仍保留可见以留存审批留痕。
    where.AND = [this.qualificationPipeline.upperVisibleWhere()];
    // 入驻层次过滤（provider / agent）。不设默认值，避免 ADMIN 经此端点视察时漏看某一类，
    // 由前端按需传 kind（代理商一审队列默认传 provider）。
    if (kind) where.kind = kind;
    const p = page ? Number(page) : 1;
    const ps = Math.min(pageSize ? Number(pageSize) : 20, 100);
    const [items, total] = await this.prisma.$transaction([
      this.prisma.qualificationApplication.findMany({
        where,
        skip: (p - 1) * ps,
        take: Math.min(ps, qualificationCfg.maxPageSize),
        orderBy: { createdAt: 'desc' },
        include: { user: { select: { id: true, nickname: true, realName: true, phone: true, role: true } } },
      }),
      this.prisma.qualificationApplication.count({ where }),
    ]);
    // 轻量装配：只补单号与进度（纯计算，不查流转记录），保证与总台/申请端口径一致
    const enriched = await Promise.all(
      items.map(async (it) => {
        const { user, ...rest } = it as typeof it & { user?: unknown };
        const assembled = await this.qualificationPipeline.assemble(rest, {
          includeTransitions: false,
          includeStageChecks: false,
          persistCode: false,
        });
        return { ...assembled, user };
      }),
    );
    return { items: enriched, total, page: p, pageSize: ps };
  }

  /** 代理一审（仅 FIRST_PENDING → FIRST_PASSED / REJECTED；不落地身份变更） */
  @Patch('qualifications/:id/review')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async reviewQualification(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Body() body: { pass: boolean; note?: string },
    @Query('subject') subject?: string,
  ) {
    const scope = await this.resolveAgentScope(req, subject);
    const rp = scope.regionPath;
    const app = await this.prisma.qualificationApplication.findUnique({ where: { id } });
    if (!app) throw new NotFoundException('申请不存在');
    if (rp) {
      if (!app.regionPath || !app.regionPath.startsWith(rp)) {
        throw new ForbiddenException('超出辖区范围');
      }
    } else if (req.user.role === 'AGENT') {
      throw new ForbiddenException('代理商未配置辖区');
    }
    if (app.status !== 'FIRST_PENDING') {
      // 已一审通过 / 已终审：属「状态已变更」，用 409 让前端刷新（幂等语义），
      // 与并发场景的 409 同口径；其余非法状态沿用原 400 文案，不破坏既有前端提示。
      if (['FIRST_PASSED', 'FINAL_PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN'].includes(app.status)) {
        throw new ConflictException('申请状态已变更，请刷新后重试');
      }
      throw new BadRequestException('当前状态不可初审（仅待初审可代理一审）');
    }
    const note = (body.note ?? '').toString().trim() || null;
    // 驳回原因必填：与总台终审同口径，避免用户无从整改
    if (!body.pass && !note) throw new BadRequestException('请填写驳回原因');
    if (note && note.length > qualificationCfg.maxNoteLength) {
      throw new BadRequestException(`审核意见不得超过 ${qualificationCfg.maxNoteLength} 字`);
    }
    const status = body.pass ? 'FIRST_PASSED' : 'REJECTED';
    const action = body.pass ? 'FIRST_REVIEW_PASS' : 'FIRST_REVIEW_REJECT';
    const actor = this.toActor(req.user);

    // 一审关的逐项校验结果（双端可展开查看「资格要求 / 校验结果 / 不满足项」）
    const mat = this.qualificationPipeline.checkMaterials(app);
    const stageChecks: StageCheckInput[] = [
      {
        stage: 'FIRST_REVIEW',
        itemCode: 'FR_MATERIALS',
        passed: mat.complete,
        level: 'HIGH',
        detail: mat.complete ? '六项资质材料齐全' : `材料缺失：${mat.missing.join('、')}`,
      },
      {
        stage: 'FIRST_REVIEW',
        itemCode: 'FR_REGION',
        passed: !!app.regionPath && (!rp || app.regionPath.startsWith(rp)),
        level: 'HIGH',
        detail: app.regionPath ? `区域 ${app.regionPath} 在审方辖区内` : '区域缺失',
      },
      {
        stage: 'FIRST_REVIEW',
        itemCode: 'FR_CERT',
        passed: true,
        level: 'HIGH',
        detail: app.certNo ? '证件号已由提交阶段唯一性预检覆盖' : '未填写证件号，待补料阶段复核',
      },
    ];

    // 走管线：条件更新防并发 + 同事务留痕 + 幂等键（重复点击安全）
    // 幂等键随「重提」轮次自增：被驳回/撤回后重提会进入新一轮一审，旧一审幂等键不可跨轮复用，
    // 否则重提后的再次驳回会被静默丢弃（状态机卡死，违背「驳回→重提→再驳回」闭环）。
    const reviewCycle = await this.prisma.qualificationTransition.count({
      where: { applicationId: id, action: 'RESUBMIT' },
    });
    const outcome = await this.qualificationPipeline.transition({
      applicationId: id,
      action,
      actor,
      reason: note,
      expectStatus: ['FIRST_PENDING'],
      toStatus: status,
      data: { reviewNote: note, firstReviewedById: req.user.id, firstReviewedAt: new Date() },
      stageChecks,
      idempotencyKey: `${action}:${id}:c${reviewCycle}`,
    });
    await this.prisma.auditLog
      .create({
        data: {
          actorId: req.user.id,
          action: 'AGENT_QUALIFICATION_FIRST_REVIEW',
          targetType: 'QUALIFICATION_APPLICATION',
          targetId: id,
          reason: note,
          after: { status },
        },
      })
      .catch((e: any) => console.error(`[qualification] 一审审计留痕失败 app=${id}: ${e?.message}`));
    // 一审结果通知
    await this.notifyQualificationResult(req.user, app, status, note).catch((e: any) =>
      console.error(`[qualification] 一审回执投递失败 app=${id}: ${e?.message}`),
    );
    // 一审已处理 → 消解「一审待办」
    await this.prisma.message
      .deleteMany({ where: { bizType: 'QUALIFICATION_FIRST', bizId: id } })
      .catch(() => undefined);
    const updated = await this.prisma.qualificationApplication.findUnique({ where: { id } });
    return {
      ...(await this.qualificationPipeline.assemble(updated!, { includeStageChecks: true })),
      duplicated: outcome.duplicated,
    };
  }

  /** 入驻一审回执：MessageScope=USER 定向投递，与总台终审回执同口径 */
  private async notifyQualificationResult(
    actor: { id: string; role: string },
    app: { id: string; userId: string; kind: string },
    status: string,
    note: string | null,
  ) {
    const layer = app.kind === 'agent' ? '代理商' : '服务商';
    const code = (app.id || '').slice(-6).toUpperCase();
    const payload =
      status === 'FIRST_PASSED'
        ? {
            title: `${layer}入驻资格初审通过（${code}）`,
            content: '您的资格申请已通过辖区代理商初审，请补充完整资料后进入管理总台终审。',
          }
        : status === 'REJECTED'
          ? {
              title: `${layer}入驻资格初审未通过（${code}）`,
              content: note ? `未通过原因：${note}。请修改后重新提交。` : '您的资格申请未通过初审，请修改后重新提交。',
            }
          : null;
    if (!payload) return;
    await this.prisma.message.create({
      data: {
        type: 'NOTICE',
        scope: 'USER',
        title: payload.title,
        content: payload.content,
        status: 'PUBLISHED',
        authorId: actor.id,
        authorRole: actor.role as any,
        recipientId: app.userId,
      },
    });
  }

  /* ══════════════════ 辖区合同管理（只读） ══════════════════
   * 代理商查看辖区内服务商合同（provider.regionPath 前缀收敛）。签约/编辑属服务商自身职能，
   * 代理商仅辖区可见，不做写操作。
   */

  /** 辖区合同列表（regionPath 前缀收敛） */
  @Get('contracts')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async contracts(
    @Req() req: ReqUser,
    @Query('signStage') signStage?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('subject') subject?: string,
  ) {
    const scope = await this.resolveAgentScope(req, subject);
    const rp = scope.regionPath ? { startsWith: scope.regionPath } : undefined;
    if (req.user.role === 'AGENT' && !scope.regionPath) return { items: [], total: 0 };
    const where: any = rp ? { provider: { regionPath: rp } } : {};
    if (signStage) where.signStage = signStage;
    const p = page ? Number(page) : 1;
    const ps = Math.min(pageSize ? Number(pageSize) : 20, 100);
    const [items, total] = await this.prisma.$transaction([
      this.prisma.providerContract.findMany({
        where,
        skip: (p - 1) * ps,
        take: ps,
        orderBy: { createdAt: 'desc' },
        include: { provider: { select: { id: true, nickname: true, phone: true, regionPath: true } } },
      }),
      this.prisma.providerContract.count({ where }),
    ]);
    return { items, total, page: p, pageSize: ps };
  }

  /* ══════════════════ 自身域 · 代理协议（AGENCY 合同，SELF 作用域） ══════════════════
   * 与上面「辖区合同」严格区分：此处查的是**代理商自己**与平台签署的区域代理协议
   * （ProviderContract.type='AGENCY'、合同号 HT-YYYY-AGxxx、providerId=登录者本人），
   * 属自身域（SELF），绝不可按 regionPath 前缀过滤——那会把辖区服务商合同混进来。
   * ADMIN 视察 agent 视角时可用 ?subject=<代理商id> 读取被视察对象自身的代理协议。
   * 签约 / 编辑属服务商与总台职能，代理商本页只读。
   */

  /** 解析代理协议自身域目标用户：ADMIN+subject→被视察代理商；否则登录者本人（SELF）。 */
  private async resolveAgencyContractOwner(req: ReqUser, subject?: string): Promise<string> {
    if (subject && req.user.role === 'ADMIN') {
      const agent = await this.prisma.user.findUnique({
        where: { id: subject },
        select: { id: true, role: true },
      });
      if (!agent || agent.role !== 'AGENT') throw new ForbiddenException('被视察对象不是有效代理商');
      return agent.id;
    }
    // 自身域恒取登录者：ADMIN 无 subject 时取自身（一般无 AGENCY 合同，返回空），
    // AGENT 自助取自身。不按 regionPath 收敛。
    return req.user.id;
  }

  /** 我的代理协议列表（SELF：providerId=本人, type=AGENCY） */
  @Get('agency-contracts')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async agencyContracts(
    @Req() req: ReqUser,
    @Query('signStage') signStage?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('subject') subject?: string,
  ) {
    const ownerId = await this.resolveAgencyContractOwner(req, subject);
    const where: any = { providerId: ownerId, type: 'AGENCY' };
    if (signStage) where.signStage = signStage;
    const p = page ? Number(page) : 1;
    const ps = Math.min(pageSize ? Number(pageSize) : 20, 100);
    const [items, total] = await this.prisma.$transaction([
      this.prisma.providerContract.findMany({
        where,
        skip: (p - 1) * ps,
        take: ps,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.providerContract.count({ where }),
    ]);
    return { items, total, page: p, pageSize: ps };
  }

  /** 我的代理协议详情（SELF；以 id + providerId + type 三重收敛，杜绝交叉读取） */
  @Get('agency-contracts/:id')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async agencyContractDetail(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Query('subject') subject?: string,
  ) {
    const ownerId = await this.resolveAgencyContractOwner(req, subject);
    const item = await this.prisma.providerContract.findFirst({
      where: { id, providerId: ownerId, type: 'AGENCY' },
    });
    if (!item) throw new NotFoundException('代理协议不存在或无权查看');
    return item;
  }

  /* ══════════════════ 辖区提现初审（代理一审 → 总台终审） ══════════════════
   * 代理商对辖区服务商提现做「一审」标记（reviewStage），**不触碰资金闸门**（status 仍 pending）；
   * 资金放行（status pending→paid）与驳回退款仅总台 ADMIN 终审执行。辖区按 provider.regionPath 收敛。
   */

  /** 辖区提现列表（regionPath 前缀收敛） */
  @Get('withdrawals')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async agentWithdrawals(
    @Req() req: ReqUser,
    @Query('status') status?: string,
    @Query('reviewStage') reviewStage?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('subject') subject?: string,
  ) {
    const scope = await this.resolveAgentScope(req, subject);
    const rp = scope.regionPath ? { startsWith: scope.regionPath } : undefined;
    if (req.user.role === 'AGENT' && !scope.regionPath) return { items: [], total: 0 };
    const where: any = rp ? { provider: { regionPath: rp } } : {};
    // 仅辖区服务商提现进入代理一审；代理商自有提现（ownerType=AGENT）走总台终审，不在此队列（U4）
    where.ownerType = 'PROVIDER';
    if (status) where.status = status;
    if (reviewStage) where.reviewStage = reviewStage;
    const p = page ? Number(page) : 1;
    const ps = Math.min(pageSize ? Number(pageSize) : 20, 100);
    const [items, total] = await this.prisma.$transaction([
      this.prisma.withdrawal.findMany({
        where,
        skip: (p - 1) * ps,
        take: ps,
        orderBy: { createdAt: 'desc' },
        include: {
          provider: { select: { id: true, nickname: true, phone: true, regionPath: true } },
        },
      }),
      this.prisma.withdrawal.count({ where }),
    ]);
    // walletId 为纯字符串引用（不再走 wallet 关系）；此处补查服务商钱包余额供前端展示
    const providerIds = items.map((it: any) => it.providerId).filter(Boolean);
    const wallets = providerIds.length
      ? await this.prisma.providerWallet.findMany({
          where: { providerId: { in: providerIds } },
          select: { providerId: true, balance: true },
        })
      : [];
    const walletMap = new Map(wallets.map((w: any) => [w.providerId, w.balance]));
    const itemsWithWallet = items.map((it: any) => ({
      ...it,
      walletBalanceCents: walletMap.get(it.providerId) ?? 0,
    }));
    return { items: itemsWithWallet, total, page: p, pageSize: ps };
  }

  /** 代理一审标记（仅 pending + AGENT_PENDING 可标记；不动资金） */
  @Patch('withdrawals/:id/review')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async reviewWithdrawal(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Body() body: { pass: boolean; note?: string },
    @Query('subject') subject?: string,
  ) {
    const scope = await this.resolveAgentScope(req, subject);
    const rp = scope.regionPath;
    const w = await this.prisma.withdrawal.findUnique({
      where: { id },
      include: { provider: { select: { regionPath: true } } },
    });
    if (!w) throw new NotFoundException('提现记录不存在');
    if (rp) {
      if (!w.provider?.regionPath || !w.provider.regionPath.startsWith(rp)) {
        throw new ForbiddenException('超出辖区范围');
      }
    } else if (req.user.role === 'AGENT') {
      throw new ForbiddenException('代理商未配置辖区');
    }
    if (w.status !== 'pending') throw new BadRequestException('该提现已处理（资金闸门已闭合）');
    if (w.reviewStage !== 'AGENT_PENDING') throw new BadRequestException('该提现已初审');
    // 解析镜像投影所需辖区（PROVIDER → 服务商辖区；AGENT 自有提现 → 该代理商自身辖区）
    let mirrorRegion: string | null = w.provider?.regionPath ?? null;
    if (w.ownerType === 'AGENT' && w.agentId) {
      const agent = await this.prisma.user.findUnique({
        where: { id: w.agentId },
        select: { regionPath: true },
      });
      mirrorRegion = agent?.regionPath ?? null;
    }
    const stage = body.pass ? 'AGENT_PASSED' : 'AGENT_REJECTED';
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.withdrawal.update({
        where: { id },
        data: { reviewStage: stage, agentReviewedById: req.user.id, agentReviewedAt: new Date() },
      });
      await this.withdrawalMirror.mirror(
        tx,
        {
          id: row.id,
          ownerType: row.ownerType,
          providerId: row.providerId,
          agentId: row.agentId,
          amount: row.amount,
          status: row.status,
          reviewStage: row.reviewStage,
          regionPath: mirrorRegion,
          initiatorId:
            row.ownerType === 'AGENT' ? (row.agentId ?? req.user.id) : (row.providerId ?? req.user.id),
          initiatorRole: row.ownerType === 'AGENT' ? 'AGENT' : 'SERVICE_PROVIDER',
          titleHint: composeWithdrawalTodoTitle({ amount: row.amount, ownerType: row.ownerType }),
        },
        this.mirrorOp(req.user),
      );
      return row;
    });
    await this.audit.log({
      actor: req.user,
      action: 'AGENT_WITHDRAWAL_FIRST_REVIEW',
      targetType: 'WITHDRAWAL',
      targetId: id,
      reason: body.note ?? null,
      after: { reviewStage: stage },
    });
    return updated;
  }

  /* ══════════════════ 招商拓展（代理商专有 · 招商意向池） ══════════════════
   * 区别于服务商自驱动的「资格申请」隧道：招商意向由代理商主动拓客登记，辖区隔离。
   */

  /** 辖区招商意向列表（regionPath 前缀收敛） */
  @Get('recruits')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async recruits(
    @Req() req: ReqUser,
    @Query('stage') stage?: string,
    @Query('keyword') keyword?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('subject') subject?: string,
  ) {
    const scope = await this.resolveAgentScope(req, subject);
    const rp = scope.regionPath ? { startsWith: scope.regionPath } : undefined;
    if (req.user.role === 'AGENT' && !scope.regionPath) return { items: [], total: 0 };
    const where: any = rp ? { regionPath: rp } : {};
    if (stage) where.stage = stage;
    if (keyword) {
      where.OR = [
        { name: { contains: keyword } },
        { phone: { contains: keyword } },
      ];
    }
    const p = page ? Number(page) : 1;
    const ps = Math.min(pageSize ? Number(pageSize) : 20, 100);
    const [items, total] = await this.prisma.$transaction([
      this.prisma.recruitLead.findMany({
        where,
        skip: (p - 1) * ps,
        take: ps,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.recruitLead.count({ where }),
    ]);
    return { items, total, page: p, pageSize: ps };
  }

  /** 新建招商意向（归属当前代理商辖区；regionPath 由辖区推导，保证辖区隔离） */
  @Post('recruits')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async createRecruit(@Req() req: ReqUser, @Body() body: any, @Query('subject') subject?: string) {
    const scope = await this.resolveAgentScope(req, subject);
    const name = (body.name || '').toString().trim();
    if (!name) throw new BadRequestException('意向主体名称必填');
    const phone = (body.phone || '').toString().trim();
    if (!/^\d{11}$/.test(phone)) throw new BadRequestException('手机号须为 11 位数字');
    // regionPath 默认取辖区前缀；若前端提供，必须落在辖区内（辖区隔离）
    const regionPath = (body.regionPath || scope.regionPath || '').toString().trim();
    if (!regionPath) throw new BadRequestException('代理商未配置辖区，无法登记招商意向');
    if (scope.regionPath && !regionPath.startsWith(scope.regionPath)) {
      throw new ForbiddenException('意向区域超出辖区范围');
    }
    const ownerAgentId = scope.orgId;
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.recruitLead.create({
        data: {
          name,
          phone,
          regionPath,
          regionLabel: body.regionLabel || null,
          intro: (body.intro || '').toString().trim() || null,
          stage: 'NEW',
          ownerAgentId,
        },
      });
      // 同事务镜像投影（失败隔离：mirror 内部 catch 仅 log，绝不回滚领域）
      await this.recruitMirror.mirror(
        tx,
        {
          id: created.id,
          ownerAgentId,
          stage: created.stage,
          regionPath: created.regionPath,
          initiatorRole: 'AGENT',
          titleHint: composeRecruitTodoTitle(created),
          subject: recruitSubject(created),
        },
        this.mirrorOp(req.user),
      );
      return created;
    });
  }

  /** 更新招商意向阶段（辖区收敛） */
  @Patch('recruits/:id')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async updateRecruit(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Body() body: { stage?: string },
    @Query('subject') subject?: string,
  ) {
    const scope = await this.resolveAgentScope(req, subject);
    const rp = scope.regionPath;
    const lead = await this.prisma.recruitLead.findUnique({ where: { id } });
    if (!lead) throw new NotFoundException('招商意向不存在');
    if (rp) {
      if (!lead.regionPath || !lead.regionPath.startsWith(rp)) {
        throw new ForbiddenException('超出辖区范围');
      }
    } else if (req.user.role === 'AGENT') {
      throw new ForbiddenException('代理商未配置辖区');
    }
    const STAGES = ['NEW', 'CONTACTED', 'WON', 'LOST'];
    const stage = body.stage && STAGES.includes(body.stage) ? body.stage : lead.stage;
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.recruitLead.update({ where: { id }, data: { stage } });
      await this.recruitMirror.mirror(
        tx,
        {
          id: updated.id,
          ownerAgentId: updated.ownerAgentId,
          stage: updated.stage,
          regionPath: updated.regionPath,
          initiatorRole: 'AGENT',
          titleHint: composeRecruitTodoTitle(updated),
          subject: recruitSubject(updated),
        },
        this.mirrorOp(req.user),
      );
      return updated;
    });
  }

  /**
   * 招商意向 → 入驻邀请（方案 §3.4 / §7-9）。
   *
   * 设计取舍：**不代客提交资格申请**。意向主体此时通常尚未注册、也没有资质材料，
   * 由代理商代填既无法提供真实材料（材料已强制必填），也会让代理商既招揽又自审
   * （第一闸口形同虚设）。因此本端点只做两件事：意向置 WON + 产出带手机号预填的
   * 入驻邀请链接，由意向主体本人完成注册与资料提交，走标准两段审。
   */
  @Post('recruits/:id/convert')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async convertRecruit(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Query('subject') subject?: string,
  ) {
    const scope = await this.resolveAgentScope(req, subject);
    const rp = scope.regionPath;
    const lead = await this.prisma.recruitLead.findUnique({ where: { id } });
    if (!lead) throw new NotFoundException('招商意向不存在');
    if (rp) {
      if (!lead.regionPath || !lead.regionPath.startsWith(rp)) {
        throw new ForbiddenException('超出辖区范围');
      }
    } else if (req.user.role === 'AGENT') {
      throw new ForbiddenException('代理商未配置辖区');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.recruitLead.update({
        where: { id },
        data: { stage: 'WON' },
      });
      await this.recruitMirror.mirror(
        tx,
        {
          id: row.id,
          ownerAgentId: row.ownerAgentId,
          stage: row.stage,
          regionPath: row.regionPath,
          initiatorRole: 'AGENT',
          titleHint: composeRecruitTodoTitle(row),
          subject: recruitSubject(row),
        },
        this.mirrorOp(req.user),
      );
      return row;
    });
    await this.audit.log({
      actor: req.user,
      action: 'RECRUIT_CONVERT_TO_INVITE',
      targetType: 'RECRUIT_LEAD',
      targetId: id,
      reason: '招商意向转为入驻邀请（由意向主体本人提交申请）',
      after: { stage: 'WON', phone: lead.phone },
    });

    const webOrigin = process.env.WEB_ORIGIN || 'http://localhost:5173';
    const inviteUrl = `${webOrigin}/onboarding?intent=provider&phone=${encodeURIComponent(lead.phone)}`;
    return { ...updated, inviteUrl };
  }

  /* ══════════════════ 批量代理一审（与单条同守卫：辖区收敛 + 状态校验 + 审计） ══════════════════
   * 批量仅做一审标记（入驻 FIRST_PASSED/REJECTED；提现 reviewStage），不触碰身份变更 / 资金闸门；
   * 二者仍由总台 ADMIN 终审。任一条越权 / 状态不可审均计入 failed，不影响其余条（部分成功）。
   */

  /** 批量代理一审 · 入驻审批 */
  @Patch('qualifications/batch-review')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async batchReviewQualification(
    @Req() req: ReqUser,
    @Body() body: { ids: string[]; pass: boolean; note?: string },
    @Query('subject') subject?: string,
  ) {
    const scope = await this.resolveAgentScope(req, subject);
    const rp = scope.regionPath;
    if (!Array.isArray(body.ids) || !body.ids.length) throw new BadRequestException('请选择至少一条记录');
    if (body.ids.length > qualificationCfg.maxBatchReview) {
      throw new BadRequestException(`单批最多处理 ${qualificationCfg.maxBatchReview} 条`);
    }
    const note = (body.note ?? '').toString().trim() || null;
    // 批量驳回同样要求原因必填（现状缺陷：批量路径完全没校验，可凭空驳回一片申请）
    if (!body.pass && !note) throw new BadRequestException('请填写驳回原因');
    if (note && note.length > qualificationCfg.maxNoteLength) {
      throw new BadRequestException(`审核意见不得超过 ${qualificationCfg.maxNoteLength} 字`);
    }
    const actor = this.toActor(req.user);
    const action = body.pass ? 'FIRST_REVIEW_PASS' : 'FIRST_REVIEW_REJECT';
    const status = body.pass ? 'FIRST_PASSED' : 'REJECTED';
    const failed: { id: string; reason: string }[] = [];
    let success = 0;
    for (const id of body.ids) {
      try {
        const app = await this.prisma.qualificationApplication.findUnique({ where: { id } });
        if (!app) { failed.push({ id, reason: '申请不存在' }); continue; }
        if (rp) {
          if (!app.regionPath || !app.regionPath.startsWith(rp)) { failed.push({ id, reason: '超出辖区范围' }); continue; }
        } else if (req.user.role === 'AGENT') { failed.push({ id, reason: '代理商未配置辖区' }); continue; }
        if (app.status !== 'FIRST_PENDING') { failed.push({ id, reason: '状态不可初审' }); continue; }
        // 走管线（与单条一审同口径）：条件更新 + 留痕 + 幂等键 + 落一审关校验
        // 幂等键随「重提」轮次自增：被驳回/撤回后重提进入新一轮一审，旧一键不可跨轮复用
        const reviewCycle = await this.prisma.qualificationTransition.count({
          where: { applicationId: id, action: 'RESUBMIT' },
        });
        const mat = this.qualificationPipeline.checkMaterials(app);
        await this.qualificationPipeline.transition({
          applicationId: id,
          action,
          actor,
          reason: note,
          expectStatus: ['FIRST_PENDING'],
          toStatus: status,
          data: { reviewNote: note, firstReviewedById: req.user.id, firstReviewedAt: new Date() },
          stageChecks: [
            {
              stage: 'FIRST_REVIEW',
              itemCode: 'FR_MATERIALS',
              passed: mat.complete,
              level: 'HIGH',
              detail: mat.complete ? '六项资质材料齐全' : `材料缺失：${mat.missing.join('、')}`,
            },
            {
              stage: 'FIRST_REVIEW',
              itemCode: 'FR_REGION',
              passed: !!app.regionPath,
              level: 'HIGH',
              detail: app.regionPath ? `区域 ${app.regionPath} 在审方辖区内` : '区域缺失',
            },
          ],
          idempotencyKey: `${action}:${id}:c${reviewCycle}`,
        });
        await this.prisma.auditLog
          .create({
            data: {
              actorId: req.user.id,
              action: 'AGENT_QUALIFICATION_FIRST_REVIEW',
              targetType: 'QUALIFICATION_APPLICATION',
              targetId: id,
              reason: note,
              after: { status, batch: true },
            },
          })
          .catch(() => undefined);
        await this.notifyQualificationResult(req.user, app, status, note).catch(() => undefined);
        await this.prisma.message
          .deleteMany({ where: { bizType: 'QUALIFICATION_FIRST', bizId: id } })
          .catch(() => undefined);
        success++;
      } catch (e: any) {
        failed.push({ id, reason: e?.message || '处理失败' });
      }
    }
    return { success, failed };
  }

  /** 批量代理一审 · 提现初审 */
  @Patch('withdrawals/batch-review')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async batchReviewWithdrawal(
    @Req() req: ReqUser,
    @Body() body: { ids: string[]; pass: boolean; note?: string },
    @Query('subject') subject?: string,
  ) {
    const scope = await this.resolveAgentScope(req, subject);
    const rp = scope.regionPath;
    if (!Array.isArray(body.ids) || !body.ids.length) throw new BadRequestException('请选择至少一条记录');
    const failed: { id: string; reason: string }[] = [];
    let success = 0;
    for (const id of body.ids) {
      try {
        const w = await this.prisma.withdrawal.findUnique({ where: { id }, include: { provider: { select: { regionPath: true } } } });
        if (!w) { failed.push({ id, reason: '提现记录不存在' }); continue; }
        if (rp) {
          if (!w.provider?.regionPath || !w.provider.regionPath.startsWith(rp)) { failed.push({ id, reason: '超出辖区范围' }); continue; }
        } else if (req.user.role === 'AGENT') { failed.push({ id, reason: '代理商未配置辖区' }); continue; }
        if (w.status !== 'pending') { failed.push({ id, reason: '资金闸门已闭合' }); continue; }
        if (w.reviewStage !== 'AGENT_PENDING') { failed.push({ id, reason: '已初审' }); continue; }
        const stage = body.pass ? 'AGENT_PASSED' : 'AGENT_REJECTED';
        await this.prisma.withdrawal.update({
          where: { id },
          data: { reviewStage: stage, agentReviewedById: req.user.id, agentReviewedAt: new Date() },
        });
        await this.audit.log({
          actor: req.user,
          action: 'AGENT_WITHDRAWAL_FIRST_REVIEW',
          targetType: 'WITHDRAWAL',
          targetId: id,
          reason: body.note ?? null,
          after: { reviewStage: stage, batch: true },
        });
        success++;
      } catch (e: any) {
        failed.push({ id, reason: e?.message || '处理失败' });
      }
    }
    return { success, failed };
  }

  /* ══════════════ 主体资质证照（自身域 SELF，ownerId=req.user.id）══════════════ */
  // 与服务商 ProviderLicense 完全隔离：即便同一人兼具 SP/AGENT 身份，两套证照互不串档。
  // ADMIN 视察 AGENT 自身域时 ?subject=<被视察 id> 才切 owner，真实 AGENT 恒取本人。

  private agentLicenseOwner(req: ReqUser, subject?: string): string {
    return subject && req.user.role === 'ADMIN' ? subject : req.user.id;
  }

  @Get('qualification-licenses')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async selfLicenses(@Req() req: ReqUser, @Query('subject') subject?: string) {
    const items = await this.prisma.agentLicense.findMany({
      where: { ownerId: this.agentLicenseOwner(req, subject) },
      orderBy: { createdAt: 'desc' },
    });
    return { items, total: items.length };
  }

  @Post('qualification-licenses')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async createSelfLicense(@Req() req: ReqUser, @Body() body: any, @Query('subject') subject?: string) {
    const ownerId = this.agentLicenseOwner(req, subject);
    const name = String(body?.name ?? '').trim();
    const type = String(body?.type ?? '').trim();
    const certNo = String(body?.certNo ?? '').trim();
    const longTerm = !!body?.longTerm;
    if (!name) throw new BadRequestException('资质名称必填');
    if (!type) throw new BadRequestException('资质类型必填');
    if (!certNo) throw new BadRequestException('证件编号必填');
    if (!longTerm && !body?.validTo) throw new BadRequestException('请填写有效期至，或勾选长期有效');
    const all = await this.prisma.agentLicense.findMany({ where: { ownerId }, select: { licNo: true } });
    let max = 1000;
    for (const l of all) {
      const n = parseInt((l.licNo || '').replace(/\D/g, ''), 10);
      if (!isNaN(n) && n > max) max = n;
    }
    const row = await this.prisma.agentLicense.create({
      data: {
        ownerId,
        licNo: 'ZZ-' + String(max + 1),
        name, type, certNo,
        issuer: body.issuer || null,
        validFrom: body.validFrom ? new Date(body.validFrom) : null,
        validTo: longTerm ? null : (body.validTo ? new Date(body.validTo) : null),
        longTerm,
        expireRemind: body.expireRemind || null,
        status: ['待审核', '有效', '已过期', '已驳回'].includes(body.status) ? body.status : '待审核',
        description: body.description || '',
        attachments: Array.isArray(body.attachments) ? body.attachments : [],
      },
    });
    await this.audit.log({ actor: req.user, action: 'AGENT_LICENSE_CREATE', targetType: 'AgentLicense', targetId: row.id, after: { name, type } });
    return row;
  }

  @Patch('qualification-licenses/:id')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async updateSelfLicense(@Req() req: ReqUser, @Param('id') id: string, @Body() body: any, @Query('subject') subject?: string) {
    const cur = await this.prisma.agentLicense.findFirst({ where: { id, ownerId: this.agentLicenseOwner(req, subject) } });
    if (!cur) throw new NotFoundException('资质项不存在或无权操作');
    const upd: any = {};
    if (typeof body?.name === 'string') upd.name = body.name.trim();
    if (typeof body?.type === 'string') upd.type = body.type;
    if (typeof body?.certNo === 'string') upd.certNo = body.certNo.trim();
    if (typeof body?.issuer === 'string') upd.issuer = body.issuer || null;
    if (body?.validFrom !== undefined) upd.validFrom = body.validFrom ? new Date(body.validFrom) : null;
    if (typeof body?.longTerm === 'boolean') upd.longTerm = body.longTerm;
    if (body?.validTo !== undefined) upd.validTo = body.longTerm ? null : (body.validTo ? new Date(body.validTo) : null);
    if (typeof body?.expireRemind === 'string') upd.expireRemind = body.expireRemind || null;
    if (typeof body?.status === 'string' && ['待审核', '有效', '已过期', '已驳回'].includes(body.status)) upd.status = body.status;
    if (typeof body?.description === 'string') upd.description = body.description;
    if (Array.isArray(body?.attachments)) upd.attachments = body.attachments;
    await this.audit.log({ actor: req.user, action: 'AGENT_LICENSE_UPDATE', targetType: 'AgentLicense', targetId: id, before: { status: cur.status }, after: upd });
    return this.prisma.agentLicense.update({ where: { id }, data: upd });
  }

  @Delete('qualification-licenses/:id')
  @Roles('AGENT', 'ADMIN')
  @UseGuards(RolesGuard)
  async deleteSelfLicense(@Req() req: ReqUser, @Param('id') id: string, @Query('subject') subject?: string) {
    const cur = await this.prisma.agentLicense.findFirst({ where: { id, ownerId: this.agentLicenseOwner(req, subject) } });
    if (!cur) throw new NotFoundException('资质项不存在或无权操作');
    await this.audit.log({ actor: req.user, action: 'AGENT_LICENSE_DELETE', targetType: 'AgentLicense', targetId: id, before: { name: cur.name } });
    await this.prisma.agentLicense.delete({ where: { id } });
    return { ok: true };
  }
}
