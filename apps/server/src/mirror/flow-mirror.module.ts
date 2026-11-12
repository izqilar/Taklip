import { Module } from '@nestjs/common';
import { FlowModule } from '../flow/flow.module';
import { RecruitLeadFlowMirrorService } from '../console/recruit-flow-mirror.service';
import { WithdrawalFlowMirrorService } from '../wallet/withdrawal-flow-mirror.service';

/**
 * 镜像投影模块（Phase 4：招商 / 提现接入流转中心）。
 *
 * 两个 mirrorOnly 镜像服务只是「领域真相 → flow 投影」的适配器，共同依赖 FlowModule 提供的
 * FlowPipelineService。单独成模块的目的：让 ConsoleModule（招商端点）与 WalletModule（提现）
 * 都能注入，而无需各自重复 import FlowModule；且避免把 wallet 语义塞进 qualification 模块。
 *
 * 依赖方向：本模块 → FlowModule（单向，无环）。
 */
@Module({
  imports: [FlowModule],
  providers: [RecruitLeadFlowMirrorService, WithdrawalFlowMirrorService],
  exports: [RecruitLeadFlowMirrorService, WithdrawalFlowMirrorService],
})
export class FlowMirrorModule {}
