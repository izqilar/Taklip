import React from 'react';
import { STATUS_META } from '@h5design/flow-core';
import type { FlowAction, FlowStatus } from '@h5design/flow-core';
import { StatusBadge } from './StatusBadge';
import { TransitionTimeline, type TransitionView } from './TransitionTimeline';
import { NEUTRAL, toneColor } from './theme';
import { actionLabel, kindLabel, roleLabel, titleLabel, todoLabel, type FlowTranslate } from './labels';

export interface FlowTicketDetailView {
  id: string;
  code: string;
  title: string;
  /** 多语言标题模板键（镜像单系统标题）；用户自填标题不设，原样展示 */
  titleKey?: string | null;
  titleParams?: Record<string, string> | null;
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
  t?: FlowTranslate;
  /** 操作按钮点击回调（提交动作由宿主经 FlowPipelineService 走统一入口） */
  onAction?: (action: FlowAction) => void;
  /**
   * 只读投影说明（镜像单）：没有可用动作**不等于**功能缺失，需要明确告知「去哪里操作」。
   * `note` 由宿主给（按领域本地化），`actionLabel` + `onOpen` 是可选的领域页跳转。
   */
  readonlyHint?: { note: string; actionLabel?: string; onOpen?: () => void } | null;
}

/** 工单详情：状态 + 待办 + 可操作动作 + 流转时间线 */
export function FlowTicketDetail({ ticket, t, onAction, readonlyHint }: FlowTicketDetailProps) {
  const meta = STATUS_META[ticket.status];
  const lbl = (key: string, fallback: string) => (t ? t(key, fallback) : fallback);
  const todo = meta.todoKey ? todoLabel(meta.todoKey, t) : '';
  return React.createElement(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 14, padding: 16 } },
    React.createElement(
      'div',
      { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 } },
      React.createElement('h3', { style: { margin: 0, fontSize: 16, color: NEUTRAL.ink1 } }, titleLabel(ticket, t) || ticket.code),
      React.createElement(StatusBadge, { status: ticket.status, t }),
    ),
    React.createElement(
      'div',
      { style: { fontSize: 12, color: NEUTRAL.ink3, display: 'flex', gap: 16, flexWrap: 'wrap' } },
      React.createElement('span', null, `${lbl('flow.detail.code', '单号')} ${ticket.code}`),
      React.createElement('span', null, `${lbl('flow.detail.kind', '类型')} ${kindLabel(ticket.kind, t)}`),
      ticket.initiatorName
        ? React.createElement('span', null, `${lbl('flow.detail.initiator', '发起')} ${roleLabel(ticket.initiatorName, t)}`)
        : null,
      ticket.handlerName
        ? React.createElement('span', null, `${lbl('flow.detail.handler', '受理')} ${roleLabel(ticket.handlerName, t)}`)
        : null,
    ),
    meta.todoKey && todo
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
          `${lbl('flow.detail.todoPrefix', '待办：')}${todo}`,
        )
      : null,
    readonlyHint
      ? React.createElement(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
              fontSize: 13,
              lineHeight: 1.6,
              padding: '10px 12px',
              borderRadius: 8,
              background: NEUTRAL.bgSoft,
              border: `1px solid ${NEUTRAL.border}`,
              color: NEUTRAL.ink2,
            },
          },
          React.createElement('span', null, readonlyHint.note),
          readonlyHint.actionLabel && readonlyHint.onOpen
            ? React.createElement(
                'button',
                {
                  type: 'button',
                  onClick: readonlyHint.onOpen,
                  style: {
                    flex: '0 0 auto',
                    fontSize: 13,
                    fontWeight: 600,
                    padding: '6px 12px',
                    borderRadius: 8,
                    border: `1px solid ${NEUTRAL.brand}`,
                    background: 'transparent',
                    color: NEUTRAL.brand,
                    cursor: 'pointer',
                  },
                },
                readonlyHint.actionLabel,
              )
            : null,
        )
      : null,
    ticket.availableActions.length
      ? React.createElement(
          'div',
          { style: { display: 'flex', flexWrap: 'wrap', gap: 8 } },
          ticket.availableActions.map((a) => {
            const label = actionLabel(a, t);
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
      React.createElement(
        'div',
        { style: { fontSize: 13, fontWeight: 600, color: NEUTRAL.ink1, marginBottom: 8 } },
        lbl('flow.detail.timeline', '流转记录'),
      ),
      React.createElement(TransitionTimeline, { items: ticket.transitions, t }),
    ),
  );
}
