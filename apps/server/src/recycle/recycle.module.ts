import { Module } from '@nestjs/common';
import { RecycleController } from './recycle.controller';
import { RecycleService } from './recycle.service';
import { GuestListModule } from '../guest-list/guest-list.module';
import { SocialCircleModule } from '../social-circle/social-circle.module';
import { InvitationModule } from '../invitation/invitation.module';
import { ProjectModule } from '../project/project.module';

/**
 * 通用回收站模块（2026-10-23）。
 *
 * 编排层只做「列表 / 恢复 / 彻底删除」并按 contentType 分发；各内容类型的
 * 删除/恢复/彻底删除逻辑留在其所属模块（单一真值），本模块通过导入它们复用。
 *
 * DI 无环的依据：各内容模块的删除流只 import 纯函数 recycle-writer（文件级，
 * 无 Provider 依赖），不反向依赖本模块；PrismaService 由全局 PrismaModule 提供。
 */
@Module({
  imports: [GuestListModule, SocialCircleModule, InvitationModule, ProjectModule],
  controllers: [RecycleController],
  providers: [RecycleService],
  exports: [RecycleService],
})
export class RecycleModule {}
