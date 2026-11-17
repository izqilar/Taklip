/**
 * 「身份认证资料」联动提示条（唯一展示出口）。
 *
 * web 端与运营端四视角都渲染同一个组件，因此错误文案、配色、图标、
 * role="alert"、data-testid 契约完全一致；宿主页面禁止再各写一条 message/alert。
 * 全部内联 style：共享包不依赖宿主的 Tailwind 扫描 / antd 主题。
 */
import type { CSSProperties, ReactNode } from 'react';
import type { IdentityCertNotice as Notice } from '@h5design/qualification';

export interface IdentityCertNoticeProps {
  notice: Notice | null;
  onDismiss?: () => void;
}

const shell = (kind: 'error' | 'info'): CSSProperties => ({
  display: 'flex',
  alignItems: 'flex-start',
  gap: 8,
  boxSizing: 'border-box',
  width: '100%',
  margin: '8px 0 0',
  padding: '9px 12px',
  borderRadius: 8,
  border: `1px solid ${kind === 'error' ? '#e3b0ae' : '#cfd9c4'}`,
  background: kind === 'error' ? '#fff3f1' : '#f3f8ee',
  color: kind === 'error' ? '#8f1d24' : '#3c5a2c',
  fontSize: 12.5,
  lineHeight: 1.6,
});

export function IdentityCertNotice({ notice, onDismiss }: IdentityCertNoticeProps) {
  if (!notice) return null;
  const icon: ReactNode = notice.kind === 'error' ? '⚠' : 'ⓘ';
  return (
    <div
      data-testid="identity-cert-notice"
      data-kind={notice.kind}
      data-seq={notice.seq}
      role="alert"
      aria-live="assertive"
      style={shell(notice.kind)}
    >
      <span aria-hidden style={{ flexShrink: 0, fontSize: 14, lineHeight: '20px' }}>{icon}</span>
      <span data-testid="identity-cert-notice-text" style={{ flex: 1, minWidth: 0, wordBreak: 'break-word' }}>
        {notice.text}
      </span>
      {onDismiss && (
        <button
          type="button"
          data-testid="identity-cert-notice-dismiss"
          aria-label="关闭提示"
          onClick={onDismiss}
          style={{
            flexShrink: 0, border: 'none', background: 'transparent', cursor: 'pointer',
            color: 'inherit', fontSize: 14, lineHeight: '20px', padding: 0,
          }}
        >
          ×
        </button>
      )}
    </div>
  );
}
