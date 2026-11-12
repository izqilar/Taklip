/**
 * 加入团队申请（JOIN 隧道）流转动作注册表 —— 与「资格申请 / 角色降级」对称，三端共用单一真源。
 *
 * JOIN 隧道与 SETTLE / DOWNGRADE 的差异（见 docs/资格申请归属转移与角色降级管线-标准化开发文档.md §4 与
 * docs/升级管线-实现复核报告.md U5）：
 *  - 申请人始终是普通用户，受理后仅生成 OrgStaff 成员关系，**不改 User.role**；
 *  - 受理方 = 目标团队拥有者（SERVICE_PROVIDER / AGENT），与 SETTLE 的 AGENT 一审同属「上层」。
 *
 * 本注册表的 `from` / `to` / `allowedRoles` / `reasonRequired` 字段与 `TRANSITION_ACTIONS`
 * （资格申请）共用同一 `ActionMeta` 形状（见 actions.ts），使 `actionMeta()` 能统一解析
 * JOIN 动作的标签，供前端 `TransitionTimeline` 直接渲染。
 *
 * 不变量（与资格申请管线一致）：凡写 TeamJoinApplication.status 的路径，必须命中本表
 * 并经 `TeamJoinPipelineService.transition()` 同事务落 `TeamJoinTransition`（流转留痕 + 幂等键）。
 */

/** JOIN 申请状态 */
export type JoinStatus =
  | 'INIT' // 创建前无前序状态（submit 流转以 INIT 起笔）
  | 'PENDING' // 待受理
  | 'APPROVED' // 已接收（生成 OrgStaff）
  | 'REJECTED' // 已拒绝
  | 'WITHDRAWN'; // 申请人主动撤回（软终态）

/** JOIN 流转动作 */
export type JoinAction =
  | 'JOIN_SUBMIT'
  | 'JOIN_ACCEPT'
  | 'JOIN_REJECT'
  | 'JOIN_WITHDRAW'
  | 'JOIN_RESUBMIT';

/** JOIN 动作注册表（服务端守卫 + 前端时间线徽章共用） */
export const JOIN_ACTIONS: Record<JoinAction, ActionMetaLike> = {
  JOIN_SUBMIT: {
    // 创建前无前序状态，流转以 INIT 起笔（与 DOWNGRADE_SUBMIT 同口径）
    from: ['INIT'],
    to: 'PENDING',
    label: '提交加入申请',
    reasonRequired: false,
    allowedRoles: ['USER', 'AGENT', 'ADMIN', 'SERVICE_PROVIDER'],
    traced: true,
  },
  JOIN_ACCEPT: {
    from: ['PENDING'],
    to: 'APPROVED',
    label: '团队接收',
    reasonRequired: false,
    allowedRoles: ['SERVICE_PROVIDER', 'AGENT', 'ADMIN'],
    traced: true,
  },
  JOIN_REJECT: {
    from: ['PENDING'],
    to: 'REJECTED',
    label: '团队拒绝',
    reasonRequired: true,
    allowedRoles: ['SERVICE_PROVIDER', 'AGENT', 'ADMIN'],
    traced: true,
  },
  JOIN_WITHDRAW: {
    from: ['PENDING'],
    to: 'WITHDRAWN',
    label: '撤回申请',
    reasonRequired: false,
    allowedRoles: ['USER', 'AGENT', 'ADMIN', 'SERVICE_PROVIDER'],
    traced: true,
  },
  JOIN_RESUBMIT: {
    from: ['WITHDRAWN', 'REJECTED'],
    to: 'PENDING',
    label: '重新提交',
    reasonRequired: false,
    allowedRoles: ['USER', 'AGENT', 'ADMIN', 'SERVICE_PROVIDER'],
    traced: true,
  },
};

/** ActionMeta 子集（与 actions.ts 的 ActionMeta 形状一致，避免重复导出类型） */
export interface ActionMetaLike {
  from: string[];
  to: string;
  label: string;
  reasonRequired: boolean;
  allowedRoles: import('./types').ActorRole[];
  traced: true;
}

export const JOIN_ACTION_CODES = Object.keys(JOIN_ACTIONS) as JoinAction[];

/** 仅解析 JOIN 动作（服务端 TeamJoinPipelineService 守卫用） */
export function joinActionMeta(action: string): ActionMetaLike | null {
  return (JOIN_ACTIONS as Record<string, ActionMetaLike>)[action] ?? null;
}

/**
 * JOIN 隧道状态元信息 —— **双端「我的申请」状态徽章的唯一真源**。
 *
 * 为什么不复用 `STATUS_META`（qualification/status.ts）：那张表是「入驻 / 资格升级」管线的
 * 五步状态机（FIRST_PENDING → … → APPROVED），JOIN 隧道只有 PENDING / APPROVED / REJECTED /
 * WITHDRAWN 四个状态，且责任方与阶段语义不同。历史上申请端与审批端各自维护一份 JOIN 状态
 * map，导致 web 端把 PENDING 直出为原始枚举、运营端却显示「待接收」—— 现统一到本表。
 *
 * tone 口径：`muted` = 中性等待/关闭（灰），`ok` = 通过，`bad` = 失败。PENDING 属「等对方接收」
 * 的中性等待态，故取 muted（与设计稿一致），不与「审核中」的 warn（橙）混用。
 */
export const JOIN_STATUS_META: Record<
  JoinStatus,
  { label: string; i18nKey: string; tone: 'ok' | 'warn' | 'info' | 'bad' | 'muted'; terminal: boolean }
> = {
  INIT: { label: '草稿', i18nKey: 'userCenter.apply.status.init', tone: 'muted', terminal: false },
  PENDING: { label: '待接收', i18nKey: 'userCenter.apply.status.pending', tone: 'muted', terminal: false },
  APPROVED: { label: '已通过', i18nKey: 'userCenter.apply.status.approved', tone: 'ok', terminal: true },
  REJECTED: { label: '已拒绝', i18nKey: 'userCenter.apply.status.rejected', tone: 'bad', terminal: true },
  WITHDRAWN: { label: '已撤回', i18nKey: 'userCenter.apply.status.withdrawn', tone: 'muted', terminal: true },
};

/** 安全取 JOIN 状态元信息（未知状态回落原值，避免 undefined 崩溃） */
export function joinStatusMeta(status: string): { label: string; i18nKey: string; tone: 'ok' | 'warn' | 'info' | 'bad' | 'muted'; terminal: boolean } {
  return (
    (JOIN_STATUS_META as Record<string, (typeof JOIN_STATUS_META)[JoinStatus]>)[status] ?? {
      label: status,
      i18nKey: 'userCenter.apply.status.unknown',
      tone: 'muted' as const,
      terminal: false,
    }
  );
}
