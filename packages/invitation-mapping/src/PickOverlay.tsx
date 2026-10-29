import type { CSSProperties, Ref } from 'react';
import { useTranslation } from 'react-i18next';
import type { ProjectElement, HealthCandidate, ElementBindings } from './types';

/**
 * 画布视图：选中对象后浮出的字段选择浮层。
 *
 * 2026-10-25 重构：由「行内展开」改为**绝对定位浮层**，贴在虚线描边框下方（越界自动翻到上方）。
 * - 保留原有操作提示文案「元素：<文案/类型>（字段）」；
 * - 字段下拉沿用原生 `<select>`：候选项较多时由浏览器自身提供滚动，行为与既有一致；
 * - 已绑定态额外给「解绑」按钮，等价于把下拉置空（不改变落库结构）。
 *
 * ⚠️ 全内联样式，理由同 VariableRow（共享包不依赖宿主 Tailwind）。
 */
export function PickOverlay({
  element,
  candidates,
  bindings,
  onSetField,
  onClear,
  i18nPrefix = 'invitationMapping',
  style,
  anchor = 'below',
  popRef,
}: {
  element: ProjectElement;
  candidates: HealthCandidate[];
  bindings: ElementBindings;
  onSetField: (el: ProjectElement, field: HealthCandidate | null) => void;
  onClear: () => void;
  i18nPrefix?: string;
  /** 由画布视图计算的绝对定位（相对画布舞台左上角） */
  style?: CSSProperties;
  /** 浮层实际在描边框的上方还是下方（仅用于箭头方向） */
  anchor?: 'below' | 'above';
  popRef?: Ref<HTMLDivElement>;
}) {
  const { t } = useTranslation(['common']);
  const tk = (k: string) => t(`common:${i18nPrefix}.${k}`);
  const bound = bindings[element.id];
  const label = element.text || element.type;

  return (
    <div
      ref={popRef}
      data-testid="pick-popover"
      onClick={(e) => e.stopPropagation()}
      style={{
        position: 'absolute',
        width: 216,
        zIndex: 30,
        borderRadius: 6,
        border: '1px solid #93c5fd',
        background: '#eff6ff',
        padding: '8px',
        boxSizing: 'border-box',
        boxShadow: '0 4px 12px rgba(15,23,42,.12)',
        ...style,
      }}
    >
      {/* 箭头：贴在描边框一侧 */}
      <span
        aria-hidden
        style={{
          position: 'absolute',
          left: 14,
          width: 8,
          height: 8,
          background: '#eff6ff',
          borderLeft: '1px solid #93c5fd',
          borderTop: '1px solid #93c5fd',
          transform: 'rotate(45deg)',
          ...(anchor === 'below' ? { top: -5 } : { bottom: -5, transform: 'rotate(225deg)' }),
        }}
      />
      <div
        title={label}
        style={{
          marginBottom: 4,
          fontSize: 12,
          color: '#1d4ed8',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {tk('element')}：{label}（{tk('field')}）
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <select
          data-testid="pick-field-select"
          value={bound?.listField ?? ''}
          onChange={(e) => {
            const f = candidates.find((c) => c.key === e.target.value) ?? null;
            onSetField(element, f);
          }}
          style={{
            minWidth: 0,
            flex: '1 1 auto',
            borderRadius: 4,
            border: '1px solid #d1d5db',
            background: '#fff',
            padding: '3px 6px',
            fontSize: 12,
            color: '#111827',
          }}
        >
          <option value="">{tk('unmapped')}</option>
          {candidates.map((c) => (
            <option key={c.key} value={c.key}>
              {c.label || c.key}
            </option>
          ))}
        </select>
        {bound ? (
          <button
            type="button"
            data-testid="pick-unbind"
            onClick={onClear}
            style={{
              flexShrink: 0,
              borderRadius: 4,
              border: '1px solid #d1d5db',
              background: '#fff',
              color: '#4b5563',
              padding: '3px 6px',
              fontSize: 11,
              cursor: 'pointer',
            }}
          >
            {tk('unbind')}
          </button>
        ) : null}
      </div>
    </div>
  );
}
