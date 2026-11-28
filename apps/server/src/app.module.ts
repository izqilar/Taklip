import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from './prisma/prisma.module';
import { FieldFormatModule } from './common/field-format.module';
import { PolicyModule } from './policy/policy.module';
import { AuthorizationModule } from './authorization/authorization.module';
import { AuthModule } from './auth/auth.module';
import { AdminModule } from './admin/admin.module';
import { RegionModule } from './region/region.module';
import { AgentModule } from './agent/agent.module';
import { ProjectModule } from './project/project.module';
import { TemplateModule } from './template/template.module';
import { PublishModule } from './publish/publish.module';
import { AssetModule } from './asset/asset.module';
import { MusicModule } from './music/music.module';
import { StatsModule } from './stats/stats.module';
import { OrderModule } from './order/order.module';
import { WalletModule } from './wallet/wallet.module';
import { TicketModule } from './ticket/ticket.module';
import { MessageModule } from './message/message.module';
import { ConsoleModule } from './console/console.module';
import { ExportModule } from './export/export.module';
import { ContributionModule } from './contribution/contribution.module';
import { GuestListModule } from './guest-list/guest-list.module';
import { InvitationModule } from './invitation/invitation.module';
import { MarketingGroupModule } from './marketing-group/marketing-group.module';
import { SocialCircleModule } from './social-circle/social-circle.module';
import { SocialActivityModule } from './social-activity/social-activity.module';
import { WechatMpModule } from './wechat-mp/wechat-mp.module';
import { RecycleModule } from './recycle/recycle.module';
import { FlowModule } from './flow/flow.module';
import { AiModule } from './ai/ai.module';
import { BusinessModule } from './business/business.module';
import { HealthController } from './health/health.controller';
import { AppController } from './app.controller';
import { AppService } from './app.service';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    FieldFormatModule,
    // @Global：统一权限策略层（APP_GUARD + 会员状态流转入口），必须先于业务模块加载
    PolicyModule,
    AuthorizationModule,
    AuthModule,
    AdminModule,
    RegionModule,
    AgentModule,
    ProjectModule,
    TemplateModule,
    PublishModule,
    AssetModule,
    MusicModule,
    StatsModule,
    OrderModule,
    WalletModule,
    TicketModule,
    MessageModule,
    ConsoleModule,
    ExportModule,
    ContributionModule,
    GuestListModule,
    InvitationModule,
    MarketingGroupModule,
    SocialCircleModule,
    SocialActivityModule,
    WechatMpModule,
    RecycleModule,
    FlowModule,
    AiModule,
    BusinessModule,
  ],
  controllers: [AppController, HealthController],
  providers: [AppService],
})
export class AppModule {}
