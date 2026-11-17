import { useContext, type ChangeEvent, type ComponentProps, type CSSProperties } from 'react';
import { Input } from 'antd';
import { AiPolishContext, useAiPolish } from '@h5design/long-text';
import { AiPolishButton } from '@h5design/long-text';
import type { AiSceneKey, AiTone } from '@h5design/long-text';

type TextAreaProps = ComponentProps<typeof Input.TextArea>;

export interface LongTextAreaProps extends Omit<TextAreaProps, 'onChange'> {
  value?: string;
  onChange?: (e: ChangeEvent<HTMLTextAreaElement>) => void;
  /** 是否显示 AI 润色入口（默认 true；全局开关关闭时组件内部自动隐藏） */
  aiEnabled?: boolean;
  /** 调用场景键，对应「渲染角色设置」 */
  aiScene?: AiSceneKey;
  /** 显式渲染角色 key（覆盖 aiScene 默认映射） */
  aiRole?: string;
  /** 语气微调（与角色正交） */
  aiTone?: AiTone;
  /** 覆盖层定位容器类名（默认相对父级 Panel 定位） */
  wrapClassName?: string;
  /** 覆盖层定位容器样式（用于 flex 布局中保留 flex:1 等尺寸语义） */
  wrapStyle?: CSSProperties;
}

/**
 * 运营端长文本标准化输入：antd Input.TextArea 同契约封装 + 右下角 AI 润色按钮。
 *
 * 关键契约：value/onChange 与 antd Input.TextArea 完全一致（onChange 接收 ChangeEvent），
 * 因此可直接替换 <Input.TextArea>，Form.Item 的校验/提交零改动。
 * 组件统一接管计数（关闭 antd 原生 showCount，避免双重计数），并在右下角叠加 AI 按钮。
 */
export function LongTextArea(props: LongTextAreaProps) {
  const { aiEnabled = true, aiScene, aiRole, aiTone = 'formal', wrapClassName, wrapStyle, ...rest } = props;
  const ctx = useContext(AiPolishContext);
  const showAi = aiEnabled !== false && !!ctx?.globalEnabled;
  const maxLength = (rest.maxLength as number) ?? 500;
  const { state, errorMsg, polish, revert, markManualEdit } = useAiPolish({
    text: props.value ?? '',
    enabled: aiEnabled,
    scene: aiScene,
    role: aiRole,
    tone: aiTone,
    onApply: (v) =>
      props.onChange?.({ target: { value: v } } as unknown as ChangeEvent<HTMLTextAreaElement>),
  });
  const rtl = typeof document !== 'undefined' && document.dir === 'rtl';

  /** 用户侧输入通道：先通知状态机「人工编辑」，再透传给父组件（含 Form.Item 注入的 onChange） */
  const handleUserChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    markManualEdit();
    props.onChange?.(e);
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
    <div style={{ position: 'relative', width: '100%', ...wrapStyle }} className={wrapClassName}>
      <Input.TextArea
        {...rest}
        value={props.value}
        onChange={handleUserChange}
        showCount={false}
        style={{ ...(rest.style ?? {}), paddingBottom: showAi ? 30 : 8 }}
      />
      <div style={corner}>
        <span style={{ fontSize: 12, color: '#999' }}>{(props.value ?? '').length} / {maxLength}</span>
        {showAi && (
          <div style={{ pointerEvents: 'auto' }}>
            <AiPolishButton
              state={state}
              onPolish={() => void polish()}
              onRevert={revert}
              messages={ctx!.messages}
              rtl={rtl}
              disabled={!!rest.disabled || !!rest.readOnly || !props.onChange}
            />
          </div>
        )}
      </div>
      {state === 'error' && errorMsg && (
        <div style={{ color: '#ff4d4f', fontSize: 12, marginTop: 2 }}>{errorMsg}</div>
      )}
    </div>
  );
}

export default LongTextArea;
