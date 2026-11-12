import { useState, useRef, useCallback, useMemo, useEffect, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import gsap from 'gsap';
import Konva from 'konva';
import type {
  Element,
  TextElement,
  ImageElement,
  ImageClip,
  RectElement,
  CircleElement,
  StarElement,
  TriangleElement,
  LineElement,
  ArrowElement,
  EllipseElement,
  PolygonElement,
  VideoElement,
  ButtonElement,
  CalendarElement,
  GalleryElement,
  PuzzleElement,
  CountdownElement,
  MapNavElement,
  MessageBoardElement,
  TimelineElement,
  LikeElement,
  WidgetElement,
  AnimationConfig,
  SingleAnimationConfig,
  CornerRadius,
  AnimationCategory,
} from '@h5design/core';
import {
  normalizeCornerRadius,
  getFontCatalog,
  subscribeFontCatalog,
  getFontMeta,
  isUyghurText,
  type FontMeta,
  isFillShape,
  isStrokeOnlyShape,
  getFillType,
  normalizeGradient,
  normalizePattern,
  normalizeBlendMode,
  gradientFromSolid,
  patternFromSolid,
  GUEST_FIELD_DEFS,
  getGuestFieldDef,
  type FillType,
  type GradientFill,
  type PatternFill,
  type VideoFill,
  type BlendMode,
} from '@h5design/core';
import { useEditorStore, useSelectedElement } from '../../store/editorStore';
import { services } from '../../services';
import { usePlaceholderRegistry, placeholderLabel, placeholderDefault } from '../../placeholderRegistry';
import { validateImageFile, readImageDimensions } from '../../utils/image';
import ImageCropDialog from './ImageCropDialog';
import { getElementRegistration } from '../../elements/registry';
import { FillTypeBar, GradientEditor, PatternEditor, ImageFillEditor, VideoFillEditor, BlendFillEditor, ensureFillConfig } from './FillPaint';
import ColorField, { CheckerBackground } from '../UI/ColorField';
import CollapsibleSection from '../UI/CollapsibleSection';
import SliderField from '../UI/SliderField';
import AnimationPickerDialog from './AnimationPickerDialog';
import { findAnimationDef } from '../../animations/registry';
import { playSingleAnimation } from '../../animations/presets';
import { playAnimationsOnNode } from '../../animations/konvaPlayer';
import PropertyCalendar from '../../elements/calendar/PropertyCalendar';
import PropertyGallery from '../../elements/gallery/PropertyGallery';
import PropertyPuzzle from '../../elements/puzzle/PropertyPuzzle';
import PropertyCountdown from '../../elements/countdown/PropertyCountdown';
import PropertyMapNav from '../../elements/mapNav/PropertyMapNav';
import PropertyMessageBoard from '../../elements/messageBoard/PropertyMessageBoard';
import PropertyTimeline from '../../elements/timeline/PropertyTimeline';
import PropertyLike from '../../elements/like/PropertyLike';
import PropertyWidget from '../../elements/widget/PropertyWidget';

function getNestedValue(obj: unknown, path: string): unknown {
  const keys = path.split('.');
  let current: unknown = obj;
  for (const key of keys) {
    if (current == null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

const DEFAULT_ANIMATION: AnimationConfig = {
  enter: 'none',
  enterDuration: 0.6,
  enterDelay: 0,
  enterEasing: 'ease',
  loop: 'none',
  loopDuration: 2,
  loopEasing: 'ease',
};

/** 把可能是单个对象的 animation 字段统一归一化为数组 */
function normalizeAnimations(config?: AnimationConfig): SingleAnimationConfig[] {
  if (!config || !config.animation) return [];
  const anim = config.animation;
  return Array.isArray(anim) ? anim : [anim];
}

/* ───────── 通用小控件 ───────── */

function ToggleButton({ active, onClick, title, children }: { active: boolean; onClick: () => void; title: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={`flex h-8 flex-1 items-center justify-center rounded border text-sm transition ${
        active
          ? 'border-blue-500 bg-blue-50 text-blue-600'
          : 'border-gray-200 bg-white text-gray-600 hover:border-blue-300 hover:text-blue-500'
      }`}
    >
      {children}
    </button>
  );
}

function NumberField({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  onCommit,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (v: number) => void;
  onCommit?: () => void;
}) {
  return (
    <div className="flex items-center gap-3">
      <label className="w-20 shrink-0 text-sm text-gray-700">{label}</label>
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={Number.isFinite(value) ? value : 0}
        onChange={(e) => onChange(Number(e.target.value))}
        onBlur={onCommit}
        className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 outline-none focus:border-blue-400"
      />
    </div>
  );
}

function SwitchField({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-sm text-gray-700">{label}</span>
      <button
        type="button"
        onClick={() => onChange(!checked)}
        className={`relative h-5 w-9 rounded-full transition ${checked ? 'bg-blue-500' : 'bg-gray-300'}`}
      >
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition ${checked ? 'left-[18px]' : 'left-0.5'}`} />
      </button>
    </div>
  );
}

function AlignToolbar({ align, onChange }: { align: string; onChange: (v: string) => void }) {
  const { t } = useTranslation(['editor']);
  const opts = [
    { v: 'left', title: t('editor:align.left') },
    { v: 'center', title: t('editor:align.center') },
    { v: 'right', title: t('editor:align.right') },
    { v: 'justify', title: t('editor:align.justify') },
    { v: 'justify-all', title: t('editor:align.justifyAll') },
  ];
  return (
    <div className="flex gap-1">
      {opts.map((opt) => (
        <ToggleButton key={opt.v} active={align === opt.v} title={opt.title} onClick={() => onChange(opt.v)}>
          <svg viewBox="0 0 24 24" fill="currentColor" className="h-4 w-4">
            {opt.v === 'left' && <path d="M4 6h16v2H4zm0 5h10v2H4zm0 5h16v2H4z" />}
            {opt.v === 'center' && <path d="M4 6h16v2H4zm3 5h10v2H7zm-3 5h16v2H4z" />}
            {opt.v === 'right' && <path d="M4 6h16v2H4zm6 5h10v2H10zm-6 5h16v2H4z" />}
            {/* 两端对齐：各行宽度一致（末行除外） */}
            {opt.v === 'justify' && <path d="M4 6h16v2H4zm0 5h16v2H4zm0 5h16v2H4z" />}
            {/* 分散对齐：所有行（含末行）都拉伸到左右边界 */}
            {opt.v === 'justify-all' && (
              <path d="M3 4h1.5v16H3zm16.5 0H21v16h-1.5zM6 6h12v2H6zm0 5h12v2H6zm0 5h12v2H6z" />
            )}
          </svg>
        </ToggleButton>
      ))}
    </div>
  );
}

function VerticalAlignToolbar({ align, onChange }: { align: string; onChange: (v: string) => void }) {
  const { t } = useTranslation(['editor']);
  const opts = [
    { v: 'top', title: t('editor:verticalAlign.top') },
    { v: 'middle', title: t('editor:verticalAlign.middle') },
    { v: 'bottom', title: t('editor:verticalAlign.bottom') },
  ];
  return (
    <div className="flex gap-1">
      {opts.map((opt) => (
        <ToggleButton key={opt.v} active={align === opt.v} title={opt.title} onClick={() => onChange(opt.v)}>
          <svg viewBox="0 0 24 24" fill="currentColor" className="h-4 w-4">
            {opt.v === 'top' && <path d="M4 4h16v2H4zm4 5h8v2H8zm-4 5h16v2H4z" />}
            {opt.v === 'middle' && <path d="M4 11h16v2H4zm-4-5h16v2H4zm0 10h16v2H4z" />}
            {opt.v === 'bottom' && <path d="M4 4h16v2H4zm-4 5h8v2H0zm4 5h16v2H4z" />}
          </svg>
        </ToggleButton>
      ))}
    </div>
  );
}

function LayerToolbar({
  onTop,
  onBottom,
  onUp,
  onDown,
}: {
  onTop: () => void;
  onBottom: () => void;
  onUp: () => void;
  onDown: () => void;
}) {
  const btnClass =
    'flex h-8 flex-1 items-center justify-center rounded border border-gray-200 bg-white text-gray-600 hover:border-blue-300 hover:text-blue-500';
  return (
    <div className="flex gap-1">
      <button type="button" onClick={onTop} className={btnClass} title="置顶">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
          <rect x="8" y="8" width="8" height="8" rx="2" />
          <path d="M4 10a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2" />
          <path d="M14 20a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2" />
        </svg>
      </button>
      <button type="button" onClick={onUp} className={btnClass} title="上移一层">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
          <path d="M12 12V2" />
          <path d="M2 17.002a1 1 0 00.58.91l8.6 3.91a2 2 0 001.65 0l8.58-3.9a1 1 0 00.59-.92" />
          <path d="M7.674 8.774 2.58 11.09a1 1 0 000 1.822l8.6 3.91a2 2 0 001.65 0l8.58-3.9a1 1 0 00.59-.92 1 1 0 00-.59-.922l-5.078-2.308" />
          <path d="m9 5 3-3 3 3" />
        </svg>
      </button>
      <button type="button" onClick={onDown} className={btnClass} title="下移一层">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
          <path d="M12 7v15" />
          <path d="M2 12a1 1 0 00.58.91l5.093 2.316" />
          <path d="M22 12a1 1 0 01-.59.92l-5.077 2.308" />
          <path d="M8 10.37 2.6 7.91a1 1 0 010-1.831l8.57-3.9a2 2 0 011.66.001l8.59 3.91a1 1 0 010 1.831l-5.392 2.45" />
          <path d="m9 19 3 3 3-3" />
        </svg>
      </button>
      <button type="button" onClick={onBottom} className={btnClass} title="置底">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
          <rect x="14" y="14" width="8" height="8" rx="2" />
          <rect x="2" y="2" width="8" height="8" rx="2" />
          <path d="M7 14v1a2 2 0 0 0 2 2h1" />
          <path d="M14 7h1a2 2 0 0 1 2 2v1" />
        </svg>
      </button>
    </div>
  );
}

function AlignDistributeToolbar() {
  const { t } = useTranslation(['editor']);
  const [mode, setMode] = useState<'selection' | 'pageEdge'>('selection');
  const selectedIds = useEditorStore((s) => s.selectedIds);
  const selectedId = useEditorStore((s) => s.selectedId);
  const selectedCount = selectedIds.length > 0 ? selectedIds.length : selectedId ? 1 : 0;
  const hasSelection = selectedCount > 0;
  const canDistribute = selectedCount >= 3;

  const store = useEditorStore.getState();
  const toPage = mode === 'pageEdge';

  const btnClass =
    'flex h-8 w-8 items-center justify-center rounded border border-gray-200 bg-white text-gray-600 hover:border-blue-300 hover:text-blue-500 disabled:cursor-not-allowed disabled:text-gray-300 disabled:hover:border-gray-200';

  const modeBtnClass = (active: boolean) =>
    `flex h-7 w-7 items-center justify-center rounded border text-xs transition ${
      active ? 'border-blue-500 bg-blue-50 text-blue-600' : 'border-gray-200 bg-white text-gray-600 hover:border-blue-300 hover:text-blue-500'
    }`;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <span className="text-xs text-gray-500">{t('editor:alignDistribute.modeLabel')}</span>
        <div className="flex gap-1">
          <button type="button" onClick={() => setMode('selection')} className={modeBtnClass(mode === 'selection')} title={t('editor:alignDistribute.selectionMode')}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
              <rect x="6" y="6" width="12" height="12" rx="2" />
              <rect x="2" y="2" width="12" height="12" rx="2" />
            </svg>
          </button>
          <button type="button" onClick={() => setMode('pageEdge')} className={modeBtnClass(mode === 'pageEdge')} title={t('editor:alignDistribute.pageEdgeMode')}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
              <path d="M12 4v4m0-4-3 3m3-3 3 3" />
              <path d="M4 12h4m-4 0 3-3m-3 3 3 3" />
              <path d="M16 12h4m-4 0 3-3m-3 3 3 3" />
              <path d="M12 16v4m0-4-3 3m3-3 3 3" />
            </svg>
          </button>
        </div>
      </div>

      <div className="flex gap-1">
        <button type="button" disabled={!hasSelection} onClick={() => { store.alignLeft(toPage); }} className={btnClass} title={t('editor:alignDistribute.left')}>
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect width="9" height="6" x="6" y="14" rx="2" />
            <rect width="16" height="6" x="6" y="4" rx="2" />
            <path d="M2 2v20" />
          </svg>
        </button>
        <button type="button" disabled={!hasSelection} onClick={() => { store.alignCenterX(toPage); }} className={btnClass} title={t('editor:alignDistribute.horizontalCenter')}>
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 2v20" />
            <path d="M8 10H4a2 2 0 0 1-2-2V6c0-1.1.9-2 2-2h4" />
            <path d="M16 10h4a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-4" />
            <path d="M8 20H7a2 2 0 0 1-2-2v-2c0-1.1.9-2 2-2h1" />
            <path d="M16 14h1a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2h-1" />
          </svg>
        </button>
        <button type="button" disabled={!hasSelection} onClick={() => { store.alignRight(toPage); }} className={btnClass} title={t('editor:alignDistribute.right')}>
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect width="16" height="6" x="2" y="4" rx="2" />
            <rect width="9" height="6" x="9" y="14" rx="2" />
            <path d="M22 22V2" />
          </svg>
        </button>
        <button type="button" disabled={!hasSelection} onClick={() => { store.mirrorHorizontal(toPage); }} className={btnClass} title={t('editor:alignDistribute.horizontalMirror')}>
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m3 7 5 5-5 5V7" />
            <path d="m21 7-5 5 5 5V7" />
            <path d="M12 20v2" />
            <path d="M12 14v2" />
            <path d="M12 8v2" />
            <path d="M12 2v2" />
          </svg>
        </button>
        <button type="button" disabled={!canDistribute} onClick={() => { store.distributeHorizontal(); }} className={btnClass} title={t('editor:alignDistribute.horizontalDistribute')}>
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect width="6" height="10" x="9" y="7" rx="2" />
            <path d="M4 22V2" />
            <path d="M20 22V2" />
          </svg>
        </button>
      </div>

      <div className="flex gap-1">
        <button type="button" disabled={!hasSelection} onClick={() => { store.alignTop(toPage); }} className={btnClass} title={t('editor:alignDistribute.top')}>
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect width="6" height="16" x="4" y="6" rx="2" />
            <rect width="6" height="9" x="14" y="6" rx="2" />
            <path d="M22 2H2" />
          </svg>
        </button>
        <button type="button" disabled={!hasSelection} onClick={() => { store.alignCenterY(toPage); }} className={btnClass} title={t('editor:alignDistribute.verticalCenter')}>
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2 12h20" />
            <path d="M10 16v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4" />
            <path d="M10 8V4a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v4" />
            <path d="M20 16v1a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2v-1" />
            <path d="M14 8V7c0-1.1.9-2 2-2h2a2 2 0 0 1 2 2v1" />
          </svg>
        </button>
        <button type="button" disabled={!hasSelection} onClick={() => { store.alignBottom(toPage); }} className={btnClass} title={t('editor:alignDistribute.bottom')}>
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect width="6" height="16" x="4" y="2" rx="2" />
            <rect width="6" height="9" x="14" y="9" rx="2" />
            <path d="M22 22H2" />
          </svg>
        </button>
        <button type="button" disabled={!hasSelection} onClick={() => { store.mirrorVertical(toPage); }} className={btnClass} title={t('editor:alignDistribute.verticalMirror')}>
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m17 3-5 5-5-5h10" />
            <path d="m17 21-5-5-5 5h10" />
            <path d="M4 12H2" />
            <path d="M10 12H8" />
            <path d="M16 12h-2" />
            <path d="M22 12h-2" />
          </svg>
        </button>
        <button type="button" disabled={!canDistribute} onClick={() => { store.distributeVertical(); }} className={btnClass} title={t('editor:alignDistribute.verticalDistribute')}>
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect width="10" height="6" x="7" y="9" rx="2" />
            <path d="M22 20H2" />
            <path d="M22 4H2" />
          </svg>
        </button>
      </div>
    </div>
  );
}

/* ───────── Section 图标 ───────── */

function SectionTitle({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 text-gray-500">
        {children}
      </svg>
      {title}
    </>
  );
}

const ICON_TRANSFORM = <path d="M5 9 2 12l3 3M9 5l3-3 3 3M15 19l-3 3-3-3M19 9l3 3-3 3M2 12h20M12 2v20" />;
const ICON_FILL = <path d="M19 11 9 1 8 2 2 8l10 10a6 6 0 0 0 8.5-8.5zM5 9 9 5" />;
const ICON_STROKE = <path d="M4 20 20 4M4 20l-1 3 3-1" />;
const ICON_TEXT = <path d="M4 6h16M12 6v12M9 18h6" />;
const ICON_SPECIFIC = <path d="M4 6h10M18 6h2M4 12h2M10 12h10M4 18h12M18 18h2" />;
const ICON_BORDER = <path d="M4 4h16v16H4zM8 8h8v8H8z" />;
const ICON_EFFECTS = <path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18" />;
/** 批量请柬变量绑定：花括号占位符语义 */
const ICON_VARIABLE = <path d="M8 3H7a2 2 0 0 0-2 2v4a2 2 0 0 1-2 2 2 2 0 0 1 2 2v4a2 2 0 0 0 2 2h1M16 3h1a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2 2 2 0 0 0-2 2v4a2 2 0 0 1-2 2h-1" />;
/** 图层名：层叠语义 */
const ICON_LAYER = <><path d="M12 2 2 7l10 5 10-5-10-5z" /><path d="M2 17l10 5 10-5" /><path d="M2 12l10 5 10-5" /></>;

function SectionBody({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-col gap-3">{children}</div>;
}

/* ───────── 图层名 Layer name ─────────
 * 图层名单独成组、置于「变换」上方：图层名是元素的标识，与几何变换（X/Y/宽高/旋转/透明度）
 * 语义不同，独立分组更清晰。占位符绑定（含「设为占位符」开关）统一归入下方「占位符绑定」组，
 * 本组不再重复提供绑定开关。 */

function LayerNameSection({ el, update }: { el: Element; update: (patch: Partial<Element>) => void }) {
  const { t } = useTranslation(['editor']);
  return (
    <CollapsibleSection
      title={<SectionTitle title={t('editor:section.layer')}>{ICON_LAYER}</SectionTitle>}
      defaultOpen
    >
      <SectionBody>
        <div className="flex items-center gap-3">
          <label className="w-20 shrink-0 text-sm text-gray-700">{t('editor:property.name')}</label>
          <input
            type="text"
            value={el.name || ''}
            onChange={(e) => {
              const nextName = e.target.value;
              // 改名只同步 binding.name（key 冻结），保证已建映射不断（S2）
              update(
                el.binding?.key
                  ? { name: nextName, binding: { ...el.binding, name: nextName } }
                  : { name: nextName },
              );
            }}
            placeholder={t('editor:property.name')}
            className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 outline-none focus:border-blue-400"
          />
        </div>
      </SectionBody>
    </CollapsibleSection>
  );
}

/* ───────── 变换 Transform ───────── */

function TransformSection({ el, update, commit }: { el: Element; update: (patch: Partial<Element>) => void; commit: () => void }) {
  const { t } = useTranslation(['editor']);
  return (
    <CollapsibleSection
      title={<SectionTitle title={t('editor:section.transform')}>{ICON_TRANSFORM}</SectionTitle>}
      defaultOpen
    >
      <SectionBody>
        <NumberField label="X" value={el.x} onChange={(v) => update({ x: v })} onCommit={commit} />
        <NumberField label="Y" value={el.y} onChange={(v) => update({ y: v })} onCommit={commit} />
        <NumberField label={t('editor:property.width')} value={el.width} min={1} onChange={(v) => update({ width: v })} onCommit={commit} />
        <NumberField label={t('editor:property.height')} value={el.height} min={1} onChange={(v) => update({ height: v })} onCommit={commit} />
        <SliderField label={t('editor:property.rotation')} value={el.rotation} min={0} max={360} step={1} onChange={(v) => update({ rotation: v })} onCommit={commit} />
        <SliderField label={t('editor:property.opacity')} value={Math.round((typeof el.opacity === 'number' ? el.opacity : 1) * 100)} min={0} max={100} step={1} onChange={(v) => update({ opacity: v / 100 })} onCommit={commit} />
      </SectionBody>
    </CollapsibleSection>
  );
}

/* ───────── 镜像下四角映射 ─────────
 * 元素经 flipX/flipY 后，渲染端对整个包围盒做 `scaleX(-1)/scaleY(-1)`，于是数据空间的
 * 圆角与对象上「真实可见」的圆角位置互换。属性面板里若仍按数据空间写四角，就会出现
 * 「调左上角、实际改的是对象可见的右上角」的错位。
 *
 * 这里把「面板里用户看到并操作的视觉角（visual）」换算回「应当写入的数据角（data）」：
 * 面板滑块的标签始终表示视觉位置，写回时落到真正出现在该视觉位置的数据角，保证映射正确。
 */
function dataCornerForVisual(
  visual: keyof CornerRadius,
  flipX?: boolean,
  flipY?: boolean,
): keyof CornerRadius {
  let k = visual;
  if (flipX) {
    k = k === 'topLeft' ? 'topRight' : k === 'topRight' ? 'topLeft' : k === 'bottomLeft' ? 'bottomRight' : 'bottomLeft';
  }
  if (flipY) {
    k = k === 'topLeft' ? 'bottomLeft' : k === 'bottomLeft' ? 'topLeft' : k === 'topRight' ? 'bottomRight' : 'topRight';
  }
  return k;
}

/* ───────── 矩形圆角（四角独立调节） ───────── */
function RectCornerSection({ el, update, commit }: { el: RectElement; update: (patch: Partial<Element>) => void; commit: () => void }) {
  const { t } = useTranslation(['editor']);
  const [showPerCorner, setShowPerCorner] = useState(false);
  const cr = normalizeCornerRadius(el.cornerRadius ?? el.borderRadius);
  const setUniform = (v: number) => update({ cornerRadius: v, borderRadius: v });
  const setCorner = (key: keyof CornerRadius, v: number) => {
    const next: CornerRadius = { ...cr, [key]: v };
    update({ cornerRadius: next, borderRadius: next.topLeft });
  };
  const corners: { key: keyof CornerRadius; labelKey: string }[] = [
    { key: 'topLeft', labelKey: 'editor:property.cornerTopLeft' },
    { key: 'topRight', labelKey: 'editor:property.cornerTopRight' },
    { key: 'bottomRight', labelKey: 'editor:property.cornerBottomRight' },
    { key: 'bottomLeft', labelKey: 'editor:property.cornerBottomLeft' },
  ];
  return (
    <SectionBody>
      <SliderField
        label={t('editor:property.cornerRadius')}
        value={cr.topLeft}
        min={0}
        max={100}
        step={1}
        onChange={setUniform}
        onCommit={commit}
      />
      <button
        type="button"
        onClick={() => setShowPerCorner((s) => !s)}
        className="self-start rounded border border-gray-300 px-2 py-1 text-xs text-gray-600 transition hover:border-blue-300 hover:text-blue-500"
      >
        {showPerCorner ? t('editor:property.cornerPerCollapse') : t('editor:property.cornerPerExpand')}
      </button>
      {showPerCorner &&
        corners.map((c) => {
          // 镜像后：面板标签表示「视觉角」，写回落到真正出现在该视觉位置的数据角
          const dataKey = dataCornerForVisual(c.key, el.flipX, el.flipY);
          return (
            <SliderField
              key={c.key}
              label={t(c.labelKey)}
              value={cr[dataKey]}
              min={0}
              max={100}
              step={1}
              onChange={(v) => setCorner(dataKey, v)}
              onCommit={commit}
            />
          );
        })}
    </SectionBody>
  );
}

/* ───────── 填充 Fill ───────── */

function FillSection({ el, update, commit }: { el: Element; update: (patch: Partial<Element>) => void; commit: () => void }) {
  const { t } = useTranslation(['editor']);
  if (!('fill' in el)) return null;
  const isText = el.type === 'text';
  // 文本：「填充色」（Fill Color）；按钮：背景；其它形状：填充
  const label =
    isText ? t('editor:property.fillColor') : el.type === 'button' ? t('editor:property.background') : t('editor:property.fillShape');
  const textEl = el as TextElement;
  const outlineWidth = textEl.outlineWidth ?? 0;
  const outlineColor = textEl.outlineColor || '#000000';

  // 填充类型：缺省即 solid（历史数据零改动）。三类配置分别存放，切换只改 fillType。
  const fillType = getFillType(el);
  const switchFillType = (type: FillType) => {
    update({ fillType: type, ...ensureFillConfig(type, el) } as Partial<Element>);
    commit();
  };
  const setGradient = (g: GradientFill) => update({ gradientFill: g } as Partial<Element>);
  const setPattern = (p: PatternFill) => update({ patternFill: p } as Partial<Element>);
  const setVideo = (p: VideoFill) => update({ videoFill: p } as Partial<Element>);
  const setBlendMode = (m: BlendMode) => update({ blendMode: m } as Partial<Element>);

  return (
    <CollapsibleSection
      title={<SectionTitle title={isText ? t('editor:section.textOutlineFill') : t('editor:section.fill')}>{ICON_FILL}</SectionTitle>}
      defaultOpen
    >
      <SectionBody>
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <FillTypeBar value={fillType} onChange={switchFillType} />
          </div>
          {/* 非 solid 类型没有独立的「清除」入口：补一个「清除填充」按钮，将数据置为
              fill:'transparent' + fillType:'solid'（三端一致的无填充状态），
              修复「形状无法清除填充色」。solid 类型已有 ColorField 自带的清除按钮，不再重复。 */}
          {fillType !== 'solid' && (
            <button
              type="button"
              onClick={() => {
                update({ fill: 'transparent', fillType: 'solid' } as Partial<Element>);
                commit();
              }}
              data-testid="fill-clear"
              className="mt-0.5 shrink-0 rounded border border-gray-300 px-2 py-1.5 text-xs text-gray-700 transition hover:border-blue-300 hover:text-blue-500"
            >
              {t('editor:fill.clear', { defaultValue: '清除填充' })}
            </button>
          )}
        </div>

        {/* ① 单色：完全沿用既有取色/填充能力（ColorField 原路径，零改动） */}
        {fillType === 'solid' && (
          <ColorField label={label} value={(el as { fill: string }).fill} onChange={(v) => update({ fill: v })} onCommit={commit} />
        )}

        {/* ② 渐变：单色区域替换为渐变编辑器 */}
        {fillType === 'gradient' && (
          <GradientEditor
            value={normalizeGradient(el.gradientFill) ?? gradientFromSolid((el as { fill: string }).fill)}
            onChange={setGradient}
            onCommit={commit}
          />
        )}

        {/* ③ 图案：单色区域替换为图案填充组件 */}
        {fillType === 'pattern' && (
          <PatternEditor
            value={normalizePattern(el.patternFill) ?? patternFromSolid((el as { fill: string }).fill)}
            onChange={setPattern}
            onCommit={commit}
          />
        )}

        {/* ④ 图片：单色区域替换为图片填充组件 */}
        {fillType === 'image' && (
          <ImageFillEditor
            value={el.imageFill}
            onChange={(p) => update({ imageFill: p } as Partial<Element>)}
            onCommit={commit}
          />
        )}

        {/* ⑤ 视频：上传取首帧作为填充；渲染侧共用抓帧像素 */}
        {fillType === 'video' && (
          <VideoFillEditor
            value={el.videoFill}
            onChange={setVideo}
            onCommit={commit}
          />
        )}

        {/* ⑥ 混合模式：基底色（el.fill）+ 模式（el.blendMode）三元接入三端渲染 */}
        {fillType === 'blend' && (
          <BlendFillEditor
            color={(el as { fill: string }).fill}
            mode={normalizeBlendMode(el.blendMode)}
            onChangeColor={(v) => { update({ fill: v }); commit(); }}
            onChangeMode={setBlendMode}
            onCommit={commit}
          />
        )}

        {/* 填充透明度（仅填充形状：矩形/圆/椭圆/星/三角/多边形） */}
        {isFillShape(el.type) && (
          <SliderField
            label={t('editor:property.fillOpacity')}
            value={Math.round((typeof el.fillOpacity === 'number' ? el.fillOpacity : 1) * 100)}
            min={0}
            max={100}
            step={1}
            onChange={(v) => update({ fillOpacity: v / 100 })}
            onCommit={commit}
          />
        )}

        {/* 文本轮廓（仅 text）：「文本轮廓与填充」板块内的 轮廓色 / 粗细 / 线型 */}
        {isText && (
          <>
            <ColorField
              label={t('editor:component.outlineColor')}
              value={outlineColor}
              onChange={(v) => { update({ outlineColor: v, outlineWidth: outlineWidth > 0 ? outlineWidth : 1 }); }}
              onCommit={commit}
            />
            <SliderField
              label={t('editor:component.outlineWidth')}
              value={outlineWidth}
              min={0}
              max={20}
              /* 步长 0.1：滑块与数字输入框的上下调节按钮都按 0.1 增减 */
              step={0.1}
              onChange={(v) => update({ outlineWidth: v, ...(v > 0 && !textEl.outlineColor ? { outlineColor: '#000000' } : null) })}
              onCommit={commit}
            />
            <div className="flex items-center gap-3">
              <label className="w-20 shrink-0 text-sm text-gray-700">{t('editor:component.outlineStyle')}</label>
              <select
                value={textEl.outlineStyle || 'solid'}
                disabled={outlineWidth <= 0}
                onChange={(e) => { update({ outlineStyle: e.target.value as TextElement['outlineStyle'] }); commit(); }}
                className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 outline-none focus:border-blue-400 disabled:opacity-50"
              >
                <option value="solid">{t('editor:outlineStyle.solid')}</option>
                <option value="dashed">{t('editor:outlineStyle.dashed')}</option>
                <option value="dotted">{t('editor:outlineStyle.dotted')}</option>
              </select>
            </div>
          </>
        )}
      </SectionBody>
    </CollapsibleSection>
  );
}

/* ───────── 描边 Stroke ───────── */

function StrokeSection({ el, update, commit }: { el: Element; update: (patch: Partial<Element>) => void; commit: () => void }) {
  const { t } = useTranslation(['editor']);
  if (!('stroke' in el) && !('strokeWidth' in el)) return null;
  const stroke = (el as { stroke?: string }).stroke;
  const strokeWidth = (el as { strokeWidth?: number }).strokeWidth ?? 0;
  const hasLineStyle = 'lineStyle' in el;
  // 轮廓透明度只对「形状」有意义：填充形状（含轮廓）与仅描边的线/箭头
  const showStrokeOpacity = isFillShape(el.type) || isStrokeOnlyShape(el.type);
  return (
    <CollapsibleSection
      title={<SectionTitle title={t('editor:section.stroke')}>{ICON_STROKE}</SectionTitle>}
      defaultOpen
    >
      <SectionBody>
            <ColorField
              label={t('editor:component.strokeColor')}
              value={stroke ?? 'transparent'}
              onChange={(v) => {
                const next = v === 'transparent' ? undefined : v;
                update({ stroke: next, strokeWidth: next ? Math.max(1, (el as { strokeWidth?: number }).strokeWidth ?? 1) : 0 } as Partial<Element>);
              }}
              onCommit={commit}
            />
        <SliderField
          label={t('editor:component.strokeWidth')}
          value={strokeWidth}
          min={0}
          max={20}
          step={0.5}
          onChange={(v) => update({ strokeWidth: v, stroke: v > 0 ? ((el as { stroke?: string }).stroke || '#000000') : undefined } as Partial<Element>)}
          onCommit={commit}
        />
        {hasLineStyle && (
          <div className="flex items-center gap-3">
            <label className="w-20 shrink-0 text-sm text-gray-700">{t('editor:component.lineStyle')}</label>
            <select
              value={(el as { lineStyle?: string }).lineStyle || 'solid'}
              onChange={(e) => { update({ lineStyle: e.target.value as 'solid' | 'dashed' | 'dotted' }); commit(); }}
              className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 outline-none focus:border-blue-400"
            >
              <option value="solid">{t('editor:component.lineStyleSolid')}</option>
              <option value="dashed">{t('editor:component.lineStyleDashed')}</option>
              <option value="dotted">{t('editor:component.lineStyleDotted')}</option>
            </select>
          </div>
        )}
        {showStrokeOpacity && (
          <SliderField
            label={t('editor:property.strokeOpacity')}
            value={Math.round((typeof el.strokeOpacity === 'number' ? el.strokeOpacity : 1) * 100)}
            min={0}
            max={100}
            step={1}
            onChange={(v) => update({ strokeOpacity: v / 100 })}
            onCommit={commit}
          />
        )}
      </SectionBody>
    </CollapsibleSection>
  );
}

/* ───────── 文本 Text（仅 text） ───────── */

function TextSection({ el, update, commit }: { el: Element; update: (patch: Partial<Element>) => void; commit: () => void }) {
  const { t } = useTranslation(['editor']);
  // 字体目录是异步拉取的：订阅变更，字体回来后下拉自动补上（否则只会显示系统字体）
  const fontCatalog = useSyncExternalStore(subscribeFontCatalog, getFontCatalog, getFontCatalog);
  if (el.type !== 'text') return null;
  const textEl = el as TextElement;
  const currentStyle = textEl.fontStyle || 'normal';
  const isBold = currentStyle.includes('bold');
  const isItalic = currentStyle.includes('italic');

  const toggleBold = () => {
    let next = currentStyle;
    if (isBold && isItalic) next = 'italic';
    else if (isBold) next = 'normal';
    else if (isItalic) next = 'italic bold';
    else next = 'bold';
    update({ fontStyle: next as TextElement['fontStyle'] });
    commit();
  };
  const toggleItalic = () => {
    let next = currentStyle;
    if (isBold && isItalic) next = 'bold';
    else if (isItalic) next = 'normal';
    else if (isBold) next = 'italic bold';
    else next = 'italic';
    update({ fontStyle: next as TextElement['fontStyle'] });
    commit();
  };

  return (
    <CollapsibleSection
      title={<SectionTitle title={t('editor:section.text')}>{ICON_TEXT}</SectionTitle>}
      defaultOpen
    >
      <SectionBody>
        {/* 文本内容：resize-y 允许右下角拖拽调高。
            注意不能再加 flex-1 —— 父容器是 flex-col，flex-1 的 flex-basis:0% 会成为主轴
            （垂直方向）尺寸来源，拖拽写入的 inline height 会被完全覆盖，表现为「拖不动」。 */}
        <div className="flex flex-col gap-1">
          <label className="text-sm text-gray-700">{t('editor:property.content')}</label>
          <textarea
            value={textEl.text}
            onChange={(e) => update({ text: e.target.value })}
            onBlur={commit}
            rows={3}
            dir={textEl.direction === 'rtl' ? 'rtl' : 'ltr'}
            className="min-h-[64px] w-full resize-y rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 outline-none focus:border-blue-400"
          />
        </div>

        {/* 字体（系统字体 + 动态目录；付费字体标 🔒，仍可应用以试看效果） */}
        {(() => {
          const SYSTEM_FONTS = [
            { value: 'sans-serif', label: t('editor:font.default') },
            { value: 'serif', label: t('editor:font.serif') },
            { value: 'monospace', label: t('editor:font.monospace') },
            { value: 'Microsoft YaHei, PingFang SC, sans-serif', label: t('editor:font.heiTi') },
            { value: 'SimSun, Songti SC, serif', label: t('editor:font.songTi') },
            { value: 'KaiTi, STKaiti, serif', label: t('editor:font.kaiTi') },
          ];
          const curFam = textEl.fontFamily || 'sans-serif';
          const known = new Set<string>([
            ...SYSTEM_FONTS.map((f) => f.value),
            ...fontCatalog.map((f) => f.family),
          ]);
          return (
            <div className="flex items-center gap-3">
              <label className="w-20 shrink-0 text-sm text-gray-700">{t('editor:property.fontFamily')}</label>
              <select
                value={curFam}
                onChange={(e) => { update({ fontFamily: e.target.value }); commit(); }}
                className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 outline-none focus:border-blue-400"
              >
                {SYSTEM_FONTS.map((f) => (
                  <option key={f.value} value={f.value}>{f.label}</option>
                ))}
                {fontCatalog.map((f) => (
                  <option key={f.family} value={f.family}>
                    {f.displayName}{f.isPaid ? ' 🔒' : ''}
                  </option>
                ))}
                {!known.has(curFam) && <option value={curFam}>{curFam}</option>}
              </select>
            </div>
          );
        })()}

        {/* 维吾尔文覆盖警示：所选字体缺维吾尔字母时，文本会被确定性回退到内置补字字体；
            此处主动提示，引导用户改选完整覆盖字体，避免与设计稿字体不符 */}
        {(() => {
          const txt = textEl.text;
          if (!isUyghurText(txt)) return null;
          const curFam = textEl.fontFamily || 'sans-serif';
          const meta = getFontMeta(curFam);
          // 目录字体有明确覆盖信息且不覆盖 → 警示；系统字体/未知字体无 coverage 不提示
          if (!meta || !meta.coverage || meta.coverage.uyghur) return null;
          const missing = meta.coverage.missingUyghur
            .map((cp) => String.fromCodePoint(cp))
            .join(' ');
          return (
            <div className="mt-1 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-700">
              {t('editor:font.uyghurWarn', {
                defaultValue:
                  '当前字体缺少维吾尔文字形（缺：{{missing}}），将自动回退到内置补字字体以保证跨浏览器正确连字，可能与设计字体外观不一致。建议改用覆盖完整的字体（如 Noto Naskh Arabic / Amiri / UKIJ / Adobe Arabic Uyghur）。',
                missing,
              })}
            </div>
          );
        })()}

        {/* 字号 */}
        <SliderField label={t('editor:property.fontSize')} value={textEl.fontSize} min={8} max={200} step={1} onChange={(v) => update({ fontSize: v })} onCommit={commit} />

        {/* 样式 B/I/U/S */}
        <div className="flex gap-1">
          <ToggleButton active={isBold} title={t('editor:fontWeight.bold')} onClick={toggleBold}>
            <span className="font-bold">B</span>
          </ToggleButton>
          <ToggleButton active={isItalic} title={t('editor:fontStyle.italic')} onClick={toggleItalic}>
            <span className="italic">I</span>
          </ToggleButton>
          <ToggleButton
            active={textEl.textDecoration === 'underline'}
            title={t('editor:textDecoration.underline')}
            onClick={() => { update({ textDecoration: textEl.textDecoration === 'underline' ? 'none' : 'underline' }); commit(); }}
          >
            <span className="underline">U</span>
          </ToggleButton>
          <ToggleButton
            active={textEl.textDecoration === 'line-through'}
            title={t('editor:textDecoration.lineThrough')}
            onClick={() => { update({ textDecoration: textEl.textDecoration === 'line-through' ? 'none' : 'line-through' }); commit(); }}
          >
            <span className="line-through">S</span>
          </ToggleButton>
        </div>

        {/* 对齐 */}
        <div className="flex items-center gap-3">
          <label className="w-20 shrink-0 text-sm text-gray-700">{t('editor:property.align')}</label>
          <div className="min-w-0 flex-1">
            <AlignToolbar align={textEl.align} onChange={(v) => { update({ align: v as TextElement['align'] }); commit(); }} />
          </div>
        </div>
        <div className="flex items-center gap-3">
          <label className="w-20 shrink-0 text-sm text-gray-700">{t('editor:property.verticalAlign')}</label>
          <div className="min-w-0 flex-1">
            <VerticalAlignToolbar align={textEl.verticalAlign} onChange={(v) => { update({ verticalAlign: v as TextElement['verticalAlign'] }); commit(); }} />
          </div>
        </div>

        {/* 行高 / 字距 */}
        <SliderField label={t('editor:property.lineHeight')} value={textEl.lineHeight} min={0.5} max={3} step={0.1} onChange={(v) => update({ lineHeight: v })} onCommit={commit} />
        <SliderField label={t('editor:property.letterSpacing')} value={textEl.letterSpacing} min={-10} max={50} step={0.1} onChange={(v) => update({ letterSpacing: v })} onCommit={commit} />

        {/* 文本背景（仅 text） */}
          <ColorField
            label={t('editor:property.backgroundColor')}
            value={textEl.backgroundColor}
            onChange={(v) => update({ backgroundColor: v })}
            onCommit={commit}
          />

        {/* 换行方式 */}
        <div className="flex items-center gap-3">
          <label className="w-20 shrink-0 text-sm text-gray-700">{t('editor:property.wordBreak')}</label>
          <select
            value={textEl.wordBreak || 'break-word'}
            onChange={(e) => { update({ wordBreak: e.target.value as TextElement['wordBreak'] }); commit(); }}
            className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 outline-none focus:border-blue-400"
          >
            <option value="normal">{t('editor:wordBreak.normal')}</option>
            <option value="break-all">{t('editor:wordBreak.breakAll')}</option>
            <option value="keep-all">{t('editor:wordBreak.keepAll')}</option>
            <option value="break-word">{t('editor:wordBreak.breakWord')}</option>
          </select>
        </div>

        {/* 书写方向（LTR / RTL）—— 阿拉伯文等从右向左书写的文本急需 */}
        <div className="flex items-center gap-3">
          <label className="w-20 shrink-0 text-sm text-gray-700">{t('editor:property.direction')}</label>
          <select
            value={textEl.direction || 'ltr'}
            onChange={(e) => { update({ direction: e.target.value as TextElement['direction'] }); commit(); }}
            className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 outline-none focus:border-blue-400"
          >
            <option value="ltr">{t('editor:property.directionLTR')}</option>
            <option value="rtl">{t('editor:property.directionRTL')}</option>
          </select>
        </div>
      </SectionBody>
    </CollapsibleSection>
  );
}

/* ───────── 专属 Specific ───────── */

function ImageSpecific({
  el,
  update,
  commit,
  onDelete,
}: {
  el: ImageElement;
  update: (patch: Partial<Element>) => void;
  commit: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation(['editor', 'common', 'errors']);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [cropOpen, setCropOpen] = useState(false);
  const [showPerCorner, setShowPerCorner] = useState(false);

  const cr = normalizeCornerRadius(el.cornerRadius ?? el.borderRadius);
  const setUniform = (v: number) => update({ cornerRadius: v, borderRadius: v });
  const setCorner = (key: keyof CornerRadius, v: number) => {
    const next: CornerRadius = { ...cr, [key]: v };
    update({ cornerRadius: next, borderRadius: next.topLeft });
  };
  const corners: { key: keyof CornerRadius; labelKey: string }[] = [
    { key: 'topLeft', labelKey: 'editor:property.cornerTopLeft' },
    { key: 'topRight', labelKey: 'editor:property.cornerTopRight' },
    { key: 'bottomRight', labelKey: 'editor:property.cornerBottomRight' },
    { key: 'bottomLeft', labelKey: 'editor:property.cornerBottomLeft' },
  ];
  // 镜像后四角映射：标签表示视觉角，写回落到真正出现在该视觉位置的数据角（见 dataCornerForVisual）
  const cornerDataKey = (visual: keyof CornerRadius) => dataCornerForVisual(visual, el.flipX, el.flipY);

  const handleUpload = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      // 上传前先做类型/体积校验，给出具体错误而非笼统的「上传失败」
      const errKey = validateImageFile(file);
      if (errKey) {
        alert(t(errKey));
        if (fileInputRef.current) fileInputRef.current.value = '';
        return;
      }
      setUploading(true);
      try {
        // 前端读取真实像素尺寸，随上传提交，使素材记录尺寸准确
        let dims: { width: number; height: number } | null = null;
        try {
          dims = await readImageDimensions(file);
        } catch {
          dims = null;
        }
        const asset = await services.uploadAsset(file, dims ?? undefined);
        update({
          src: asset.url,
          naturalWidth: dims?.width ?? el.naturalWidth,
          naturalHeight: dims?.height ?? el.naturalHeight,
        });
        commit();
      } catch (err) {
        if (import.meta.env.DEV) console.error('[image] upload failed:', err);
        alert(t('errors:error.uploadFailed'));
      } finally {
        setUploading(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    },
    [update, commit, el.naturalWidth, el.naturalHeight, t],
  );

  /** 更换图片：优先打开图库选择器，选中即用；未注入时回退原生文件上传 */
  const onReplace = useCallback(async () => {
    if (!services.openAssetPicker) {
      fileInputRef.current?.click();
      return;
    }
    try {
      const a = await services.openAssetPicker({ kind: 'image' });
      if (!a) return;
      update({
        src: a.url,
        naturalWidth: a.width ?? el.naturalWidth,
        naturalHeight: a.height ?? el.naturalHeight,
      });
      commit();
    } catch (err) {
      if (import.meta.env.DEV) console.error('[image] pick failed:', err);
      alert(t('errors:error.uploadFailed'));
    }
  }, [update, commit, el.naturalWidth, el.naturalHeight, t]);

  const handleCropApply = (clip: ImageClip, size?: { width: number; height: number }) => {
    const patch: Partial<Element> = { clip };
    if (size && el.width && el.height) {
      patch.width = size.width;
      patch.height = size.height;
    }
    update(patch);
    commit();
    setCropOpen(false);
  };

  return (
    <SectionBody>
      {/* 预览 */}
      <div className="relative h-32 overflow-hidden rounded border border-gray-200">
        <CheckerBackground className="absolute inset-0" />
        {el.src ? (
          <img src={el.src} alt="" className="relative mx-auto block h-full w-auto object-contain" />
        ) : (
          <div className="relative flex h-full items-center justify-center text-gray-400">{t('editor:element.image')}</div>
        )}
      </div>

      {/* 更换 / 裁切 操作按钮（位于预览下方） */}
      <div className="flex items-center gap-2">
        <input ref={fileInputRef} type="file" accept="image/*" onChange={handleUpload} className="hidden" />
        <button
          type="button"
          onClick={onReplace}
          disabled={uploading}
          className="flex-1 rounded bg-blue-500 px-2 py-1.5 text-xs text-white transition hover:bg-blue-600 disabled:opacity-50"
        >
          {uploading ? t('common:status.loading') : t('editor:property.replace')}
        </button>
        <button
          type="button"
          onClick={() => setCropOpen(true)}
          className="flex-1 rounded border border-gray-300 px-2 py-1.5 text-xs text-gray-700 transition hover:border-blue-300 hover:text-blue-500"
        >
          {t('editor:property.crop')}
        </button>
      </div>

      {/* 圆角：统一调节 + 四角独立（与形状对象一致） */}
      <SliderField
        label={t('editor:property.cornerRadius')}
        value={cr.topLeft}
        min={0}
        max={100}
        step={1}
        onChange={setUniform}
        onCommit={commit}
      />
      <button
        type="button"
        onClick={() => setShowPerCorner((s) => !s)}
        className="self-start rounded border border-gray-300 px-2 py-1 text-xs text-gray-600 transition hover:border-blue-300 hover:text-blue-500"
      >
        {showPerCorner ? t('editor:property.cornerPerCollapse') : t('editor:property.cornerPerExpand')}
      </button>
      {showPerCorner &&
        corners.map((c) => {
          // 镜像后：面板标签表示视觉角，写回落到真正出现在该视觉位置的数据角
          const dataKey = cornerDataKey(c.key);
          return (
            <SliderField
              key={c.key}
              label={t(c.labelKey)}
              value={cr[dataKey]}
              min={0}
              max={100}
              step={1}
              onChange={(v) => setCorner(dataKey, v)}
              onCommit={commit}
            />
          );
        })}

      {/* 适配方式 */}
      <div className="flex items-center gap-3">
        <label className="w-20 shrink-0 text-sm text-gray-700">{t('editor:property.objectFit')}</label>
        <select
          value={el.objectFit ?? 'cover'}
          onChange={(e) => { update({ objectFit: e.target.value as 'cover' | 'contain' | 'repeat-x' | 'repeat-y' }); commit(); }}
          className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 outline-none focus:border-blue-400"
        >
          <option value="cover">{t('editor:property.objectFitCover')}</option>
          <option value="contain">{t('editor:property.objectFitContain')}</option>
          <option value="repeat-x">{t('editor:property.objectFitRepeatX')}</option>
          <option value="repeat-y">{t('editor:property.objectFitRepeatY')}</option>
        </select>
      </div>

      {/* 滤镜 */}
      <SliderField label={t('editor:property.filterBrightness')} value={el.filterBrightness ?? 100} min={0} max={200} step={1} onChange={(v) => update({ filterBrightness: v })} onCommit={commit} />
      <SliderField label={t('editor:property.filterContrast')} value={el.filterContrast ?? 100} min={0} max={200} step={1} onChange={(v) => update({ filterContrast: v })} onCommit={commit} />
      <SliderField label={t('editor:property.filterBlur')} value={el.filterBlur ?? 0} min={0} max={20} step={1} onChange={(v) => update({ filterBlur: v })} onCommit={commit} />

      <ImageCropDialog open={cropOpen} el={el} onApply={handleCropApply} onClose={() => setCropOpen(false)} />
    </SectionBody>
  );
}

function VideoSpecific({ el, update, commit }: { el: VideoElement; update: (patch: Partial<Element>) => void; commit: () => void }) {
  const { t } = useTranslation(['editor']);
  return (
    <SectionBody>
      <div className="flex flex-col gap-1">
        <label className="text-sm text-gray-700">{t('editor:property.videoSrc')}</label>
        <textarea
          value={el.src}
          onChange={(e) => update({ src: e.target.value })}
          onBlur={commit}
          rows={3}
          placeholder="视频地址（.mp4 直链）或 <iframe> 嵌入代码"
          className="min-w-0 flex-1 resize-y rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 outline-none focus:border-blue-400"
        />
      </div>
      <div className="flex flex-col gap-1">
        <label className="text-sm text-gray-700">{t('editor:property.poster')}</label>
        <input
          type="text"
          value={el.poster || ''}
          onChange={(e) => update({ poster: e.target.value })}
          onBlur={commit}
          placeholder="https://..."
          className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 outline-none focus:border-blue-400"
        />
      </div>
      <SliderField label={t('editor:property.cornerRadius')} value={el.radius ?? 0} min={0} max={100} step={1} onChange={(v) => update({ radius: v })} onCommit={commit} />
      <SwitchField label={t('editor:property.autoplay')} checked={!!el.autoplay} onChange={(v) => { update({ autoplay: v }); commit(); }} />
      <SwitchField label={t('editor:property.muted')} checked={!!el.muted} onChange={(v) => { update({ muted: v }); commit(); }} />
      <SwitchField label={t('editor:property.loop')} checked={!!el.loop} onChange={(v) => { update({ loop: v }); commit(); }} />
    </SectionBody>
  );
}

function ButtonSpecific({ el, update, commit }: { el: ButtonElement; update: (patch: Partial<Element>) => void; commit: () => void }) {
  const { t } = useTranslation(['editor']);
  return (
    <SectionBody>
      <div className="flex flex-col gap-1">
        <label className="text-sm text-gray-700">{t('editor:property.content')}</label>
        <textarea
          value={el.text}
          onChange={(e) => update({ text: e.target.value })}
          onBlur={commit}
          rows={2}
          className="min-w-0 flex-1 resize-none rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 outline-none focus:border-blue-400"
        />
      </div>
      <SliderField label={t('editor:property.fontSize')} value={el.fontSize} min={8} max={200} step={1} onChange={(v) => update({ fontSize: v })} onCommit={commit} />
      <ColorField label={t('editor:property.textColor')} value={el.color} onChange={(v) => update({ color: v })} onCommit={commit} />
      <SliderField label={t('editor:property.cornerRadius')} value={el.radius} min={0} max={100} step={1} onChange={(v) => update({ radius: v })} onCommit={commit} />
      <div className="flex flex-col gap-1">
        <label className="text-sm text-gray-700">{t('editor:property.link')}</label>
        <input
          type="text"
          value={el.link || ''}
          onChange={(e) => update({ link: e.target.value })}
          onBlur={commit}
          placeholder="https://..."
          className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 outline-none focus:border-blue-400"
        />
      </div>
    </SectionBody>
  );
}

function SpecificSection({ el, update, commit, onDelete }: { el: Element; update: (patch: Partial<Element>) => void; commit: () => void; onDelete: () => void }) {
  const { t } = useTranslation(['editor']);

  let body: React.ReactNode = null;
  switch (el.type) {
    case 'rect':
      body = (
        <RectCornerSection
          el={el as RectElement}
          update={update}
          commit={commit}
        />
      );
      break;
    case 'arrow':
      body = (
        <SectionBody>
          <div className="flex items-center gap-3">
            <label className="w-20 shrink-0 text-sm text-gray-700">{t('editor:component.arrowType')}</label>
            <select
              value={(el as ArrowElement).arrowType || 'end'}
              onChange={(e) => { update({ arrowType: e.target.value as ArrowElement['arrowType'] }); commit(); }}
              className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 outline-none focus:border-blue-400"
            >
              <option value="start">{t('editor:component.arrowStart')}</option>
              <option value="end">{t('editor:component.arrowEnd')}</option>
              <option value="both">{t('editor:component.arrowBoth')}</option>
              <option value="none">{t('editor:component.arrowNone')}</option>
            </select>
          </div>
          <SliderField
            label={t('editor:component.arrowSize')}
            value={(el as ArrowElement).arrowSize ?? 16}
            min={4}
            max={40}
            step={1}
            onChange={(v) => update({ arrowSize: v } as Partial<Element>)}
            onCommit={commit}
          />
        </SectionBody>
      );
      break;
    case 'star':
      body = (
        <SectionBody>
          <SliderField
            label={t('editor:property.points')}
            value={(el as StarElement).points ?? 5}
            min={3}
            max={12}
            step={1}
            onChange={(v) => update({ points: v } as Partial<Element>)}
            onCommit={commit}
          />
        </SectionBody>
      );
      break;
    case 'polygon':
      body = (
        <SectionBody>
          <SliderField
            label={t('editor:property.sides')}
            value={(el as PolygonElement).sides ?? 5}
            min={3}
            max={12}
            step={1}
            onChange={(v) => update({ sides: v } as Partial<Element>)}
            onCommit={commit}
          />
        </SectionBody>
      );
      break;
    case 'image':
      body = <ImageSpecific el={el as ImageElement} update={update} commit={commit} onDelete={onDelete} />;
      break;
    case 'video':
      body = <VideoSpecific el={el as VideoElement} update={update} commit={commit} />;
      break;
    case 'button':
      body = <ButtonSpecific el={el as ButtonElement} update={update} commit={commit} />;
      break;
    case 'calendar':
      body = <PropertyCalendar el={el as CalendarElement} update={update as (patch: Partial<Element>) => void} commit={commit} />;
      break;
    case 'gallery':
      body = <PropertyGallery el={el as GalleryElement} update={update as (patch: Partial<Element>) => void} commit={commit} />;
      break;
    case 'puzzle':
      body = <PropertyPuzzle el={el as PuzzleElement} update={update as (patch: Partial<Element>) => void} commit={commit} />;
      break;
    case 'countdown':
      body = <PropertyCountdown el={el as CountdownElement} update={update as (patch: Partial<CountdownElement>) => void} commit={commit} />;
      break;
    case 'mapNav':
      body = <PropertyMapNav el={el as MapNavElement} update={update as (patch: Partial<MapNavElement>) => void} commit={commit} />;
      break;
    case 'messageBoard':
      body = <PropertyMessageBoard el={el as MessageBoardElement} update={update as (patch: Partial<MessageBoardElement>) => void} commit={commit} />;
      break;
    case 'timeline':
      body = <PropertyTimeline el={el as TimelineElement} update={update as (patch: Partial<TimelineElement>) => void} commit={commit} />;
      break;
    case 'like':
      body = <PropertyLike el={el as LikeElement} update={update as (patch: Partial<LikeElement>) => void} commit={commit} />;
      break;
    case 'widget':
      body = <PropertyWidget el={el as WidgetElement} update={update} commit={commit} />;
      break;
    default:
      return null;
  }

  return (
    <CollapsibleSection
      title={<SectionTitle title={t('editor:section.specific')}>{ICON_SPECIFIC}</SectionTitle>}
      defaultOpen
    >
      {body}
    </CollapsibleSection>
  );
}

/* ───────── 边框 Border（只对 text/image 显示） ───────── */

function BorderSection({ el, update, commit }: { el: Element; update: (patch: Partial<Element>) => void; commit: () => void }) {
  const { t } = useTranslation(['editor']);
  const showBorder = el.type === 'text' || el.type === 'image';
  if (!showBorder) return null;

  const isImage = el.type === 'image';
  const effectiveStyle =
    el.borderStyle || ((el.borderWidth || 0) > 0 ? 'solid' : 'none');
  const borderStyle = effectiveStyle === 'double' && (el.borderWidth || 0) <= 0 ? 'none' : effectiveStyle;
  const handleBorderStyleChange = (style: 'none' | 'solid' | 'dashed' | 'dotted' | 'double') => {
    if (style === 'none') {
      update({ borderStyle: 'none', borderWidth: 0 });
    } else {
      update({ borderStyle: style, borderWidth: Math.max(1, el.borderWidth || 1) });
    }
    commit();
  };

  return (
    <CollapsibleSection
      title={<SectionTitle title={t('editor:section.border')}>{ICON_BORDER}</SectionTitle>}
      defaultOpen
    >
      <SectionBody>
        <div className="flex items-center gap-3">
          <label className="w-20 shrink-0 text-sm text-gray-700">{t('editor:component.borderStyle')}</label>
          <select
            value={borderStyle}
            onChange={(e) => { handleBorderStyleChange(e.target.value as 'none' | 'solid' | 'dashed' | 'dotted' | 'double'); }}
            className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 outline-none focus:border-blue-400"
          >
            <option value="none">{t('editor:component.borderNone')}</option>
            <option value="solid">{t('editor:component.borderSolid')}</option>
            <option value="dashed">{t('editor:component.borderDashed')}</option>
            <option value="dotted">{t('editor:component.borderDotted')}</option>
            <option value="double">{t('editor:component.borderDouble')}</option>
          </select>
        </div>
        <ColorField label={t('editor:component.borderColor')} value={el.borderColor || '#000000'} onChange={(v) => update({ borderColor: v })} onCommit={commit} />
        <SliderField label={t('editor:component.borderSize')} value={el.borderWidth || 0} min={0} max={20} step={0.5} onChange={(v) => update({ borderWidth: v })} onCommit={commit} />
        {!isImage && (
          <SliderField label={t('editor:component.borderRadius')} value={el.borderRadius || 0} min={0} max={100} step={1} onChange={(v) => update({ borderRadius: v })} onCommit={commit} />
        )}
      </SectionBody>
    </CollapsibleSection>
  );
}

/* ───────── 效果 Effects（仅阴影） ───────── */

function EffectsSection({ el, update, commit }: { el: Element; update: (patch: Partial<Element>) => void; commit: () => void }) {
  const { t } = useTranslation(['editor']);
  return (
    <CollapsibleSection
      title={<SectionTitle title={t('editor:section.effects')}>{ICON_EFFECTS}</SectionTitle>}
      defaultOpen
    >
      <SectionBody>
        <ColorField label={t('editor:component.shadowColor')} value={el.shadowColor || 'transparent'} onChange={(v) => update({ shadowColor: v })} onCommit={commit} />
        <SliderField label={t('editor:component.shadowX')} value={el.shadowOffsetX || 0} min={-50} max={50} step={1} onChange={(v) => update({ shadowOffsetX: v })} onCommit={commit} />
        <SliderField label={t('editor:component.shadowY')} value={el.shadowOffsetY || 0} min={-50} max={50} step={1} onChange={(v) => update({ shadowOffsetY: v })} onCommit={commit} />
        <SliderField label={t('editor:component.shadowBlur')} value={el.shadowBlur || 0} min={0} max={50} step={1} onChange={(v) => update({ shadowBlur: v })} onCommit={commit} />
        <SliderField label={t('editor:component.shadowOpacity')} value={Math.round((typeof el.shadowOpacity === 'number' ? el.shadowOpacity : 1) * 100)} min={0} max={100} step={1} onChange={(v) => update({ shadowOpacity: v / 100 })} onCommit={commit} />
      </SectionBody>
    </CollapsibleSection>
  );
}

/* ───────── 批量请柬变量绑定（规范 §7 模板变量模块 / 方案 S2） ───────── */

/** 标准名单字段 key 全集（D4 反转：key 不强制等于名单字段 key，恒等仍是零配置主路径） */
const STANDARD_GUEST_KEYS: string[] = GUEST_FIELD_DEFS.map((d) => d.key);

/**
 * 把元素标记为「占位符」（个性化变量）。
 * 标记后批量生成时由 `personalizeSchema` 按 key 从名单记录（record 型）
 * 或批次常量（batch 型）取值替换该元素内容。
 *
 * ★ 改造清单 §B（编辑器只绑定、不创建）：
 *   - 下拉选项读运营端「占位符注册表」，按元素类型过滤：
 *       文本对象 → 仅 type ∈ {text, datetime, address}；
 *       图像对象 → 仅 type = image。
 *   - label 取当前 locale（回退 zh-CN → key），不再提供"自定义 ext_"自由输入。
 *   - 注册表为空 / 接口失败 / 宿主未注入 → 完整回落旧逻辑
 *     （GUEST_FIELD_DEFS + ext_ 输入），绝不阻断创作。
 */
function VariableBindingSection({
  el,
  update,
  commit,
}: {
  el: Element;
  update: (patch: Partial<Element>) => void;
  commit: () => void;
}) {
  const { t, i18n } = useTranslation(['editor']);
  // ★ hooks 必须无条件调用（早于下面的 early return），否则 hook 数量在
  //   「文本/图像 ↔ 其它类型」切换时变化 → React 报 Rendered fewer hooks than expected。
  const [customMode, setCustomMode] = useState(false);
  // 按元素类型过滤注册表；entries === null 表示接口未就绪/失败 → 回落旧逻辑
  const { entries, available } = usePlaceholderRegistry(el.type);
  const locale = i18n.language;

  // 仅文本 / 图像元素支持占位符绑定（其余类型不开放）
  const supportsBinding = el.type === 'text' || el.type === 'image';
  if (!supportsBinding) return null;

  // 图像对象：历史上本无绑定 UI；当注册表无可用图像占位符时直接隐藏（不提供文本字段）
  if (el.type === 'image' && !available) return null;

  const binding = el.binding;
  const enabled = !!binding?.key;
  const key = binding?.key || '';

  // 是否进入「注册表模式」（注册表就绪且含本类型占位符）
  const useRegistry = available;

  // ★ 回落态修复：customMode 是本地 UI 状态，重载/切换元素后会重置为 false。
  //   若此时 binding.key 是自定义 key（ext_ 前缀或非标准字段），应据 key 自动回到「自定义输入」视图，
  //   否则 <select value={key}> 因 key 不在选项内回落到首项，造成「被替换」假象。
  const isCustomKey = !!key && !useRegistry && key !== '__custom__' && !STANDARD_GUEST_KEYS.includes(key);
  const showCustomInput = !useRegistry && (customMode || isCustomKey);

  /**
   * 整段变量元素：设计态样例即画布文案（WYSIWYG）。
   * 因此改 key / 改样例时同步把样例写进 `text`——用户在画布上双击看到的、能直接改的，
   * 就是那份样例；批量渲染时由 `personalizeSchema` 用真实名单值整段覆盖。
   * ★ 混合文案元素（text 含 `{{}}`）不在此列，其 text 由用户自行编辑，不受样例影响。
   */
  const isMixed = typeof (el as { text?: string }).text === 'string'
    && (el as { text?: string }).text!.includes('{{');
  const syncTextFor = (sample: string): { syncText?: string } =>
    el.type === 'text' && !isMixed && sample !== '' ? { syncText: sample } : {};

  /** 取某 key 的设计态样例（注册表 defaultValue → 标准字段 example → 空串） */
  const sampleFor = (k: string): string => {
    if (useRegistry) {
      const e = entries!.find((x) => x.key === k);
      if (e) return placeholderDefault(e, locale);
    }
    return getGuestFieldDef(k)?.example ?? '';
  };

  const patch = (p: Partial<NonNullable<Element['binding']>>, opts?: { syncText?: string }) => {
    const nextBinding = {
      key: key || (useRegistry && entries!.length ? entries![0].key : 'guest_name'),
      ...binding,
      ...p,
    };
    if (!isMixed && opts?.syncText !== undefined) {
      update({ binding: nextBinding, text: opts.syncText } as Partial<Element>);
    } else {
      update({ binding: nextBinding } as Partial<Element>);
    }
    commit();
  };

  const setEnabled = (on: boolean) => {
    if (!on) {
      // 关闭时显式置 undefined（JSON 序列化即删除该字段，与历史数据无差异）
      update({ binding: undefined } as Partial<Element>);
      commit();
      return;
    }
    setCustomMode(false);
    const defKey = useRegistry && entries!.length ? entries![0].key : 'guest_name';
    const sample = sampleFor(defKey);
    const patchText = el.type === 'text' && !isMixed ? { text: sample } : {};
    update({
      binding: { key: defKey, sample },
      ...patchText,
    } as Partial<Element>);
    commit();
  };

  /** 切换占位符字段 */
  const setKey = (next: string) => {
    const ex = sampleFor(next);
    if (ex) {
      // 有样例：同步画布文案（WYSIWYG，仅文本元素）
      patch({ key: next, sample: ex }, syncTextFor(ex));
    } else {
      // 无样例（自定义 key / 图像）：保留画布现有文案作为设计态样例，避免元素变空白
      const curText = typeof (el as { text?: string }).text === 'string' ? (el as { text?: string }).text! : '';
      patch({ key: next, sample: curText || undefined });
    }
  };

  // 下拉选项集合 + 是否需追加「历史/未在注册表的绑定 key」一项
  const listedKeys = useRegistry ? entries!.map((e) => e.key) : STANDARD_GUEST_KEYS;
  const boundMissing = !!key && !listedKeys.includes(key);

  return (
    <CollapsibleSection
      title={
        <SectionTitle title={t('editor:section.variable', { defaultValue: '占位符绑定' })}>
          {ICON_VARIABLE}
        </SectionTitle>
      }
      defaultOpen
    >
      <SectionBody>
        <label className="flex items-center gap-2 text-sm text-gray-700">
          <input
            type="checkbox"
            data-testid="placeholder-enable"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="h-4 w-4 accent-blue-500"
          />
          <span>{t('editor:component.bindAsVariable', { defaultValue: '设为占位符' })}</span>
        </label>

        {enabled && (
          <>
            {/* 占位符字段：注册表模式 → 注册表下拉（只读、不创建）；回落模式 → 标准字段 + 自定义 */}
            <div className="flex items-center gap-3">
              <label className="w-20 shrink-0 text-sm text-gray-700">
                {t('editor:component.variableKey', { defaultValue: '占位符' })}
              </label>
              {useRegistry ? (
                <select
                  data-testid="variable-key-select"
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 outline-none focus:border-blue-400"
                >
                  {entries!.map((e) => (
                    <option key={e.key} value={e.key}>
                      {placeholderLabel(e, locale)}（{e.key}）
                    </option>
                  ))}
                  {boundMissing && (
                    <option value={key}>
                      {t('editor:component.variableLegacy', { defaultValue: '（旧字段）' })} {key}
                    </option>
                  )}
                </select>
              ) : showCustomInput ? (
                <input
                  data-testid="variable-key-custom"
                  value={key}
                  onChange={(e) => setKey(e.target.value.trim())}
                  placeholder="ext_session"
                  className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 outline-none focus:border-blue-400"
                />
              ) : (
                <select
                  data-testid="variable-key-select"
                  value={key}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === '__custom__') {
                      setCustomMode(true);
                      setKey('ext_');
                      return;
                    }
                    setCustomMode(false);
                    setKey(v);
                  }}
                  className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 outline-none focus:border-blue-400"
                >
                  {GUEST_FIELD_DEFS.map((d) => (
                    <option key={d.key} value={d.key}>
                      {d.label}（{d.key}）
                    </option>
                  ))}
                  <option value="__custom__">
                    {t('editor:component.variableCustom', { defaultValue: '自定义字段…' })}
                  </option>
                </select>
              )}
            </div>

            {/* 样例值：设计态显示，避免绑定后元素变空白无法判断排版 */}
            <div className="flex items-center gap-3">
              <label className="w-20 shrink-0 text-sm text-gray-700">
                {t('editor:component.variableSample', { defaultValue: '样例值' })}
              </label>
              <input
                data-testid="variable-sample"
                value={binding?.sample ?? ''}
                onChange={(e) => {
                  const v = e.target.value;
                  patch({ sample: v || undefined }, syncTextFor(v));
                }}
                placeholder={
                  useRegistry && key
                    ? placeholderDefault(entries!.find((e) => e.key === key) ?? ({} as any), locale) ||
                      t('editor:component.variableSamplePh', { defaultValue: '设计态显示' })
                    : getGuestFieldDef(key)?.example ??
                      t('editor:component.variableSamplePh', { defaultValue: '设计态显示' })
                }
                className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 outline-none focus:border-blue-400"
              />
            </div>

            {/* 兜底值：名单该字段为空时使用（D2：无兜底且值为空 → 隐藏元素） */}
            <div className="flex items-center gap-3">
              <label className="w-20 shrink-0 text-sm text-gray-700">
                {t('editor:component.variableFallback', { defaultValue: '兜底值' })}
              </label>
              <input
                data-testid="variable-fallback"
                value={binding?.fallback ?? ''}
                onChange={(e) => patch({ fallback: e.target.value || undefined })}
                placeholder={t('editor:component.variableFallbackPh', { defaultValue: '名单为空时用此值（留空则隐藏）' })}
                className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 outline-none focus:border-blue-400"
              />
            </div>

            <p className="text-xs leading-5 text-gray-500">
              {useRegistry
                ? t('editor:component.variableHintRegistry', {
                    defaultValue:
                      '占位符来自「系统设置 → 占位符管理」，仅可绑定、不可在编辑器内新建。取值顺序：名单字段值 → 兜底值 → 称谓推断 → 空（整段变量元素则隐藏）。',
                  })
                : t('editor:component.variableHint', {
                    defaultValue:
                      '变量 key 可自定义（如 ext_ 前缀），绑定名单字段后可建立映射。取值顺序：映射字段值 → 兜底值 → 称谓推断 → 空（整段变量元素则隐藏）。',
                  })}
            </p>
          </>
        )}
      </SectionBody>
    </CollapsibleSection>
  );
}

/* ───────── 动画选项卡 ───────── */

function AnimationTab({ el, update, commit }: { el: Element; update: (patch: Partial<Element>) => void; commit: () => void }) {
  const { t } = useTranslation(['editor']);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const previewCleanupRef = useRef<(() => void) | null>(null);

  const stageRef = useEditorStore((s) => s.stageRef);
  const anims = useMemo(() => normalizeAnimations(el.animation), [el.animation]);

  const setAnimations = useCallback(
    (next: SingleAnimationConfig[]) => {
      update({ animation: { ...(el.animation ?? {}), animation: next } });
      commit();
    },
    [el.animation, update, commit],
  );

  const addAnimation = useCallback(
    (category: AnimationCategory, key: string) => {
      const next: SingleAnimationConfig = {
        category,
        type: key,
        duration: 0.6,
        delay: 0,
        repeat: 0,
        loop: false,
      };
      if (editingIndex !== null && editingIndex >= 0 && editingIndex < anims.length) {
        // 编辑已有动画：只替换类型与分类，保留参数
        const replaced: SingleAnimationConfig = { ...anims[editingIndex], category, type: key };
        const nextList = anims.map((a, i) => (i === editingIndex ? replaced : a));
        setAnimations(nextList);
        setEditingIndex(null);
      } else {
        // 新增动画：追加到末尾，并自动展开
        const nextList = [...anims, next];
        setAnimations(nextList);
        setExpanded((prev) => ({ ...prev, [nextList.length - 1]: true }));
      }
      setPickerOpen(false);
    },
    [anims, editingIndex, setAnimations],
  );

  const updateAnimation = useCallback(
    (index: number, patch: Partial<SingleAnimationConfig>) => {
      if (index < 0 || index >= anims.length) return;
      const next = anims.map((a, i) => (i === index ? { ...a, ...patch } : a));
      update({ animation: { ...(el.animation ?? {}), animation: next } });
    },
    [anims, el.animation, update],
  );

  const removeAnimation = useCallback(
    (index: number) => {
      const next = anims.filter((_, i) => i !== index);
      setAnimations(next);
    },
    [anims, setAnimations],
  );

  const moveAnimation = useCallback(
    (from: number, to: number) => {
      if (from === to) return;
      const next = [...anims];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      setAnimations(next);
      // 顺序变化后按 index 记忆的展开状态会错位，直接重置
      setExpanded({});
    },
    [anims, setAnimations],
  );

  const playPreview = useCallback(() => {
    // 停止上一次预览（防御式调用，避免旧 cleanup 抛错影响后续流程）
    try {
      previewCleanupRef.current?.();
    } catch {
      // ignore
    }
    previewCleanupRef.current = null;

    const stage = stageRef;
    if (!stage) return;
    const node = stage.findOne<Konva.Node>(`#${el.id}`);
    if (!node) return;

    previewCleanupRef.current = playAnimationsOnNode(node, anims);
  }, [anims, el.id, stageRef]);

  // 组件卸载时清理预览
  useEffect(() => {
    return () => {
      try {
        previewCleanupRef.current?.();
      } catch {
        // ignore
      }
      previewCleanupRef.current = null;
    };
  }, []);

  const toggleExpand = (index: number) => {
    setExpanded((prev) => ({ ...prev, [index]: !prev[index] }));
  };

  const openAdd = () => {
    setEditingIndex(null);
    setPickerOpen(true);
  };

  const openEdit = (index: number) => {
    setEditingIndex(index);
    setPickerOpen(true);
  };

  return (
    <div className="flex flex-col gap-4 p-4">
      {/* 添加 / 预览 按钮 */}
      <div className="flex gap-3">
        <button
          type="button"
          onClick={openAdd}
          className="flex-1 rounded-lg bg-blue-500 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-blue-600"
        >
          {t('editor:animation.setAnimation')}
        </button>
        <button
          type="button"
          onClick={playPreview}
          disabled={anims.length === 0}
          className="flex-1 rounded-lg border border-blue-300 bg-white px-4 py-2 text-sm font-medium text-blue-500 shadow-sm transition hover:bg-blue-50 disabled:cursor-not-allowed disabled:border-gray-200 disabled:text-gray-400"
        >
          {t('editor:animation.previewAnimation')}
        </button>
      </div>

      {anims.length > 0 ? (
        <div className="flex flex-col gap-3">
          {anims.map((anim, index) => {
            const def = findAnimationDef(anim.category, anim.type);
            const isExpanded = !!expanded[index];
            const label = def ? t(def.labelKey) : anim.type;
            const isDragging = draggedIndex === index;
            return (
              <div
                key={index}
                draggable
                className={`overflow-hidden rounded-lg border border-gray-200 bg-white transition-opacity ${isDragging ? 'opacity-50' : ''} cursor-grab active:cursor-grabbing`}
                onDragStart={(e) => {
                  setDraggedIndex(index);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragEnd={() => setDraggedIndex(null)}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (draggedIndex === null || draggedIndex === index) return;
                  moveAnimation(draggedIndex, index);
                  setDraggedIndex(null);
                }}
              >
                {/* 动画卡片头部：序号 + 名称 + 编辑/折叠/删除 */}
                <div className="flex items-center gap-2 px-3 py-2.5">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-gray-500 text-xs font-bold text-white">
                    {index + 1}
                  </span>
                  <span
                    role="button"
                    tabIndex={0}
                    onClick={() => openEdit(index)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') openEdit(index);
                    }}
                    className="min-w-0 cursor-pointer truncate text-sm font-semibold text-gray-800 hover:text-blue-600"
                    title={label}
                  >
                    {label}
                  </span>
                  <div className="ml-auto flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openEdit(index)}
                      className="rounded p-1 text-blue-500 transition hover:bg-blue-50"
                      title={t('editor:animation.editAnimation')}
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                        <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleExpand(index)}
                      className="rounded p-1 text-gray-500 transition hover:bg-gray-100"
                      title={isExpanded ? t('editor:animation.collapse') : t('editor:animation.expand')}
                    >
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className={`h-4 w-4 transition ${isExpanded ? 'rotate-180' : ''}`}
                      >
                        <path d="M6 9l6 6 6-6" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      onClick={() => removeAnimation(index)}
                      className="rounded p-1 text-gray-400 transition hover:bg-red-50 hover:text-red-500"
                      title={t('editor:animation.removeAnimation')}
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                        <path d="M18 6 6 18M6 6l12 12" />
                      </svg>
                    </button>
                  </div>
                </div>

                {/* 参数配置区（可折叠） */}
                {isExpanded && (
                  <div className="flex flex-col gap-3 border-t border-gray-100 p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-sm text-gray-700">{t('editor:animation.type')}</span>
                      <span className="rounded border border-blue-200 bg-blue-50 px-3 py-1 text-sm text-blue-600">{label}</span>
                    </div>
                    <SliderField
                      label={t('editor:animation.duration')}
                      value={anim.duration}
                      min={0.1}
                      max={5}
                      step={0.1}
                      onChange={(v) => updateAnimation(index, { duration: v })}
                      onCommit={commit}
                    />
                    <SliderField
                      label={t('editor:animation.delay')}
                      value={anim.delay}
                      min={0}
                      max={5}
                      step={0.1}
                      onChange={(v) => updateAnimation(index, { delay: v })}
                      onCommit={commit}
                    />
                    <SliderField
                      label={t('editor:animation.repeat')}
                      value={anim.repeat}
                      min={0}
                      max={10}
                      step={1}
                      onChange={(v) => updateAnimation(index, { repeat: v })}
                      onCommit={commit}
                    />
                    <SwitchField
                      label={t('editor:animation.loop')}
                      checked={anim.loop}
                      onChange={(v) => {
                        updateAnimation(index, { loop: v });
                        commit();
                      }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-gray-200 py-8 text-center text-sm text-gray-400">
          {t('editor:animation.emptyHint')}
        </div>
      )}

      <AnimationPickerDialog open={pickerOpen} onClose={() => { setPickerOpen(false); setEditingIndex(null); }} onSelect={addAnimation} />
    </div>
  );
}

/* ───────── 事件选项卡 ───────── */

function EventsTab() {
  const { t } = useTranslation(['editor']);
  return (
    <div className="flex flex-col items-center justify-center gap-3 p-8 text-center text-sm text-gray-500">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-10 w-10 text-gray-300">
        <path d="M13 10V3L4 14h7v7l9-11h-7z" />
      </svg>
      <p>{t('editor:component.eventsComingSoon')}</p>
    </div>
  );
}

/* ───────── 主面板 ───────── */

export default function ComponentSettingsPanel() {
  const { t } = useTranslation(['editor']);
  const [activeTab, setActiveTab] = useState<'edit' | 'animation' | 'events'>('edit');
  const el = useSelectedElement();
  const selectedIds = useEditorStore((s) => s.selectedIds);
  const updateElement = useEditorStore((s) => s.updateElement);
  const pushHistory = useEditorStore((s) => s.pushHistory);
  const multiSelect = selectedIds.length > 1;

  if (!el) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-gray-500">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-10 w-10 text-gray-300">
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <path d="M3 9h18M9 21V9" />
        </svg>
        <p>{t('editor:panel.clickToEdit')}</p>
      </div>
    );
  }

  const update = (patch: Partial<Element>) => updateElement(el.id, patch);
  const commit = () => pushHistory();

  const reg = getElementRegistration(el.type);
  const icon = reg?.icon ?? '•';
  const typeLabel = reg ? t(reg.labelKey) : el.type;

  const tabs = [
    { key: 'edit', label: t('editor:component.edit') },
    { key: 'animation', label: t('editor:component.animation') },
    { key: 'events', label: t('editor:component.events') },
  ] as const;

  return (
    <div className="flex h-full flex-col">
      {/* 子选项卡 */}
      <div className="flex border-b border-gray-200">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setActiveTab(tab.key)}
            className={`flex-1 py-2.5 text-sm font-medium transition ${
              activeTab === tab.key ? 'border-b-2 border-blue-500 text-blue-500' : 'text-gray-600 hover:text-gray-800'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
        {activeTab === 'edit' && (
          <>
            {multiSelect ? (
              <>
                <div className="flex items-center justify-between gap-2 border-b border-gray-200 bg-blue-50 px-4 py-3">
                  <span className="text-sm font-medium text-blue-700">
                    {t('editor:multiSelect.count', { count: selectedIds.length })}
                  </span>
                  <button
                    type="button"
                    onClick={() => useEditorStore.getState().clearSelection()}
                    className="rounded border border-blue-200 px-2 py-1 text-xs text-blue-600 hover:bg-white"
                  >
                    {t('editor:multiSelect.cancel')}
                  </button>
                </div>
                <p className="px-4 pt-3 text-xs text-gray-500">{t('editor:multiSelect.hint')}</p>
                <div className="flex flex-col gap-2 border-t border-gray-100 px-4 py-3">
                  <AlignDistributeToolbar />
                </div>
              </>
            ) : (
              <>
                {/* 元素类型标题 */}
                <div className="flex items-center justify-between border-b border-gray-200 px-4 py-3">
                  <div className="flex items-center gap-2 text-base font-semibold text-gray-800">
                    <span className="flex h-6 w-6 items-center justify-center rounded bg-gray-100 text-sm">{icon}</span>
                    <span>{typeLabel}{t('editor:component.settingsSuffix')}</span>
                  </div>
                </div>

                {/* 图层名（独立分组，置于「变换」上方） */}
                <LayerNameSection el={el} update={update} />

                {/* 六个类型守卫 section */}
                <TransformSection el={el} update={update} commit={commit} />
                <FillSection el={el} update={update} commit={commit} />
                <StrokeSection el={el} update={update} commit={commit} />
                <TextSection el={el} update={update} commit={commit} />
                <SpecificSection
                  el={el}
                  update={update}
                  commit={commit}
                  onDelete={() => useEditorStore.getState().removeElement(el.id)}
                />
                <BorderSection el={el} update={update} commit={commit} />
                <EffectsSection el={el} update={update} commit={commit} />
                <VariableBindingSection el={el} update={update} commit={commit} />

                {/* 层级工具条 */}
                <div className="flex flex-col gap-2 border-t border-gray-100 px-4 py-3">
                  <LayerToolbar
                    onTop={() => { useEditorStore.getState().bringToFront(el.id); commit(); }}
                    onUp={() => { useEditorStore.getState().bringForward(el.id); commit(); }}
                    onDown={() => { useEditorStore.getState().sendBackward(el.id); commit(); }}
                    onBottom={() => { useEditorStore.getState().sendToBack(el.id); commit(); }}
                  />
                  <AlignDistributeToolbar />
                </div>
              </>
            )}
          </>
        )}
        {activeTab === 'animation' && <AnimationTab el={el} update={update} commit={commit} />}
        {activeTab === 'events' && <EventsTab />}
      </div>
    </div>
  );
}
