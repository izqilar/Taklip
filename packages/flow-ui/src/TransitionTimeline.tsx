import React from 'react';
import { TRANSITION_ACTIONS, STATUS_META } from '@h5design/flow-core';
import type { FlowAction, FlowStatus } from '@h5design/flow-core';
import { NEUTRAL, toneColor } from './theme';

export interface TransitionView {
  seq: number;
  action: FlowAction;
  fromStatus: FlowStatus;
  toStatus: FlowStatus;
  actorRole?: string | null;
  actorName?: string | null;
  note?: string | null;
  reasonCode?: string | null;
  createdAt: string;
  attachments?: Array<{ label?: string | null; category?: string }>;
}

export interface TransitionTimelineProps {
  items: TransitionView[];
  t?: (i18nKey: string, fallback: string) => string;
}

/** 流转留痕时间线：逐条展示动作、状态迁移、操作席位、备注与附件（倒序） */
export function TransitionTimeline({ items, t }: TransitionTimelineProps) {
  const ordered = [...items].sort((a, b) => a.seq - b.seq);
  return React.createElement(
    'div',
    { style: { padding: '4px 0' } },
    ordered.map((it, idx) => {
      const act = TRANSITION_ACTIONS[it.action];
      const actLabel = t ? t(`flow.action.${it.action}`, act?.note ?? it.action) : act?.note ?? it.action;
      const toLabel = STATUS_META[it.toStatus]?.label ?? it.toStatus;
      const c = toneColor(STATUS_META[it.toStatus]?.tone ?? 'neutral');
      const last = idx === ordered.length - 1;
      return React.createElement(
        'div',
        { key: it.seq, style: { display: 'flex', gap: 12 } },
        React.createElement(
          'div',
          { style: { display: 'flex', flexDirection: 'column', alignItems: 'center' } },
          React.createElement('span', {
            style: {
              width: 12,
              height: 12,
              borderRadius: '50%',
              background: c.fg,
              marginTop: 4,
              flex: '0 0 auto',
            },
          }),
          last
            ? null
            : React.createElement('span', {
                style: { flex: 1, width: 2, background: NEUTRAL.border },
              }),
        ),
        React.createElement(
          'div',
          { style: { flex: 1, paddingBottom: last ? 0 : 16 } },
          React.createElement(
            'div',
            { style: { display: 'flex', justifyContent: 'space-between', gap: 8 } },
            React.createElement('strong', { style: { fontSize: 13, color: NEUTRAL.ink1 } }, actLabel),
            React.createElement('span', { style: { fontSize: 12, color: NEUTRAL.ink3 } }, fmtTime(it.createdAt)),
          ),
          React.createElement(
            'div',
            { style: { fontSize: 12, color: NEUTRAL.ink2, marginTop: 2 } },
            `${STATUS_META[it.fromStatus]?.label ?? it.fromStatus} → ${toLabel}`,
            it.actorRole ? ` · ${it.actorRole}` : '',
          ),
          it.note ? React.createElement('div', { style: { fontSize: 12, color: NEUTRAL.ink2, marginTop: 4 } }, it.note) : null,
          it.attachments && it.attachments.length
            ? React.createElement(
                'div',
                { style: { display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 } },
                it.attachments.map((a, i) =>
                  React.createElement(
                    'span',
                    {
                      key: i,
                      style: {
                        fontSize: 11,
                        padding: '2px 6px',
                        borderRadius: 6,
                        background: NEUTRAL.bgSoft,
                        border: `1px solid ${NEUTRAL.border}`,
                        color: NEUTRAL.ink2,
                      },
                    },
                    a.label || a.category || '附件',
                  ),
                ),
              )
            : null,
        ),
      );
    }),
  );
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function pad(n: number): string {
  return String(n).padStart(2, '0');
}
