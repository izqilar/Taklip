import React from 'react';
import { STATUS_META } from '@h5design/flow-core';
import type { FlowStatus } from '@h5design/flow-core';
import { toneColor, NEUTRAL } from './theme';
import { statusLabel, type FlowTranslate } from './labels';

export interface StatusBadgeProps {
  status: FlowStatus;
  /** i18n 函数：传入后按 `flow.status.<STATUS>` 取词，缺省回落内核中文 label（六语种含 RTL 时由宿主提供） */
  t?: FlowTranslate;
  size?: 'sm' | 'md';
}

/** 状态徽标：颜色取内核 STATUS_META，文案经 labels.statusLabel 统一出口，双端同源 */
export function StatusBadge({ status, t, size = 'md' }: StatusBadgeProps) {
  const meta = STATUS_META[status];
  const c = toneColor(meta.tone);
  const label = statusLabel(status, t);
  return React.createElement(
    'span',
    {
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: size === 'sm' ? '2px 8px' : '4px 10px',
        borderRadius: 999,
        fontSize: size === 'sm' ? 12 : 13,
        fontWeight: 600,
        color: c.fg,
        background: c.bg,
        border: `1px solid ${c.border}`,
        whiteSpace: 'nowrap',
      },
    },
    React.createElement('span', {
      style: {
        width: 7,
        height: 7,
        borderRadius: '50%',
        background: meta.terminal ? NEUTRAL.ink3 : c.fg,
        opacity: meta.terminal ? 0.6 : 1,
      },
    }),
    label,
  );
}
