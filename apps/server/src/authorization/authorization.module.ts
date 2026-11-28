/**
 * 运营端权限分配模块（方案 §4.1，独立 Module，与 qualification/join 管线平级）。
 *
 * 分期装配：
 *  - P1（本期）：授权 PolicyService 纯规则层 + Profile 真源，零写路径改动。
 *  - P2：加入 CommandService（grant/revoke/normalizeEdit）+ 三控制器委托。
 *  - P3：加入 options 端点 + 前端候选。
 *
 * 依赖：PrismaService / AuditService 均为全局或已导出模块，command 层 P2 接入时在此 imports AuditModule。
 */
import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthorizationPolicyService } from './authorization-policy.service';
import { AuthorizationCommandService } from './authorization-command.service';
import { OrgGovernanceService } from './org-governance.service';
import { OrgGovernanceController } from './org-governance.controller';

@Module({
  imports: [AuditModule],
  controllers: [OrgGovernanceController],
  providers: [AuthorizationPolicyService, AuthorizationCommandService, OrgGovernanceService],
  exports: [AuthorizationPolicyService, AuthorizationCommandService, OrgGovernanceService],
})
export class AuthorizationModule {}
