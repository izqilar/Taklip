import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import type { JwtUser } from '../common/types/jwt-user';
import { CreatePlatformDictDto, UpdatePlatformDictDto } from './dto/platform-dict.dto';
import { PlatformDictService } from './platform-dict.service';

type ReqUser = Express.Request & { user: JwtUser };

/**
 * 平台标准字典（总台 ADMIN 唯一真源）：同一入口按 category 区分四类字典。
 * 命名规则与审计由 Service 统一把关；下层视角一律 RolesGuard 拒绝。
 */
@Controller('api/console/platform-dicts')
// 🔴 两个守卫必须写进同一个 @UseGuards：类级重复装饰器会覆盖，导致 RolesGuard 先于 JWT 执行、
//    req.user 为空 → 403「需要登录后访问」（而非真正的角色拒绝）。
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles('ADMIN')
export class PlatformDictController {
  constructor(private readonly service: PlatformDictService) {}

  @Get()
  async list(
    @Query('category') category?: string,
    @Query('keyword') keyword?: string,
    @Query('status') status?: string,
  ) {
    return this.service.list({ category, keyword, status });
  }

  /**
   * 岗位名称选项：三视角岗位管理表单（总台 / 代理商 / 服务商）共用的只读数据源。
   * 🔴 与字典管理「岗位名称」Tab 同表同 category，仅返回启用项的 name 列；
   *    方法级 @Roles 覆盖类级 ADMIN，让下层工作台也能读取名称标准库；增删改仍为 ADMIN-only。
   */
  @Get('post-name-options')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  async postNameOptions() {
    const rows = await this.service.list({ category: 'POST_NAME', status: 'ACTIVE' });
    return [...new Set(rows.map((r) => r.name).filter((name): name is string => !!name))];
  }

  @Post()
  async create(@Req() req: ReqUser, @Body() dto: CreatePlatformDictDto) {
    return this.service.create(req.user, dto);
  }

  @Patch(':id')
  async update(@Req() req: ReqUser, @Param('id') id: string, @Body() dto: UpdatePlatformDictDto) {
    return this.service.update(req.user, id, dto);
  }

  @Delete(':id')
  async remove(@Req() req: ReqUser, @Param('id') id: string) {
    return this.service.remove(req.user, id);
  }
}
