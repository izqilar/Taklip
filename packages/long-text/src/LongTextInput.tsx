import { useContext, type ChangeEvent, type CSSProperties, type TextareaHTMLAttributes } from 'react';
import { AiPolishContext } from './AiPolishContext';
import { useAiPolish } from './useAiPolish';
import { AiPolishButton } from './AiPolishButton';
import type { AiSceneKey, AiTone } from './types';

export interface LongTextInputProps {
  value: string;
  onChange: (v: string) => void;
  /** 字符上限（默认 500，控制计数与硬截断） */
  maxLength?: number;
  rows?: number;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
  /** 是否显示 AI 润色入口（默认 true；全局开关关闭时组件内部自动隐藏） */
  aiEnabled?: boolean;
  /** 调用场景键，对应「渲染角色设置」 */
  aiScene?: AiSceneKey;
  /** 显式渲染角色 key（覆盖 aiScene 默认映射） */
  aiRole?: string;
  /** 语气微调（与角色正交） */
  aiTone?: AiTone;
  /** 透传到原生 textarea 的其余属性 */
  textareaProps?: TextareaHTMLAttributes<HTMLTextAreaElement>;
  /** 校验错误态（红框 + 提示） */
  error?: string;
}

const wrapStyle: CSSProperties = { position: 'relative', width: '100%' };

/**
 * web 端长文本标准化输入：原生 textarea + 右下角计数 + AI 润色按钮。
 * value/onChange 与原生 <textarea> 完全同构 → 父组件 state/校验/提交零改动。
 */
export function LongTextInput(props: LongTextInputProps) {
  const {
    value,
    onChange,
    maxLength = 500,
    rows = 4,
    placeholder,
    disabled,
    className,
    style,
    aiEnabled = true,
    aiScene,
    aiRole,
    aiTone = 'formal',
    textareaProps,
    error,
  } = props;

  const ctx = useContext(AiPolishContext);
  const showAi = aiEnabled !== false && !!ctx?.globalEnabled;
  const { state, errorMsg, polish, revert, markManualEdit } = useAiPolish({
    text: value,
    enabled: aiEnabled,
    scene: aiScene,
    role: aiRole,
    tone: aiTone,
    onApply: onChange,
  });
  const rtl = typeof document !== 'undefined' && document.dir === 'rtl';

  /** 用户侧输入通道：先通知状态机「人工编辑」，再透传给父组件与 textareaProps */
  const handleUserChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    markManualEdit();
    textareaProps?.onChange?.(e);
    onChange(e.target.value);
  };

  const taStyle: CSSProperties = {
    width: '100%',
    resize: 'vertical',
    boxSizing: 'border-box',
    padding: '8px 10px',
    paddingBottom: showAi ? 30 : 8,
    border: `1px solid ${error ? '#ff4d4f' : '#d9d9d9'}`,
    borderRadius: 6,
    fontSize: 14,
    lineHeight: 1.6,
    fontFamily: 'inherit',
    outline: 'none',
    color: disabled ? '#999' : 'inherit',
    background: disabled ? '#f5f5f5' : '#fff',
    ...(textareaProps?.style ?? {}),
  };

  const corner: CSSProperties = {
    position: 'absolute',
    bottom: 6,
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    pointerEvents: 'none',
  };
  if (rtl) corner.left = 8;
  else corner.right = 8;

  return (
    <div style={{ ...wrapStyle, ...style }} className={className}>
      <textarea
        {...textareaProps}
        value={value}
        maxLength={maxLength}
        rows={rows}
        placeholder={placeholder}
        disabled={disabled}
        onChange={handleUserChange}
        style={taStyle}
      />
      <div style={corner}>
        <span style={{ fontSize: 12, color: '#999', userSelect: 'none' }}>
          {value.length} / {maxLength}
        </span>
        {showAi && (
          <div style={{ pointerEvents: 'auto' }}>
            <AiPolishButton
              state={state}
              onPolish={() => void polish()}
              onRevert={revert}
              messages={ctx!.messages}
              rtl={rtl}
              disabled={disabled || !!textareaProps?.readOnly}
            />
          </div>
        )}
      </div>
      {error && <div style={{ color: '#ff4d4f', fontSize: 12, marginTop: 2 }}>{error}</div>}
      {state === 'error' && errorMsg && (
        <div style={{ color: '#ff4d4f', fontSize: 12, marginTop: 2 }}>{errorMsg}</div>
      )}
    </div>
  );
}
