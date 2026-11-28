import type { CSSProperties } from 'react';
import type { AiPolishMessages, AiPolishState } from './types';

export interface AiPolishButtonProps {
  state: AiPolishState;
  onPolish: () => void;
  onRevert: () => void;
  messages: AiPolishMessages;
  rtl?: boolean;
  disabled?: boolean;
}

const btnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 26,
  height: 26,
  borderRadius: '50%',
  border: 'none',
  cursor: 'pointer',
  background: 'rgba(255,255,255,0.92)',
  padding: 0,
  lineHeight: 1,
};

/**
 * AI 润色按钮（纯展示）：
 * - idle/error → pencil-sparkles（lucide 线性图标，error 时变红）
 * - loading    → 旋转 spinner（SMIL 动画，无外部 CSS 依赖）
 * - polished   → 撤回（undo-2 线性图标）
 */
export function AiPolishButton({ state, onPolish, onRevert, messages, disabled }: AiPolishButtonProps) {
  if (state === 'loading') {
    return (
      <span data-testid="ai-polish-btn" title={messages.polishing} style={{ ...btnStyle, cursor: 'default' }} aria-label={messages.polishing}>
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden>
          <circle cx="12" cy="12" r="9" stroke="#F22E56" strokeWidth="3" fill="none" opacity="0.25" />
          <path d="M21 12a9 9 0 0 0-9-9" stroke="#F22E56" strokeWidth="3" fill="none" strokeLinecap="round">
            <animateTransform
              attributeName="transform"
              type="rotate"
              from="0 12 12"
              to="360 12 12"
              dur="0.8s"
              repeatCount="indefinite"
            />
          </path>
        </svg>
      </span>
    );
  }

  if (state === 'polished') {
    return (
      <button
        type="button"
        data-testid="ai-polish-btn"
        title={messages.revert}
        aria-label={messages.revert}
        onClick={onRevert}
        style={{ ...btnStyle, color: '#1677ff' }}
      >
        {/* lucide undo-2：撤回润色 */}
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d="M9 14 4 9l5-5" />
          <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11" />
        </svg>
      </button>
    );
  }

  // idle / error
  return (
    <button
      type="button"
      data-testid="ai-polish-btn"
      title={state === 'error' ? messages.error : messages.polish}
      aria-label={messages.polish}
      onClick={onPolish}
      disabled={disabled}
      style={{ ...btnStyle, color: state === 'error' ? '#ff4d4f' : '#F22E56', opacity: disabled ? 0.5 : 1 }}
    >
      {/* lucide pencil-sparkles：AI 润色 */}
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M10 3H8" />
        <path d="m15.007 5.008 3.987 3.986" />
        <path d="M20 15v4" />
        <path d="M21.174 6.813a2.82 2.82 0 0 0-3.986-3.987L3.842 16.175a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
        <path d="M22 17h-4" />
        <path d="M4 5v4" />
        <path d="M6 7H2" />
        <path d="M9 2v2" />
      </svg>
    </button>
  );
}
