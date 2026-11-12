import type { CSSProperties } from 'react';
import type { TransitionRecord } from '@h5design/qualification';
import { actionMeta } from '@h5design/qualification';
import { BRAND, ROLE_LABEL } from './theme';

export interface TransitionTimelineProps {
  /** 服务端下发的流转记录（已按时间正序，组件内部可按需倒序） */
  transitions: TransitionRecord[];
  /** true = 最新在上（默认）；false = 正序最早在上 */
  reverse?: boolean;
  style?: CSSProperties;
}

function fmtTime(v?: string | null): string {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', { hour12: false });
}

/** 动作着色：通过/提交类=ok；驳回/打回/失败=bad；催办/超时=warn；其余=info */
function actionTone(action: string, label: string): { fg: string; bg: string } {
  if (/(PASS|SUBMIT|MATERIAL_SUBMIT|RESUBMIT)/.test(action)) return { fg: BRAND.ok, bg: BRAND.okBg };
  if (/(REJECT|RETURN|FAILED)/.test(action)) return { fg: BRAND.bad, bg: BRAND.badBg };
  if (/(REMIND|ESCALATE)/.test(action)) return { fg: BRAND.warn, bg: BRAND.warnBg };
  return { fg: BRAND.info, bg: BRAND.infoBg };
}

/**
 * 流转时间线 —— 展示审核全过程的留痕。
 *
 * 与服务端 `QualificationTransition` 一一对应（每次 status 变更都落一条，I2 可追溯）。
 * 纯展示，不发起请求。
 */
export function TransitionTimeline({ transitions, reverse = true, style }: TransitionTimelineProps) {
  const list = [...(transitions ?? [])];
  if (reverse) list.reverse();

  if (!list.length) {
    return (
      <div style={{ padding: 14, fontSize: 12.5, color: BRAND.ink3, ...style }}>暂无流转记录</div>
    );
  }

  return (
    <div style={{ padding: '4px 2px', ...style }}>
      {list.map((t, i) => {
        const meta = actionMeta(t.action);
        const tone = actionTone(t.action, meta?.label ?? t.action);
        const isLast = i === list.length - 1;
        return (
          <div key={t.id} style={{ display: 'flex', gap: 10 }}>
            {/* 时间轴左侧 */}
            <div style={{ flexShrink: 0, width: 12, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
              <div style={{ width: 10, height: 10, borderRadius: '50%', background: tone.fg, marginTop: 4 }} />
              {!isLast && <div style={{ flex: 1, width: 2, background: BRAND.borderSoft, margin: '2px 0' }} />}
            </div>
            <div style={{ flex: 1, paddingBottom: isLast ? 0 : 14, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span
                  style={{
                    fontSize: 12.5,
                    fontWeight: 600,
                    color: tone.fg,
                    background: tone.bg,
                    borderRadius: 999,
                    padding: '1px 8px',
                  }}
                >
                  {meta?.label ?? t.action}
                </span>
                <span style={{ fontSize: 12, color: BRAND.ink2 }}>
                  {t.actorName ? `${t.actorName}` : ''}
                  {t.actorName ? ` · ` : ''}
                  {ROLE_LABEL[t.actorRole] ?? t.actorRole}
                </span>
                {/* 流转记录仅保留动作 / 操作人 / 时间 / 审核意见；
                    「申请说明」已上移到展开区独立的「申请内容」板块，此处不再内联展示。 */}
                <span style={{ marginLeft: 'auto', fontSize: 11.5, color: BRAND.ink3 }}>{fmtTime(t.createdAt)}</span>
              </div>
              {t.reason && (
                <div
                  style={{
                    marginTop: 5,
                    fontSize: 12,
                    color: BRAND.ink2,
                    background: BRAND.bgSoft,
                    border: `1px solid ${BRAND.borderSoft}`,
                    borderRadius: 8,
                    padding: '5px 9px',
                    lineHeight: 1.5,
                  }}
                >
                  意见：{t.reason}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
