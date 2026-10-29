import type { FlowTone } from '@h5design/flow-core';

/**
 * 流转模块可视化色板（T31 —— 文档 §19 前端可视化）。
 *
 * 与 qualification-ui 同约束：本包被 web / admin 两个 Vite 应用从 `src` 直接打包，
 * **不得依赖宿主 Tailwind**，所有样式一律内联，避免 content 扫描不到导致样式丢失。
 * 颜色语义只分 tone，具体色值集中在此处，保证双端同源、暗/亮主题可通过 CSS 变量覆盖。
 */
export const TONE_COLOR: Record<FlowTone, { fg: string; bg: string; border: string }> = {
  neutral: { fg: '#6e5f4a', bg: 'rgba(110,95,74,0.12)', border: 'rgba(110,95,74,0.28)' },
  info: { fg: '#24478f', bg: 'rgba(43,88,192,0.12)', border: 'rgba(43,88,192,0.28)' },
  success: { fg: '#0f5a4e', bg: 'rgba(29,122,107,0.12)', border: 'rgba(29,122,107,0.28)' },
  warning: { fg: '#7a4d07', bg: 'rgba(183,122,22,0.14)', border: 'rgba(183,122,22,0.30)' },
  danger: { fg: '#8f1d24', bg: 'rgba(192,43,51,0.12)', border: 'rgba(192,43,51,0.30)' },
};

export const NEUTRAL = {
  ink1: '#2a2118',
  ink2: '#4c4236',
  ink3: '#6e5f4a',
  border: 'rgba(74,60,42,0.14)',
  borderSoft: 'rgba(74,60,42,0.08)',
  bg: '#fffefb',
  bgSoft: '#faf7f1',
  brand: '#D24830',
} as const;

export function toneColor(tone: FlowTone) {
  return TONE_COLOR[tone] ?? TONE_COLOR.neutral;
}
