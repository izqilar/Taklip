import type { CSSProperties } from 'react';
import type { ApplyContentField } from '@h5design/qualification';

export interface ApplyContentPanelProps {
  /** 板块标题（宿主 i18n），缺省「申请内容」 */
  title?: string;
  /** 由 `buildApplyContentFields()` 按申请类型 / 层次动态派生的字段列表 */
  fields: ApplyContentField[];
  style?: CSSProperties;
}

/**
 * 「申请内容」板块 —— 「我的申请 / 查看进度」展开区，位于「状态」板块上方。
 *
 * 布局（与附件一致）：整块圆角描边卡片 + 浅绿标题栏 + 白底两列网格。
 * 字段按 `fields` 顺序左右交替填充；**奇数个字段时右列补空单元格**，
 * 使中间竖分隔线连续、行高稳定 —— 空字段 / 不同申请类型都不会错位或重复。
 *
 * 纯渲染、零请求；样式一律内联（本包被 web / admin 从 src 直接打包，禁止依赖宿主 Tailwind）。
 */
export function ApplyContentPanel({ title = '申请内容', fields = [], style }: ApplyContentPanelProps) {
  if (!fields.length) return null;

  const rows: Array<{ left: ApplyContentField; right: ApplyContentField | null }> = [];
  for (let i = 0; i < fields.length; i += 2) {
    rows.push({ left: fields[i], right: fields[i + 1] ?? null });
  }

  const cellBase: CSSProperties = {
    padding: '7px 14px',
    minHeight: 32,
    boxSizing: 'border-box',
    fontSize: 12.5,
    lineHeight: 1.65,
    color: '#2a2118',
    wordBreak: 'break-word',
    overflowWrap: 'anywhere',
  };

  const cellText = (f: ApplyContentField) => (
    <>
      {f.label}:{' '}
      <span style={{ color: f.empty ? '#86909c' : '#2a2118' }}>{f.value}</span>
    </>
  );

  return (
    <section
      style={{
        border: '1px solid rgba(74,60,42,0.10)',
        borderRadius: 10,
        overflow: 'hidden',
        background: '#fffefb',
        width: '100%',
        ...style,
      }}
    >
      <header
        style={{
          background: '#d9f7e6',
          borderBottom: '1px solid rgba(74,60,42,0.10)',
          padding: '9px 16px',
          fontSize: 14,
          fontWeight: 650,
          color: '#2a2118',
        }}
      >
        {title}
      </header>
      <div>
        {rows.map((row, i) => (
          <div
            key={`${row.left.key}-${i}`}
            style={{ display: 'grid', gridTemplateColumns: '1fr 1fr' }}
          >
            <div style={{ ...cellBase, borderRight: '1px solid #eef0f3' }}>{cellText(row.left)}</div>
            <div style={cellBase}>{row.right ? cellText(row.right) : null}</div>
          </div>
        ))}
      </div>
    </section>
  );
}
