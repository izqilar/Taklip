/**
 * 入驻 / 升级管线可视化组件包（web + admin 共用）。
 *
 * 设计约束（与 @h5design/invitation-mapping 一致）：
 *  - 本包被 web / admin 两个 Vite 应用从 `src` 直接打包，**不得依赖宿主 Tailwind**，
 *    所有样式一律内联，避免 content 扫描不到导致样式丢失。
 *  - 数据全部来自服务端 `assemble()` 下发的 `progress / stages / transitions / stageChecks`，
 *    组件零请求、零业务逻辑，纯渲染。
 *
 * 四个组件：
 *  - UpgradeProgressTracker  五步链路进度条（百分比 + 状态 + SLA 超时）
 *  - TransitionTimeline      流转留痕时间线（仅动作 / 操作人 / 时间 / 意见）
 *  - StageRequirementsPanel  阶段要求 + 运行时实测结果
 *  - ApplyContentPanel       「申请内容」板块（按业务申请表单字段动态生成）
 *  - CertPhotoBox            证件影像框（16:10 + hover 预览 / 替换 / 删除；主体资质材料与身份认证资料共用）
 *  - IdentityMaterialPanel   「身份认证资料」标准化板块（web + 运营端四视角唯一渲染出口）
 *  - IdentityCertNotice      联动提示条（错误 / 信息，五视角同文案同展示）
 *  - useIdentityCertLinkage  证件联动控制器（唯一行为出口）
 */
export { CertPhotoBox, CERT_PHOTO_RATIO, CERT_PHOTO_MAX_WIDTH } from './CertPhotoBox';
export type { CertPhotoBoxProps } from './CertPhotoBox';
export { IdentityMaterialPanel } from './IdentityMaterialPanel';
export type { IdentityMaterialPanelProps, IdentityCertFieldSpec, IdentityMaterialValues } from './IdentityMaterialPanel';
export { IdentityCertNotice } from './IdentityCertNotice';
export type { IdentityCertNoticeProps } from './IdentityCertNotice';
export { useIdentityCertLinkage, IDENTITY_CERT_STAGE_DELAY_MS } from './useIdentityCertLinkage';
export type { UseIdentityCertLinkageOptions, IdentityCertLinkage } from './useIdentityCertLinkage';
export { UpgradeProgressTracker } from './UpgradeProgressTracker';
export type { UpgradeProgressTrackerProps } from './UpgradeProgressTracker';
export { TransitionTimeline } from './TransitionTimeline';
export type { TransitionTimelineProps } from './TransitionTimeline';
export { StageRequirementsPanel } from './StageRequirementsPanel';
export type { StageRequirementsPanelProps } from './StageRequirementsPanel';
export { ApplyContentPanel } from './ApplyContentPanel';
export type { ApplyContentPanelProps } from './ApplyContentPanel';
export {
  APPLY_DRAFT_PREFIX,
  readApplyDraft,
  writeApplyDraft,
  clearApplyDraft,
  formatDraftTime,
} from './applyDraft';
export type { ApplyDraft, ApplyDraftForm } from './applyDraft';
export {
  BRAND,
  stepStateColor,
  stepStateText,
  phaseText,
  ROLE_LABEL,
  responsibleLabel,
  LEVEL_COLOR,
} from './theme';
