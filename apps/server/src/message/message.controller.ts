import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import { MessageService } from './message.service';
import { CreateMessageDto, AuditMessageDto } from './dto/message.dto';
import type { MessageChannel } from './message.service';
import type { JwtUser } from '../common/types/jwt-user';
import { InspectSubjectGuard } from '../common/guards/inspect-subject.guard';

@Controller('api/messages')
@UseGuards(AuthGuard('jwt'))
export class MessageController {
  constructor(private readonly messageService: MessageService) {}

  private user(req: Request): JwtUser {
    return req.user as JwtUser;
  }

  @Post()
  create(@Req() req: Request, @Body() dto: CreateMessageDto) {
    return this.messageService.create(this.user(req), dto);
  }

  /**
   * 收件箱。
   * ADMIN 在「服务商视角」视察时携带 ?subject=<服务商id>：InspectSubjectGuard 把本请求
   * 作用域改写为该服务商（id/role/regionPath），使收件箱回落到服务商可见范围，
   * 与「该服务商账号登录」看到的收件箱严格一致。
   * 注意：仅 inbox 注入 subject；audit（权威公告审核）属总台职能，保持 ADMIN 自身身份。
   *
   * ?kind= 切分两条互斥通道（不传 = 全量，仅总台「消息中心」综合视图使用）：
   *  - kind=announcement → 通知公告（仅 ANNOUNCEMENT）
   *  - kind=business     → 业务消息（非 ANNOUNCEMENT）
   * 运营端「通知公告 / 业务消息」两个页面必须各自传 kind，杜绝两页内容重复。
   */
  @Get()
  @UseGuards(InspectSubjectGuard)
  inbox(@Req() req: Request, @Query('kind') kind?: string) {
    const channel: MessageChannel | undefined =
      kind === 'announcement' ? 'announcement' : kind === 'business' ? 'business' : undefined;
    return this.messageService.inbox(this.user(req), channel);
  }

  /** 管理总台：待审权威公告 */
  @Get('audit')
  pending(@Req() req: Request) {
    return this.messageService.pending(this.user(req));
  }

  /** 我的发布记录（发布管理页签；按作者本人查全状态） */
  @Get('mine')
  mine(@Req() req: Request) {
    return this.messageService.mine(this.user(req));
  }

  @Patch(':id/approve')
  approve(@Req() req: Request, @Param('id') id: string) {
    return this.messageService.approve(this.user(req), id);
  }

  @Patch(':id/reject')
  reject(@Req() req: Request, @Param('id') id: string, @Body() dto: AuditMessageDto) {
    return this.messageService.reject(this.user(req), id, dto);
  }
}
