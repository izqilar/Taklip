import { Module } from '@nestjs/common';
import { StaffService } from './staff.service';
import { AuditModule } from '../audit/audit.module';
import { QualificationModule } from '../qualification/qualification.module';
import { AuthorizationModule } from '../authorization/authorization.module';

/**
 * 组织内员工模块。
 * PrismaModule 是 @Global，此处无需重复导入。
 * ConsoleModule（服务商 / 代理商层）与 AdminModule（总台层）都 import 本模块，
 * 复用同一套岗位池校验与红线裁剪逻辑（文档 §4/§9）。
 * P3（K-08）：导入 AuditModule，使员工 create/update/remove/bind 操作可写 AuditLog 留痕。
 *
 * ⚠️ 必须导入 QualificationModule：StaffService 依赖 TeamJoinPipelineService（U5 收编统一管线）。
 *   NestJS 的依赖注入按「模块作用域」解析 —— 上层 ConsoleModule/AdminModule 同时 import
 *   本模块与 QualificationModule **并不能**让本模块内的 provider 拿到该服务。
 *   缺失时会在启动期直接抛
 *   「Nest can't resolve dependencies of the StaffService (…, TeamJoinPipelineService)」。
 *   QualificationModule 只依赖 PrismaModule（不反向依赖 console / admin），无循环依赖风险。
 */
@Module({
  imports: [AuditModule, QualificationModule, AuthorizationModule],
  providers: [StaffService],
  exports: [StaffService],
})
export class StaffModule {}
