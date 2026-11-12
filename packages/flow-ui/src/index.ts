/**
 * 流转状态机可视化组件包（web + admin 共用，任务 T31 —— 文档 §19）。
 *
 * 设计约束（与 @h5design/qualification-ui 一致）：
 *  - 被 web / admin 两 Vite 应用从 `src` 直接打包，**不得依赖宿主 Tailwind**，全部内联样式；
 *  - 状态 / 动作文案、色调全部来自内核 `@h5design/flow-core` 的 STATUS_META / TRANSITION_ACTIONS，
 *    保证「进度与术语双端同源」，六语种（含 RTL）由宿主传入 `t()` 函数提供。
 *  - 组件纯渲染、零请求、零业务判断：写状态一律回到 FlowPipelineService 的统一入口。
 */
export { StatusBadge } from './StatusBadge';
export type { StatusBadgeProps } from './StatusBadge';
export { TransitionTimeline } from './TransitionTimeline';
export type { TransitionTimelineProps, TransitionView } from './TransitionTimeline';
export { FlowTicketList } from './FlowTicketList';
export type { FlowTicketListProps, TicketRowView } from './FlowTicketList';
export { FlowTicketDetail } from './FlowTicketDetail';
export type { FlowTicketDetailProps, FlowTicketDetailView } from './FlowTicketDetail';
export { TONE_COLOR, NEUTRAL, toneColor } from './theme';
export { statusLabel, actionLabel, kindLabel, todoLabel, roleLabel, titleLabel } from './labels';
export type { FlowTranslate } from './labels';
