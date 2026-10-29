/**
 * 辖区守卫与「无代理商覆盖」兜底（任务 T07 —— 对应文档 §3.2、§10.1、场景 FS14）。
 *
 * 两件事：
 *   ① **守卫**：AGENT 只能在自己辖区前缀内阅读 / 操作工单（写侧由 `seats.authorizeSeats()` 承担，
 *      这里提供读侧的同一谓词，保证「列表看得见」与「详情能操作」口径一致）；
 *   ② **兜底**：某 `regionPath` 找不到任何在册 ACTIVE 代理商时，受理方席位不能悬空 ——
 *      必须升级为 ADMIN，并打上 `NO_AGENT_COVERAGE` 风险旗标，
 *      否则工单会卡在 PENDING 无人可认领（这正是既有入驻链路的事后补救项）。
 *
 * 纯函数 + 一个需要 DB 的异步判定（是否真的有代理商覆盖），保持可单测。
 */
import type { FlowKind, FlowStatus, Role } from '@h5design/flow-core';
import { FLOW_DEFINITIONS, counterpartRolesAt } from '@h5design/flow-core';
import type { FlowRiskFlag } from '@h5design/flow-core';

/** 前缀包含判定：自身辖区 == 目标，或是其祖先 */
export function regionCovers(actorRegionPath: string | null | undefined, target: string | null): boolean {
  if (!target) return true; // 未绑定辖区的工单不参与辖区过滤
  if (!actorRegionPath) return false; // 无辖区的 AGENT 视作零覆盖（最窄优先）
  return target === actorRegionPath || target.startsWith(`${actorRegionPath}/`);
}

/** 是否允许读取该辖区的工单（供列表 / 详情等非 ADMIN 场景复用） */
export function canReadRegion(actorRegionPath: string | null | undefined, role: Role, target: string | null): boolean {
  if (role === 'ADMIN') return true;
  if (role !== 'AGENT') return true; // 非 AGENT 的可见性由 §10.1 SELF 谓词处理
  return regionCovers(actorRegionPath, target);
}

export interface CounterpartResolution {
  counterpartRole: Role | null;
  riskFlags: FlowRiskFlag[];
  /** true = 因无覆盖而升级为 ADMIN */
  upgraded: boolean;
}

/**
 * 解析某 kind 在某状态下的受理方角色，并在**需要代理商但该区域无覆盖**时升级为 ADMIN。
 *
 * 只在受理方角色集合**包含 AGENT** 时才做覆盖检查 —— 若本来就是 ADMIN 终审，
 * 无所谓有没有代理商，不该无端打旗标污染风险面板。
 *
 * @param kind        业务类型
 * @param status     当前状态（决定 stageCounterpart 是否生效）
 * @param hasAgentCoverage 该 regionPath 是否存在 ACTIVE 代理商（false 即触发升级）
 */
export function resolveCounterpartRole(
  kind: FlowKind,
  status: FlowStatus,
  hasAgentCoverage: boolean,
): CounterpartResolution {
  const roles = counterpartRolesAt(kind, status);
  const riskFlags: FlowRiskFlag[] = [];
  if (roles.includes('AGENT') && !hasAgentCoverage) {
    return { counterpartRole: 'ADMIN', riskFlags: ['NO_AGENT_COVERAGE'], upgraded: true };
  }
  return {
    counterpartRole: (roles[0] ?? null) as Role | null,
    riskFlags,
    upgraded: false,
  };
}

/**
 * 该 kind 是否启用签署域（决定 SIGNING / VOID 等状态是否参与）。
 * 单独抽出是因为建单与「重新检查辖区覆盖」两条路径都要用，避免各自重复拼判断。
 */
export function hasSigning(kind: FlowKind): boolean {
  return FLOW_DEFINITIONS[kind].signing;
}
