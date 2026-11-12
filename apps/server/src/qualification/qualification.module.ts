import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { FlowModule } from '../flow/flow.module';
import { QualificationPipelineService } from './qualification-pipeline.service';
import { QualificationSettleService } from './qualification-settle.service';
import { QualificationTimeoutService } from './qualification-timeout.service';
import { QualificationOperationalConfigService } from './qualification-operational-config.service';
import { QualificationDowngradeService } from './qualification-downgrade.service';
import { TeamJoinPipelineService } from './team-join-pipeline.service';
import { QualificationMetricsService } from './qualification-metrics.service';
import { QualificationFlowMirrorService } from './qualification-flow-mirror.service';
import { TeamJoinFlowMirrorService } from './team-join-flow-mirror.service';

/**
 * 入驻 / 升级管线模块。
 *
 * 只依赖 PrismaModule（不反向依赖 console / admin 模块），
 * 由 ConsoleModule 与 AdminModule 单向引入，避免循环依赖。
 */
@Module({
  imports: [PrismaModule, FlowModule],
  providers: [
    QualificationPipelineService,
    QualificationSettleService,
    QualificationTimeoutService,
    QualificationOperationalConfigService,
    QualificationDowngradeService,
    TeamJoinPipelineService,
    QualificationMetricsService,
    QualificationFlowMirrorService,
    TeamJoinFlowMirrorService,
  ],
  exports: [
    QualificationPipelineService,
    QualificationSettleService,
    QualificationTimeoutService,
    QualificationOperationalConfigService,
    QualificationDowngradeService,
    TeamJoinPipelineService,
    QualificationMetricsService,
    QualificationFlowMirrorService,
    TeamJoinFlowMirrorService,
  ],
})
export class QualificationModule {}
