/**
 * 状态机不变量校验（§5.1 I-1~I-4 —— CI 门禁，§15.4）。
 *
 * 以纯函数形式下发共享内核，server / web / admin 与 CI 均可调用。
 * 任何对 STATUS_META / TRANSITION_ACTIONS / FLOW_DEFINITIONS 的修改，
 * 都必须通过本文件的全部检查，否则视为破坏性变更。
 */
import { availableActions, resolveTargetStatus, TRANSITION_ACTIONS } from './actions';
import { FLOW_DEFINITIONS, type FlowDefinition } from './definitions';
import { STATUS_META } from './status';
import { FLOW_ACTIONS, FLOW_STATUSES, FLOW_KINDS } from './types';
import {
  isTerminalStatus,
  type FlowAction,
  type FlowKind,
  type FlowStatus,
} from './types';

export interface InvariantViolation {
  code: string;
  message: string;
}

/** 全局边集：不区分 kind，用于校验动作表自身的一致性（对应附录 B 速查表） */
function exitActionsOf(status: FlowStatus | null): FlowAction[] {
  return (Object.keys(TRANSITION_ACTIONS) as FlowAction[]).filter((a) => {
    const meta = TRANSITION_ACTIONS[a];
    if (meta.fromStateClass) {
      if (status === null) return false;
      return meta.fromStateClass === 'ANY_NON_TERMINAL'
        ? !isTerminalStatus(status)
        : isTerminalStatus(status);
    }
    if (meta.from === null) return status === null;
    if (status === null) return false;
    return meta.from.includes(status);
  });
}

/** 附录 B：某状态的出口动作数 */
export function exitActionCount(status: FlowStatus): number {
  return exitActionsOf(status).length;
}

/** 从 DRAFT 出发的可达状态集合（含 SIGN 末位分支） */
function reachableStates(def: FlowDefinition): Set<FlowStatus> {
  const seen = new Set<FlowStatus>(['DRAFT']);
  const queue: FlowStatus[] = ['DRAFT'];
  while (queue.length) {
    const cur = queue.shift() as FlowStatus;
    for (const action of availableActions(def, cur)) {
      const targets: FlowStatus[] = [resolveTargetStatus(action, cur)];
      // SIGN 存在「非末位 / 末位」两条分支，均计入可达
      const lastTo = TRANSITION_ACTIONS[action].lastSignatoryTo;
      if (lastTo) targets.push(lastTo);
      for (const t of targets) {
        if (!seen.has(t)) {
          seen.add(t);
          queue.push(t);
        }
      }
    }
  }
  return seen;
}

/**
 * 执行全部不变量检查。
 * @returns violations 为空即通过
 */
export function checkInvariants(): InvariantViolation[] {
  const v: InvariantViolation[] = [];

  // —— 基础一致性：to 状态必须已在 STATUS_META 登记 ——
  for (const action of FLOW_ACTIONS) {
    const meta = TRANSITION_ACTIONS[action];
    const targets = [meta.to, meta.lastSignatoryTo].filter(Boolean) as FlowStatus[];
    for (const t of targets) {
      if (!STATUS_META[t]) {
        v.push({ code: 'UNKNOWN_TARGET_STATUS', message: `${action} 指向未登记状态 ${t}` });
      }
    }
  }

  // —— I-1：非终态至少有 1 个出口动作 ——
  for (const s of FLOW_STATUSES) {
    if (isTerminalStatus(s)) continue;
    if (exitActionCount(s) < 1) {
      v.push({ code: 'I1_DEAD_STATE', message: `非终态 ${s} 无任何出口动作（死状态）` });
    }
  }

  // —— I-2：终态仅允许 REOPEN（COMPLETED 另有 VOID），且不得有业务前进边 ——
  for (const s of FLOW_STATUSES) {
    if (!isTerminalStatus(s)) continue;
    const allowed = new Set<FlowAction>(['REOPEN']);
    if (s === 'COMPLETED') allowed.add('VOID');
    for (const a of exitActionsOf(s)) {
      if (!allowed.has(a)) {
        v.push({
          code: 'I2_TERMINAL_LEAK',
          message: `终态 ${s} 存在非法出口动作 ${a}`,
        });
      }
    }
  }

  // —— I-4：同一 (from, action) 组合最多一条边（动作不可歧义分叉） ——
  // 由 Record<FlowAction, FlowActionMeta> 的结构本身保证（一个 action 一条记录）；
  // 此处额外校验「未使用 from 与 fromStateClass 混合声明」这类易歧义写法。
  for (const action of FLOW_ACTIONS) {
    const meta = TRANSITION_ACTIONS[action];
    if (meta.from && meta.fromStateClass) {
      v.push({
        code: 'I4_AMBIGUOUS_FROM',
        message: `${action} 同时声明 from 与 fromStateClass，源状态判定歧义`,
      });
    }
    if (!meta.from && !meta.fromStateClass && action !== 'CREATE') {
      v.push({
        code: 'I4_MISSING_FROM',
        message: `${action} 缺少源状态声明（仅 CREATE 允许无源状态）`,
      });
    }
  }

  // —— I-3：各 kind 内，全部状态自 DRAFT 可达，且非终态有出口 ——
  for (const kind of FLOW_KINDS) {
    const def = FLOW_DEFINITIONS[kind];
    const reach = reachableStates(def);

    for (const s of def.states) {
      if (!reach.has(s)) {
        v.push({ code: 'I3_UNREACHABLE', message: `${kind}: 状态 ${s} 自 DRAFT 不可达` });
      }
      if (!isTerminalStatus(s) && availableActions(def, s).length < 1) {
        v.push({ code: 'I1_DEAD_STATE_IN_KIND', message: `${kind}: 状态 ${s} 无可用动作` });
      }
    }
    // 目标状态必须落在该 kind 启用的 states 内
    for (const action of def.actions) {
      const meta = TRANSITION_ACTIONS[action];
      const targets = [meta.to, meta.lastSignatoryTo].filter(Boolean) as FlowStatus[];
      for (const t of targets) {
        if (!def.states.includes(t)) {
          v.push({ code: 'I3_TARGET_OUT_OF_KIND', message: `${kind}: ${action} 目标 ${t} 不在 kind 启用状态集` });
        }
      }
    }
  }

  return v;
}
