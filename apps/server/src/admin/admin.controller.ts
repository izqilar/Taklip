import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  Req,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Prisma } from '../../prisma/prisma-client';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { OrgAccess } from '../common/decorators/org-access.decorator';
import { OrgAccessGuard } from '../common/guards/org-access.guard';
import { DataScopeInterceptor } from '../common/interceptors/data-scope.interceptor';
import { UseInterceptors } from '@nestjs/common';
import type { JwtUser } from '../common/types/jwt-user';
import { AdminService } from './admin.service';
import { WalletService } from '../wallet/wallet.service';
import { StaffService } from '../console/staff.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  UpdateUserStatusDto,
  AssignRoleDto,
  ListUsersQueryDto,
  UpdateProviderReviewDto,
  UpdateFeeConfigDto,
  ListPlaceholdersQueryDto,
  CreatePlaceholderDto,
  UpdatePlaceholderDto,
  AdminUpdateUserProfileDto,
  AdminResetPasswordDto,
} from './dto/admin.dto';
import { CreateStaffDto, UpdateStaffDto } from '../console/dto/staff.dto';
import { QualificationPipelineService } from '../qualification/qualification-pipeline.service';
import { QualificationTimeoutService } from '../qualification/qualification-timeout.service';
import { QualificationOperationalConfigService } from '../qualification/qualification-operational-config.service';
import {
  qualificationConfig as qualificationCfg,
  resetQualificationConfig,
} from '../qualification/qualification.config';
import { setSettleFaultAppId } from '../qualification/qualification-settle.service';
import { QualificationDowngradeService } from '../qualification/qualification-downgrade.service';
import { QualificationMetricsService } from '../qualification/qualification-metrics.service';
import type { ActorRole, DowngradeReason } from '@h5design/qualification';

type AdminRequest = Express.Request & {
  user: JwtUser;
  dataScope?: Prisma.UserWhereInput;
};

/** 总台组织 id：总台内部员工全局共享一个组织，不按账号切分 */
const CONSOLE_ORG_ID = 'console';

@Controller('api/admin')
@UseGuards(AuthGuard('jwt'))
export class AdminController {
  private readonly logger = new Logger(AdminController.name);

  constructor(
    private readonly adminService: AdminService,
    private readonly walletService: WalletService,
    private readonly staff: StaffService,
    private readonly prisma: PrismaService,
    private readonly qualificationPipeline: QualificationPipelineService,
    private readonly qualificationTimeout: QualificationTimeoutService,
    private readonly qualificationOps: QualificationOperationalConfigService,
    private readonly downgrade: QualificationDowngradeService,
    private readonly qualificationMetrics: QualificationMetricsService,
  ) {}

  /** 手动触发全量贡献等级重算（ADMIN 守卫） */
  @Post('tiers/recompute')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async recomputeTiers() {
    return this.adminService.recomputeTiers();
  }

  /**
   * **dev-only** 入驻管线配置热切换（测试辅助）—— 生产环境（NODE_ENV=production）一律拒绝。
   *
   * 仅用于 E2E 在单进程内切换策略 / 临时降阈值 / 注入一次落地故障，以验证
   *  ROLLBACK 策略的"失败即暴露"分支与批量上限守卫。E2E 结束时会调本端点复位默认值。
   */
  @Post('_dev/qualification-config')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async devQualificationConfig(
    @Body()
    body: {
      settleStrategy?: 'COMPENSATE' | 'ROLLBACK';
      maxBatchReview?: number;
      faultAppId?: string | null;
    },
  ) {
    if (process.env.NODE_ENV === 'production') {
      throw new ForbiddenException('生产环境禁止调用测试配置端点');
    }
    const patch: Record<string, unknown> = {};
    if (body.settleStrategy !== undefined) {
      if (body.settleStrategy !== 'COMPENSATE' && body.settleStrategy !== 'ROLLBACK') {
        throw new BadRequestException('settleStrategy 仅支持 COMPENSATE / ROLLBACK');
      }
      patch.settleStrategy = body.settleStrategy;
    }
    if (body.maxBatchReview !== undefined) {
      patch.maxBatchReview = Number(body.maxBatchReview);
    }
    if (Object.keys(patch).length) resetQualificationConfig(patch as never);
    // faultAppId 缺省不修改；显式传 null 清除注入，传 id 设置注入
    if (body.faultAppId !== undefined) setSettleFaultAppId(body.faultAppId);
    this.logger.warn(
      `dev 配置切换：settleStrategy=${qualificationCfg.settleStrategy} maxBatchReview=${qualificationCfg.maxBatchReview} fault=${body.faultAppId ?? 'unchanged'}`,
    );
    return {
      settleStrategy: qualificationCfg.settleStrategy,
      maxBatchReview: qualificationCfg.maxBatchReview,
      agentResolutionCacheTtlMs: qualificationCfg.agentResolutionCacheTtlMs,
    };
  }

  /**
   * 读取入驻 / 升级管线「运营配置」（SLA / 超时扫描 / 催办家族）。
   * 返回环境变量基线与数据库覆盖合并后的有效值，以及是否已被运营覆盖（overridden）。
   */
  @Get('qualification-config')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async getQualificationConfig() {
    return this.qualificationOps.getEffective();
  }

  /**
   * 部分更新运营配置（运行期生效，无需重启）。
   * 任一字段越界或类型错误返回 400；未提供的字段保持当前有效值。
   */
  @Put('qualification-config')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async updateQualificationConfig(
    @Req() req: AdminRequest,
    @Body() body: Record<string, unknown>,
  ) {
    return this.qualificationOps.update(body as never, { id: req.user.id });
  }

  /** 回落环境变量默认值（删除数据库覆盖行） */
  @Post('qualification-config/reset')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async resetQualificationOps(@Req() req: AdminRequest) {
    return this.qualificationOps.reset({ id: req.user.id });
  }

  /** 查询某用户的贡献指标明细 + 当前档位（ADMIN 守卫，只读，供运营端展示贡献卡） */
  @Get('tier-metrics/:id')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async getTierMetrics(@Param('id') id: string) {
    return this.adminService.getTierMetrics(id);
  }

  /** 用户列表（ADMIN 全量 / AGENT 辖区） */
  @Get('users')
  @Roles('ADMIN', 'AGENT')
  @UseGuards(RolesGuard)
  @UseInterceptors(DataScopeInterceptor)
  listUsers(@Query() query: ListUsersQueryDto, @Req() req: AdminRequest) {
    return this.adminService.listUsers({
      page: query.page ? Number(query.page) : undefined,
      pageSize: query.pageSize ? Number(query.pageSize) : undefined,
      role: query.role,
      keyword: query.keyword,
      regionPath: query.regionPath,
      scope: req.dataScope ?? {},
    });
  }

  /** 用户详情（受辖区约束） */
  @Get('users/:id')
  @Roles('ADMIN', 'AGENT')
  @UseGuards(RolesGuard)
  @UseInterceptors(DataScopeInterceptor)
  getUser(@Param('id') id: string, @Req() req: AdminRequest) {
    return this.adminService.getUserById(id, req.dataScope ?? {}, req.user.role);
  }

  /**
   * 代管编辑账号档案（ADMIN 专用；运营端四视角「账户详情」的全部可编辑内容项）。
   * 与 `PATCH /api/auth/me` 的区别：本接口以「超级管理员身份」写他人档案，必须带编辑理由并留审计。
   * AGENT 等次级监督角色一律 403（数据作用域 ≠ 编辑权）。
   */
  @Patch('users/:id/profile')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  updateUserProfile(
    @Req() req: AdminRequest,
    @Param('id') id: string,
    @Body() dto: AdminUpdateUserProfileDto,
  ) {
    return this.adminService.updateUserProfile(req.user, id, dto);
  }

  /** 重置他人登录密码（ADMIN 专用；账户详情「登录密码」脱敏项的代管入口，审计留痕不含密码） */
  @Post('users/:id/reset-password')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  resetUserPassword(
    @Req() req: AdminRequest,
    @Param('id') id: string,
    @Body() dto: AdminResetPasswordDto,
  ) {
    return this.adminService.adminResetPassword(req.user, id, dto);
  }

  /** 启用/禁用账号（ADMIN 专用） */
  @Post('users/:id/status')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  setStatus(
    @Req() req: AdminRequest,
    @Param('id') id: string,
    @Body() dto: UpdateUserStatusDto,
  ) {
    return this.adminService.setUserStatus(req.user.id, id, dto.status);
  }

  /** 分配角色（ADMIN 专用） */
  @Post('users/:id/role')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  assignRole(
    @Req() req: AdminRequest,
    @Param('id') id: string,
    @Body() dto: AssignRoleDto,
  ) {
    return this.adminService.assignRole(req.user.id, id, dto.role);
  }

  /** 服务商资质审核队列（ADMIN / AGENT 辖区）；?providerStatus 筛选资质状态，对齐侧栏角标 */
  @Get('provider-review')
  @Roles('ADMIN', 'AGENT')
  @UseGuards(RolesGuard)
  @UseInterceptors(DataScopeInterceptor)
  providerReview(
    @Req() req: AdminRequest,
    @Query('providerStatus') providerStatus?: string,
  ) {
    return this.adminService.listProviderReview(req.dataScope ?? {}, providerStatus);
  }

  /**
   * 资格申请审核队列（总台 ADMIN）——「入驻资格升级」隧道的总台审批台。
   * 状态含义：FIRST_PENDING 待初审 / FIRST_PASSED 待用户补资料 / FINAL_PENDING 待终审 / APPROVED / REJECTED。
   * 与 provider-review（已有服务商的扩展业务资质）是两条不同的队列，勿混用。
   */
  @Get('qualifications')
  @OrgAccess('CONSOLE', { requirePerm: 'qualification:manage', requireScope: 'all' })
  @UseGuards(OrgAccessGuard)
  async listQualifications(@Query('status') status?: string, @Query('kind') kind?: string) {
    const where: any = {};
    if (status) where.status = status;
    // 入驻层次筛选（服务商 / 代理商），与代理商侧 kind 过滤同口径
    if (kind) where.kind = kind;
    // 撤回后上层不可见：仅隐藏「从未被上层审理过就被申请人撤回」的单；
    // 上层曾作出裁定（通过 / 驳回 / 打回）的单即便最终撤回，仍保留可见以留存审批留痕。
    where.AND = [this.qualificationPipeline.upperVisibleWhere()];
    const items = await this.prisma.qualificationApplication.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: qualificationCfg.adminListTake,
      include: {
        user: {
          select: { id: true, nickname: true, realName: true, phone: true, role: true, regionPath: true },
        },
      },
    });

    // 审核人姓名与历史申请数（运营端详情需要「谁审的 / 申请人往期是否多次被拒」）
    // 收敛：一次批量查询出全部审核人与历史计数，避免在循环里逐条查（N+1）
    const { reviewerMap, histMap } = await this.loadReviewMeta(items as any[]);

    const data = await Promise.all(
      items.map(async (i: any) => {
        const { user, ...rest } = i;
        const assembled = await this.qualificationPipeline.assemble(rest, {
          includeTransitions: false,
          includeStageChecks: false,
          persistCode: false,
          historyCount: histMap.get(i.userId) ?? 0,
          reviewerNames: {
            first: i.firstReviewedById ? reviewerMap.get(i.firstReviewedById) ?? null : null,
            final: i.finalReviewedById ? reviewerMap.get(i.finalReviewedById) ?? null : null,
          },
        });
        return { ...assembled, user };
      }),
    );
    return { items: data, total: data.length };
  }

  /**
   * 手动触发一次超时扫描（U6 验证 / 运维排障用）。
   * 与定时扫描共用同一 scanOnce，返回本轮扫描结果与累计指标快照。
   */
  @Post('qualifications/scan')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async triggerQualificationScan() {
    const result = await this.qualificationTimeout.scanOnce();
    return { result, metrics: this.qualificationMetrics.getSnapshot() };
  }

  /**
   * 资格/升级管线指标快照（U7）。
   * 返回累计扫描计数（scanned/escalated/skipped/error）、异常分类计数与扫描耗时，
   * 供运维即时查看异常是否被正确观测与上报（进程重启归零）。
   */
  @Get('qualifications/scan-metrics')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async qualificationScanMetrics() {
    return this.qualificationMetrics.getSnapshot();
  }

  /**
   * 批量加载审核人姓名映射与申请人历史驳回 / 撤回计数（供列表与详情共用，避免重复实现）。
   */
  private async loadReviewMeta(items: { userId?: string; firstReviewedById?: string | null; finalReviewedById?: string | null }[]) {
    const reviewerIds = [
      ...new Set(
        items
          .flatMap((i) => [i.firstReviewedById, i.finalReviewedById])
          .filter((x): x is string => !!x),
      ),
    ];
    const reviewers = reviewerIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: reviewerIds } },
          select: { id: true, nickname: true, realName: true },
        })
      : [];
    const reviewerMap = new Map(reviewers.map((r) => [r.id, r.realName || r.nickname || '—']));

    const userIds = [...new Set(items.map((i) => i.userId).filter(Boolean))] as string[];
    const hist = userIds.length
      ? await this.prisma.qualificationApplication.groupBy({
          by: ['userId'],
          where: { userId: { in: userIds }, status: { in: ['REJECTED', 'WITHDRAWN'] } },
          _count: { _all: true },
        })
      : [];
    const histMap = new Map(hist.map((h: any) => [h.userId, h._count?._all ?? 0]));
    return { reviewerMap, histMap };
  }

  /**
   * 手动触发一轮审批超时扫描（运维入口，便于超时处理不等定时器周期）。
   * 语义与定时器一致：**只**写 TIMEOUT_ESCALATE 流转记录并发提醒，
   * **绝不**自动通过或自动驳回；按「申请单 + 环节 + 日期桶」幂等，同一天重复触发不重复升级。
   */
  @Post('qualifications/scan-timeouts')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async scanQualificationTimeouts() {
    return this.qualificationTimeout.scanOnce();
  }

  /** 资格申请详情（总台审核整页用）：完整材料 + 审核人姓名 + 往期被拒次数 */
  @Get('qualifications/:id')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async getQualification(@Param('id') id: string) {
    const app = await this.prisma.qualificationApplication.findUnique({
      where: { id },
      include: {
        user: {
          select: { id: true, nickname: true, realName: true, phone: true, role: true, regionPath: true },
        },
      },
    });
    if (!app) throw new NotFoundException('申请不存在');

    const { reviewerMap } = await this.loadReviewMeta([app]);
    // 详情走全量装配：含流转记录、阶段校验与五步进度（与申请端详情同构）
    return this.qualificationPipeline.assemble(app, {
      historyCount: await this.prisma.qualificationApplication.count({
        where: { userId: app.userId, status: { in: ['REJECTED', 'WITHDRAWN'] } },
      }),
      reviewerNames: {
        first: app.firstReviewedById ? reviewerMap.get(app.firstReviewedById) ?? null : null,
        final: app.finalReviewedById ? reviewerMap.get(app.finalReviewedById) ?? null : null,
      },
    });
  }

  /**
   * 补发结果回执（运营端「补发回执」按钮）。
   * 申请人反馈未收到审核结果通知时，由总台手动重发；重发会刷新 notifiedAt 并留存新 Message。
   * 无结果可发（待审 / 已撤回）返回 resent:false，不报错。
   */
  @Post('qualifications/:id/resend-notice')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async resendNotice(@Param('id') id: string, @Req() req: AdminRequest) {
    return this.qualificationPipeline.resendResultNotice(id, { id: req.user.id, role: 'ADMIN' });
  }

  /**
   * 资格申请风险预检 —— **只标记、不自动放行**。
   *
   * 改造：预检实现下沉到管线服务（与提交侧共用统一码表），
   * 并把每次预检结果落 `QualificationStageCheck`（FINAL_REVIEW 关），
   * 使详情页可展开查看「校验结果 + 不满足项说明」，而非只在弹窗里闪一下。
   */
  @Get('qualifications/:id/precheck')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async precheckQualification(@Param('id') id: string) {
    return this.qualificationPipeline.runPrecheck(id);
  }

  /**
   * 代理商一审质量护栏（M6）—— 供总台逆向审计「第一闸口」是否形同橡皮图章。
   * 指标：一审通过 / 驳回量、平均一审时长、一审通过但被总台终审驳回的「推翻数」。
   * 推翻率过高说明该代理商把关失效，需总台介入复核。
   */
  @Get('agent-review-quality')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async agentReviewQuality() {
    const agents = await this.prisma.user.findMany({
      where: { role: 'AGENT' },
      select: { id: true, nickname: true, realName: true, regionPath: true },
    });
    // 聚合替代「全量 findMany 到内存过滤」（C5）：一审总量 / 按状态拆分 / 推翻数 用三次 groupBy；
    // 平均一审时长用单条 SQL 聚合，避免随记录量线性膨胀。
    const [totalGroup, statusGroup, overturnedGroup] = await Promise.all([
      this.prisma.qualificationApplication.groupBy({
        by: ['firstReviewedById'],
        where: { firstReviewedById: { not: null } },
        _count: { _all: true },
      }),
      this.prisma.qualificationApplication.groupBy({
        by: ['firstReviewedById', 'status'],
        where: { firstReviewedById: { not: null } },
        _count: { _all: true },
      }),
      this.prisma.qualificationApplication.groupBy({
        by: ['firstReviewedById'],
        where: { firstReviewedById: { not: null }, status: 'REJECTED', finalReviewedAt: { not: null } },
        _count: { _all: true },
      }),
    ]);
    const totalById = new Map(totalGroup.map((g) => [g.firstReviewedById, g._count._all]));
    const rejectedById = new Map<string, number>();
    for (const g of statusGroup) {
      if (g.status === 'REJECTED' && g.firstReviewedById) {
        rejectedById.set(g.firstReviewedById, (rejectedById.get(g.firstReviewedById) ?? 0) + g._count._all);
      }
    }
    const overturnedById = new Map(overturnedGroup.map((g) => [g.firstReviewedById, g._count._all]));

    // 平均一审时长：单条聚合查询，SQL 异常时降级为 0（不影响接口可用性）
    let avgById = new Map<string, number>();
    try {
      const avgRows = await this.prisma.$queryRaw<{ agentId: string; avgHours: number | null }[]>`
        SELECT "first_reviewed_by_id" AS "agentId",
               AVG(EXTRACT(EPOCH FROM ("first_reviewed_at" - "created_at"))) / 3600.0 AS "avgHours"
        FROM "qualification_applications"
        WHERE "first_reviewed_by_id" IS NOT NULL
        GROUP BY "first_reviewed_by_id"
      `;
      avgById = new Map(avgRows.map((r) => [r.agentId, Number(r.avgHours) || 0]));
    } catch (e: any) {
      this.logger.warn(`agentReviewQuality 平均时长聚合失败，降级为 0: ${e?.message}`);
    }

    const rows = agents.map((a) => {
      const firstReviewed = totalById.get(a.id) ?? 0;
      const rejected = rejectedById.get(a.id) ?? 0;
      const overturned = overturnedById.get(a.id) ?? 0;
      return {
        agentId: a.id,
        agentName: a.realName || a.nickname || '—',
        regionPath: a.regionPath,
        firstReviewed,
        passed: firstReviewed - rejected,
        rejected,
        overturned,
        overturnRate: firstReviewed ? Number((overturned / firstReviewed).toFixed(3)) : 0,
        avgFirstReviewHours: Number((avgById.get(a.id) ?? 0).toFixed(2)),
      };
    });
    rows.sort((x, y) => y.firstReviewed - x.firstReviewed);
    return { items: rows, total: rows.length };
  }

  /** 批准服务商扩展业务 */
  @Post('provider-review/:id/approve')
  @Roles('ADMIN', 'AGENT')
  @UseGuards(RolesGuard)
  @UseInterceptors(DataScopeInterceptor)
  approve(
    @Req() req: AdminRequest,
    @Param('id') id: string,
    @Body() body: { reason?: string; note?: string },
  ) {
    return this.adminService.approveProvider(req.user, id, body?.reason ?? body?.note);
  }

  /** 驳回服务商扩展业务 */
  @Post('provider-review/:id/reject')
  @Roles('ADMIN', 'AGENT')
  @UseGuards(RolesGuard)
  @UseInterceptors(DataScopeInterceptor)
  reject(@Req() req: AdminRequest, @Param('id') id: string, @Body() body: { reason?: string }) {
    return this.adminService.rejectProvider(req.user, id, body?.reason);
  }

  /**
   * 编辑服务商资料（昵称/辖区/资质状态）。用于运营端「服务商管理·编辑」弹窗。
   * 资质状态（providerStatus）允许手动覆写，便于先纠正状态再走审核流程。
   */
  @Patch('provider-review/:id')
  @Roles('ADMIN', 'AGENT')
  @UseGuards(RolesGuard)
  @UseInterceptors(DataScopeInterceptor)
  updateProvider(
    @Req() req: AdminRequest,
    @Param('id') id: string,
    @Body() dto: UpdateProviderReviewDto,
  ) {
    return this.adminService.updateProviderReview(req.user, id, dto);
  }

  /**
   * 删除服务商账号（总台「服务商管理·删除」）：清理僵尸用户 / 错误账户记录。
   * 仅超级管理员（ADMIN）可用；运维管理员为前端只读门控，按钮置灰不会发出请求。
   * 存在业务留痕（订单/合同/提现/钱包/下级）时返回 409，需改用「禁用」。
   */
  @Delete('provider-review/:id')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  @UseInterceptors(DataScopeInterceptor)
  removeProvider(
    @Req() req: AdminRequest,
    @Param('id') id: string,
    @Body() body: { reason?: string },
  ) {
    return this.adminService.deleteProviderAccount(req.user, id, body?.reason);
  }

  /**
   * 删除用户至回收站（软删除）：总台「用户管理·删除」。
   * 仅 ADMIN（含具备 user:delete 权限的运维管理员）可调用；普通管理员前端不显示删除入口。
   * 与「服务商管理·删除」(removeProvider，物理删除) 不同，此处仅标记 isZombie，可后续激活恢复。
   */
  @Delete('users/:id')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  deleteUser(
    @Req() req: AdminRequest,
    @Param('id') id: string,
    @Body() body: { reason?: string },
  ) {
    return this.adminService.softDeleteUser(req.user, id, body?.reason);
  }

  // ───────────────────────────── 角色降级管线（DOWNGRADE） ─────────────────────────────
  /** 构造操作人（审计署名用） */
  private adminActor(req: AdminRequest) {
    const u = req.user as JwtUser & { realName?: string; nickname?: string };
    return { id: u.id, role: u.role as ActorRole, name: u.realName ?? u.nickname ?? null };
  }

  /**
   * 数据作用域归属强制（复核 P1）。
   *
   * `DataScopeInterceptor` **只计算并挂载 `req.dataScope`，不做任何过滤**
   * （见 data-scope.interceptor.ts），强制必须由各 handler 自行把 scope 合并进 where。
   * 降级涉及「撤销角色 + 转移资产」且不可逆，故所有降级端点显式校验目标账户在作用域内，
   * 否则区域 AGENT 可越权发起/审核辖区外账户的降级。
   */
  private async assertDowngradeScope(req: AdminRequest, userId: string) {
    const inScope = await this.prisma.user.findFirst({
      where: { id: userId, ...(req.dataScope ?? {}) },
      select: { id: true },
    });
    if (!inScope) {
      throw new ForbiddenException('该账户不在你的数据作用域内，无权对其执行降级操作');
    }
  }

  /** 降级申请列表（总台）。DataScope 辖区内可见（ADMIN=ALL 全量）。 */
  @Get('downgrades')
  @Roles('ADMIN', 'AGENT')
  @UseGuards(RolesGuard)
  @UseInterceptors(DataScopeInterceptor)
  async listDowngrades(@Req() req: AdminRequest) {
    const scope = req.dataScope ?? {};
    const scopedUserIds = (
      await this.prisma.user.findMany({ where: scope, select: { id: true } })
    ).map((u) => u.id);
    return this.downgrade.list({ userId: { in: scopedUserIds } });
  }

  /** 降级申请详情（含流转记录），供总台「降级处理」面板展示进度 */
  @Get('downgrades/:id')
  @Roles('ADMIN', 'AGENT')
  @UseGuards(RolesGuard)
  @UseInterceptors(DataScopeInterceptor)
  async getDowngrade(@Req() req: AdminRequest, @Param('id') id: string) {
    const app = await this.downgrade.getById(id);
    await this.assertDowngradeScope(req, app.userId);
    return this.downgrade.detail(id);
  }

  /** 按用户查活跃降级单（服务商管理·降级处理弹窗用） */
  @Get('downgrades/by-user/:userId')
  @Roles('ADMIN', 'AGENT')
  @UseGuards(RolesGuard)
  @UseInterceptors(DataScopeInterceptor)
  async getActiveDowngradeByUser(@Req() req: AdminRequest, @Param('userId') userId: string) {
    await this.assertDowngradeScope(req, userId);
    const app = await this.downgrade.findActive(userId);
    return app ? this.downgrade.detail(app.id) : null;
  }

  /** 总台发起降级（管理员代位发起，须指定接管人或转交 Admin）。 */
  @Post('downgrades')
  @Roles('ADMIN', 'AGENT')
  @UseGuards(RolesGuard)
  @UseInterceptors(DataScopeInterceptor)
  async createDowngrade(
    @Req() req: AdminRequest,
    @Body()
    body: {
      userId: string;
      targetRole: string;
      reason: DowngradeReason;
      successorId?: string;
      toAdmin?: boolean;
    },
  ) {
    const target = await this.prisma.user.findUnique({
      where: { id: body.userId },
      select: { id: true, role: true },
    });
    if (!target) throw new NotFoundException('目标账户不存在');
    await this.assertDowngradeScope(req, body.userId);
    return this.downgrade.submit({
      userId: body.userId,
      fromRole: target.role,
      targetRole: body.targetRole,
      reason: body.reason,
      successorId: body.successorId ?? null,
      toAdmin: body.toAdmin,
      operator: this.adminActor(req),
    });
  }

  /** 指定接管人（冻结态可多次改）。 */
  @Post('downgrades/:id/successor')
  @Roles('ADMIN', 'AGENT', 'USER')
  @UseGuards(RolesGuard)
  @UseInterceptors(DataScopeInterceptor)
  async setDowngradeSuccessor(
    @Req() req: AdminRequest,
    @Param('id') id: string,
    @Body() body: { successorId?: string; toAdmin?: boolean },
  ) {
    const app = await this.downgrade.getById(id);
    await this.assertDowngradeScope(req, app.userId);
    return this.downgrade.setSuccessor(id, this.adminActor(req), body);
  }

  /** 审核降级（PASS=撤销角色+reassign / REJECT=解除冻结维持）。 */
  @Post('downgrades/:id/review')
  @Roles('ADMIN', 'AGENT')
  @UseGuards(RolesGuard)
  @UseInterceptors(DataScopeInterceptor)
  async reviewDowngrade(
    @Req() req: AdminRequest,
    @Param('id') id: string,
    @Body() body: { decision: 'PASS' | 'REJECT'; note?: string },
  ) {
    const app = await this.downgrade.getById(id);
    await this.assertDowngradeScope(req, app.userId);
    return this.downgrade.review(id, this.adminActor(req), body);
  }

  /**
   * 「服务商管理·降级处理」别名入口：provider-review 的 :id 即服务商 User.id。
   * 等价于 POST /admin/downgrades（body 自带 userId=:id），便于前端在服务商详情页直接发起。
   */
  @Post('provider-review/:id/downgrade')
  @Roles('ADMIN', 'AGENT')
  @UseGuards(RolesGuard)
  @UseInterceptors(DataScopeInterceptor)
  async providerReviewDowngrade(
    @Req() req: AdminRequest,
    @Param('id') id: string,
    @Body()
    body: { targetRole: string; reason: DowngradeReason; successorId?: string; toAdmin?: boolean },
  ) {
    const target = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, role: true },
    });
    if (!target) throw new NotFoundException('服务商账户不存在');
    await this.assertDowngradeScope(req, id);
    return this.downgrade.submit({
      userId: id,
      fromRole: target.role,
      targetRole: body.targetRole,
      reason: body.reason,
      successorId: body.successorId ?? null,
      toAdmin: body.toAdmin,
      operator: this.adminActor(req),
    });
  }

  /** 回收站：僵尸用户列表 */
  @Get('zombie-users')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  listZombieUsers(@Query() query: ListUsersQueryDto) {
    return this.adminService.listZombieUsers({
      page: query.page ? Number(query.page) : undefined,
      pageSize: query.pageSize ? Number(query.pageSize) : undefined,
      keyword: query.keyword,
    });
  }

  /** 回收站：僵尸用户详情 */
  @Get('zombie-users/:id')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  getZombieUser(@Req() req: AdminRequest, @Param('id') id: string) {
    return this.adminService.getZombieUserById(id, req.user.role);
  }

  /**
   * 回收站：激活（恢复原数据）。将 isZombie 复位、状态置 ACTIVE，用户重新回到正常用户管理。
   */
  @Post('zombie-users/:id/activate')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  activateZombie(
    @Req() req: AdminRequest,
    @Param('id') id: string,
    @Body() body: { reason?: string },
  ) {
    return this.adminService.activateZombieUser(req.user, id, body?.reason);
  }

  /**
   * 回收站：彻底删除（物理清除）。仅针对回收站内用户，级联清理从属数据。
   * 操作后该账号不复存在，后续只能完全重新注册新用户。
   */
  @Delete('zombie-users/:id')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  purgeZombie(
    @Req() req: AdminRequest,
    @Param('id') id: string,
    @Body() body: { reason?: string },
  ) {
    return this.adminService.purgeZombieUser(req.user, id, body?.reason);
  }

  // —— 支付闭环（管理员侧） ——

  /** 提现记录列表（ADMIN 全量，支持 ?status=pending 筛选） */
  @Get('withdrawals')
  @OrgAccess('CONSOLE', { requirePerm: 'withdrawal:review', requireScope: 'all' })
  @UseGuards(OrgAccessGuard)
  listWithdrawals(
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const p = page ? Number(page) : 1;
    const ps = pageSize ? Number(pageSize) : 10;
    return this.adminService.listWithdrawals({
      status,
      skip: (p - 1) * ps,
      take: ps,
    });
  }

  /** 批准提现 */
  @Post('withdrawals/:id/approve')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  approveWithdrawal(
    @Req() req: AdminRequest,
    @Param('id') id: string,
    @Body() body: { reason?: string; note?: string },
  ) {
    return this.adminService.approveWithdrawal(req.user, id, body?.reason ?? body?.note);
  }

  /** 驳回提现（回退余额） */
  @Post('withdrawals/:id/reject')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  rejectWithdrawal(
    @Req() req: AdminRequest,
    @Param('id') id: string,
    @Body() body: { reason?: string; note?: string },
  ) {
    return this.adminService.rejectWithdrawal(req.user, id, body?.reason ?? body?.note);
  }

  /** 审计留痕列表（ADMIN 全量，可按目标类型/对象/动作过滤） */
  @Get('audit-logs')
  @OrgAccess('CONSOLE', { requirePerm: 'finance:reconcile', requireScope: 'all' })
  @UseGuards(OrgAccessGuard)
  listAuditLogs(
    @Query('targetType') targetType?: string,
    @Query('targetId') targetId?: string,
    @Query('action') action?: string,
    @Query('take') take?: string,
  ) {
    return this.adminService.listAuditLogs({
      targetType,
      targetId,
      action,
      take: take ? Number(take) : 100,
    });
  }

  /** 订单列表（ADMIN 全量） */
  @Get('orders')
  @OrgAccess('CONSOLE', { requirePerm: 'order:view', requireScope: 'all' })
  @UseGuards(OrgAccessGuard)
  listOrders(
    @Query('status') status?: string,
    @Query('buyerId') buyerId?: string,
    @Query('templateId') templateId?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const p = page ? Number(page) : 1;
    const ps = pageSize ? Number(pageSize) : 10;
    return this.adminService.listOrders({
      status,
      buyerId,
      templateId,
      skip: (p - 1) * ps,
      take: ps,
    });
  }

  /** 钱包总览（ADMIN 全量，分页；运营端 wallets 页资源 admin/wallets） */
  @Get('wallets')
  @OrgAccess('CONSOLE', { requirePerm: 'finance:view', requireScope: 'all' })
  @UseGuards(OrgAccessGuard)
  listWallets(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const p = page ? Number(page) : 1;
    const ps = pageSize ? Number(pageSize) : 20;
    return this.walletService.listAllWallets((p - 1) * ps, ps);
  }

  /** 管理看板汇总数据 */
  @Get('stats')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  stats() {
    return this.adminService.getStats();
  }

  /* ══════════════════ 财务中心 · 分账费率 ══════════════════
   * 全局单例配置（id='default'）。GET 首次访问自动建行；
   * PUT 只更新传入字段，服务商分账比例由服务端按 100 - 平台 - 代理商 推导。
   */

  /** 读取平台分账费率 */
  @Get('fee-config')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  getFeeConfig() {
    return this.adminService.getFeeConfig();
  }

  /** 更新平台分账费率 */
  @Put('fee-config')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  updateFeeConfig(@Body() dto: UpdateFeeConfigDto, @Req() req: AdminRequest) {
    return this.adminService.updateFeeConfig(req.user, dto);
  }

  /* ════════════════ 占位符注册表（v2 占位符管理 · 2026-10-10） ════════════════
   * 运营端「系统设置 → 占位符管理」独占配置唯一真相源。语义层用「占位符」组织字段，
   * 底层仍映射 binding.key，渲染内核零改动；编辑器只绑定、不创建。
   */

  /** 列表（支持 type / scope / keyword 过滤；keyword 跨 key 与多语言标签模糊匹配） */
  @Get('placeholders')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  listPlaceholders(@Query() q: ListPlaceholdersQueryDto) {
    return this.adminService.listPlaceholders({
      type: q.type,
      scope: q.scope,
      keyword: q.keyword,
      page: q.page ? Number(q.page) : undefined,
      pageSize: q.pageSize ? Number(q.pageSize) : undefined,
    });
  }

  /** 新建占位符 */
  @Post('placeholders')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  createPlaceholder(@Body() dto: CreatePlaceholderDto) {
    return this.adminService.createPlaceholder(dto);
  }

  /** 编辑占位符（key 不可改） */
  @Patch('placeholders/:id')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  updatePlaceholder(@Param('id') id: string, @Body() dto: UpdatePlaceholderDto) {
    return this.adminService.updatePlaceholder(id, dto);
  }

  /** 兼容 PUT 语义（NestJS 方法装饰器堆叠会互相覆盖，单独注册以避免 PATCH 失效） */
  @Put('placeholders/:id')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  replacePlaceholder(@Param('id') id: string, @Body() dto: UpdatePlaceholderDto) {
    return this.adminService.updatePlaceholder(id, dto);
  }

  /** 删除占位符（系统内置 legacy 不可删） */
  @Delete('placeholders/:id')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  deletePlaceholder(@Param('id') id: string) {
    return this.adminService.deletePlaceholder(id);
  }

  /* ══════════════════ 我的团队（OrgStaff · orgType=CONSOLE） ══════════════════
   * 总台内部员工。orgId 固定为 'console'（总台不按账号切分，全局共享一个组织）。
   * 数据范围白名单 self / all；权限池为 10 域全集（已裁掉 role:manage / settings:manage）。
   */

  @Get('team')
  @OrgAccess('CONSOLE')
  @UseGuards(OrgAccessGuard)
  team(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('q') q?: string,
    @Query('accountStatus') accountStatus?: string,
    @Query('staffRole') staffRole?: string,
    @Query('grantState') grantState?: string,
    @Query('deptId') deptId?: string,
  ) {
    return this.staff.list('CONSOLE', CONSOLE_ORG_ID, page ? Number(page) : 1, pageSize ? Number(pageSize) : 20,
      { q, accountStatus, staffRole, grantState, deptId });
  }

  @Get('team/role-pool')
  @OrgAccess('CONSOLE')
  @UseGuards(OrgAccessGuard)
  teamRolePool() {
    return this.staff.rolePool('CONSOLE');
  }

  @Post('team')
  @OrgAccess('CONSOLE', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  createStaff(@Req() req: AdminRequest, @Body() dto: CreateStaffDto) {
    return this.staff.create(req.user, 'CONSOLE', CONSOLE_ORG_ID, dto);
  }

  @Post('team/:id/bind')
  @OrgAccess('CONSOLE', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  bindStaff(@Req() req: AdminRequest, @Param('id') id: string) {
    return this.staff.bindUser(req.user, 'CONSOLE', CONSOLE_ORG_ID, id);
  }

  @Patch('team/:id')
  @OrgAccess('CONSOLE', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  updateStaff(@Req() req: AdminRequest, @Param('id') id: string, @Body() dto: UpdateStaffDto) {
    return this.staff.update(req.user, 'CONSOLE', CONSOLE_ORG_ID, id, dto);
  }

  @Delete('team/:id')
  @OrgAccess('CONSOLE', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  deleteStaff(@Req() req: AdminRequest, @Param('id') id: string) {
    return this.staff.remove(req.user, 'CONSOLE', CONSOLE_ORG_ID, id);
  }

  /** 授权候选项（Q6）：三层岗位/权限/范围/默认，来自 core 真源，前端授权抽屉统一消费 */
  @Get('authorization/options')
  @OrgAccess('CONSOLE', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  authorizationOptions(@Query('serviceType') serviceType?: string) {
    return this.staff.authorizationOptions('CONSOLE', serviceType);
  }

  /** 授权：为有效成员分配岗位 / 功能权限 / 数据范围（授权态 → GRANTED） */
  @Post('team/:id/grant')
  @OrgAccess('CONSOLE', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  grantStaff(
    @Req() req: AdminRequest,
    @Param('id') id: string,
    @Body() body: { staffRole?: string; funcPerms?: string[]; dataScope?: string; serviceType?: string },
  ) {
    return this.staff.grant(req.user, 'CONSOLE', CONSOLE_ORG_ID, id, body ?? {});
  }

  /** 撤销授权：清空功能权限并留痕（授权态 → REVOKED，立即失去工作台准入） */
  @Post('team/:id/grant/revoke')
  @OrgAccess('CONSOLE', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  revokeStaffGrant(@Req() req: AdminRequest, @Param('id') id: string, @Body() body: { reason?: string }) {
    return this.staff.revokeGrant(req.user, 'CONSOLE', CONSOLE_ORG_ID, id, body?.reason);
  }

  /** 员工操作时间线（P3 可视化）：总台层成员审计，受 OrgAccess 保护 */
  @Get('team/:id/audit-logs')
  @OrgAccess('CONSOLE', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  teamMemberAudit(@Req() req: AdminRequest, @Param('id') id: string, @Query('take') take?: string) {
    return this.staff.listAudit(id, take ? Number(take) : 100);
  }

  /* ════════════════ 全平台「加入团队」申请监察台（CONSOLE 治理视角）═════════════════
   * 跨组织全量：只读列表/详情 + 代目标组织接收/拒绝（治理升级）。
   * 读：@OrgAccess('CONSOLE')（ADMIN 恒通过）；写：requirePerm team:manage（ADMIN 因 originalRole 恒通过）。
   */
  @Get('team/join-applications')
  @OrgAccess('CONSOLE')
  @UseGuards(OrgAccessGuard)
  teamJoinAll(@Query('orgType') orgType?: string, @Query('status') status?: string, @Query('q') q?: string) {
    return this.staff.listJoinQueueAll({ orgType, status, q });
  }

  @Get('team/join-applications/:id')
  @OrgAccess('CONSOLE')
  @UseGuards(OrgAccessGuard)
  teamJoinOne(@Param('id') id: string) {
    return this.staff.oneJoinAll(id);
  }

  @Post('team/join-applications/:id/accept')
  @OrgAccess('CONSOLE', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  teamJoinAccept(@Req() req: AdminRequest, @Param('id') id: string, @Body() body: { staffRole?: string; serviceType?: string }) {
    return this.staff.acceptJoinAll(req.user, id, body);
  }

  @Post('team/join-applications/:id/reject')
  @OrgAccess('CONSOLE', { requirePerm: 'team:manage' })
  @UseGuards(OrgAccessGuard)
  teamJoinReject(@Req() req: AdminRequest, @Param('id') id: string, @Body() body: { reviewNote?: string }) {
    return this.staff.rejectJoinAll(req.user, id, body?.reviewNote ?? '');
  }
}
