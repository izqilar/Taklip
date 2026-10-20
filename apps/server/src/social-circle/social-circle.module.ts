import { Module } from '@nestjs/common';
import { GuestListModule } from '../guest-list/guest-list.module';
import { SocialCircleController } from './social-circle.controller';
import { SocialCircleService } from './social-circle.service';

/**
 * 社交圈模块（2026-10-19）。
 *
 * PrismaService 由全局 PrismaModule 提供（@Global）。
 * 导入 GuestListModule 复用其 exports 的 GuestListService.resolveScope ——
 * 社交圈与名单 / 营销分组共用**同一把作用域尺子**，不另写角色判定。
 *
 * 与 MarketingGroup 的边界：成员是「人」（关系沉淀），不是投放对象包。
 */
@Module({
  imports: [GuestListModule],
  controllers: [SocialCircleController],
  providers: [SocialCircleService],
  exports: [SocialCircleService],
})
export class SocialCircleModule {}
