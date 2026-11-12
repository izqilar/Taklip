/**
 * 系统生成标题的 i18n 模板契约（镜像单业务标题多语言，Phase 6）。
 *
 * 背景：镜像单（mirrorOnly）标题由服务端按业务数据拼装，历史实现把中文成品串直接写进
 * `FlowTicket.title`，导致六语种环境下工单列表/详情始终显示中文。本文件把「标题骨架」与
 * 「业务数据」拆开：
 *   · 骨架 → `titleKey`（i18n 模板键，前端按当前语言渲染）；
 *   · 数据 → `titleParams`（原值，不预格式化；金额仅给两位小数字符串，货币符号在模板里）。
 *
 * 三条不可退让的约束：
 *   ① **一个 key 只承载一种语义**。代理商提现与服务商提现必须是两个 key，绝不能靠
 *      `{{owner}}` 参数插中文称谓——参数不会随语言变化，插进去就永远只有一个语种。
 *   ② **参数只放业务数据**（金额、单号、姓名/电话、主体 id），不放可翻译词汇。
 *   ③ `title` 永远是中文兜底，不可为空：搜索（`title contains`）、站内通知、导出与无 i18n
 *      消费方仍读它；前端缺键回退也读它。二者不可互相替代。
 */

/** 镜像单标题模板键（值即 i18n key，与 scripts/_i18n_flow_sync.py 的镜像段一一对应） */
export const FLOW_MIRROR_TITLE_KEYS = {
  /** 代理商自有提现：`代理商提现审核 ¥{{amount}}` */
  WITHDRAWAL_AGENT: 'flow.mirror.title.withdrawalAgent',
  /** 服务商提现：`服务商提现审核 ¥{{amount}}` */
  WITHDRAWAL_PROVIDER: 'flow.mirror.title.withdrawalProvider',
  /** 招商意向：`招商意向 {{who}}`（who = 姓名 + 电话，纯业务数据） */
  RECRUIT: 'flow.mirror.title.recruit',
  /** 角色升级：`角色升级申请 {{code}}`（code = 申请单号） */
  ROLE_UPGRADE: 'flow.mirror.title.roleUpgrade',
  /** 团队加入：`团队加入申请 {{code}}` */
  TEAM_JOIN: 'flow.mirror.title.teamJoin',
} as const;

export type FlowMirrorTitleKey = (typeof FLOW_MIRROR_TITLE_KEYS)[keyof typeof FLOW_MIRROR_TITLE_KEYS];

/**
 * 模板参数名契约（前端与后端共用；新增参数必须在此登记，避免各写各的 `amount` / `amt`）。
 * `amount` = 两位小数金额字符串（不含货币符号）；`who` = 主体展示串；`code` = 业务单号/编号。
 */
export const FLOW_TITLE_PARAM_NAMES = ['amount', 'who', 'code'] as const;
export type FlowTitleParamName = (typeof FLOW_TITLE_PARAM_NAMES)[number];

/** 模板插值参数（值一律可安全 JSON 化） */
export type FlowTitleParams = Record<string, string | number | null | undefined>;

/** 具备多语言标题能力的工单最小结构（列表项 / 详情共用） */
export interface FlowTitleI18n {
  title?: string | null;
  titleKey?: string | null;
  titleParams?: FlowTitleParams | null;
}

/**
 * 落库前的参数收敛：丢弃 null/undefined，其余转字符串（模板插值只接受标量）。
 * 返回 null 表示「无参数」——此时不必写 JSONB 列，省一次存储与一次迁移心跳。
 */
export function sanitizeTitleParams(input?: FlowTitleParams | null): Record<string, string> | null {
  if (!input) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input)) {
    if (v === null || v === undefined || v === '') continue;
    out[k] = String(v);
  }
  return Object.keys(out).length ? out : null;
}

/**
 * 历史镜像单补写标题模板键的裁决（幂等）：
 *   · 已有 titleKey → 返回 null（绝不覆盖既有口径，避免不同代码版本互相打架）；
 *   · 无 titleKey 且本次有 → 返回待写 patch。
 * 供四个镜像服务在每次投影时顺带调用，使 backfill 复跑即可修复存量单（无须一次性脚本）。
 */
export function titleBackfillPatch(
  currentTitleKey: string | null | undefined,
  next: { titleKey?: string | null; titleParams?: FlowTitleParams | null },
): { titleKey: string; titleParams: Record<string, string> | null } | null {
  if (currentTitleKey) return null;
  if (!next.titleKey) return null;
  return { titleKey: next.titleKey, titleParams: sanitizeTitleParams(next.titleParams) };
}
