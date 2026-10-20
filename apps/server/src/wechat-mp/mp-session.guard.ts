import { Injectable, CanActivate, ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

/**
 * 小程序会话守卫（P4 宾客端 `WechatMpModule`）。
 *
 * 小程序端在 `POST /api/mp/login` 用 `code` 换得一次性会话令牌（载荷 `typ:'mp'`），
 * 后续 `mp/*` 与 `/i/*` 接口均经此守卫读取 `Authorization: Bearer <token>`，
 * 解出 `{ gid, oid, uid }` 注入 `req.mp`，供 controller/service 定位 `ActivityGuest`。
 *
 * 与平台主 JWT（`AuthGuard('jwt')`）完全隔离：小程序 openid 身份不对应 `User` 行，
 * 走的是预备用户 / 活动宾客身份体系，故使用独立的令牌前缀与载荷形状。
 */
export interface MpSession {
  /** ActivityGuest.id */
  gid: string;
  /** 小程序 AppID 下 openid（ActivityGuest.wxOpenid） */
  oid: string;
  /** 命中平台账户时的 User.id；预备用户为 null */
  uid: string | null;
}

@Injectable()
export class MpSessionGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string | undefined>; mp?: MpSession }>();
    const auth = req.headers['authorization'] ?? '';
    const m = /^Bearer\s+(.+)$/.exec(auth.trim());
    if (!m) {
      throw new UnauthorizedException({ code: 'MP_TOKEN_MISSING', message: '缺少小程序会话令牌' });
    }
    let payload: Record<string, unknown>;
    try {
      payload = this.jwt.verify<Record<string, unknown>>(m[1]);
    } catch {
      throw new UnauthorizedException({ code: 'MP_TOKEN_INVALID', message: '小程序会话令牌无效或已过期' });
    }
    if (payload?.typ !== 'mp' || typeof payload.gid !== 'string') {
      throw new UnauthorizedException({ code: 'MP_TOKEN_INVALID', message: '小程序会话令牌类型不匹配' });
    }
    req.mp = {
      gid: payload.gid as string,
      oid: (payload.oid as string) ?? '',
      uid: (payload.uid as string | null) ?? null,
    };
    return true;
  }
}
