import React from 'react';
import { STATUS_META } from '@h5design/flow-core';
import type { FlowKind, FlowStatus } from '@h5design/flow-core';
import { StatusBadge } from './StatusBadge';
import { NEUTRAL } from './theme';

export interface TicketRowView {
  id: string;
  code: string;
  title: string;
  kind: FlowKind;
  status: FlowStatus;
  updatedAt: string;
  todo?: string | null;
}

export interface FlowTicketListProps {
  items: TicketRowView[];
  t?: (i18nKey: string, fallback: string) => string;
  onSelect?: (id: string) => void;
  selectedId?: string;
}

/** 工单列表（含状态徽标与待办提示），纯渲染、零请求 */
export function FlowTicketList({ items, t, onSelect, selectedId }: FlowTicketListProps) {
  if (!items.length) {
    return React.createElement(
      'div',
      { style: { padding: 24, textAlign: 'center', color: NEUTRAL.ink3, fontSize: 13 } },
      '暂无工单',
    );
  }
  return React.createElement(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
    items.map((it) => {
      const meta = STATUS_META[it.status];
      const selected = it.id === selectedId;
      return React.createElement(
        'div',
        {
          key: it.id,
          onClick: onSelect ? () => onSelect(it.id) : undefined,
          style: {
            padding: '10px 12px',
            borderRadius: 10,
            background: selected ? NEUTRAL.bgSoft : '#fff',
            border: `1px solid ${selected ? NEUTRAL.brand : NEUTRAL.border}`,
            cursor: onSelect ? 'pointer' : 'default',
          },
        },
        React.createElement(
          'div',
          { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 } },
          React.createElement('span', { style: { fontSize: 13, fontWeight: 600, color: NEUTRAL.ink1 } }, it.title || it.code),
          React.createElement(StatusBadge, { status: it.status, t, size: 'sm' }),
        ),
        React.createElement(
          'div',
          { style: { display: 'flex', justifyContent: 'space-between', marginTop: 4, fontSize: 12, color: NEUTRAL.ink3 } },
          React.createElement('span', null, `${it.code} · ${it.kind}`),
          React.createElement('span', null, fmt(it.updatedAt)),
        ),
        meta.todoKey && it.todo
          ? React.createElement('div', { style: { marginTop: 4, fontSize: 12, color: NEUTRAL.brand } }, `待办：${it.todo}`)
          : null,
      );
    }),
  );
}

function fmt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
