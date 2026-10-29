/**
 * 入驻 / 升级管线可视化组件包（web + admin 共用）。
 *
 * 设计约束（与 @h5design/invitation-mapping 一致）：
 *  - 本包被 web / admin 两个 Vite 应用从 `src` 直接打包，**不得依赖宿主 Tailwind**，
 *    所有样式一律内联，避免 content 扫描不到导致样式丢失。
 *  - 数据全部来自服务端 `assemble()` 下发的 `progress / stages / transitions / stageChecks`，
 *    组件零请求、零业务逻辑，纯渲染。
 *
 * 三个组件：
 *  - UpgradeProgressTracker  五步链路进度条（百分比 + 状态 + SLA 超时）
 *  - TransitionTimeline      流转留痕时间线
 *  - StageRequirementsPanel  阶段要求 + 运行时实测结果
 */
export { UpgradeProgressTracker } from './UpgradeProgressTracker';
export type { UpgradeProgressTrackerProps } from './UpgradeProgressTracker';
export { TransitionTimeline } from './TransitionTimeline';
export type { TransitionTimelineProps } from './TransitionTimeline';
export { StageRequirementsPanel } from './StageRequirementsPanel';
export type { StageRequirementsPanelProps } from './StageRequirementsPanel';
export {
  BRAND,
  stepStateColor,
  stepStateText,
  phaseText,
  ROLE_LABEL,
  responsibleLabel,
  LEVEL_COLOR,
} from './theme';
