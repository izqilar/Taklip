import { SetMetadata } from '@nestjs/common';

/**
 * 显式声明某端点属于哪个有偿 / 高风险功能。
 * 常规端点由全局 FeaturePolicyGuard 按集中清单自动匹配；新增或特殊路径可用本装饰器强制指定，
 * 保证「不得出现某接口遗漏拦截」——两者最终都走同一个 AccessPolicyService 判定。
 */
export const REQUIRE_FEATURE_KEY = 'requireFeature';
export const RequireFeature = (key: string) => SetMetadata(REQUIRE_FEATURE_KEY, key);
