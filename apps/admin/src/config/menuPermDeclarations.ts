/**
 * 菜单声明映射（权限配置树形化的静态真源）— 由 scripts/_ia_menu_perm_map.py 生成，勿手改。
 *
 * 层级：菜单分组（MenuGroupKey）→ 菜单项（resource）→ 权限原子键（perm）。
 * 🔴 叶子 value 即 funcPerms 键；本文件只回答「哪个模块下有哪些权限点」，
 *    不参与授权裁决。红线项保留在树中由 UI 灰显，最终仍由 server authorization-policy 拒绝。
 * 重新生成：python scripts/_ia_menu_perm_map.py（菜单或权限池变更后必跑）。
 */
import type { OrgType } from '@h5design/core';

export interface MenuPermMenuDecl {
  /** 菜单 name，如 sp/orders；i18n 键优先 menu.<name 以 / 转 .> */
  resource: string;
  /** resources.tsx 的展示名（i18n 缺失时回退，避免树里出现资源路径） */
  label: string;
  /** 该菜单挂载的权限原子键（value 与 funcPerms 同键空间） */
  perms: string[];
}

export interface MenuPermGroupDecl {
  /** MenuGroupKey；__hub__ 表示无分组的枢纽位菜单 */
  groupKey: string;
  menus: MenuPermMenuDecl[];
}

export interface MenuPermDeclaration {
  orgType: OrgType;
  groups: MenuPermGroupDecl[];
  /** D1：无界面权限（池内但未挂任何菜单），如 withdrawal:operate / data:export */
  virtualGroup: string[];
}

export const MENU_PERM_DECLARATIONS: MenuPermDeclaration[] = [
  {
    orgType: 'CONSOLE',
    groups: [
      { groupKey: 'overview', menus: [
        { resource: 'admin/dashboard', label: '经营总览', perms: ['data:export'] },
      ] },
      { groupKey: 'org', menus: [
        { resource: 'admin/agents', label: '代理商管理', perms: ['agent:review', 'agent:qualification', 'agent:upgrade'] },
        { resource: 'admin/provider-review', label: '服务商管理', perms: ['provider:review', 'provider:qualification'] },
        { resource: 'admin/users', label: '用户管理', perms: ['user:view', 'user:edit'] },
      ] },
      { groupKey: 'contentreview', menus: [
        { resource: 'admin/templates', label: '模板审核', perms: ['template:review', 'template:publish', 'qualification:manage'] },
        { resource: 'admin/service-review', label: '服务审核', perms: ['content:offline'] },
      ] },
      { groupKey: 'recruit', menus: [
        { resource: 'admin/qualifications', label: '入驻审批', perms: ['provider:review', 'provider:upgrade'] },
      ] },
      { groupKey: 'finance', menus: [
        { resource: 'admin/orders', label: '订单管理', perms: ['order:view', 'order:handle', 'order:aftersale'] },
        { resource: 'admin/wallets', label: '钱包总览', perms: ['finance:view'] },
        { resource: 'admin/withdrawals', label: '提现审核', perms: ['withdrawal:review', 'withdrawal:operate'] },
        { resource: 'admin/settle', label: '结算总览', perms: ['finance:reconcile'] },
      ] },
      { groupKey: 'message', menus: [
        { resource: 'admin/messages', label: '通知公告', perms: ['announce:review', 'message:send', 'announce:publish'] },
        { resource: 'admin/service-evaluations', label: '服务评价', perms: ['feedback:handle'] },
        { resource: 'admin/business-feedback', label: '业务反馈', perms: ['appeal:arbitrate'] },
      ] },
      { groupKey: 'system', menus: [
        { resource: 'admin/regions', label: '区域管理', perms: ['region:manage'] },
        { resource: 'admin/roles', label: '员工管理', perms: ['role:manage'] },
        { resource: 'admin/settings', label: '系统设置', perms: ['settings:manage'] },
        { resource: 'admin/role-templates', label: '角色管理', perms: ['role:manage'] },
        { resource: 'admin/ai-providers', label: 'AI接入', perms: ['settings:manage'] },
      ] },
    ],
    virtualGroup: ['coupon:config', 'coupon:issue', 'coupon:view'],
  },
  {
    orgType: 'AGENT',
    groups: [
      { groupKey: 'databoard', menus: [
        { resource: 'agent/dashboard', label: '经营概览', perms: ['data:export'] },
      ] },
      { groupKey: 'providersupervise', menus: [
        { resource: 'agent/providers', label: '辖区服务商', perms: ['provider:review'] },
        { resource: 'agent/qualification', label: '资质审核', perms: ['provider:qualification'] },
      ] },
      { groupKey: 'regionops', menus: [
        { resource: 'agent/users', label: '用户', perms: ['user:view', 'user:edit'] },
        { resource: 'agent/orders', label: '订单', perms: ['order:view', 'order:handle', 'order:aftersale'] },
        { resource: 'agent/feedback', label: '服务评价', perms: ['feedback:handle', 'appeal:arbitrate'] },
        { resource: 'agent/complaints', label: '意见反馈', perms: ['feedback:handle'] },
      ] },
      { groupKey: 'qualification', menus: [
        { resource: 'agent/qualification-profile', label: 'agent/qualification-profile', perms: ['provider:qualification'] },
        { resource: 'agent/business-apply', label: 'agent/business-apply', perms: ['provider:upgrade'] },
        { resource: 'agent/role-apply', label: 'agent/role-apply', perms: ['provider:upgrade'] },
      ] },
      { groupKey: 'finance', menus: [
        { resource: 'agent/wallet-own', label: 'agent/wallet-own', perms: ['withdrawal:operate', 'finance:reconcile'] },
        { resource: 'agent/settle', label: '结算总览', perms: ['finance:view'] },
        { resource: 'agent/withdraw-review', label: '提现初审', perms: ['withdrawal:review'] },
      ] },
      { groupKey: 'message', menus: [
        { resource: 'agent/notices', label: '通知公告', perms: ['announce:review', 'announce:publish'] },
        { resource: 'agent/messages', label: '业务消息', perms: ['message:send'] },
      ] },
      { groupKey: 'teamsetting', menus: [
        { resource: 'agent/team', label: '入团管理', perms: ['region:manage', 'settings:manage'] },
        { resource: 'agent/roles', label: '员工管理', perms: ['role:manage'] },
        { resource: 'agent/role-templates', label: '角色管理', perms: ['role:manage'] },
      ] },
    ],
    virtualGroup: ['coupon:config', 'coupon:issue', 'coupon:view'],
  },
  {
    orgType: 'PROVIDER',
    groups: [
      { groupKey: '__hub__', menus: [
        { resource: 'sp/studio', label: '我的工作台', perms: ['data:export'] },
      ] },
      { groupKey: 'orderfulfill', menus: [
        { resource: 'sp/orders', label: '我的订单', perms: ['order:handle', 'order:view', 'order:aftersale'] },
      ] },
      { groupKey: 'servicecontent', menus: [
        { resource: 'sp/templates', label: '模板管理', perms: ['template:publish', 'content:offline', 'qualification:manage'] },
      ] },
      { groupKey: 'message', menus: [
        { resource: 'sp/notices', label: '通知公告', perms: ['message:send'] },
      ] },
    ],
    virtualGroup: [],
  },
];

export const menuPermDeclarationOf = (orgType: OrgType): MenuPermDeclaration | undefined =>
  MENU_PERM_DECLARATIONS.find((d) => d.orgType === orgType);

/** 统计信息，供守门脚本与页面提示使用 */
export const MENU_PERM_TREE_META = {
  generatedBy: 'scripts/_ia_menu_perm_map.py',
  menuCount: 100,
  orgTypes: ['CONSOLE', 'AGENT', 'PROVIDER'] as OrgType[],
};
