/**
 * 「主体资质材料」↔「身份认证资料」共用的证件影像框（唯一真源）。
 *
 * 2026-11-12 定稿：两个板块的「身份证 · 人像面 / 国徽面」显示区域统一为
 *  - 固定 16:10 宽高比（aspect-ratio），不再用写死高度或近正方形；
 *  - 空态：虚线大框，居中「标签 + 选择上传」，整块即上传入口；
 *  - 有图：图片铺满框，鼠标悬停浮出「预览 / 替换 / 删除」三个操作按钮；
 *  - 只读查看态仍可预览，但不出替换 / 删除（避免改了却不落库）。
 *
 * 🔴 共享包 UI 一律内联 style：web（Tailwind）与 admin（antd）从 src 直接打包，
 *    不得依赖宿主工具类；上传通道、预览弹层、i18n 文案均由宿主注入。
 */
import { useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';

export const CERT_PHOTO_RATIO = '16 / 10';
export const CERT_PHOTO_MAX_WIDTH = 248;

export interface CertPhotoBoxProps {
  /** 展示标签，如「身份证 · 人像面」 */
  label: string;
  url: string;
  side: 'front' | 'back';
  /** 选择文件（宿主负责上传到 /api/assets/upload 后回写 url） */
  onPick: (file: File) => void;
  onRemove: () => void;
  /** 宿主已有预览弹层时注入；不传则由组件内置弹层接管（四个落点零额外代码） */
  onPreview?: (url: string) => void;
  busy?: boolean;
  /** 只读查看态：有图时仅显示「预览」 */
  readOnly?: boolean;
  /** i18n 注入；不传则用中文兜底 */
  tr?: (key: string, fallback: string) => string;
  maxWidth?: number;
  /**
   * 容器 data-testid，默认 `cert-area-${side}`。
   * 🔴 按钮 / actions 容器命名固定为 `cert-actions-${side}`、
   *    `cert-{preview,replace,remove}-${side}`，与账户详情历史验收脚本口径一致，
   *    四个落点（web 表单 / web 账户详情 / 运营端表单 / 运营端账户详情）不漂移。
   */
  testId?: string;
}

const btn: CSSProperties = {
  padding: '4px 10px', borderRadius: 6, border: 'none',
  background: 'rgba(255,255,255,0.94)', color: '#2a2118',
  fontSize: 12.5, cursor: 'pointer', whiteSpace: 'nowrap',
};

export function CertPhotoBox({
  label, url, side, onPick, onRemove, onPreview,
  busy = false, readOnly = false, tr, maxWidth, testId,
}: CertPhotoBoxProps) {
  const t = tr ?? ((_key: string, fallback: string) => fallback);
  const [hovered, setHovered] = useState(false);
  const [selfPreview, setSelfPreview] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const prefix = testId ?? `cert-area-${side}`;
  const actionId = (key: string) => `cert-${key}-${side}`;
  const pick = () => { if (!busy && !readOnly) inputRef.current?.click(); };
  const preview = (u: string) => {
    if (onPreview) onPreview(u);
    else setSelfPreview(true);
  };

  const shell: CSSProperties = {
    position: 'relative',
    width: '100%',
    maxWidth: maxWidth ?? CERT_PHOTO_MAX_WIDTH,
    aspectRatio: CERT_PHOTO_RATIO,
    boxSizing: 'border-box',
    margin: '0 auto',
    borderRadius: 8,
    border: url ? '1px solid rgba(74,60,42,0.18)' : '1px dashed rgba(74,60,42,0.28)',
    background: url ? '#fff' : '#f4f1ec',
    overflow: 'hidden',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    cursor: busy ? 'progress' : 'pointer',
  };

  const actions = [
    { key: 'preview', text: t('common:member.photoPreview', '预览'), run: () => preview(url) },
    ...(readOnly ? [] : [
      { key: 'replace', text: t('common:member.photoReplace', '替换'), run: pick },
      { key: 'remove', text: t('common:member.photoRemove', '删除'), run: onRemove },
    ]),
  ];

  return (
    <div
      data-testid={prefix}
      data-ratio={CERT_PHOTO_RATIO}
      data-side={side}
      data-has-image={url ? '1' : '0'}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={() => { if (!url) pick(); else preview(url); }}
      style={shell}
    >
      {selfPreview && url && createPortal(
        <div
          data-testid={`${prefix}-preview-modal`}
          role="dialog"
          aria-modal="true"
          onClick={() => setSelfPreview(false)}
          style={{
            position: 'fixed', inset: 0, zIndex: 120, display: 'flex',
            alignItems: 'center', justifyContent: 'center',
            background: 'rgba(30,24,16,0.68)', padding: 24,
          }}
        >
          <div style={{ position: 'relative', maxWidth: '90vw' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ fontSize: 13, color: '#fff', marginBottom: 8 }}>{label}</div>
            <img src={url} alt={label} style={{ maxHeight: '78vh', maxWidth: '90vw', borderRadius: 10, background: '#fff' }} />
            <button
              type="button"
              data-testid={`${prefix}-preview-close`}
              onClick={() => setSelfPreview(false)}
              style={{
                position: 'absolute', top: -12, right: -12, width: 28, height: 28,
                borderRadius: '50%', border: 'none', background: '#fff',
                color: '#2a2118', cursor: 'pointer',
              }}
            >
              ×
            </button>
          </div>
        </div>,
        document.body,
      )}
      {url ? (
        <img
          src={url}
          alt={label}
          data-testid={`${prefix}-image`}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain' }}
        />
      ) : (
        <div style={{ textAlign: 'center', pointerEvents: 'none' }}>
          <div style={{ fontSize: 12.5, fontWeight: 500, color: '#6e5f4a' }}>{label}</div>
          <div style={{ fontSize: 12.5, marginTop: 4, color: '#D24830' }}>
            {busy ? t('common:member.photoBusy', '上传中…') : readOnly ? t('common:member.notUploaded', '未上传') : t('common:member.chooseUpload', '选择上传')}
          </div>
        </div>
      )}

      {url && (
        <div
          data-testid={`cert-actions-${side}`}
          style={{
            position: 'absolute', left: 0, right: 0, bottom: 0,
            display: 'flex', justifyContent: 'center', gap: 6, padding: '10px 4px 6px',
            background: 'linear-gradient(transparent, rgba(30,24,16,0.68))',
            opacity: hovered ? 1 : 0, pointerEvents: hovered ? 'auto' : 'none',
            transition: 'opacity .15s ease', zIndex: 1,
          }}
        >
          {actions.map((a) => (
            <button
              key={a.key}
              type="button"
              data-testid={actionId(a.key)}
              onClick={(e) => { e.stopPropagation(); a.run(); }}
              style={btn}
            >
              {a.text}
            </button>
          ))}
        </div>
      )}

      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        disabled={busy || readOnly}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onPick(f);
          e.target.value = '';
        }}
        style={{ display: 'none' }}
      />
    </div>
  );
}
