import {
  BadRequestException, Body, Controller, Get, Param, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { PrismaService } from '../prisma/prisma.service';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import type { JwtUser } from '../common/types/jwt-user';
import { BusinessPipelineService } from './business-pipeline.service';

type ReqUser = Express.Request & { user: JwtUser };

/**
 * 管理总台 · 业务申请终审（单级 ADMIN）。
 * 申请人即 AGENT，禁自审由 pipeline.transition 内部校验 applicantId ≠ reviewerId。
 */
@Controller('api/admin/business-applications')
@UseGuards(AuthGuard('jwt'), RolesGuard)
export class BusinessAdminController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pipeline: BusinessPipelineService,
  ) {}

  /** 总台待审列表（可按状态/辖区筛选） */
  @Get()
  @Roles('ADMIN')
  async list(@Query('status') status?: string, @Query('regionPath') regionPath?: string) {
    const where: any = {};
    if (status && status !== 'all') where.status = status;
    if (regionPath) where.scopeRegionPath = { startsWith: regionPath };
    const items = await this.prisma.businessApplication.findMany({
      where, orderBy: { createdAt: 'desc' },
      include: {
        applicant: { select: { id: true, nickname: true, realName: true, phone: true, regionPath: true } },
        transitions: { orderBy: { createdAt: 'asc' } },
      },
    });
    return { items, total: items.length };
  }

  @Get(':id')
  @Roles('ADMIN')
  async detail(@Param('id') id: string) {
    return this.prisma.businessApplication.findUnique({
      where: { id },
      include: {
        applicant: { select: { id: true, nickname: true, realName: true, phone: true, regionPath: true } },
        reviewer: { select: { id: true, nickname: true, realName: true } },
        transitions: { orderBy: { createdAt: 'asc' } },
      },
    });
  }

  /** 单级终审：approve / reject */
  @Post(':id/review')
  @Roles('ADMIN')
  async review(@Req() req: ReqUser, @Param('id') id: string, @Body() body: any) {
    const decision = String(body?.decision ?? '').toUpperCase();
    if (!['APPROVE', 'REJECT'].includes(decision)) {
      throw new BadRequestException('decision 必须为 APPROVE 或 REJECT');
    }
    const reason = String(body?.reason ?? '').trim();
    if (decision === 'REJECT' && !reason) {
      throw new BadRequestException('请填写驳回原因');
    }
    return this.pipeline.transition({
      applicationId: id,
      action: decision as 'APPROVE' | 'REJECT',
      actor: req.user,
      reason,
      data: reason ? { reviewNote: reason } : undefined,
    });
  }
}
