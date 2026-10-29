/**
 * 流转状态机模块（任务 T25 —— 对应文档 §14）。
 *
 * 依赖方向刻意保持单向：`flow-core`（纯 TS 内核）← 本模块 ← Prisma。
 * 任何业务模块若需要驱动工单，**只依赖 `FlowPipelineService`**，不得直接写状态列。
 */
import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { FlowController } from './flow.controller';
import { FlowPipelineService } from './flow-pipeline.service';
import { FlowAssetService } from './flow-asset.service';
import { FlowNotifyService } from './flow-notify.service';
import { FlowDomainSyncService } from './flow-domain-sync.service';
import { FlowTimeoutService } from './flow-timeout.service';
import { FlowConfigService } from './flow-config.service';
import { FlowMetricsService } from './flow-metrics.service';

@Module({
  imports: [PrismaModule],
  controllers: [FlowController],
  providers: [
    FlowPipelineService,
    FlowAssetService,
    FlowNotifyService,
    FlowDomainSyncService,
    FlowTimeoutService,
    FlowConfigService,
    FlowMetricsService,
  ],
  exports: [FlowPipelineService, FlowDomainSyncService, FlowNotifyService, FlowAssetService, FlowConfigService],
})
export class FlowModule {}
