/**
 * 流转 REST 接口（任务 T25 —— 对应文档 §14.1）。
 *
 * 两条约束，写在最前面因为它们最容易被后来者破坏：
 *   ① **写状态只有一条路**：`/tickets/:id/transition`。本控制器（以及任何其它控制器）
 *      一律不得直连 `prisma.flowTicket.update({ data: { status } })`。
 *   ② **读必须带作用域**：所有读路径走 `FlowPipelineService`（内部合并 §10.1 谓词），
 *      越界一律 404 而非 403 —— 403 会泄露「这张单存在但你没权限」。
 */
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  ForbiddenException,
  UseGuards,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { join } from 'path';
import { mkdirSync } from 'fs';
import type { JwtUser } from '../common/types/jwt-user';
import { PrismaService } from '../prisma/prisma.service';
import type { Prisma } from '../../prisma/prisma-client';
import { FlowPipelineService } from './flow-pipeline.service';
import { FlowAssetService } from './flow-asset.service';
import { FlowNotifyService } from './flow-notify.service';
import { FlowDomainSyncService } from './flow-domain-sync.service';
import { FlowTimeoutService } from './flow-timeout.service';
import { FlowConfigService } from './flow-config.service';
import { FlowMetricsService } from './flow-metrics.service';
import { effectiveActorAsRole } from './effective-actor';
import { parseCreateBody, parseFlowConfigPatch, parseListQuery, parseSort, parseTransitionBody } from './flow.dto';
import { flowConfig } from './flow.config';
import { getFlowDef } from '@h5design/flow-core';
import type { FlowAttachmentCategory } from '@h5design/flow-core';

type AuthedRequest = { user: JwtUser };

/** 流转附件私有根目录（与既有一致：放在 uploads/ 之外，避免被公开静态服务暴露） */
const FLOW_PRIVATE_ROOT = join(process.cwd(), 'private-assets');

const flowStorage = diskStorage({
  // 类型与既有 asset.controller.ts 一致：multer 的 Request 上 user 可能未注入，故按 any 处理
  destination: (req: any, _file: any, cb: (e: Error | null, d: string) => void) => {
    const userId: string = req?.user?.id ?? '';
    const dir = join(FLOW_PRIVATE_ROOT, 'users', userId || 'anonymous', 'flow');
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      /* 已存在则忽略 */
    }
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    const cuid = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const ext = (file.originalname.split('.').pop() || 'bin').toLowerCase();
    cb(null, `${cuid}.${ext}`);
  },
});

@Controller('api/flow')
@UseGuards(AuthGuard('jwt'))
export class FlowController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pipeline: FlowPipelineService,
    private readonly assets: FlowAssetService,
    private readonly notify: FlowNotifyService,
    private readonly domainSync: FlowDomainSyncService,
    private readonly timeout: FlowTimeoutService,
    private readonly opsConfig: FlowConfigService,
    private readonly metrics: FlowMetricsService,
  ) {}

  /* ───────── 工单读写 ───────── */

  @Post('tickets')
  async create(@Req() req: AuthedRequest, @Body() body: Record<string, unknown>) {
    const input = parseCreateBody(body);
    // §7.4 镜像 kind 守卫：ROLE_UPGRADE / TEAM_JOIN 等业务真相在各自领域对象，
    // 流转工单仅作单向镜像，禁止经 HTTP 端点直建（否则造出无领域对象的孤儿工单）。
    const def = getFlowDef(input.kind);
    if (def.mirrorOnly) {
      throw new ForbiddenException('该业务类型仅支持领域管线内部流转，禁止直接建单');
    }
    return this.pipeline.createTicket({
      kind: input.kind,
      title: input.title,
      summary: input.summary,
      actor: req.user,
      regionPath: input.regionPath,
      priority: input.priority,
      bizDomain: input.bizDomain,
      bizId: input.bizId,
      counterpartId: input.counterpartId,
      counterpartRole: input.counterpartRole,
      participants: input.participants as never,
      attachments: input.attachments,
    });
  }

  @Get('tickets')
  async list(
    @Req() req: AuthedRequest,
    @Query() q: Record<string, unknown>,
    // §10.4 视察视角：ADMIN 带 ?subject= 时按被视察者真实角色读取（退耦且不影响写路径）
    @Query('subject') subject?: string,
  ) {
    const actor = await this.resolveActor(req, subject);
    const parsed = parseListQuery(q);
    // 检索：单号 / 标题 / ID 直接在工单上匹配；用户名 / 手机号 / 昵称需先解析成用户 ID，
    // 再命中 initiator / handler / participants。检索条件与视图/作用域叠加（AND）后返回。
    let filters: Prisma.FlowTicketWhereInput = parsed.where as Prisma.FlowTicketWhereInput;
    if (parsed.search) {
      const term = parsed.search;
      const matchedUsers = await this.prisma.user.findMany({
        where: {
          OR: [
            { nickname: { contains: term, mode: 'insensitive' } },
            { phone: { contains: term } },
            { email: { contains: term, mode: 'insensitive' } },
          ],
        },
        select: { id: true },
      });
      const userIds = matchedUsers.map((u) => u.id);
      const searchOr: Prisma.FlowTicketWhereInput[] = [
        { code: { contains: term, mode: 'insensitive' } },
        { title: { contains: term, mode: 'insensitive' } },
        { id: { contains: term } },
      ];
      if (userIds.length) {
        searchOr.push({ initiatorId: { in: userIds } });
        searchOr.push({ handlerId: { in: userIds } });
        searchOr.push({ participants: { some: { userId: { in: userIds } } } });
      }
      filters = { AND: [parsed.where as Prisma.FlowTicketWhereInput, { OR: searchOr }] };
    }
    const rows = await this.pipeline.listTickets(
      actor,
      filters,
      parsed.take,
      parseSort(q.sort as string) as never,
      parsed.view,
    );
    return { items: rows, total: rows.length, take: parsed.take };
  }

  @Get('tickets/:id')
  async detail(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Query('subject') subject?: string,
  ) {
    const actor = await this.resolveActor(req, subject);
    return this.pipeline.getTicket(actor, id);
  }

  /** 流转唯一入口（§14.1 / §14.2） */
  @Post('tickets/:id/transition')
  async transition(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const input = parseTransitionBody(body);
    const outcome = await this.pipeline.transition({
      ticketId: id,
      action: input.action,
      actor: req.user,
      reason: input.reason,
      reasonCode: input.reasonCode,
      attachments: input.attachments,
      expectedVersion: input.expectedVersion,
      idempotencyKey: input.idempotencyKey,
      handlerId: input.handlerId,
      closedReason: input.closedReason,
      signers: input.signers,
      ip: null,
      userAgent: null,
      // §17.2：绑定了领域对象的 kind 必须同事务双写
      domainSync: (tx, ctx) => this.domainSync.sync(tx, ctx),
    });

    // 事务外投递：失败只写 notifyStatus，不回头毒化已提交的状态变更（§11.3）
    if (!outcome.duplicated) {
      const t = await this.pipeline.getTicket(req.user, id);
      void this.notify
        .deliver(req.user, {
          id: id,
          code: outcome.ticket.code,
          kind: outcome.ticket.kind,
          status: outcome.toStatus,
          initiatorId: t.initiatorId,
          handlerId: t.handlerId,
          signCursor: t.signCursor,
          participants: t.participants,
        }, input.action, {
          reasonCode: input.reasonCode,
          note: input.reason,
          transitionId: outcome.transition.id,
        })
        .catch(() => void 0);
    }
    return outcome;
  }

  /* ───────── 催办 / 已读 / 补发 ───────── */

  @Post('tickets/:id/remind')
  async remind(@Req() req: AuthedRequest, @Param('id') id: string) {
    const t = await this.pipeline.getTicket(req.user, id);
    if (t.initiatorId !== req.user.id && req.user.role !== 'ADMIN') {
      throw new ForbiddenException({ code: 'FLOW_ROLE_FORBIDDEN', message: '仅发起方或总台可催办' });
    }
    return this.pipeline.remindTicket(req.user, id);
  }

  @Patch('tickets/:id/read')
  async read(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.notify.markRead(id, req.user.id);
  }

  @Post('tickets/:id/resend-notice')
  async resend(@Req() req: AuthedRequest, @Param('id') id: string) {
    const actor = await this.resolveActor(req);
    if (actor.role !== 'ADMIN') {
      throw new ForbiddenException({ code: 'FLOW_ROLE_FORBIDDEN', message: '仅总台可补发回执' });
    }
    return this.notify.resendNotice(id, req.user);
  }

  /* ───────── 附件预上传（§7.4 阶段①） ───────── */

  @Post('assets/upload')
  @UseInterceptors(FileInterceptor('file', { storage: flowStorage }))
  async uploadFlowAsset(
    @Req() req: AuthedRequest,
    @UploadedFile() file: Express.Multer.File,
    @Query('category') category: string,
  ) {
    if (!file) throw new ForbiddenException({ code: 'FLOW_ATTACHMENT_REQUIRED', message: '未收到文件' });
    return this.assets.stageUpload(file, req.user, category as FlowAttachmentCategory);
  }

  /* ───────── 管理端 ───────── */

  @Post('admin/scan-timeouts')
  async scanTimeouts(@Req() req: AuthedRequest) {
    if (req.user.role !== 'ADMIN') {
      throw new ForbiddenException({ code: 'FLOW_ROLE_FORBIDDEN', message: '仅总台可手动触发扫描' });
    }
    return this.timeout.scanOnce();
  }

  /** FS13 孤儿回收（对齐 scan-timeouts，仅总台可触发）。ttlHours 用于验收时强制回收近期孤儿 */
  @Post('admin/gc-orphans')
  async gcOrphans(@Req() req: AuthedRequest, @Query('ttlHours') ttlHours?: string) {
    if (req.user.role !== 'ADMIN') {
      throw new ForbiddenException({ code: 'FLOW_ROLE_FORBIDDEN', message: '仅总台可触发孤儿回收' });
    }
    const ttl = ttlHours != null ? Number(ttlHours) : undefined;
    return this.assets.gcOrphans(Number.isFinite(ttl) ? ttl : undefined);
  }

  /** FS14 常态化：辖区覆盖兜底重扫（仅总台可触发）。把「受理方仍 AGENT 但辖区已无覆盖」的工单升级 ADMIN */
  @Post('admin/rescan-coverage')
  async rescanCoverage(@Req() req: AuthedRequest) {
    if (req.user.role !== 'ADMIN') {
      throw new ForbiddenException({ code: 'FLOW_ROLE_FORBIDDEN', message: '仅总台可触发辖区覆盖重扫' });
    }
    return this.timeout.rescanCoverageNow();
  }

  @Get('admin/domain-mismatches')
  async domainMismatches(@Req() req: AuthedRequest) {
    if (req.user.role !== 'ADMIN') {
      throw new ForbiddenException({ code: 'FLOW_ROLE_FORBIDDEN', message: '仅总台可查看对账结果' });
    }
    return this.domainSync.reconcile();
  }

  @Post('admin/tickets/:id/resync-domain')
  async resyncDomain(@Req() req: AuthedRequest, @Param('id') id: string) {
    if (req.user.role !== 'ADMIN') {
      throw new ForbiddenException({ code: 'FLOW_ROLE_FORBIDDEN', message: '仅总台可重放领域双写' });
    }
    return this.domainSync.resyncDomain(id);
  }

  /* ───────── 运营配置（T26 / §14.1 GET/PUT /api/admin/flow-config） ───────── */

  @Get('admin/flow-config')
  async getFlowConfig(@Req() req: AuthedRequest) {
    if (req.user.role !== 'ADMIN') {
      throw new ForbiddenException({ code: 'FLOW_ROLE_FORBIDDEN', message: '仅总台可读取运营配置' });
    }
    return this.opsConfig.getEffective();
  }

  @Put('admin/flow-config')
  async putFlowConfig(@Req() req: AuthedRequest, @Body() body: Record<string, unknown>) {
    if (req.user.role !== 'ADMIN') {
      throw new ForbiddenException({ code: 'FLOW_ROLE_FORBIDDEN', message: '仅总台可修改运营配置' });
    }
    return this.opsConfig.update(parseFlowConfigPatch(body), { id: req.user.id });
  }

  @Post('admin/flow-config/reset')
  async resetFlowConfig(@Req() req: AuthedRequest) {
    if (req.user.role !== 'ADMIN') {
      throw new ForbiddenException({ code: 'FLOW_ROLE_FORBIDDEN', message: '仅总台可回落运营配置' });
    }
    return this.opsConfig.reset({ id: req.user.id });
  }

  /* ───────── 可观测性（T30 / §16.1） ───────── */

  @Get('admin/flow-metrics')
  async getMetrics(@Req() req: AuthedRequest) {
    if (req.user.role !== 'ADMIN') {
      throw new ForbiddenException({ code: 'FLOW_ROLE_FORBIDDEN', message: '仅总台可查看指标' });
    }
    return this.metrics.getSnapshot();
  }

  /**
   * ADMIN 视察视角（§10.4 / T08）：?subject= 时改写 id **并按被视察者真实角色落地**，
   * 否则下游席位判定会把 ADMIN 错认成超级席位，既绕过约束也让 actorRole 留痕失真。
   */
  private async resolveActor(req: AuthedRequest, subject?: string): Promise<JwtUser> {
    return effectiveActorAsRole(this.prisma, req.user, subject);
  }
}
