import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { WechatMpController } from './wechat-mp.controller';
import { WechatMpService } from './wechat-mp.service';
import { MpSessionGuard } from './mp-session.guard';
import { JWT_SECRET } from '../auth/jwt-secrets';

/**
 * 宾客端小程序模块（§5.3 `WechatMpModule`）。
 *
 * 自持一份 JwtModule（使用与主 JWT 相同的 `JWT_SECRET`）用于签发/验签小程序会话令牌，
 * 载荷以 `typ:'mp'` 区分，与平台主账户体系隔离。模板 schema 经 prisma 直查，不依赖 TemplateModule。
 */
@Module({
  imports: [
    JwtModule.registerAsync({
      useFactory: () => ({ secret: JWT_SECRET, signOptions: { expiresIn: '7d' } }),
    }),
  ],
  controllers: [WechatMpController],
  providers: [WechatMpService, MpSessionGuard],
})
export class WechatMpModule {}
