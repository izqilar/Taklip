import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { SchemaRenderer } from '@h5design/render';
import type { ProjectElement, HealthCandidate, ElementBindings } from './types';
import { PickOverlay } from './PickOverlay';
import { getProjectPages, getProjectSize, fitStageScale, isBindableElement } from './canvasGeom';

/** 舞台可用区上限（等比缩放后不超过设计稿 1:1；再大只会让描边/文字变粗） */
const STAGE_MAX_W = 320;
const STAGE_MAX_H = 520;
/** 浮层宽度与贴边间距（与 PickOverlay 内 width 保持一致） */
const POP_W = 216;
const POP_GAP = 8;

/**
 * 画布区域光标（2026-10-25 修正）。
 *
 * 旧实现给舞台挂 `cursor: crosshair`，鼠标一进画布就是十字箭头，与弹窗内其他可交互区域
 * （模式标签 / 下拉 / 按钮均为 `pointer`）不一致。此处改手型指针，并**严格限定在画布内**：
 * - 舞台本体走内联 `cursor: pointer`（空白区即手型，不再用 crosshair）；
 * - 舞台上渲染的对象带 `data-element-id`，其中 button 类型被 Renderer 内联了 `cursor: default`，
 *   用**只匹配本画布容器**的规则统一为 pointer（对象同样是点选目标，不该回到箭头）；
 * - 表单控件例外：input / textarea / select 保持各自 UA 光标，不影响 widget 内的输入体验。
 *
 * 作用域仅 `.wb-pair-canvas` 子树：画布以外区域、变量视图、编辑器/画廊的 crosshair 均不受影响。
 */
const CANVAS_CURSOR_CSS =
  '.wb-pair-canvas [data-element-id]{cursor:pointer}' +
  '.wb-pair-canvas input,.wb-pair-canvas textarea,.wb-pair-canvas select{cursor:auto}';

/**
 * 变量视图 ↔ 画布视图 的「画布视图」（2026-10-25 重构）。
 *
 * 与旧实现（左缩略图 + 右元素名列表）的区别：
 * - **直接在弹窗内渲染作品画布**：复用 `@h5design/render` 的 SchemaRenderer（与批量生成预览/导出同一渲染内核）
 *   与同一份 `previewSchema`（服务端已注入项目级 elementBindings），因此所见即导出；
 * - **画布上直接点选**：命中 `data-element-id` 即选中，选中后画虚线描边框、下方浮层选字段；
 * - 分页由调用方（弹窗底栏）控制，本组件只负责渲染指定页与命中判定。
 *
 * 边界：
 * - 无 schema / 无页面 → 空态文案；
 * - 点击非可绑定对象或空白 → 取消选中；
 * - 缩放按可用区等比适配并居中；设计稿超框时外层可滚动；
 * - 描边框用 DOM 实测（getBoundingClientRect），自动跟随 rotation / 缩放 / 字体加载后的重排。
 *
 * ⚠️ 全内联样式：共享包不依赖宿主 Tailwind（任意值类名不会被生成）。
 */
export function CanvasPicker({
  elements,
  candidates,
  bindings,
  previewSchema,
  selectedId,
  pageIndex,
  onSelect,
  onSetField,
  i18nPrefix = 'invitationMapping',
}: {
  /** getProjectElements 的元素快照（schema 不可用时的兜底数据源） */
  elements?: ProjectElement[];
  candidates: HealthCandidate[];
  bindings: ElementBindings;
  previewSchema?: unknown;
  selectedId: string | null;
  /** 当前页（0 基），由弹窗底栏控制 */
  pageIndex: number;
  /** 选中某元素；传 null 表示取消选中（点击空白/非可绑定对象） */
  onSelect: (id: string | null) => void;
  onSetField: (el: ProjectElement, field: HealthCandidate | null) => void;
  i18nPrefix?: string;
}) {
  const { t } = useTranslation(['common']);
  const tk = (k: string) => t(`common:${i18nPrefix}.${k}`);

  const pages = getProjectPages(previewSchema);
  const { width: designW, height: designH } = getProjectSize(previewSchema);
  const scale = fitStageScale(designW, designH, STAGE_MAX_W, STAGE_MAX_H);
  const stageW = Math.round(designW * scale);
  const stageH = Math.round(designH * scale);

  const safePageIndex = pages.length ? Math.min(Math.max(0, pageIndex), pages.length - 1) : 0;
  const page = pages[safePageIndex];

  const stageRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [popH, setPopH] = useState(104);

  /** 当前页的可绑定对象（与画布渲染同源：schema 优先，elements 快照兜底） */
  const pageEls = useMemo<ProjectElement[]>(() => {
    const fromSchema = (page?.elements ?? [])
      .filter(isBindableElement)
      .map((el) => ({
        id: el.id,
        type: el.type,
        pageIndex: safePageIndex,
        text: el.text,
        bindingKey: el.binding?.key,
      }));
    if (fromSchema.length) return fromSchema;
    return (elements ?? []).filter((e) => e.pageIndex === safePageIndex);
  }, [page, safePageIndex, elements]);

  const bindableIds = useMemo(() => new Set(pageEls.map((e) => e.id)), [pageEls]);
  const selectedEl = useMemo(
    () => (selectedId ? (pageEls.find((e) => e.id === selectedId) ?? null) : null),
    [pageEls, selectedId],
  );

  /** 用 DOM 实测描边框：自动适配 rotation / 缩放 / 字体加载后的重排 */
  const measure = useCallback(() => {
    const stage = stageRef.current;
    if (!stage || !selectedId) {
      setBox(null);
      return;
    }
    const node = stage.querySelector(`[data-element-id="${selectedId.replace(/"/g, '\\"')}"]`) as HTMLElement | null;
    if (!node) {
      setBox(null);
      return;
    }
    const sr = stage.getBoundingClientRect();
    const nr = node.getBoundingClientRect();
    setBox({ left: nr.left - sr.left, top: nr.top - sr.top, width: nr.width, height: nr.height });
  }, [selectedId]);

  // 选中/翻页/缩放变化即重测；字体与图片异步加载会二次排版，故补两次延时重测
  useEffect(() => {
    measure();
    const t1 = window.setTimeout(measure, 80);
    const t2 = window.setTimeout(measure, 320);
    window.addEventListener('resize', measure);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.removeEventListener('resize', measure);
    };
  }, [measure, safePageIndex, scale]);

  // 浮层实际高度（决定下方放不下时是否翻到上方）
  useLayoutEffect(() => {
    if (popRef.current) {
      const h = popRef.current.offsetHeight;
      if (h > 0 && Math.abs(h - popH) > 0.5) setPopH(h);
    }
  }, [selectedId, box?.left, box?.top, popH]);

  /** 浮层定位：优先贴在描边框下方，越界翻上方；左右夹在舞台内 */
  const popPos = useMemo(() => {
    if (!box) return null;
    const left = Math.max(2, Math.min(box.left, stageW - POP_W - 2));
    const belowTop = box.top + box.height + POP_GAP;
    const flip = belowTop + popH > stageH;
    const top = flip ? Math.max(2, box.top - popH - POP_GAP) : belowTop;
    return { left, top, anchor: (flip ? 'above' : 'below') as 'above' | 'below' };
  }, [box, popH, stageW, stageH]);

  /** 画布点击：命中可绑定对象 → 选中；其余（空白 / 图片 / 背景）→ 取消选中 */
  const handleStageClick = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      const host = target?.closest?.('[data-element-id]') as HTMLElement | null;
      const id = host?.getAttribute('data-element-id') ?? null;
      if (id && bindableIds.has(id)) {
        onSelect(id);
        return;
      }
      onSelect(null);
    },
    [bindableIds, onSelect],
  );

  if (!pages.length) {
    return (
      <div
        data-testid="canvas-empty"
        style={{
          borderRadius: 8,
          border: '1px dashed #e5e7eb',
          background: '#f9fafb',
          padding: '40px 16px',
          textAlign: 'center',
          fontSize: 12,
          color: '#9ca3af',
        }}
      >
        {tk('canvasEmpty')}
      </div>
    );
  }

  /** 已绑定对象的绑定标识（几何来自 schema，避免逐个 DOM 实测） */
  const badges = (page?.elements ?? [])
    .filter((el) => !!bindings[el.id])
    .map((el) => {
      const right = ((el.x ?? 0) + (el.width ?? 0)) * scale;
      const top = (el.y ?? 0) * scale;
      const name = bindings[el.id]?.name ?? '';
      return (
        <span
          key={el.id}
          data-testid={`canvas-bound-${el.id}`}
          title={name}
          style={{
            position: 'absolute',
            left: Math.max(10, right) - 2,
            top: Math.max(8, top) + 2,
            transform: 'translate(-100%, -50%)',
            maxWidth: 96,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            background: '#10b981',
            color: '#fff',
            borderRadius: 8,
            padding: '0 5px',
            fontSize: 10,
            lineHeight: '16px',
            pointerEvents: 'none',
          }}
        >
          ✓ {name}
        </span>
      );
    });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      {/* 光标规则：只作用于本画布子树（见 CANVAS_CURSOR_CSS 注释） */}
      <style>{CANVAS_CURSOR_CSS}</style>
      {/* 滚动容器：设计稿超框时可滚；内侧水平居中 */}
      <div
        style={{
          width: '100%',
          maxHeight: STAGE_MAX_H + 8,
          overflow: 'auto',
          borderRadius: 8,
          border: '1px solid #e5e7eb',
          background: '#f9fafb',
          padding: 4,
          boxSizing: 'border-box',
        }}
      >
        <div style={{ position: 'relative', width: stageW, height: stageH, margin: '0 auto' }}>
          {/* 画布本体：与批量生成预览同一渲染内核 */}
          <div
            ref={stageRef}
            data-testid="canvas-stage"
            className="wb-pair-canvas"
            onClick={handleStageClick}
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              width: stageW,
              height: stageH,
              overflow: 'hidden',
              background: '#fff',
              // 十字箭头 → 手型指针：画布是可点选区域，与弹窗内其他可交互区一致
              cursor: 'pointer',
            }}
          >
            <SchemaRenderer project={previewSchema as never} currentPage={safePageIndex} scale={scale} animated={false} />
          </div>

          {/* 覆盖层：绑定标识 + 虚线描边框 + 字段浮层（默认不拦截画布点击） */}
          <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
            {badges}
            {box ? (
              <div
                data-testid="canvas-selection-frame"
                data-el-id={selectedId ?? ''}
                style={{
                  position: 'absolute',
                  left: box.left - 2,
                  top: box.top - 2,
                  width: box.width + 4,
                  height: box.height + 4,
                  border: '2px dashed #3b82f6',
                  borderRadius: 2,
                  boxShadow: '0 0 0 2px rgba(59,130,246,.12)',
                  pointerEvents: 'none',
                  boxSizing: 'border-box',
                }}
              />
            ) : null}
            {selectedEl && popPos ? (
              <PickOverlay
                element={selectedEl}
                candidates={candidates}
                bindings={bindings}
                onSetField={onSetField}
                onClear={() => onSetField(selectedEl, null)}
                i18nPrefix={i18nPrefix}
                anchor={popPos.anchor}
                popRef={popRef}
                style={{ left: popPos.left, top: popPos.top, pointerEvents: 'auto' }}
              />
            ) : null}
          </div>
        </div>
      </div>

      {pageEls.length === 0 ? (
        <div style={{ marginTop: 8, fontSize: 11, color: '#9ca3af' }}>{tk('canvasNoBindable')}</div>
      ) : null}
    </div>
  );
}
