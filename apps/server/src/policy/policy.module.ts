import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { JWT_SECRET } from '../auth/jwt-secrets';
import { AccessPolicyService } from './access-policy.service';
import { MemberStateService } from './member-state.service';
import { IdentityMaterialService } from './identity-material.service';
import { OCR_PROVIDER, resolveOcrProvider } from './ocr/ocr-provider';
import { FeaturePolicyGuard } from './feature-policy.guard';
import { UserMemberController } from './user-member.controller';

/**
 * 统一权限策略模块（@Global）：
 *  - 全站唯一的 APP_GUARD，按配置化功能清单拦截有偿 / 高风险功能；
 *  - 全站唯一的会员状态流转入口 MemberStateService（乐观锁）；
 *  - 身份认证材料校验服务（可插拔 OCR provider）。
 * 业务模块只注入这些服务，禁止在 controller / service 中直接判断 memberState 字段。
 */
@Global()
@Module({
  imports: [JwtModule.register({ secret: JWT_SECRET })],
  controllers: [UserMemberController],
  providers: [
    AccessPolicyService,
    MemberStateService,
    IdentityMaterialService,
    { provide: OCR_PROVIDER, useFactory: resolveOcrProvider },
    { provide: APP_GUARD, useClass: FeaturePolicyGuard },
  ],
  exports: [AccessPolicyService, MemberStateService, IdentityMaterialService],
})
export class PolicyModule {}
