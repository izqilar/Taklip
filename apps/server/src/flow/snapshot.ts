/**
 * 流转快照（任务 T12 —— 对应文档 §8.6，对齐 `qualification-pipeline.service.ts:101` 的 SNAPSHOT_FIELDS 范式）。
 *
 * 为什么需要快照：FlowTransition 是 append-only 的历史流水，若只记 `from → to`，
 * 事后无法回答「当时这一单的标题 / 受理方 / terms are 什么」。把关键字段在**每次转移后**拍一份，
 * 历史回放才能真正还原现场。
 *
 * 回放语义：**快照 = 转移完成后**的工单关键字段。若要「转移前」的事实，读上一条 record。
 * 因此瀑布式一条条看就是完整的时间机器 —— 不需要额外的 before/after 两份。
 */
import type { Prisma } from '../../prisma/prisma-client';

/** §8.6 固定字段表：未列入的字段不进快照（避免把大对象 / 敏感列写进历史） */
export const FLOW_SNAPSHOT_FIELDS = [
  'status',
  'kind',
  'title',
  'summary',
  'initiatorRole',
  'counterpartRole',
  'handlerId',
  'regionPath',
  'priority',
  'reviewRound',
  'signCursor',
  'bizDomain',
  'bizId',
  'riskFlags',
  'expiresAt',
  'closedReason',
  'defVersion',
  'version',
] as const;

export type FlowSnapshotField = (typeof FLOW_SNAPSHOT_FIELDS)[number];

/**
 * 取快照：Date → ISO、undefined → null，并做一次 JSON 往返剔除不可序列化值。
 * @param extra 附加字段（如 riskFlags 实时重算结果），同名字段覆盖主字段
 */
export function pickFlowSnapshot(
  ticket: Record<string, unknown>,
  extra?: Record<string, unknown>,
): Prisma.InputJsonValue {
  const snap: Record<string, unknown> = {};
  for (const f of FLOW_SNAPSHOT_FIELDS) {
    const v = ticket[f];
    snap[f] = v instanceof Date ? v.toISOString() : (v ?? null);
  }
  return JSON.parse(
    JSON.stringify({ ...snap, ...(extra ?? {}) }),
  ) as Prisma.InputJsonValue;
}
