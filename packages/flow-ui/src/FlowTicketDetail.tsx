import React from 'react';
import { STATUS_META, TRANSITION_ACTIONS } from '@h5design/flow-core';
import type { FlowAction, FlowStatus } from '@h5design/flow-core';
import { StatusBadge } from './StatusBadge';
import { TransitionTimeline, type TransitionView } from './TransitionTimeline';
import { NEUTRAL, toneColor } from './theme';

export interface FlowTicketDetailView {
  id: string;
  code: string;
  title: string;
  kind: string;
  status: FlowStatus;
  summary?: string | null;
  initiatorName?: string | null;
  handlerName?: string | null;
  updatedAt: string;
  availableActions: FlowAction[];
  transitions: TransitionView[];
}

export interface FlowTicketDetailProps {
  ticket: FlowTicketDetailView;
  t?: (i18nKey: string, fallback: string) => string;
  /** 操作按钮点击回调（提交动作由宿主经 FlowPipelineService 走统一入口） */
  onAction?: (action: FlowAction) => void;
}

/** 工单详情：状态 + 待办 + 可操作动作 + 流转时间线 */
export function FlowTicketDetail({ ticket, t, onAction }: FlowTicketDetailProps) {
  const meta = STATUS_META[ticket.status];
  return React.createElement(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 14, padding: 16 } },
    React.createElement(
      'div',
      { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 } },
      React.createElement('h3', { style: { margin: 0, fontSize: 16, color: NEUTRAL.ink1 } }, ticket.title || ticket.code),
      React.createElement(StatusBadge, { status: ticket.status, t }),
    ),
    React.createElement(
      'div',
      { style: { fontSize: 12, color: NEUTRAL.ink3, display: 'flex', gap: 16, flexWrap: 'wrap' } },
      React.createElement('span', null, `单号 ${ticket.code}`),
      React.createElement('span', null, `类型 ${ticket.kind}`),
      ticket.initiatorName ? React.createElement('span', null, `发起 ${ticket.initiatorName}`) : null,
      ticket.handlerName ? React.createElement('span', null, `受理 ${ticket.handlerName}`) : null,
    ),
    meta.todoKey
      ? React.createElement(
          'div',
          {
            style: {
              fontSize: 13,
              padding: '8px 12px',
              borderRadius: 8,
              background: toneColor(meta.tone).bg,
              border: `1px solid ${toneColor(meta.tone).border}`,
              color: toneColor(meta.tone).fg,
            },
          },
          `待办：${meta.todoKey}`,
        )
      : null,
    ticket.availableActions.length
      ? React.createElement(
          'div',
          { style: { display: 'flex', flexWrap: 'wrap', gap: 8 } },
          ticket.availableActions.map((a) => {
            const act = TRANSITION_ACTIONS[a];
            const label = t ? t(`flow.action.${a}`, act?.note ?? a) : act?.note ?? a;
            return React.createElement(
              'button',
              {
                key: a,
                onClick: onAction ? () => onAction(a) : undefined,
                style: {
                  fontSize: 13,
                  padding: '8px 14px',
                  borderRadius: 8,
                  border: 'none',
                  cursor: 'pointer',
                  background: NEUTRAL.brand,
                  color: '#fff',
                  fontWeight: 600,
                },
              },
              label,
            );
          }),
        )
      : null,
    React.createElement(
      'div',
      { style: { marginTop: 4 } },
      React.createElement('div', { style: { fontSize: 13, fontWeight: 600, color: NEUTRAL.ink1, marginBottom: 8 } }, '流转记录'),
      React.createElement(TransitionTimeline, { items: ticket.transitions, t }),
    ),
  );
}
