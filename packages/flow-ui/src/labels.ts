/**
 * 文案解析：所有对用户可见的术语（状态 / 动作 / 类型 / 待办 / 角色）统一经本文件出口。
 *
 * 设计约束（六语种含 RTL）：
 *  - 状态：`i18nKey` 由内核 STATUS_META 提供（`flow.status.<STATUS>`），本包不再本地维护状态文案；
 *  - 动作：`flow.action.<ACTION>`，缺键回落内核 note；
 *  - 类型：`flow.kind.<KIND>`，缺键回落内核定义 label；
 *  - 待办：`flow.todoItem.<TODO_KEY>`，缺键回落中文兜底（不给原始枚举，避免占位符外泄）；
 *  - 角色：`flow.role.<ROLE>`，缺键回落到枚举原文（未知角色不做臆造翻译）。
 *
 * 宿主只要把 `t(key, fallback)` 传进来即可；不传 `t` 时全部回落中文兜底，行为与改造前一致。
 */
import { FLOW_DEFINITIONS, STATUS_META, TRANSITION_ACTIONS } from '@h5design/flow-core';
import type { FlowAction, FlowKind, FlowStatus } from '@h5design/flow-core';

/** 宿主注入的翻译函数（与 i18next 的 t(key, defaultValue, params) 用法对齐） */
export type FlowTranslate = (
  i18nKey: string,
  fallback: string,
  params?: Record<string, string>,
) => string;

/** 待办类型中文兜底（i18n 缺键时使用，绝不把 TODO_REVIEW 这类枚举直接显示给用户） */
const TODO_FALLBACK: Record<string, string> = {
  TODO_REVIEW: '待审核',
  TODO_SUPPLEMENT: '待补充',
  TODO_NEXT: '待后续',
  TODO_SIGN: '待签署',
  TODO_COMPLETE: '待闭环',
};

/** 角色中文兜底 */
const ROLE_FALLBACK: Record<string, string> = {
  ADMIN: '管理总台',
  AGENT: '代理商',
  SERVICE_PROVIDER: '服务商',
  USER: '用户',
};

/** 状态文案：颜色/语义取内核，文案按 `flow.status.<STATUS>` 取词 */
export function statusLabel(status: FlowStatus | string, t?: FlowTranslate): string {
  const meta = STATUS_META[status as FlowStatus];
  if (!meta) return String(status);
  return t ? t(meta.i18nKey, meta.label) : meta.label;
}

/** 动作文案：`flow.action.<ACTION>` */
export function actionLabel(action: FlowAction | string, t?: FlowTranslate): string {
  const meta = TRANSITION_ACTIONS[action as FlowAction];
  const fallback = meta?.note ?? String(action);
  return t ? t(`flow.action.${action}`, fallback) : fallback;
}

/** 业务类型文案：`flow.kind.<KIND>` */
export function kindLabel(kind: FlowKind | string, t?: FlowTranslate): string {
  const def = (FLOW_DEFINITIONS as Record<string, { label?: string } | undefined>)[String(kind)];
  const fallback = def?.label ?? String(kind);
  return t ? t(`flow.kind.${kind}`, fallback) : fallback;
}

/** 待办文案：`flow.todoItem.<TODO_KEY>`（如 TODO_REVIEW → 待审核） */
export function todoLabel(todoKey: string, t?: FlowTranslate): string {
  const fallback = TODO_FALLBACK[todoKey] ?? '';
  if (!fallback) return '';
  return t ? t(`flow.todoItem.${todoKey}`, fallback) : fallback;
}

/** 角色文案：`flow.role.<ROLE>`；非角色取值（如真实姓名）原样返回 */
export function roleLabel(role: string | null | undefined, t?: FlowTranslate): string {
  if (!role) return '';
  const fallback = ROLE_FALLBACK[role];
  if (!fallback) return role;
  return t ? t(`flow.role.${role}`, fallback) : fallback;
}

/**
 * 工单标题文案（镜像单业务标题多语言）。
 *
 * 优先级：`titleKey` + `titleParams`（按当前语言渲染） → 服务端 `title`（中文兜底） → `code`。
 * 判据是「翻译结果是否等于键名本身」——i18next 缺键时会原样返回 key，此时必须回退到服务端
 * 中文标题，绝不能让 `flow.mirror.title.recruit` 这种键名出现在用户界面上。
 *
 * 注意：用户自填标题（模板名、作品名）不带 titleKey，会直接显示原文，**不做任何翻译**
 * ——这是刻意的，业务数据不该被多语言污染。
 */
export function titleLabel(
  ticket: { title?: string | null; titleKey?: string | null; titleParams?: Record<string, unknown> | null; code?: string | null },
  t?: FlowTranslate,
): string {
  const fallback = ticket.title || ticket.code || '';
  if (!t || !ticket.titleKey) return fallback;
  const params = ticket.titleParams
    ? (Object.fromEntries(
        Object.entries(ticket.titleParams)
          .filter(([, v]) => v !== null && v !== undefined)
          .map(([k, v]) => [k, String(v)]),
      ) as Record<string, string>)
    : undefined;
  const translated = t(ticket.titleKey, fallback, params);
  // 缺键时 i18next 返回 key 本身（或空串），两者都视为「无翻译」，回退中文兜底
  if (!translated || translated === ticket.titleKey) return fallback;
  return translated;
}
