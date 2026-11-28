/**
 * 成员工作台通用模块 · 类型契约（文档 v2.1.0 §4.2 / M-14）。
 *
 * 模块只消费「活动上下文」与「权限摘要」，不自行判定身份、不查库、不依赖路由库 ——
 * 三层差异全部由 `WORKSPACE_PROFILES` 配置注入，模块内部禁止散落 `if (orgType === ...)`。
 */
import type { GrantState, MemberOrgType } from '@h5design/core';

/** 服务端下发的活动组织上下文（req.user.activeContext / /auth/access.activeContext） */
export interface ActiveContextLite {
  role: string;
  sid: string;
  orgType: MemberOrgType;
  orgId: string;
  staffRole: string;
  funcPerms: string[];
  dataScope: string;
  grantState: GrantState;
  accountStatus: string;
}

/** 唯一成员关系（登录响应 / /auth/access 的 membership 字段，含 PENDING） */
export interface MemberRelation {
  sid: string;
  orgType: MemberOrgType;
  orgId: string;
  staffRole: string;
  funcPerms: string[];
  dataScope: string;
  accountStatus: string;
  grantState?: GrantState;
}

/** 工作台模块项：权限点为空表示「登录即可见」 */
export interface WorkspaceModule {
  /** 稳定标识（同时作为 i18n key 后缀与 React key） */
  key: string;
  /** 目标路由（运营端） */
  path: string;
  /** 可见所需功能权限；缺省 = 不对成员做权限门控 */
  perm?: string;
  /** 标题 i18n key */
  labelKey: string;
  /** 缺键回落的默认文案（六语未就绪时不至于露出 key） */
  labelFallback: string;
  /** 一句话说明 i18n key */
  descKey?: string;
  descFallback?: string;
}

/** 三层成员工作台配置（唯一差异来源） */
export interface WorkspaceProfile {
  orgType: MemberOrgType;
  /** 工作台标题 */
  titleKey: string;
  titleFallback: string;
  /** 工作台说明 */
  descKey: string;
  descFallback: string;
  /** 可见模块（顺序即展示顺序） */
  modules: WorkspaceModule[];
}

/** 翻译函数形状（由宿主注入；模块不自行 init i18n，避免实例分裂） */
export type TranslateFn = (key: string, options?: { defaultValue?: string }) => string;
