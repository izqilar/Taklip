import type { CSSProperties } from 'react';
import type { PipelineProgress } from '@h5design/qualification';
import { STAGE_LABEL } from '@h5design/qualification';
import {
  BRAND,
  stepStateColor,
  stepStateText,
  phaseText,
  responsibleLabel,
} from './theme';

export interface UpgradeProgressTrackerProps {
  /** 服务端 assemble() 下发的进度（progress === stages 同形） */
  progress: PipelineProgress;
  /** 是否显示「当前责任方」一行（申请端可关，避免打扰） */
  showResponsible?: boolean;
  /** 卡片外层样式覆写 */
  style?: CSSProperties;
}

function fmtTime(v?: string | null): string {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/**
 * 入驻 / 升级进度条（五步链路）。
 *
 * 纯展示组件：数据全部来自 `computeProgress()`（双端同构），不发起任何请求。
 * 步骤状态（DONE/ACTIVE/PENDING/FAILED）由服务端依据 status / settleStatus 计算得出，
 * 前端零逻辑，杜绝「同一状态两端进度不一致」。
 */
export function UpgradeProgressTracker({ progress, showResponsible = true, style }: UpgradeProgressTrackerProps) {
  const steps = progress.steps ?? [];
  const phaseColor =
    progress.phase === 'SUCCESS'
      ? BRAND.ok
      : progress.phase === 'FAILED'
        ? BRAND.bad
        : progress.phase === 'CANCELLED'
          ? BRAND.muted
          : BRAND.red;

  return (
    <div
      style={{
        borderRadius: 12,
        border: `1px solid ${BRAND.border}`,
        background: BRAND.bg,
        padding: '14px 16px',
        ...style,
      }}
    >
      {/* 头部：百分比 + 相位 + 责任方 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
        <div
          style={{
            position: 'relative',
            width: 46,
            height: 46,
            borderRadius: '50%',
            flexShrink: 0,
            background: '#fff',
            border: `4px solid ${phaseColor}`,
          }}
        >
          <span
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 12.5,
              fontWeight: 700,
              color: phaseColor,
            }}
          >
            {progress.percent}%
          </span>
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: BRAND.ink1 }}>
            状态：{phaseText(progress.phase)}
          </div>
          {showResponsible && (
            <div style={{ fontSize: 12, color: BRAND.ink3, marginTop: 2 }}>
              当前处理方：
              <span style={{ color: phaseColor, fontWeight: 600 }}>{responsibleLabel(progress.responsible)}</span>
            </div>
          )}
        </div>
      </div>

      {/* 五步链路 */}
      <div style={{ display: 'flex', alignItems: 'flex-start' }}>
        {steps.map((s, i) => {
          const c = stepStateColor(s.state);
          const isLast = i === steps.length - 1;
          const connectorDone = s.state === 'DONE';
          const nodeDone = s.state === 'DONE';
          const nodeFailed = s.state === 'FAILED';
          return (
            <div key={s.stage} style={{ flex: 1, display: 'flex', alignItems: 'flex-start' }}>
              {/* 节点 + 文本 */}
              <div style={{ flexShrink: 0, width: 56, textAlign: 'center' }}>
                <div
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: '50%',
                    margin: '0 auto',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 13,
                    fontWeight: 700,
                    color: nodeDone || nodeFailed ? '#fff' : c.fg,
                    background: nodeDone ? BRAND.ok : nodeFailed ? BRAND.bad : c.bg,
                    border: `2px solid ${nodeDone ? BRAND.ok : nodeFailed ? BRAND.bad : c.fg}`,
                  }}
                >
                  {nodeDone ? '✓' : nodeFailed ? '✕' : s.step}
                </div>
                <div style={{ fontSize: 12, fontWeight: 600, color: BRAND.ink1, marginTop: 5 }}>
                  {STAGE_LABEL[s.stage] ?? s.stage}
                </div>
                <div style={{ fontSize: 11, color: c.fg, marginTop: 1 }}>{stepStateText(s.state)}</div>
                <div style={{ fontSize: 10.5, color: BRAND.ink3, marginTop: 2, minHeight: 14 }}>
                  {s.at ? fmtTime(s.at) : ''}
                </div>
              </div>
              {/* 连接线 */}
              {!isLast && (
                <div
                  style={{
                    flex: 1,
                    height: 2,
                    marginTop: 14,
                    background: connectorDone ? BRAND.ok : BRAND.borderSoft,
                  }}
                />
              )}
            </div>
          );
        })}
      </div>

      {/* SLA 超时提示 */}
      {steps.some((s) => s.overdue) && (
        <div
          style={{
            marginTop: 12,
            fontSize: 12,
            color: BRAND.bad,
            background: BRAND.badBg,
            borderRadius: 8,
            padding: '6px 10px',
          }}
        >
          存在已超时的处理环节，系统已升级提醒处理方
        </div>
      )}
    </div>
  );
}
