import type { PipelineStage } from './types';

/**
 * 各环节审批 SLA（小时）。
 *
 * 语义：仅用于**提醒与升级标记**，超时**不**自动通过、不自动驳回（人工裁定原则）。
 * MATERIAL 环节由申请人自主掌控，不设 SLA（仅展示停留时长）。
 *
 * 说明：此处是共享内核的「默认常量」，服务端实际取值来自
 * `apps/server/src/qualification/qualification.config.ts`（支持环境变量覆盖）。
 */
export const SLA_HOURS: Record<PipelineStage, number> = {
  SUBMIT: 0,
  FIRST_REVIEW: 48,
  MATERIAL: 0, // 申请人自主，不设 SLA
  FINAL_REVIEW: 72,
  SETTLE: 0,
};

/** 有 SLA 的环节（超时扫描只扫这些） */
export const SLA_STAGES: readonly PipelineStage[] = ['FIRST_REVIEW', 'FINAL_REVIEW'];

/** 催办冷却：同一环节内多久允许再次催办（小时） */
export const REMIND_COOLDOWN_HOURS = 24;

export function slaHoursOf(stage: PipelineStage, override?: Partial<Record<PipelineStage, number>>): number {
  const v = override?.[stage];
  return typeof v === 'number' && v >= 0 ? v : SLA_HOURS[stage];
}
