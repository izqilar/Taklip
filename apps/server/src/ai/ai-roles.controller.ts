import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { AiRolesService } from './ai-roles.service';
import { CreateRoleDto, UpdateRoleDto } from './ai.dto';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';

/**
 * 管理侧「渲染角色设置」（智能体角色设计，ADMIN 超级管理员）。
 * 端点：/api/admin/ai-roles*
 */
@Controller('api/admin/ai-roles')
@UseGuards(AuthGuard('jwt'))
export class AiRolesController {
  constructor(private readonly roles: AiRolesService) {}

  @Get()
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  list() {
    return this.roles.list();
  }

  @Get(':id')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  get(@Param('id') id: string) {
    return this.roles.get(id);
  }

  @Post()
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  create(@Body() dto: CreateRoleDto) {
    return this.roles.create(dto);
  }

  @Patch(':id')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  update(@Param('id') id: string, @Body() dto: UpdateRoleDto) {
    return this.roles.update(id, dto);
  }

  @Delete(':id')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  remove(@Param('id') id: string) {
    return this.roles.delete(id);
  }
}
