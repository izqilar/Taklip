import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import type { JwtUser } from '../common/types/jwt-user';
import {
  CreateProfileTagDto,
  UpdateProfileTagDto,
  SetProfileTagStatusDto,
} from './dto/profile-tag.dto';
import { ProfileTagService } from './profile-tag.service';

type ReqUser = Express.Request & { user: JwtUser };

/**
 * 用户画像标签字典（总台唯一真源）。
 * 写操作全部 ADMIN-only；只读下发端点对全部登录角色开放（四视角消费画像口径）。
 * 注意：本 P0 仅上线字典本身，不提供任何用户勾选值的读写端点（板块后置）。
 */
@Controller('api/console/profile-tags')
@UseGuards(AuthGuard('jwt'))
export class ProfileTagController {
  constructor(private readonly service: ProfileTagService) {}

  /** 只读下发：ACTIVE 标签，任意登录角色可读取（用于四视角渲染画像口径） */
  @Get('active')
  async active() {
    return this.service.listActive();
  }

  /** 全量字典（ADMIN） */
  @Get()
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async listAll() {
    return this.service.listAll();
  }

  /** 版本历史（ADMIN） */
  @Get(':id/versions')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async versions(@Param('id') id: string) {
    return this.service.versions(id);
  }

  @Post()
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async create(@Req() req: ReqUser, @Body() dto: CreateProfileTagDto) {
    return this.service.create(req.user, dto);
  }

  /** 口径更新：升版本 + 快照 + 审计 */
  @Patch(':id')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async update(@Req() req: ReqUser, @Param('id') id: string, @Body() dto: UpdateProfileTagDto) {
    return this.service.update(req.user, id, dto);
  }

  /** 启停：不升版本，写审计；停用不删除 */
  @Patch(':id/status')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async setStatus(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Body() dto: SetProfileTagStatusDto,
  ) {
    return this.service.setStatus(req.user, id, dto);
  }
}
