import { useTranslation } from 'react-i18next';
import type { CSSProperties } from 'react';
import type { HealthVar, HealthCandidate } from './types';

/**
 * 变量行标签的强调色轮转（对齐 image#3：相邻变量用不同色区分，纯装饰、无业务语义）。
 * 按行序取色，保证同一模板每次打开配色一致。
 */
const ACCENTS = ['#2563eb', '#ea580c', '#7c3aed', '#0891b2', '#db2777', '#65a30d'];

const rowBase: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  borderRadius: 8,
  borderStyle: 'solid',
  borderWidth: 1,
  padding: '10px 16px',
  boxSizing: 'border-box',
};

/**
 * C 模式「变量视图」单行：占位符 → 名单列。
 *
 * 2026-10-25 重构（对齐 image#3）：
 * - 展示**人类可读的字段名称**（`v.name || v.label`），不再展示字段 key；
 * - 名称 + 「映射到名单列」+ 下拉**同一行内联**；
 * - 命中态绿底绿边、未命中态琥珀底琥珀边并给出提示；
 * - 自动匹配命中的行额外标「自动匹配」，用户手动改过后徽章消失（视为手选）。
 *
 * ⚠️ 全内联样式：本包被 apps/admin 与 apps/web 共同引用，两端的 Tailwind `content`
 * 只扫描各自 src，**不会为共享包生成任意值类名**（曾因 `bg-[#c81e42]` 未生成导致红底丢失、
 * 白字不可见）。共享包内一律不依赖宿主 CSS。
 */
export function VariableRow({
  v,
  candidates,
  value,
  onChange,
  i18nPrefix = 'invitationMapping',
  index = 0,
  autoMatched = false,
}: {
  v: HealthVar;
  candidates: HealthCandidate[];
  value: string | undefined;
  onChange: (fieldKey: string) => void;
  i18nPrefix?: string;
  /** 行序（决定标签强调色） */
  index?: number;
  /** 该行是否由自动匹配预填（用户手动改过后传 false） */
  autoMatched?: boolean;
}) {
  const { t } = useTranslation(['common']);
  const tk = (k: string, opts?: Record<string, unknown>) => t(`common:${i18nPrefix}.${k}`, opts);

  // 只展示名称；极端情况下（老模板无 name/label）才回落 key，避免空标签
  const display = v.name || v.label || v.key;
  const isCritical = v.key === 'guest_name';
  const mapped = !!value;
  const accent = ACCENTS[index % ACCENTS.length];

  return (
    <div
      data-testid="var-row"
      data-var-key={v.key}
      data-mapped={mapped ? '1' : '0'}
      data-auto={autoMatched ? '1' : '0'}
      style={{
        ...rowBase,
        borderColor: mapped ? '#a7f3d0' : '#fcd34d',
        background: mapped ? '#ecfdf5' : '#fffbeb',
      }}
    >
      <span style={{ flexShrink: 0, minWidth: 64, fontSize: 14, fontWeight: 600, color: accent }}>{display}</span>
      <span style={{ flexShrink: 0, fontSize: 12, color: '#6b7280' }}>{tk('mapToList')}</span>
      <select
        data-testid={`var-select-${v.key}`}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        style={{
          minWidth: 0,
          flex: '1 1 auto',
          maxWidth: 200,
          borderRadius: 6,
          border: '1px solid #d1d5db',
          background: '#fff',
          padding: '4px 8px',
          fontSize: 14,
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

      {/* 状态徽章：自动匹配 > 必填未映射 > 可选未映射 */}
      {autoMatched ? (
        <span
          data-testid="var-badge-auto"
          style={{
            flexShrink: 0,
            borderRadius: 4,
            padding: '2px 6px',
            fontSize: 11,
            background: '#dbeafe',
            color: '#1d4ed8',
          }}
        >
          {tk('autoMatched')}
        </span>
      ) : null}
      {!mapped && isCritical ? (
        <span
          data-testid="var-badge-required"
          style={{
            flexShrink: 0,
            borderRadius: 4,
            padding: '2px 6px',
            fontSize: 11,
            background: '#fee2e2',
            color: '#b91c1c',
          }}
        >
          {tk('requiredPick')}
        </span>
      ) : null}
      {!mapped && !isCritical ? (
        <span style={{ flexShrink: 0, fontSize: 11, color: '#b45309' }}>{tk('pickHintShort')}</span>
      ) : null}
    </div>
  );
}
