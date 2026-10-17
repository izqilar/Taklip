import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Req,
  HttpCode,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { MarketingGroupService } from './marketing-group.service';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import type { JwtUser } from '../common/types/jwt-user';

type AuthedRequest = Express.Request & { user: JwtUser };

/** 合法成员类型（与 service 对齐） */
const MEMBER_TYPES = ['CLIENT', 'GUEST_LIST', 'BATCH_PROJECT'];

/**
 * 服务商营销分组接口（2026-10-12）
 *
 * 权限边界（2026-10-17 修复缺陷 1）：
 *  - SERVICE_PROVIDER 自身可用；
 *  - SP 员工：沿用平台身份 role='USER' + staff[PROVIDER] 成员关系，RolesGuard
 *    只比对 user.role（roles.guard.ts:67），故 @Roles 放行 'USER'；其数据作用域
 *    （orgId=雇佣组织）由 resolveOrgId → guestLists.resolveScope 解析，与主账号同口径；
 *  - ADMIN 仅在「用户视角」监督窗口携带 ?subject=<服务商id> / body.subject 时，
 *    以该服务商作用域读写（resolveOrgId 对 ADMIN+subject 显式走 ORG 归属锁定）。
 */
@Controller('api/marketing-groups')
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles('SERVICE_PROVIDER', 'ADMIN', 'USER')
export class MarketingGroupController {
  constructor(private readonly svc: MarketingGroupService) {}

  /** 分组列表（支持 ?subject=） */
  @Get()
  list(@Req() req: AuthedRequest, @Query('subject') subject?: string) {
    const providerId = this.svc.resolveOrgId(req.user, subject);
    return this.svc.list(providerId);
  }

  /** 新建分组（body 可含 subject） */
  @Post()
  create(
    @Req() req: AuthedRequest,
    @Body() body: { name?: string; description?: string | null; scene?: string | null; sortOrder?: number; subject?: string },
  ) {
    if (!body?.name?.trim()) {
      throw new BadRequestException({ code: 'INVALID_PARAMS', message: 'name 必填' });
    }
    const providerId = this.svc.resolveOrgId(req.user, body.subject);
    return this.svc.create(providerId, body);
  }

  /** 候选成员（必须声明在 GET /:id 之前；支持 ?subject=） */
  @Get('candidates')
  candidates(
    @Req() req: AuthedRequest,
    @Query('memberType') memberType?: string,
    @Query('subject') subject?: string,
  ) {
    if (!memberType || !MEMBER_TYPES.includes(memberType)) {
      throw new BadRequestException({ code: 'INVALID_PARAMS', message: 'memberType 必填且须为 CLIENT|GUEST_LIST|BATCH_PROJECT' });
    }
    const providerId = this.svc.resolveOrgId(req.user, subject);
    return this.svc.candidates(providerId, memberType);
  }

  /** 分组详情（支持 ?subject=） */
  @Get(':id')
  get(@Req() req: AuthedRequest, @Param('id') id: string, @Query('subject') subject?: string) {
    const providerId = this.svc.resolveOrgId(req.user, subject);
    return this.svc.get(providerId, id);
  }

  /** 更新分组（body 可含 subject） */
  @Put(':id')
  update(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: { name?: string; description?: string | null; scene?: string | null; sortOrder?: number; subject?: string },
  ) {
    const providerId = this.svc.resolveOrgId(req.user, body.subject);
    return this.svc.update(providerId, id, body);
  }

  /** 删除分组（body/query 可含 subject） */
  @Delete(':id')
  remove(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Query('subject') subjectQuery?: string,
    @Body() body?: { subject?: string },
  ) {
    const providerId = this.svc.resolveOrgId(req.user, body?.subject ?? subjectQuery);
    return this.svc.remove(providerId, id);
  }

  /** 批量添加成员（body.members 数组，body 可含 subject） */
  @Post(':id/members')
  addMembers(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: { members?: { memberType: string; memberId: string }[]; subject?: string },
  ) {
    const members = body?.members ?? [];
    for (const m of members) {
      if (!m || !MEMBER_TYPES.includes(m.memberType)) {
        throw new BadRequestException({ code: 'INVALID_PARAMS', message: 'memberType 须为 CLIENT|GUEST_LIST|BATCH_PROJECT' });
      }
    }
    const providerId = this.svc.resolveOrgId(req.user, body.subject);
    return this.svc.addMembers(providerId, id, members);
  }

  /** 批量移除成员（body.memberIds 数组，body 可含 subject） */
  @Delete(':id/members')
  removeMembers(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: { memberIds?: string[]; subject?: string },
  ) {
    const providerId = this.svc.resolveOrgId(req.user, body.subject);
    return this.svc.removeMembers(providerId, id, body.memberIds ?? []);
  }

  /**
   * 按分组一键生成（策划文档 §3.2）：把分组内 GUEST_LIST 成员展开成一次批量请柬生成。
   * body { templateId, ownerType: 'ORG'|'CLIENT', clientId?, subject? }
   * 成功 200 { projectId, jobId, rendered, skippedLists, newCycle? }；
   * 失败码：EMPTY_GROUP / TEMPLATE_CHANGED / TEMPLATE_INVALID / QUOTA_EXCEEDED(402) /
   *          PROJECT_FROZEN(409) / RENDER_IN_PROGRESS(409)（message 均为中文人话）。
   */
  @Post(':id/generate')
  @HttpCode(200)
  generate(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: { templateId?: string; ownerType?: string; clientId?: string; subject?: string },
  ) {
    return this.svc.generate(req.user, id, body ?? {});
  }

  /**
   * 分组字段预检（策划文档 §3.6 / 决策 9：放行+提示，只警告不阻断）。
   * body 与 generate 同形：{ templateId, ownerType: 'ORG'|'CLIENT', clientId?, subject? }
   * 200 { source: 'template'|'registry', lists: [{listId,listName,total,missing:[{key,label}],emptyHits:[{key,label,rows}]}], skippedLists }
   * 失败码同 generate：TEMPLATE_INVALID / TEMPLATE_CHANGED / EMPTY_GROUP / INVALID_PARAMS。
   */
  @Post(':id/precheck')
  @HttpCode(200)
  precheck(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: { templateId?: string; ownerType?: string; clientId?: string; subject?: string },
  ) {
    return this.svc.precheck(req.user, id, body ?? {});
  }
}
