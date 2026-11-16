import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { BusinessController } from './business.controller';
import { BusinessAdminController } from './business-admin.controller';
import { BusinessPipelineService } from './business-pipeline.service';
import { BusinessTimeoutService } from './business-timeout.service';

/**
 * 业务申请域（独立模块）。
 * 🔴 仅依赖 PrismaModule（全局）+ AuditModule，与 QualificationModule 零依赖，确保管线隔离。
 */
@Module({
  imports: [AuditModule],
  controllers: [BusinessController, BusinessAdminController],
  providers: [BusinessPipelineService, BusinessTimeoutService],
  exports: [BusinessPipelineService],
})
export class BusinessModule {}
