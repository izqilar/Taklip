/**
 * 三层成员工作台配置（文档 v2.1.0 §3.3 / §4.2 · M-14）。
 *
 * 🔴 三层共用同一骨架，差异**只允许**出现在本文件的配置里：
 *  - 路由（/admin/member、/agent/member、/sp/member）；
 *  - 可见模块集合与所需功能权限（权限点取自 packages/core/src/staff-roles.ts 的层权限池）；
 *  - 标题 / 说明文案。
 *
 * 模块内一律不得写 `if (orgType === 'CONSOLE')` 之类的分支（验收维度「模块复用」）。
 *
 * ⚠️ 仅登记运营端**已存在**的路由：成员点开即达，不得指向拥有者经营总览
 * （`/admin/dashboard`、`/agent/dashboard`、`/sp/studio`）—— R-06 数据隔离。
 */
import type { WorkspaceModule, WorkspaceProfile } from './types';
import { memberMenuPerm } from '@h5design/core';

/** 模块权限点统一从 core 菜单真源读取，避免与 accessControlProvider 双表漂移 */
const menuPerm = (org: 'CONSOLE' | 'AGENT' | 'PROVIDER', path: string): string | undefined =>
  memberMenuPerm(org, path) ?? undefined;

export const WORKSPACE_PROFILES: Record<'PROVIDER' | 'AGENT' | 'CONSOLE', WorkspaceProfile> = {
  CONSOLE: {
    orgType: 'CONSOLE',
    titleKey: 'member.workspace.consoleTitle',
    titleFallback: '总台成员工作台',
    descKey: 'member.workspace.consoleDesc',
    descFallback: '按分配岗位处理总台日常事务；经营总览与平台级设置仅管理员可见。',
    modules: [
      {
        key: 'flow',
        path: '/admin/flow-tickets',
        labelKey: 'member.mod.flow',
        labelFallback: '流转中心',
        descKey: 'member.mod.flowDesc',
        descFallback: '待办流转单与处理记录',
      },
      {
        key: 'users',
        path: '/admin/users',
        perm: menuPerm('CONSOLE', '/admin/users'),
        labelKey: 'member.mod.users',
        labelFallback: '用户查询',
        descKey: 'member.mod.usersDesc',
        descFallback: '按授权范围查询用户资料',
      },
      {
        key: 'providerReview',
        path: '/admin/provider-review',
        perm: menuPerm('CONSOLE', '/admin/provider-review'),
        labelKey: 'member.mod.providerReview',
        labelFallback: '入驻审核',
        descKey: 'member.mod.providerReviewDesc',
        descFallback: '服务商入驻申请审核',
      },
      {
        key: 'qualification',
        path: '/admin/qualifications',
        perm: menuPerm('CONSOLE', '/admin/qualifications'),
        labelKey: 'member.mod.qualification',
        labelFallback: '资质审核',
        descKey: 'member.mod.qualificationDesc',
        descFallback: '主体资质与资格申请审核',
      },
      {
        key: 'templates',
        path: '/admin/templates',
        perm: menuPerm('CONSOLE', '/admin/templates'),
        labelKey: 'member.mod.templates',
        labelFallback: '模板审核',
        descKey: 'member.mod.templatesDesc',
        descFallback: '作品模板上架审核',
      },
      {
        key: 'finance',
        path: '/admin/wallets',
        perm: menuPerm('CONSOLE', '/admin/wallets'),
        labelKey: 'member.mod.finance',
        labelFallback: '财务对账',
        descKey: 'member.mod.financeDesc',
        descFallback: '钱包流水与对账',
      },
      {
        key: 'withdrawals',
        path: '/admin/withdrawals',
        perm: menuPerm('CONSOLE', '/admin/withdrawals'),
        labelKey: 'member.mod.withdrawals',
        labelFallback: '提现审核',
        descKey: 'member.mod.withdrawalsDesc',
        descFallback: '提现单审核与放款',
      },
      {
        key: 'feedback',
        path: '/admin/feedback',
        perm: menuPerm('CONSOLE', '/admin/feedback'),
        labelKey: 'member.mod.feedback',
        labelFallback: '评价与反馈',
        descKey: 'member.mod.feedbackDesc',
        descFallback: '工单处理与申诉仲裁',
      },
      {
        key: 'messages',
        path: '/admin/messages',
        perm: menuPerm('CONSOLE', '/admin/messages'),
        labelKey: 'member.mod.messages',
        labelFallback: '消息中心',
        descKey: 'member.mod.messagesDesc',
        descFallback: '站内信与公告',
      },
    ],
  },

  AGENT: {
    orgType: 'AGENT',
    titleKey: 'member.workspace.agentTitle',
    titleFallback: '代理商成员工作台',
    descKey: 'member.workspace.agentDesc',
    descFallback: '按分配岗位处理本辖区业务；经营总览仅代理商本人可见。',
    modules: [
      {
        key: 'users',
        path: '/agent/users',
        perm: menuPerm('AGENT', '/agent/users'),
        labelKey: 'member.mod.users',
        labelFallback: '用户查询',
        descKey: 'member.mod.usersDesc',
        descFallback: '按授权范围查询用户资料',
      },
      {
        key: 'providers',
        path: '/agent/providers',
        perm: menuPerm('AGENT', '/agent/providers'),
        labelKey: 'member.mod.providers',
        labelFallback: '服务商管理',
        descKey: 'member.mod.providersDesc',
        descFallback: '辖区服务商与服务类型',
      },
      {
        key: 'qualification',
        path: '/agent/qualification',
        perm: menuPerm('AGENT', '/agent/qualification'),
        labelKey: 'member.mod.agentQualification',
        labelFallback: '入驻审核',
        descKey: 'member.mod.agentQualificationDesc',
        descFallback: '辖区入驻与资格申请审核',
      },
      {
        key: 'orders',
        path: '/agent/orders',
        perm: menuPerm('AGENT', '/agent/orders'),
        labelKey: 'member.mod.orders',
        labelFallback: '订单管理',
        descKey: 'member.mod.ordersDesc',
        descFallback: '辖区订单查询与处理',
      },
      {
        key: 'settle',
        path: '/agent/settle',
        perm: menuPerm('AGENT', '/agent/settle'),
        labelKey: 'member.mod.settle',
        labelFallback: '分润对账',
        descKey: 'member.mod.settleDesc',
        descFallback: '分润明细与结算记录',
      },
      {
        key: 'feedback',
        path: '/agent/feedback',
        perm: menuPerm('AGENT', '/agent/feedback'),
        labelKey: 'member.mod.feedbackAgent',
        labelFallback: '反馈处理',
        descKey: 'member.mod.feedbackAgentDesc',
        descFallback: '辖区反馈与工单处理',
      },
      {
        key: 'messages',
        path: '/agent/messages',
        perm: menuPerm('AGENT', '/agent/messages'),
        labelKey: 'member.mod.messages',
        labelFallback: '消息中心',
        descKey: 'member.mod.messagesDesc',
        descFallback: '站内信与公告',
      },
      {
        key: 'team',
        path: '/agent/team',
        perm: menuPerm('AGENT', '/agent/team'),
        labelKey: 'member.mod.team',
        labelFallback: '团队成员',
        descKey: 'member.mod.teamDesc',
        descFallback: '团队成员与岗位授权',
      },
    ],
  },

  PROVIDER: {
    orgType: 'PROVIDER',
    titleKey: 'member.workspace.providerTitle',
    titleFallback: '服务商成员工作台',
    descKey: 'member.workspace.providerDesc',
    descFallback: '按分配岗位处理本团队业务；经营总览仅服务商本人可见。',
    modules: [
      {
        key: 'orders',
        path: '/sp/orders',
        perm: menuPerm('PROVIDER', '/sp/orders'),
        labelKey: 'member.mod.orders',
        labelFallback: '订单管理',
        descKey: 'member.mod.ordersProviderDesc',
        descFallback: '本团队订单查询与交付',
      },
      {
        key: 'templates',
        path: '/sp/templates',
        perm: menuPerm('PROVIDER', '/sp/templates'),
        labelKey: 'member.mod.templatesProvider',
        labelFallback: '模板管理',
        descKey: 'member.mod.templatesProviderDesc',
        descFallback: '模板创作与上架',
      },
      {
        key: 'works',
        path: '/sp/works',
        perm: menuPerm('PROVIDER', '/sp/works'),
        labelKey: 'member.mod.works',
        labelFallback: '作品管理',
        descKey: 'member.mod.worksDesc',
        descFallback: '作品维护与下架',
      },
      {
        key: 'qualification',
        path: '/sp/qualification',
        perm: menuPerm('PROVIDER', '/sp/qualification'),
        labelKey: 'member.mod.qualification',
        labelFallback: '资质管理',
        descKey: 'member.mod.qualificationProviderDesc',
        descFallback: '本团队资质证照维护',
      },
      {
        key: 'messages',
        path: '/sp/messages',
        perm: menuPerm('PROVIDER', '/sp/messages'),
        labelKey: 'member.mod.messages',
        labelFallback: '消息中心',
        descKey: 'member.mod.messagesDesc',
        descFallback: '站内信与公告',
      },
      {
        key: 'team',
        path: '/sp/team',
        perm: menuPerm('PROVIDER', '/sp/team'),
        labelKey: 'member.mod.team',
        labelFallback: '团队成员',
        descKey: 'member.mod.teamDesc',
        descFallback: '团队成员与岗位授权',
      },
    ],
  },
};

/** 取该层配置（未知层返回 null，调用方应阻断渲染而不是兜底到总台） */
export function workspaceProfileOf(orgType: string | null | undefined): WorkspaceProfile | null {
  if (orgType === 'CONSOLE' || orgType === 'AGENT' || orgType === 'PROVIDER') {
    return WORKSPACE_PROFILES[orgType];
  }
  return null;
}

/**
 * 按权限摘要过滤可见模块。
 *
 * @param modules 配置模块
 * @param permissions `/auth/access` 的 permissions（已含成员 funcPerms 并集）
 */
export function visibleModules(
  modules: WorkspaceModule[],
  permissions: string[] | null | undefined,
): WorkspaceModule[] {
  const set = new Set(permissions ?? []);
  return modules.filter((m) => !m.perm || set.has(m.perm));
}
