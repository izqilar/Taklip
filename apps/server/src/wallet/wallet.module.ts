import { Module } from '@nestjs/common';
import { WalletService } from './wallet.service';
import { WalletController } from './wallet.controller';
import { FlowMirrorModule } from '../mirror/flow-mirror.module';
import { MessageModule } from '../message/message.module';

@Module({
  // MessageModule：终审回执（已到账 / 已驳回）经 MessageService.sendSystemNotice 统一定向投递
  imports: [FlowMirrorModule, MessageModule],
  controllers: [WalletController],
  providers: [WalletService],
  exports: [WalletService],
})
export class WalletModule {}
