import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { SocialActivityService } from './social-activity.service';
import { PrismaService } from '../prisma/prisma.service';

type MaybeAuthedRequest = Express.Request & { headers: Record<string, string | string[] | undefined> };

/**
 * 公开端点：H5 邀请页（浏览器）数据源与**自助提交**。
 *
 * 宾客专属链接指向 web 公开页 `/i/:activityId/:inviteCode`，该页在浏览器 / 微信内打开、
 * 无小程序会话，因此需要无登录入口。本控制器**不加任何 guard**（类级无 @UseGuards），
 * 凭证即 (activityId, inviteCode) 组合，任一不符 → 404。
 *
 * 两种 mode（2026-10-22）：
 *  - `GUEST`：命中某位宾客的专属码（历史逐人链接，仍兼容）；
 *  - `SHARE`：命中活动级分享码（一次生成、全场通用，当前主链路）。
 *
 * 身份识别：请求若带 `Authorization: Bearer <jwt>`（已登录的 web 用户），
 * 此处验签后把 `userId` 注入 service —— **客户端不可直接伪造 userId**；
 * 微信侧身份码（wxOpenid / unionid）由小程序 / 公众号侧透传。
 */
@Controller('api/i')
export class GuestInvitePreviewController {
  constructor(
    private readonly svc: SocialActivityService,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  /** 可选身份：验签通过且用户存在才返回 userId，否则 null（公开访问不报错） */
  private async optionalUserId(req: MaybeAuthedRequest): Promise<string | null> {
    const raw = req.headers['authorization'];
    const header = Array.isArray(raw) ? raw[0] : raw;
    if (!header || !header.toLowerCase().startsWith('bearer ')) return null;
    try {
      const payload = this.jwt.verify<{ sub?: string }>(header.slice(7).trim());
      const sub = payload?.sub;
      if (!sub) return null;
      const user = await this.prisma.user.findUnique({ where: { id: sub }, select: { id: true } });
      return user?.id ?? null;
    } catch {
      return null; // 过期 / 非法令牌 → 视为匿名访问，不阻断填写
    }
  }

  /** H5 邀请页预览数据（无鉴权、纯只读：不写 firstViewedAt、不改任何状态） */
  @Get(':activityId/:inviteCode/preview')
  preview(@Param('activityId') activityId: string, @Param('inviteCode') inviteCode: string) {
    return this.svc.invitePreview(activityId, inviteCode);
  }

  /** H5 邀请页提交：宾客确认填写后写入 ActivityGuest（并同步圈内名单） */
  @Post(':activityId/:inviteCode/submit')
  @HttpCode(200)
  async submit(
    @Req() req: MaybeAuthedRequest,
    @Param('activityId') activityId: string,
    @Param('inviteCode') inviteCode: string,
    @Body()
    body: {
      values?: Record<string, unknown>;
      wxOpenid?: string | null;
      unionid?: string | null;
    },
  ) {
    const userId = await this.optionalUserId(req);
    return this.svc.submitInvite(activityId, inviteCode, {
      values: body?.values ?? {},
      wxOpenid: body?.wxOpenid ?? null,
      unionid: body?.unionid ?? null,
      userId,
    });
  }
}
