import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AiPolishContext } from './AiPolishContext';
import type { AiPolishState, AiSceneKey, AiTone } from './types';

export interface UseAiPolishOptions {
  /** 当前文本框内容（润色前原文） */
  text: string;
  /** 是否启用（默认读 Context.globalEnabled） */
  enabled?: boolean;
  /** 调用场景键，用于解析渲染角色 */
  scene?: AiSceneKey;
  /** 显式角色 key，覆盖 scene 映射 */
  role?: string;
  /** 语气微调（可选，与角色正交） */
  tone?: AiTone;
  /** 采纳/回退时把文本回流给父组件（= onChange） */
  onApply?: (text: string) => void;
  /** 错误回调（用于 toast；默认仅行内提示） */
  onError?: (msg: string) => void;
}

export interface UseAiPolishResult {
  state: AiPolishState;
  polishedText: string | null;
  errorMsg: string | null;
  /** 触发润色：快照原文，调用 /api/ai/polish，成功自动 onApply(polished) */
  polish: () => Promise<void>;
  /** 回退：恢复润色前原文并通过 onApply 写回 */
  revert: () => void;
  /**
   * 用户人工编辑通知（必须由宿主的「用户侧 onChange」调用）。
   * 只要用户敲了任意一个字，撤回态立即失效：按钮回到「AI 润色」，
   * 并作废仍在途中的润色结果，避免返回后覆盖用户刚输入的内容。
   */
  markManualEdit: () => void;
  /** 当前是否可显示「撤回」图标 */
  canRevert: boolean;
}

/**
 * AI 润色状态机：idle → loading → polished | error → idle。
 * 「采纳」= 成功即 onChange(polished)（实时回填，随表单一并提交）；
 * 「回退」= onChange(original)（还原原文，撤回图标消失）。
 *
 * 🔴 撤回态的唯一有效条件：文本框内容与「本模块最后一次写回的内容」完全一致，
 * 且期间没有发生过任何用户人工编辑。两条通道共同保证：
 *   1) 用户编辑通道 markManualEdit（精确、即时，覆盖键盘/粘贴/清空等全部输入）；
 *   2) value 漂移兜底（父组件程序化改写 value：预填、重置、表单联动）。
 * onApply 是模块自身的写回通道，绝不经过 markManualEdit，因此不会被误判为人工编辑。
 */
export function useAiPolish(opts: UseAiPolishOptions): UseAiPolishResult {
  const ctx = useContext(AiPolishContext);
  const [state, setState] = useState<AiPolishState>('idle');
  const [polishedText, setPolished] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const originalRef = useRef<string | null>(null);
  /** 本模块最后一次写回的文本（润色结果 / 撤回原文） */
  const appliedRef = useRef<string | null>(null);
  /** 等待父组件把 onApply 的值回显到 value（避免回显延迟被误判为人工编辑） */
  const awaitingEchoRef = useRef(false);
  /** 人工编辑序号：每次用户输入自增，用于作废在途润色结果 */
  const editSeqRef = useRef(0);
  const active = opts.enabled !== false && !!ctx?.globalEnabled;

  const clearPolishState = useCallback(() => {
    originalRef.current = null;
    appliedRef.current = null;
    awaitingEchoRef.current = false;
    setPolished(null);
    setErrorMsg(null);
  }, []);

  /** 用户人工编辑：立即从「撤回」切回「润色」；loading 态保留 spinner 但作废在途结果 */
  const markManualEdit = useCallback(() => {
    editSeqRef.current += 1;
    clearPolishState();
    setState((s) => (s === 'polished' || s === 'error' ? 'idle' : s));
  }, [clearPolishState]);

  const polish = useCallback(async () => {
    if (!ctx || !active || state === 'loading') return;
    const text = opts.text ?? '';
    if (!text.trim()) {
      opts.onError?.(ctx.messages.emptyText);
      return;
    }
    originalRef.current = text;
    // 记录发起时的编辑序号；用户在此期间的任何输入都会令其失效
    const seqAtStart = editSeqRef.current;
    setState('loading');
    setErrorMsg(null);
    try {
      const resolved = ctx.resolveRole(opts.scene, opts.role);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (ctx.getToken) {
        const t = ctx.getToken();
        if (t) headers['Authorization'] = `Bearer ${t}`;
      }
      const res = await fetch(`${ctx.baseUrl}/ai/polish`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          text,
          scene: opts.scene,
          role: resolved?.key,
          tone: opts.tone ?? 'formal',
        }),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(j?.message || `请求失败 (${res.status})`);
      }
      const data = (await res.json()) as { text?: string };
      const out = typeof data.text === 'string' ? data.text : '';
      // 后端净化后仍为空/缺失 ⇒ 拒绝采纳，绝不把空串回填清空用户原文
      if (!out.trim()) {
        throw new Error(ctx.messages.error || '润色失败');
      }
      // 用户在请求期间改过文本 → 丢弃本次结果，绝不覆盖用户输入
      if (seqAtStart !== editSeqRef.current) {
        clearPolishState();
        setState('idle');
        return;
      }
      appliedRef.current = out;
      awaitingEchoRef.current = true;
      setPolished(out);
      setState('polished');
      opts.onApply?.(out);
    } catch (e) {
      if (seqAtStart !== editSeqRef.current) {
        clearPolishState();
        setState('idle');
        return;
      }
      const msg = e instanceof Error ? e.message : String(e);
      setErrorMsg(msg);
      setState('error');
      opts.onError?.(msg);
    }
  }, [ctx, active, state, opts.text, opts.scene, opts.role, opts.tone, opts.onApply, opts.onError, clearPolishState]);

  const revert = useCallback(() => {
    const orig = originalRef.current ?? opts.text ?? '';
    appliedRef.current = orig;
    awaitingEchoRef.current = false;
    setPolished(null);
    setState('idle');
    setErrorMsg(null);
    opts.onApply?.(orig);
  }, [opts]);

  /**
   * 兜底：父组件程序化改写 value（预填/重置/联动）时同样让撤回态失效。
   * awaitingEchoRef 用于容忍受控组件回显的一帧延迟，避免把「AI 自己写回」误判为人工编辑。
   */
  useEffect(() => {
    if (state !== 'polished') return;
    const current = opts.text ?? '';
    if (current === appliedRef.current) {
      awaitingEchoRef.current = false;
      return;
    }
    if (awaitingEchoRef.current) return;
    clearPolishState();
    setState('idle');
  }, [opts.text, state, clearPolishState]);

  const canRevert = state === 'polished' && polishedText != null;
  return { state, polishedText, errorMsg, polish, revert, markManualEdit, canRevert };
}
