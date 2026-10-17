import { Module } from '@nestjs/common';
import { GuestListModule } from '../guest-list/guest-list.module';
import { InvitationModule } from '../invitation/invitation.module';
import { MarketingGroupController } from './marketing-group.controller';
import { MarketingGroupService } from './marketing-group.service';

/**
 * 服务商营销分组模块（2026-10-12）。
 * PrismaService 由全局 PrismaModule 提供（@Global，同 invitation.module 的依赖方式）。
 * 导入 GuestListModule 复用其 exports 的 GuestListService.resolveScope
 * （2026-10-17 缺陷 2：营销分组作用域与名单模块保持同一把尺）。
 * 导入 InvitationModule 复用其 exports 的 InvitationService
 * （2026-10-17 §3.2「按分组生成」：createProject/setSelection/batchGenerate 串联）。
 * invitation.module 只依赖 GuestListModule/ExportModule，不依赖本模块，无循环依赖。
 */
@Module({
  imports: [GuestListModule, InvitationModule],
  controllers: [MarketingGroupController],
  providers: [MarketingGroupService],
})
export class MarketingGroupModule {}
