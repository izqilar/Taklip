/**
 * 图库卡片操作按钮图标（单一真值，web 与运营端共用）。
 *
 * 需求：web 端用户图库与运营端「用户 / 服务商 / 代理商 / 总台」四视角图库的卡片按钮
 * 图标必须完全统一、无差异。故把图标收敛到 @h5design/ui，两端一律从此导入，
 * 杜绝「web 内联 SVG / admin antd 图标」两套来源造成的观感差异。
 *
 * 规格：14×14、1.6 描边、currentColor、圆头圆角（与既有按钮视觉一致）。
 */
import type { CSSProperties } from 'react';

const SIZE = 14;
const STROKE = 1.6;

export interface GalleryIconProps {
  size?: number;
  strokeWidth?: number;
  style?: CSSProperties;
}

function base(size?: number, strokeWidth?: number, style?: CSSProperties) {
  return {
    width: size ?? SIZE,
    height: size ?? SIZE,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: strokeWidth ?? STROKE,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    style,
  };
}

/** 预览 */
export function GalleryEyeIcon({ size, strokeWidth, style }: GalleryIconProps) {
  return (
    <svg {...base(size, strokeWidth, style)}>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

/** 裁剪 */
export function GalleryCropIcon({ size, strokeWidth, style }: GalleryIconProps) {
  return (
    <svg {...base(size, strokeWidth, style)}>
      <circle cx="6" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <line x1="20" y1="4" x2="8.12" y2="15.88" />
      <line x1="14.47" y1="14.48" x2="20" y2="20" />
      <line x1="8.12" y1="8.12" x2="12" y2="12" />
    </svg>
  );
}

/** 删除 */
export function GalleryTrashIcon({ size, strokeWidth, style }: GalleryIconProps) {
  return (
    <svg {...base(size, strokeWidth, style)}>
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6M14 11v6" />
      <path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2" />
    </svg>
  );
}

/** 分享 */
export function GalleryShareIcon({ size, strokeWidth, style }: GalleryIconProps) {
  return (
    <svg {...base(size, strokeWidth, style)}>
      <circle cx="18" cy="5" r="2.5" />
      <circle cx="6" cy="12" r="2.5" />
      <circle cx="18" cy="19" r="2.5" />
      <line x1="8.1" y1="10.8" x2="15.9" y2="6.2" />
      <line x1="8.1" y1="13.2" x2="15.9" y2="17.8" />
    </svg>
  );
}
