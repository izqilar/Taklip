import { Module } from '@nestjs/common';
import { GuestListModule } from '../guest-list/guest-list.module';
import { SocialCircleModule } from '../social-circle/social-circle.module';
import { SocialActivityController } from './social-activity.controller';
import { SocialActivityService } from './social-activity.service';

/**
 * 社交活动模块（2026-10-19）。
 *
 * PrismaService 由全局 PrismaModule 提供。
 * 导入 GuestListModule 复用 resolveScope（同一把作用域尺）；
 * 导入 SocialCircleModule 复用其 detail() 做社交圈归属校验（404 隔离）。
 * 无循环依赖：social-circle 不依赖本模块。
 */
@Module({
  imports: [GuestListModule, SocialCircleModule],
  controllers: [SocialActivityController],
  providers: [SocialActivityService],
  exports: [SocialActivityService],
})
export class SocialActivityModule {}
