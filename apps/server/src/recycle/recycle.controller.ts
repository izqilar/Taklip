/**
 * 通用回收站接口（2026-10-23）
 *
 * 权限边界（与批量请柬模块同口径，§16.6）：
 *  - `USER` / `SERVICE_PROVIDER` 自身可用；
 *  - `ADMIN` 仅可在「用户视角」监督窗口携带 subject=<用户id> 时以该用户作用域读写；
 *  - `AGENT` 无回收站读写权（PII 保护），越权一律 404。
 *
 * subject 传递口径：GET 走 query（与社交圈回收站一致）；写操作同时接受
 * query 与 body（运营端镜像统一展开进 body，见 UserRecycle 的 act()）。
 */
import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { RecycleService } from './recycle.service';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import type { JwtUser } from '../common/types/jwt-user';

type AuthedRequest = Express.Request & { user: JwtUser };

@Controller('api/recycle')
@UseGuards(AuthGuard('jwt'), RolesGuard)
export class RecycleController {
  constructor(private readonly svc: RecycleService) {}

  private scope(req: AuthedRequest, ownerType?: string, clientId?: string, subject?: string) {
    const effectiveUser = subject && req.user.role === 'ADMIN' ? { ...req.user, id: subject } : req.user;
    return this.svc.resolveScope(effectiveUser, ownerType, clientId, subject);
  }

  /** 回收站列表（全部内容类型；meta 含类型特有快照） */
  @Get()
  @Roles('USER', 'SERVICE_PROVIDER', 'ADMIN')
  list(
    @Req() req: AuthedRequest,
    @Query('ownerType') ownerType?: string,
    @Query('clientId') clientId?: string,
    @Query('subject') subject?: string,
  ) {
    return this.svc.list(this.scope(req, ownerType, clientId, subject));
  }

  /** 恢复（源内容重新可见；登记行同事务清除） */
  @Post(':id/restore')
  @Roles('USER', 'SERVICE_PROVIDER', 'ADMIN')
  restore(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Query('ownerType') ownerType?: string,
    @Query('clientId') clientId?: string,
    @Query('subject') qSubject?: string,
    @Body() body?: { ownerType?: string; clientId?: string; subject?: string },
  ) {
    return this.svc.restore(
      this.scope(req, ownerType ?? body?.ownerType, clientId ?? body?.clientId, qSubject ?? body?.subject),
      id,
    );
  }

  /** 彻底删除（仅回收站内；物理删除不可恢复） */
  @Delete(':id/permanent')
  @Roles('USER', 'SERVICE_PROVIDER', 'ADMIN')
  purge(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Query('ownerType') ownerType?: string,
    @Query('clientId') clientId?: string,
    @Query('subject') qSubject?: string,
    @Body() body?: { ownerType?: string; clientId?: string; subject?: string },
  ) {
    return this.svc.purge(
      this.scope(req, ownerType ?? body?.ownerType, clientId ?? body?.clientId, qSubject ?? body?.subject),
      id,
    );
  }
}
