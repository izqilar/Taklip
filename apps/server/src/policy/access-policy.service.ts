import { Injectable } from '@nestjs/common';
import type { Role } from '../../prisma/prisma-client';
import {
  COMPLETE_PROFILE_PATH,
  FEATURE_CATALOG,
  FEATURE_ROLE_MESSAGE,
  IDENTITY_MATERIAL_MESSAGE,
  IDENTITY_SECTION_PATH,
  MEMBER_STATE,
  PRE_ACTIVE_MESSAGE,
  type FeatureRule,
} from './member-state.constants';

/** 策略判定所需的最小用户画像（三维：角色 / 会员状态 / 身份材料状态 + 一维动态授权） */
export interface PolicySubject {
  id: string;
  role: Role;
  memberState: number;
  identityMaterialVerified: boolean;
  /** 当前用户有效的动态授权 featureKey 集合（来自 UserFeatureGrant，已过滤状态/有效期/辖区） */
  grants?: string[];
}

export interface PolicyDecision {
  allowed: boolean;
  code?:
    | 'PRE_ACTIVE_RESTRICTED'
    | 'IDENTITY_MATERIAL_REQUIRED'
    | 'FEATURE_ROLE_FORBIDDEN'
    | 'APPLICANT_IDENTITY_INCOMPLETE';
  message?: string;
  feature?: string;
  guide?: string;
  memberState?: number;
  identityMaterialVerified?: boolean;
}

/**
 * 统一权限策略层 —— 全站唯一的功能准入判定入口。
 *
 * 判定顺序（不可调换）：
 *  ① 会员状态：预备会员一律拦截所有有偿功能，使用统一文案（用户给定原文）；
 *  ② 角色：按功能配置的允许角色；
 *  ③ 身份认证材料：仅高风险功能要求 identityMaterialVerified = true。
 *
 * 普通浏览、资料完善、登录鉴权不进入本层（调用方先做路由匹配）。
 */
@Injectable()
export class AccessPolicyService {
  /** 按 method + path 解析命中的功能规则（清单顺序优先） */
  resolveFeature(method: string, path: string): FeatureRule | undefined {
    const m = String(method || '').toUpperCase();
    return FEATURE_CATALOG.find(
      (rule) => rule.methods.includes(m) && rule.pattern.test(path),
    );
  }

  findFeatureByKey(key: string): FeatureRule | undefined {
    return FEATURE_CATALOG.find((rule) => rule.key === key);
  }

  /** 唯一判定入口 */
  evaluate(subject: PolicySubject, rule: FeatureRule): PolicyDecision {
    // ① 会员状态（预备会员优先级最高：不能让其收到「材料缺失」而误以为完善资料也没用）
    if (subject.memberState !== MEMBER_STATE.ACTIVE) {
      return {
        allowed: false,
        code: 'PRE_ACTIVE_RESTRICTED',
        message: PRE_ACTIVE_MESSAGE,
        feature: rule.key,
        guide: COMPLETE_PROFILE_PATH,
        memberState: subject.memberState,
        identityMaterialVerified: subject.identityMaterialVerified,
      };
    }

    // ② 角色维度（叠加动态授权）：静态角色放行 → 直接过；
    //    静态角色拒绝但存在该能力的有效授权（grantable）→ 放行；否则拒绝。
    //    🔴 授权只覆盖角色维，不削弱①会员状态与③身份材料硬前置。
    const roleAllowed = !rule.roles || rule.roles.length === 0 || rule.roles.includes(subject.role);
    const granted = !!rule.grantable && !!subject.grants?.includes(rule.key);
    if (!roleAllowed && !granted) {
      return {
        allowed: false,
        code: 'FEATURE_ROLE_FORBIDDEN',
        message: FEATURE_ROLE_MESSAGE,
        feature: rule.key,
        guide: COMPLETE_PROFILE_PATH,
        memberState: subject.memberState,
        identityMaterialVerified: subject.identityMaterialVerified,
      };
    }

    // ③ 身份认证材料维度：仅高风险功能触发（功能触发式收集，不是转正前置条件）
    if (rule.highRisk && !subject.identityMaterialVerified) {
      return {
        allowed: false,
        code: 'IDENTITY_MATERIAL_REQUIRED',
        message: IDENTITY_MATERIAL_MESSAGE,
        feature: rule.key,
        guide: IDENTITY_SECTION_PATH,
        memberState: subject.memberState,
        identityMaterialVerified: false,
      };
    }

    return { allowed: true, feature: rule.key };
  }

  /**
   * 展示层能力矩阵：前端据此禁用按钮并给出一致引导。
   * 注意：这只是展示，最终拦截仍以后端全局守卫为准。
   */
  capabilities(subject: PolicySubject): Record<string, boolean> {
    const out: Record<string, boolean> = {};
    for (const rule of FEATURE_CATALOG) {
      out[rule.key] = this.evaluate(subject, rule).allowed;
    }
    return out;
  }
}
