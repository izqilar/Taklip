import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException,
  Get, NotFoundException, Param, Patch, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { PrismaService } from '../prisma/prisma.service';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import type { JwtUser } from '../common/types/jwt-user';
import { BusinessPipelineService } from './business-pipeline.service';
import { validateBusinessTypes, validateScopeWithin } from './business-catalog';

type ReqUser = Express.Request & { user: JwtUser };

/** ADMIN 视察 AGENT 自身域时据 subject 取被视察对象；真实 AGENT 恒取本人。 */
const ownerId = (req: ReqUser, subject?: string) =>
  subject && req.user.role === 'ADMIN' ? subject : req.user.id;

/**
 * 代理商业务申请（自身域 SELF），与资格申请管线完全独立。
 * 路径 /api/agent/business-applications（controller 前缀已含 api）。
 */
@Controller('api/agent/business-applications')
@UseGuards(AuthGuard('jwt'), RolesGuard)
export class BusinessController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pipeline: BusinessPipelineService,
  ) {}

  /** 我的业务申请列表（SELF） */
  @Get()
  @Roles('AGENT', 'ADMIN')
  async list(@Req() req: ReqUser, @Query('subject') subject?: string, @Query('status') status?: string) {
    const where: any = { applicantId: ownerId(req, subject) };
    if (status && status !== 'all') where.status = status;
    const items = await this.prisma.businessApplication.findMany({
      where, orderBy: { createdAt: 'desc' },
      include: { transitions: { orderBy: { createdAt: 'asc' } } },
    });
    return { items, total: items.length };
  }

  /** 详情（SELF，含审批轨迹） */
  @Get(':id')
  @Roles('AGENT', 'ADMIN')
  async detail(@Req() req: ReqUser, @Param('id') id: string, @Query('subject') subject?: string) {
    const row = await this.prisma.businessApplication.findFirst({
      where: { id, applicantId: ownerId(req, subject) },
      include: {
        transitions: { orderBy: { createdAt: 'asc' } },
        reviewer: { select: { id: true, nickname: true, realName: true } },
      },
    });
    if (!row) return null;
    // 授权状态（若已通过）
    const grants = await this.prisma.userFeatureGrant.findMany({
      where: { sourceApplicationId: id },
      select: { featureKey: true, status: true, validUntil: true, scopeRegionPath: true },
    });
    return { ...row, grants };
  }

  /** 新建（DRAFT） */
  @Post()
  @Roles('AGENT', 'ADMIN')
  async create(@Req() req: ReqUser, @Body() body: any, @Query('subject') subject?: string) {
    const applicantId = ownerId(req, subject);
    const businessName = String(body?.businessName ?? '').trim();
    if (!businessName) throw new BadRequestException('业务名称必填');

    const tv = validateBusinessTypes(body?.businessTypes);
    if (!tv.ok) throw new BadRequestException(tv.error!);

    // 作用域收缩校验：代理商不得扩大/跨区
    const me = await this.prisma.user.findUnique({
      where: { id: applicantId }, select: { regionPath: true },
    });
    if (!validateScopeWithin(me?.regionPath, body?.scopeRegionPath)) {
      throw new ForbiddenException('作用域必须为自身辖区的子范围，不可扩大或跨区');
    }
    if (!body?.agreementAccepted) {
      throw new BadRequestException('请阅读并确认经营承诺书');
    }

    const row = await this.prisma.businessApplication.create({
      data: {
        applicantId,
        businessName,
        businessTypes: tv.normalized as any,
        scopeRegionPath: body?.scopeRegionPath || me?.regionPath || null,
        scopeTargets: Array.isArray(body?.scopeTargets) ? (body.scopeTargets as any) : ['SELF'],
        validFrom: body?.validFrom ? new Date(body.validFrom) : new Date(),
        validUntil: body?.validUntil ? new Date(body.validUntil) : null,
        capabilityProof: Array.isArray(body?.capabilityProof) ? (body.capabilityProof as any) : [],
        description: body?.description || null,
        agreementAccepted: true,
        status: 'DRAFT',
        reason: body?.reason || null,
      },
    });
    const code = await this.pipeline.ensureCode(row.id);
    return { ...row, code };
  }

  /** 编辑（仅 DRAFT / REJECTED / WITHDRAWN 可改） */
  @Patch(':id')
  @Roles('AGENT', 'ADMIN')
  async update(@Req() req: ReqUser, @Param('id') id: string, @Body() body: any, @Query('subject') subject?: string) {
    const owner = ownerId(req, subject);
    const cur = await this.prisma.businessApplication.findFirst({ where: { id, applicantId: owner } });
    if (!cur) throw new NotFoundException('业务申请不存在或无权操作');
    if (!['DRAFT', 'REJECTED', 'WITHDRAWN'].includes(cur.status)) {
      throw new ConflictException('当前状态不可编辑');
    }
    const upd: any = {};
    if (typeof body?.businessName === 'string') upd.businessName = body.businessName.trim();
    if (body?.businessTypes !== undefined) {
      const tv = validateBusinessTypes(body.businessTypes);
      if (!tv.ok) throw new BadRequestException(tv.error!);
      upd.businessTypes = tv.normalized;
    }
    if (body?.scopeRegionPath !== undefined) {
      const me = await this.prisma.user.findUnique({ where: { id: owner }, select: { regionPath: true } });
      if (!validateScopeWithin(me?.regionPath, body.scopeRegionPath)) {
        throw new ForbiddenException('作用域必须为自身辖区的子范围');
      }
      upd.scopeRegionPath = body.scopeRegionPath || me?.regionPath || null;
    }
    if (body?.scopeTargets !== undefined) upd.scopeTargets = body.scopeTargets;
    if (body?.validFrom !== undefined) upd.validFrom = body.validFrom ? new Date(body.validFrom) : null;
    if (body?.validUntil !== undefined) upd.validUntil = body.validUntil ? new Date(body.validUntil) : null;
    if (body?.capabilityProof !== undefined) upd.capabilityProof = body.capabilityProof;
    if (typeof body?.description === 'string') upd.description = body.description;
    if (typeof body?.reason === 'string') upd.reason = body.reason;
    return this.prisma.businessApplication.update({ where: { id }, data: upd });
  }

  /** 删除草稿（仅 DRAFT） */
  @Delete(':id')
  @Roles('AGENT', 'ADMIN')
  async remove(@Req() req: ReqUser, @Param('id') id: string, @Query('subject') subject?: string) {
    const owner = ownerId(req, subject);
    const cur = await this.prisma.businessApplication.findFirst({ where: { id, applicantId: owner } });
    if (!cur) throw new NotFoundException('业务申请不存在或无权操作');
    if (cur.status !== 'DRAFT') throw new ConflictException('仅草稿可删除');
    await this.prisma.businessApplication.delete({ where: { id } });
    return { ok: true };
  }

  /** 提交（DRAFT → PENDING） */
  @Post(':id/submit')
  @Roles('AGENT', 'ADMIN')
  async submit(@Req() req: ReqUser, @Param('id') id: string, @Body() body: any) {
    return this.pipeline.transition({ applicationId: id, action: 'SUBMIT', actor: req.user, reason: body?.reason });
  }

  /** 撤回（PENDING → WITHDRAWN） */
  @Post(':id/withdraw')
  @Roles('AGENT', 'ADMIN')
  async withdraw(@Req() req: ReqUser, @Param('id') id: string, @Body() body: any) {
    return this.pipeline.transition({ applicationId: id, action: 'WITHDRAW', actor: req.user, reason: body?.reason });
  }

  /** 重提（REJECTED/WITHDRAWN → PENDING，cycle+1） */
  @Post(':id/resubmit')
  @Roles('AGENT', 'ADMIN')
  async resubmit(@Req() req: ReqUser, @Param('id') id: string, @Body() body: any) {
    return this.pipeline.transition({ applicationId: id, action: 'RESUBMIT', actor: req.user, reason: body?.reason });
  }
}
