import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { GuestListModule } from '../guest-list/guest-list.module';
import { SocialCircleModule } from '../social-circle/social-circle.module';
import { SocialActivityController } from './social-activity.controller';
import { GuestInvitePreviewController } from './guest-invite-preview.controller';
import { SocialActivityService } from './social-activity.service';
import { JWT_SECRET } from '../auth/jwt-secrets';

/**
 * 社交活动模块（2026-10-19）。
 *
 * PrismaService 由全局 PrismaModule 提供。
 * 导入 GuestListModule 复用 resolveScope（同一把作用域尺）；
 * 导入 SocialCircleModule 复用其 detail() 做社交圈归属校验（404 隔离）。
 * 无循环依赖：social-circle 不依赖本模块。
 *
 * 自持 JwtModule（2026-10-22）：公开 H5 提交端点需要**可选**验签——已登录 web 用户
 * 带 Bearer 令牌时识别为「已注册用户 ID」，无令牌则按微信身份码 / 手机号识别。
 * 与 wechat-mp.module 同用法（同一 JWT_SECRET，不另立密钥）。
 */
@Module({
  imports: [
    GuestListModule,
    SocialCircleModule,
    JwtModule.register({ secret: JWT_SECRET, signOptions: { expiresIn: '7d' } }),
  ],
  controllers: [SocialActivityController, GuestInvitePreviewController],
  providers: [SocialActivityService],
  exports: [SocialActivityService],
})
export class SocialActivityModule {}
