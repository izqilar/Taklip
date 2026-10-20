import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  Param,
  Req,
  UseGuards,
  HttpCode,
} from '@nestjs/common';
import { WechatMpService } from './wechat-mp.service';
import { MpSessionGuard, type MpSession } from './mp-session.guard';

type MpRequest = Express.Request & { mp?: MpSession };

/**
 * 宾客端小程序接口（规范 §5.3 `WechatMpModule`）。
 *
 * 路由前缀说明：
 *  - `/api/mp/*` 为小程序内交互（登录 / 入口 / 回执 / 订阅）；
 *  - `/api/i/:activityId/:inviteCode` 为公开专属请柬页数据与「首次查看」回写。
 *
 * 鉴权：除 `login` 外，全部经 `MpSessionGuard` 凭小程序会话令牌定位 ActivityGuest。
 * 订阅弹窗时机（合规红线）：由前端绑定具体业务场景（查看页 / 加入成功页），后端仅负责落库。
 */
@Controller()
export class WechatMpController {
  constructor(private readonly svc: WechatMpService) {}

  /** 小程序登录：code2Session 换 openid/unionid，绑定宾客并下发会话令牌 */
  @Post('api/mp/login')
  @HttpCode(200)
  login(@Body() body: { code?: string; inviteCode?: string }) {
    return this.svc.login((body.code ?? '').toString(), (body.inviteCode ?? '').toString());
  }

  /** 请柬入口：校验凭证 + 返回活动信息与是否本人 */
  @Get('api/mp/activity/entry')
  @UseGuards(MpSessionGuard)
  entry(
    @Req() req: MpRequest,
    @Query('activityId') activityId: string,
    @Query('inviteCode') inviteCode: string,
  ) {
    return this.svc.entry(req.mp!, activityId, inviteCode);
  }

  /** 提交回执 / 采集信息 */
  @Post('api/mp/rsvp')
  @UseGuards(MpSessionGuard)
  @HttpCode(200)
  rsvp(
    @Req() req: MpRequest,
    @Body()
    body: {
      activityId?: string;
      inviteCode?: string;
      attend?: boolean;
      companions?: number;
      note?: string;
      phone?: string;
      ext?: Record<string, unknown>;
    },
  ) {
    return this.svc.rsvp(req.mp!, body.activityId ?? '', body.inviteCode ?? '', body);
  }

  /** 记录订阅授权 */
  @Post('api/mp/subscribe')
  @UseGuards(MpSessionGuard)
  @HttpCode(200)
  subscribe(
    @Req() req: MpRequest,
    @Body() body: { activityId?: string; inviteCode?: string; templateId?: string },
  ) {
    return this.svc.subscribe(req.mp!, body.activityId ?? '', body.inviteCode ?? '', body);
  }

  /** 专属请柬页数据（模板 schema 已按宾客个性化） */
  @Get('api/i/:activityId/:inviteCode')
  @UseGuards(MpSessionGuard)
  invitation(@Req() req: MpRequest, @Param('activityId') activityId: string, @Param('inviteCode') inviteCode: string) {
    return this.svc.invitation(req.mp!, activityId, inviteCode);
  }

  /** 首次查看：写 firstViewedAt（幂等） */
  @Post('api/i/:activityId/:inviteCode/view')
  @UseGuards(MpSessionGuard)
  @HttpCode(200)
  view(@Req() req: MpRequest, @Param('activityId') activityId: string, @Param('inviteCode') inviteCode: string) {
    return this.svc.view(req.mp!, activityId, inviteCode);
  }

  /** P6 宾客提交互动（祝福 / 随礼 / 签到） */
  @Post('api/mp/interactions')
  @UseGuards(MpSessionGuard)
  @HttpCode(200)
  createInteraction(
    @Req() req: MpRequest,
    @Body()
    body: {
      activityId?: string;
      inviteCode?: string;
      type?: string;
      content?: string;
      amountCents?: number;
      isAnonymous?: boolean;
    },
  ) {
    return this.svc.createInteraction(req.mp!, body.activityId ?? '', body.inviteCode ?? '', body);
  }

  /** P6 宾客查看祝福墙 + 自己的互动记录 */
  @Get('api/mp/interactions')
  @UseGuards(MpSessionGuard)
  listBlessings(
    @Req() req: MpRequest,
    @Query('activityId') activityId: string,
    @Query('inviteCode') inviteCode: string,
  ) {
    return this.svc.listBlessings(req.mp!, activityId, inviteCode);
  }
}
