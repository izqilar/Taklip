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
import { SocialActivityService } from './social-activity.service';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import type { JwtUser } from '../common/types/jwt-user';

type AuthedRequest = Express.Request & { user: JwtUser };

/**
 * 社交活动与宾客接口（规范 §5 · `SocialActivityModule`）
 *
 * 权限边界同 SocialCircleController：
 *  - USER 本人；SERVICE_PROVIDER / SP 员工代客（ownerType + clientId）；
 *  - ADMIN 仅在 `?subject=` / body.subject 监督窗口下以该用户作用域读写；
 *  - AGENT 不参与（PII 保护）。越权一律 404。
 */
@Controller('api/social-activities')
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles('USER', 'SERVICE_PROVIDER', 'ADMIN')
export class SocialActivityController {
  constructor(private readonly svc: SocialActivityService) {}

  /** 我的活动列表 */
  @Get()
  list(@Req() req: AuthedRequest, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.list(this.svc.resolveScope(eff));
  }

  /** 发起活动（婚礼须填 groom_name / bride_name） */
  @Post()
  @HttpCode(200)
  create(
    @Req() req: AuthedRequest,
    @Body()
    body: {
      title?: string;
      type?: string;
      circleId?: string | null;
      listId?: string | null;
      templateId?: string | null;
      renderProjectId?: string | null;
      groomName?: string | null;
      brideName?: string | null;
      activityDate?: string;
      ceremonyAt?: string | null;
      banquetAt?: string | null;
      venueName?: string | null;
      venueAddress?: string | null;
      venueLat?: number | null;
      venueLng?: number | null;
      hostName?: string | null;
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

  /** 活动详情 + 宾客列表 */
  @Get(':id')
  detail(@Req() req: AuthedRequest, @Param('id') id: string, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.detail(this.svc.resolveScope(eff), id);
  }

  /** 编辑活动（仅草稿状态） */
  @Patch(':id')
  update(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: Record<string, unknown> & { subject?: string },
  ) {
    const eff = this.svc.effectiveUser(req.user, body.subject);
    return this.svc.update(this.svc.resolveScope(eff), id, body);
  }

  /** 删除活动（级联清空宾客） */
  @Delete(':id')
  remove(@Req() req: AuthedRequest, @Param('id') id: string, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.remove(this.svc.resolveScope(eff), id);
  }

  /**
   * 分享邀请码（2026-10-22 取代旧「发布并生成邀请码」）：
   * 生成（或复用）**活动级**邀请码 —— 一次生成、全场通用，不再按宾客逐人下发；
   * 幂等：已生成直接返回，重复点击不会再触发「COLLECTING → COLLECTING」非法跃迁。
   */
  @Post(':id/share-code')
  @HttpCode(200)
  shareCode(@Req() req: AuthedRequest, @Param('id') id: string, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.ensureShareCode(this.svc.resolveScope(eff), id);
  }

  /** 宾客列表 */
  @Get(':id/guests')
  guests(@Req() req: AuthedRequest, @Param('id') id: string, @Query('subject') subject?: string) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.listGuests(this.svc.resolveScope(eff), id);
  }

  /** 导入宾客：社交圈成员 或 名单记录（按活动 type 校验名称字段）；或传入自定义选中的具体人选（guests[]） */
  @Post(':id/guests/import')
  @HttpCode(200)
  importGuests(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body()
    body: {
      source?: 'CIRCLE' | 'LIST';
      circleId?: string;
      listId?: string;
      tableNo?: string | null;
      /** 多源选择器选中的具体人选（§7.5）：优先于此导入，按活动 type 校验名称字段 */
      guests?: Array<{
        name: string;
        userId?: string | null;
        raw?: Record<string, unknown> | null;
        memberTitle?: string | null;
        gender?: string | null;
        unit?: string | null;
        phone?: string | null;
        wechat?: string | null;
        qq?: string | null;
        address?: string | null;
      }>;
      subject?: string;
    },
  ) {
    const eff = this.svc.effectiveUser(req.user, body.subject);
    return this.svc.importGuests(this.svc.resolveScope(eff), id, body);
  }

  /** 批量移除宾客（仅草稿/征集状态；subject 双通道：body.subject ?? ?subject，同 importGuests 范式） */
  @Delete(':id/guests')
  removeGuests(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: { guestIds?: string[]; subject?: string },
    @Query('subject') subject?: string,
  ) {
    const eff = this.svc.effectiveUser(req.user, body.subject ?? subject);
    return this.svc.removeGuests(this.svc.resolveScope(eff), id, body.guestIds ?? []);
  }

  /** 移除单个宾客（仅草稿/征集状态；不影响其他宾客） */
  @Delete(':id/guests/:guestId')
  removeGuest(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('guestId') guestId: string,
    @Query('subject') subject?: string,
  ) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.removeGuest(this.svc.resolveScope(eff), id, guestId);
  }

  /** P6 互动列表 + 汇总（祝福墙 / 随礼记账）；?type=BLESSING|GIFT|CHECKIN 可选过滤 */
  @Get(':id/interactions')
  listInteractions(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Query('type') type?: string,
    @Query('subject') subject?: string,
  ) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.listInteractions(this.svc.resolveScope(eff), id, type);
  }

  /** P6 owner 手动记录互动（规范 §7.3⑫；如线下随礼、代贴祝福） */
  @Post(':id/interactions')
  @HttpCode(200)
  createInteraction(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body()
    body: {
      type?: string;
      content?: string;
      amountCents?: number;
      isAnonymous?: boolean;
      guestId?: string | null;
      subject?: string;
    },
    @Query('subject') subject?: string,
  ) {
    const eff = this.svc.effectiveUser(req.user, body.subject ?? subject);
    return this.svc.createInteraction(this.svc.resolveScope(eff), id, body);
  }

  /** P6 owner 回复互动（replyRemark） */
  @Patch(':id/interactions/:iid')
  replyInteraction(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('iid') iid: string,
    @Body() body: { replyRemark?: string },
    @Query('subject') subject?: string,
  ) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.replyInteraction(this.svc.resolveScope(eff), id, iid, body.replyRemark);
  }

  /** P6 owner 删除互动 */
  @Delete(':id/interactions/:iid')
  deleteInteraction(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('iid') iid: string,
    @Query('subject') subject?: string,
  ) {
    const eff = this.svc.effectiveUser(req.user, subject);
    return this.svc.deleteInteraction(this.svc.resolveScope(eff), id, iid);
  }
}
