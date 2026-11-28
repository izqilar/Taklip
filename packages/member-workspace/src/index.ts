/**
 * @h5design/member-workspace —— 成员工作台通用模块（入团用户身份改造 v2.1.0）。
 *
 * 三层成员工作台（CONSOLE / AGENT / PROVIDER）共用同一骨架，差异仅来自
 * `WORKSPACE_PROFILES` 配置；未授权 / 待接收 / 已撤销时渲染等待授权面板（零团队数据）。
 *
 * 只依赖 @h5design/core（落点与授权态真源）+ react（peer）；不依赖路由库与 i18n 运行时，
 * 二者由宿主注入，避免 pnpm 隔离下出现第二份实例。
 */
export { MemberWorkspace } from './MemberWorkspace';
export type { MemberWorkspaceProps } from './MemberWorkspace';
export { WaitingGrantPanel } from './WaitingGrantPanel';
export type { WaitingGrantPanelProps } from './WaitingGrantPanel';
export { WORKSPACE_PROFILES, workspaceProfileOf, visibleModules } from './profiles';
export type {
  ActiveContextLite,
  MemberRelation,
  TranslateFn,
  WorkspaceModule,
  WorkspaceProfile,
} from './types';
