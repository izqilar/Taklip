import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import { AiService } from './ai.service';
import {
  CreateProviderDto,
  FetchModelsDto,
  PolishDto,
  TestProviderDto,
  UpdateProviderDto,
} from './ai.dto';
import { RateLimitGuard } from '../common/guards/rate-limit.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import type { JwtUser } from '../common/types/jwt-user';

/** 单实例限流：每 IP 每 60s 至多 10 次润色（防滥用） */
const polishRateLimit = new RateLimitGuard(10, 60_000, 'ai-polish');

/**
 * 用户侧 AI 润色（四视角通用，需登录）。
 * 端点：POST /api/ai/polish、GET /api/ai/config、GET /api/ai/roles
 */
@Controller('api/ai')
@UseGuards(AuthGuard('jwt'))
export class AiController {
  constructor(private readonly ai: AiService) {}

  private user(req: Request): JwtUser {
    return req.user as JwtUser;
  }

  @Post('polish')
  @UseGuards(polishRateLimit)
  polish(@Req() req: Request, @Body() dto: PolishDto) {
    return this.ai.polish(this.user(req), dto);
  }

  @Get('config')
  config() {
    return this.ai.getConfig();
  }

  @Get('roles')
  roles() {
    return this.ai.listRolesForContext();
  }
}

/**
 * 管理侧「模型接入」配置（ADMIN，超级管理员）。
 * 端点：/api/admin/ai-providers*
 */
@Controller('api/admin/ai-providers')
@UseGuards(AuthGuard('jwt'))
export class AiProvidersAdminController {
  constructor(private readonly ai: AiService) {}

  @Get()
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  list() {
    return this.ai.listProviders();
  }

  @Post('test')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  testUnsaved(@Body() dto: TestProviderDto) {
    return this.ai.testProviderByDto(dto);
  }

  /** 未落库配置：按当前填写的接口地址/Key 拉取可用模型（「获取模型」按钮） */
  @Post('models')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  modelsUnsaved(@Body() dto: FetchModelsDto) {
    return this.ai.listModelsByDto(dto);
  }

  @Post()
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  create(@Body() dto: CreateProviderDto) {
    return this.ai.createProvider(dto);
  }

  @Get(':id')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  get(@Param('id') id: string) {
    return this.ai.getProvider(id);
  }

  /** 已落库接入：编辑态无需重填 Key 即可拉取模型列表 */
  @Get(':id/models')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  modelsSaved(@Param('id') id: string) {
    return this.ai.listModelsById(id);
  }

  @Patch(':id')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  update(@Param('id') id: string, @Body() dto: UpdateProviderDto) {
    return this.ai.updateProvider(id, dto);
  }

  @Post(':id/test')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  testSaved(@Param('id') id: string) {
    return this.ai.testProviderById(id);
  }

  @Delete(':id')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  remove(@Param('id') id: string) {
    return this.ai.deleteProvider(id);
  }
}
