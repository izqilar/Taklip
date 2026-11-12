import React from 'react';
import { STATUS_META } from '@h5design/flow-core';
import type { FlowKind, FlowStatus } from '@h5design/flow-core';
import { StatusBadge } from './StatusBadge';
import { NEUTRAL } from './theme';
import { kindLabel, titleLabel, type FlowTranslate } from './labels';

export interface TicketRowView {
  id: string;
  code: string;
  title: string;
  /** 多语言标题模板键（镜像单系统标题）；用户自填标题不设，原样展示 */
  titleKey?: string | null;
  titleParams?: Record<string, string> | null;
  kind: FlowKind;
  status: FlowStatus;
  updatedAt: string;
  todo?: string | null;
}

export interface FlowTicketListProps {
  items: TicketRowView[];
  t?: FlowTranslate;
  onSelect?: (id: string) => void;
  selectedId?: string;
}

/** 工单列表（含状态徽标与待办提示），纯渲染、零请求 */
export function FlowTicketList({ items, t, onSelect, selectedId }: FlowTicketListProps) {
  if (!items.length) {
    return React.createElement(
      'div',
      { style: { padding: 24, textAlign: 'center', color: NEUTRAL.ink3, fontSize: 13 } },
      t ? t('flow.emptyList', '暂无工单') : '暂无工单',
    );
  }
  const todoPrefix = t ? t('flow.detail.todoPrefix', '待办：') : '待办：';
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
          React.createElement(
            'span',
            { style: { fontSize: 13, fontWeight: 600, color: NEUTRAL.ink1 } },
            titleLabel(it, t) || it.code,
          ),
          React.createElement(StatusBadge, { status: it.status, t, size: 'sm' }),
        ),
        React.createElement(
          'div',
          { style: { display: 'flex', justifyContent: 'space-between', marginTop: 4, fontSize: 12, color: NEUTRAL.ink3 } },
          // 类型走 i18n（flow.kind.*），不直出 WITHDRAWAL_REVIEW 这类枚举
          React.createElement('span', null, `${it.code} · ${kindLabel(it.kind, t)}`),
          React.createElement('span', null, fmt(it.updatedAt)),
        ),
        meta.todoKey && it.todo
          ? React.createElement(
              'div',
              { style: { marginTop: 4, fontSize: 12, color: NEUTRAL.brand } },
              `${todoPrefix}${it.todo}`,
            )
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
