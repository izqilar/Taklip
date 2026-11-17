/**
 * 长文本标准化模块 + AI 润色 —— 共享类型。
 * 该包 antd-free、i18n-free，仅依赖 react；web 与运营端共用。
 */

/** 语气微调（在渲染角色人设基础上追加的文风），与场景/角色正交 */
export type AiTone = 'formal' | 'concise' | 'warm' | 'polite';

/** 调用场景键（与运营端「渲染角色设置」中的场景键一致） */
export type AiSceneKey =
  | 'apply_reason'
  | 'review_opinion'
  | 'feedback'
  | 'complaint'
  | 'service_intro'
  | 'message'
  | 'note'
  | 'comment';

/** AI 润色状态机 */
export type AiPolishState = 'idle' | 'loading' | 'polished' | 'error';

/** 前端 Context 使用的精简角色（由 GET /api/ai/roles 提供，均为 enabled） */
export interface AiRenderRoleLite {
  key: string;
  name: string;
  scene: string;
  persona: string;
  defaultTone: string;
  constraints?: string | null;
}

/** 组件内文案（支持按语言覆盖；默认 zh-CN） */
export interface AiPolishMessages {
  /** 星形润色按钮 tooltip/aria */
  polish: string;
  /** 润色中 */
  polishing: string;
  /** 撤回按钮 tooltip/aria */
  revert: string;
  /** 通用错误文案 */
  error: string;
  /** 文本为空时的提示 */
  emptyText: string;
}

export const DEFAULT_MESSAGES: AiPolishMessages = {
  polish: 'AI 润色',
  polishing: '润色中…',
  revert: '撤回润色',
  error: '润色失败',
  emptyText: '请先输入内容',
};
