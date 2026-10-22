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
  HttpCode,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { SocialCircleService, type AddMembersDto } from './social-circle.service';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import type { JwtUser } from '../common/types/jwt-user';

type AuthedRequest = Express.Request & { user: JwtUser };

/**
 * 社交圈接口（规范 §5 · `SocialCircleModule`）
 *
 * 权限边界：
 *  - USER：本人圈（SELF 行级隔离）；
 *  - SERVICE_PROVIDER / SP 员工：代客经营（ownerType=ORG / CLIENT，orgId 取雇佣组织或自身）；
 *  - ADMIN：仅在「用户视角」监督窗口携带 `?subject=<用户id>` / body.subject 时，
 *    以该用户作用域读写（effectiveUser 铁律：orgId 对不代表 userId 对）；
 *  - AGENT 不参与本模块读写（PII 保护）。
 *
 * 越权一律 404，错误体 `{ code, message }`。
 */
@Controller('api/social-circles')
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles('USER', 'SERVICE_PROVIDER', 'ADMIN')
export class SocialCircleController {
  constructor(private readonly svc: SocialCircleService) {}

  /** 推荐（同关系 / 同类型 / 同标签的共享圈）——须置于 /:id 之前 */
  @Get('recommend')
  recommend(@Req() req: AuthedRequest, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.recommend(this.svc.resolveScope(eff));
  }

  /** 列表：已加入 / 待加入 / 可加入 三分区（支持 ?subject=） */
  @Get()
  list(@Req() req: AuthedRequest, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.listPartitioned(this.svc.resolveScope(eff));
  }

  /** 人员选取弹窗数据源：已加入的圈 / 我创建的圈 / 宾客名单（规范 §7.5.3） */
  @Get('picker-sources')
  pickerSources(@Req() req: AuthedRequest, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.pickerSources(this.svc.resolveScope(eff));
  }

  /** 建圈（可从既有圈人员重组 / 从宾客名单导入） */
  @Post()
  @HttpCode(200)
  create(
    @Req() req: AuthedRequest,
    @Body()
    body: {
      name?: string;
      type?: string;
      description?: string | null;
      tags?: string[];
      visibility?: string;
      sourceCircleId?: string | null;
      sourceListId?: string | null;
      members?: Array<{ userId?: string; name?: string; phone?: string; relation?: string }>;
      /** 「活动设计」采集字段快照 CollectFieldDef[]（服务端权威清洗） */
      collectFieldDefs?: unknown;
      subject?: string;
      ownerType?: string;
      clientId?: string;
    },
  ) {
    const eff = this.svc.effectiveUser(req.user, body.subject);
    const scope = this.svc.resolveScope(eff, body.ownerType, body.clientId, body.subject);
    return this.svc.create(scope, body);
  }

  /** 回收站列表（已软删的社交圈）——静态段须先于 @Get(':id') */
  @Get('recycle-bin')
  recycleBin(@Req() req: AuthedRequest, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.listRecycleBin(this.svc.resolveScope(eff));
  }

  /** 从回收站恢复（deletedAt → null；不动 archivedAt） */
  @Post(':id/restore')
  @HttpCode(200)
  restore(@Req() req: AuthedRequest, @Param('id') id: string, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.restore(this.svc.resolveScope(eff), id);
  }

  /** 彻底删除（仅回收站内；物理删除圈 + 成员 + 解绑活动引用） */
  @Delete(':id/permanent')
  purge(@Req() req: AuthedRequest, @Param('id') id: string, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.purge(this.svc.resolveScope(eff), id);
  }

  /** 详情 + 成员名单 */
  @Get(':id')
  detail(@Req() req: AuthedRequest, @Param('id') id: string, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.detail(this.svc.resolveScope(eff), id);
  }

  /** 编辑圈信息 */
  @Patch(':id')
  update(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: { name?: string; type?: string; description?: string | null; tags?: string[]; visibility?: string; collectFieldDefs?: unknown; subject?: string },
  ) {
    const eff = this.svc.effectiveUser(req.user, body.subject);
    return this.svc.update(this.svc.resolveScope(eff), id, body);
  }

  /** 软删（回收站语义，可恢复） */
  @Delete(':id')
  remove(@Req() req: AuthedRequest, @Param('id') id: string, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.remove(this.svc.resolveScope(eff), id);
  }

  /** 归档停用 */
  @Post(':id/archive')
  @HttpCode(200)
  archive(@Req() req: AuthedRequest, @Param('id') id: string, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.archive(this.svc.resolveScope(eff), id);
  }

  /** 取消归档 */
  @Post(':id/unarchive')
  @HttpCode(200)
  unarchive(@Req() req: AuthedRequest, @Param('id') id: string, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.unarchive(this.svc.resolveScope(eff), id);
  }

  /* ────────── 成员 ────────── */

  /** 成员名单（圈主可见 remark；成员端自动滤除） */
  @Get(':id/members')
  members(@Req() req: AuthedRequest, @Param('id') id: string, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.detail(this.svc.resolveScope(eff), id).then((r) => r.members);
  }

  /** 添加成员（单个 / 批量） */
  @Post(':id/members')
  @HttpCode(200)
  addMembers(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: AddMembersDto & { subject?: string },
  ) {
    const eff = this.svc.effectiveUser(req.user, body.subject);
    return this.svc.addMembers(this.svc.resolveScope(eff), id, body);
  }

  /**
   * 导入宾客到「圈内名单」（2026-10-22）：从既有宾客名单批量导入为圈成员。
   * 入口由「活动详情·宾客」迁移至此 —— 圈内名单同时承载「活动分享采集」与「外部导入」两类人员。
   */
  @Post(':id/members/import')
  @HttpCode(200)
  importMembers(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: { listId?: string; subject?: string },
  ) {
    const eff = this.svc.effectiveUser(req.user, body.subject);
    return this.svc.importMembers(this.svc.resolveScope(eff), id, body);
  }

  /**
   * 「从社交圈创建名单」（2026-10-22，importMembers 的反向）：把圈内成员按勾选字段
   * 导出为新宾客名单（名单名缺省 = 社交圈名称；memberIds 缺省 = 全员）。
   * 敏字段仅圈主可勾选（服务端白名单同口径校验）；手机号明文映射只在服务端完成。
   */
  @Post(':id/create-guest-list')
  @HttpCode(200)
  createGuestList(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: { fieldKeys?: string[]; memberIds?: string[]; name?: string; subject?: string },
  ) {
    const eff = this.svc.effectiveUser(req.user, body.subject);
    return this.svc.createGuestListFromCircle(this.svc.resolveScope(eff), id, body);
  }

  /** 批量删除圈成员（发起人不可删；跨圈误删由 circleId 条件兜住） */
  @Delete(':id/members')
  removeMembers(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: { memberIds?: string[]; subject?: string },
    @Query('subject') subject?: string,
  ) {
    const eff = this.svc.effectiveUser(req.user, body?.subject ?? subject);
    return this.svc.removeMembers(this.svc.resolveScope(eff), id, body?.memberIds ?? []);
  }

  /** 修改成员（称谓 / 关系 / 状态 / 备注 / 联系资料 / 附加采集字段） */
  @Patch(':id/members/:mid')
  updateMember(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('mid') mid: string,
    @Body()
    body: {
      memberName?: string;
      memberTitle?: string | null;
      relation?: string | null;
      status?: string;
      remark?: string | null;
      gender?: string | null;
      phone?: string | null;
      unit?: string | null;
      wechat?: string | null;
      qq?: string | null;
      address?: string | null;
      /** 无专属列的采集字段（桌号/丈夫姓名/夫人姓名等），整体替换 */
      extra?: Record<string, string> | null;
      subject?: string;
    },
  ) {
    const eff = this.svc.effectiveUser(req.user, body.subject);
    return this.svc.updateMember(this.svc.resolveScope(eff), id, mid, body);
  }

  /** 移除成员 */
  @Delete(':id/members/:mid')
  removeMember(@Req() req: AuthedRequest, @Param('id') id: string, @Param('mid') mid: string, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.removeMember(this.svc.resolveScope(eff), id, mid);
  }

  /* ────────── 我作为成员的加入 / 拒绝 / 退出 ────────── */

  /** 接受邀请（PENDING → JOINED） */
  @Post(':id/join')
  @HttpCode(200)
  join(@Req() req: AuthedRequest, @Param('id') id: string, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.join(this.svc.resolveScope(eff), id);
  }

  /** 自助申请加入共享圈（无邀请关系；落 PENDING 等发起人确认） */
  @Post(':id/request-join')
  @HttpCode(200)
  requestJoin(@Req() req: AuthedRequest, @Param('id') id: string, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.requestJoin(this.svc.resolveScope(eff), id);
  }

  /** 撤销我自己发出的加入申请（仅 REQUEST 来源） */
  @Post(':id/cancel-request')
  @HttpCode(200)
  cancelRequest(@Req() req: AuthedRequest, @Param('id') id: string, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.cancelRequest(this.svc.resolveScope(eff), id);
  }

  /** 拒绝邀请（PENDING → REJECTED） */
  @Post(':id/reject')
  @HttpCode(200)
  reject(@Req() req: AuthedRequest, @Param('id') id: string, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.reject(this.svc.resolveScope(eff), id);
  }

  /** 退出社交圈（JOINED → LEFT） */
  @Post(':id/leave')
  @HttpCode(200)
  leave(@Req() req: AuthedRequest, @Param('id') id: string, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.leave(this.svc.resolveScope(eff), id);
  }
}
