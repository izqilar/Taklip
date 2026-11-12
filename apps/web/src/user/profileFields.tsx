/**
 * 「账户详情」共用字段真源与控件（独立「完善个人资料」页已下线，现为单页查看态 / 编辑态共用）。
 *
 * 存在的唯一理由：查看态与编辑态必须显示同一个标签、保存同一个值、支持同一套编辑动作。
 *  - 性别：DB / DTO 只认 M / F / U，展示层一律经 genderLabel 转标签（真源 userCenter.circle.gender.*）。
 *  - 所在地：省 → 市 → 区三级层级选择；保存仍是 regionId，展示经行政区划树扁平化的
 *    「省 / 市 / 区」完整路径 label，避免详情页只显示区名。
 *  - 证件影像：区域即入口（空态中央「选择照片」），hover 出「预览 / 替换 / 删除」，不再有独立按钮。
 *
 * ⚠️ 全部内联 style：宿主两页分别用 Tailwind 与内联样式，共享控件不能依赖宿主工具类。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { api, type RegionNode } from '@/api/client';
// 56 民族 / 归一函数的唯一真源在共享包：账户详情「身份认证资料」与
// 业务申请表单「主体资质材料」必须显示同一份选项，避免两处列表漂移。
import { NATIONS_56, matchNation } from '@h5design/qualification';
// 2026-11-12：证件影像框与「业务申请表单 · 主体资质材料」共用同一共享组件，
// 16:10 比例 + hover「预览 / 替换 / 删除」由唯一真源保证，不再各写一份高度。
import { CertPhotoBox } from '@h5design/qualification-ui';

/* ───────── 文案 ───────── */

export function useMemberText() {
  const { t } = useTranslation(['common']);
  return useCallback(
    (key: string, fallback: string) => t(`common:member.${key}`, { defaultValue: fallback }) as string,
    [t],
  );
}

/* ───────── 性别 ───────── */

export const GENDER_CODES = ['M', 'F', 'U'] as const;
const GENDER_FALLBACK: Record<string, string> = { M: '男', F: '女', U: '未知' };

/** 编码 → 标签；两页展示与编辑共用，禁止把 M/F/U 直接渲染给用户 */
export function useGenderLabel() {
  const { t } = useTranslation(['common']);
  return useCallback(
    (code?: string | null) =>
      code
        ? (t(`common:userCenter.circle.gender.${code}`, {
            defaultValue: GENDER_FALLBACK[code] ?? code,
          }) as string)
        : '',
    [t],
  );
}

const CONTROL: CSSProperties = {
  width: '100%', boxSizing: 'border-box', padding: '9px 12px', borderRadius: 8,
  border: '1px solid rgba(74,60,42,0.18)', background: '#fff', color: '#2a2118', fontSize: 14,
};

export function GenderSelect({
  value, onChange, variant = 'profile', disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  variant?: 'profile' | 'account';
  disabled?: boolean;
}) {
  const tr = useMemberText();
  const genderLabel = useGenderLabel();
  const style: CSSProperties = variant === 'account'
    ? { ...CONTROL, padding: '6px 12px', fontSize: 13.5 }
    : CONTROL;
  return (
    <select
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      data-testid="gender-select"
      aria-label={tr('gender', '性别')}
      style={{ ...style, ...(disabled ? { background: '#f5f1ea', color: '#8a7a64' } : {}) }}
    >
      <option value="">{tr('genderPlaceholder', '请选择性别')}</option>
      {GENDER_CODES.map((code) => (
        <option key={code} value={code}>{genderLabel(code)}</option>
      ))}
    </select>
  );
}

/* ───────── 行政区划 ───────── */

export type RegionOption = { id: string; label: string };

/** 只把叶子（区/县，或无子级的省/市）作为可选项，label 带完整省市前缀便于检索 */
export function flattenRegions(nodes: RegionNode[] | any[], prefix = ''): RegionOption[] {
  const out: RegionOption[] = [];
  for (const n of nodes ?? []) {
    const label = prefix ? `${prefix} / ${n.name}` : n.name;
    if (n.level === 3 || !n.children?.length) out.push({ id: n.id, label });
    if (n.children?.length) out.push(...flattenRegions(n.children, label));
  }
  return out;
}

/**
 * 任意层级（省 / 市 / 区）的完整路径 label。
 * 与运营端 antd Cascader 的展示口径一致：选中哪一级就回显到哪一级，形如「省 / 市 / 区」。
 * 注意 flattenRegions 只产出叶子，无法覆盖「只选到省 / 市」的情况，故单独提供树内查找版本。
 */
export function regionPathLabel(nodes: RegionNode[] | any[], id?: string | null, prefix = ''): string {
  if (!id) return '';
  for (const n of nodes ?? []) {
    const label = prefix ? `${prefix} / ${n.name}` : n.name;
    if (n.id === id) return label;
    if (n.children?.length) {
      const hit = regionPathLabel(n.children, id, label);
      if (hit) return hit;
    }
  }
  return '';
}

/**
 * 收集某 id 在树中的祖先链节点（含自身），顺序为 省 → 市 → 区。
 * 用于下拉打开时**预展开到已选路径**，使「点击列表即回填已填写的内容」与运营端 antd Cascader 一致。
 */
export function collectRegionPathNodes(nodes: RegionNode[] | any[], id?: string | null): RegionNode[] {
  if (!id) return [];
  for (const n of nodes ?? []) {
    if (n.id === id) return [n];
    if (n.children?.length) {
      const sub = collectRegionPathNodes(n.children, id);
      if (sub.length) return [n, ...sub];
    }
  }
  return [];
}

let regionTreeCache: Promise<RegionNode[]> | null = null;
/** 后台区域管理原始树（省 → 市 → 区）；三级级联与扁平完整路径共用一次请求 */
export function loadRegionTree(): Promise<RegionNode[]> {
  if (!regionTreeCache) {
    regionTreeCache = api.getRegionTree().catch(() => {
      regionTreeCache = null;
      return [] as RegionNode[];
    });
  }
  return regionTreeCache;
}

let regionCache: Promise<RegionOption[]> | null = null;
/** 后台区域管理数据：两页共享一次请求结果，失败可重试（不缓存空结果） */
export function loadRegionOptions(): Promise<RegionOption[]> {
  if (!regionCache) {
    regionCache = loadRegionTree().then(flattenRegions).catch(() => {
      regionCache = null;
      return [] as RegionOption[];
    });
  }
  return regionCache;
}

export function useRegionOptions(): RegionOption[] {
  const [options, setOptions] = useState<RegionOption[]>([]);
  useEffect(() => {
    let alive = true;
    loadRegionOptions().then((list) => { if (alive) setOptions(list); });
    return () => { alive = false; };
  }, []);
  return options;
}

/** 三级层级选择专用：只保留原始树结构，不做扁平化 */
export function useRegionTree(): RegionNode[] {
  const [tree, setTree] = useState<RegionNode[]>([]);
  useEffect(() => {
    let alive = true;
    loadRegionTree().then((list) => { if (alive) setTree(list); });
    return () => { alive = false; };
  }, []);
  return tree;
}

/** 两页统一的所在地显示值：优先完整路径，树未加载/异常时回落服务端 regionName */
export function regionLabel(options: RegionOption[], id?: string | null, fallback?: string | null) {
  if (!id) return fallback ?? '';
  return options.find((o) => o.id === id)?.label ?? fallback ?? '';
}

const OPTION_LIMIT = 200;

/**
 * 省 / 市 / 区域三级层级选择（2026-11-11 与运营端交互对齐）。
 *
 * 交互与视觉严格对标运营端「账户详情 · 归属与作用域」的 antd Cascader：
 *  - 多列并排：省列 → 市列 → 区列，**悬停**即展开下一级（面板不关闭、不打断）；
 *  - **任意层级可点选**（等价 changeOnSelect）：点省即选定该省、点市即选定该市、点区即完成，
 *    与运营端一致，不再强制必须点到区，也不再需要「返回上级 / 全部省级」导航；
 *  - 触发框展示「省 / 市 / 区」完整路径（regionPathLabel），选中项带 ✓ 并以主色高亮；
 *  - 关键词检索保留为快捷入口（跨层级平铺完整路径），清除按钮保留；
 *  - 下拉 portal 到 body + 固定定位：不被 Panel 的 overflow-hidden 裁剪，宽度按容器实时测量，
 *    列宽不足时面板可宽于触发框（与 antd 一致），并夹取在视口内。
 */
const COL_W = 132; // 单列基准宽度（8 字省名 ×13px + 内边距）
const PANEL_PAD = 8;

export function RegionCascadeSelect({
  value, onChange, fallbackName, variant = 'profile', disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  /** 树未加载时用于显示的 regionName（dashboard 返回） */
  fallbackName?: string | null;
  variant?: 'profile' | 'account';
  disabled?: boolean;
}) {
  const tr = useMemberText();
  const tree = useRegionTree();
  const options = useRegionOptions();
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  /** 已展开的祖先链（悬停产生）：[] = 只有省列，[省] = 省 + 市列，[省, 市] = 三级齐全 */
  const [expanded, setExpanded] = useState<RegionNode[]>([]);
  const [box, setBox] = useState<{
    left: number; top: number; width: number; colWidth: number; maxHeight: number;
  } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusOnce = useRef(false);

  /** 当前应渲染的列：省列恒在，其后每展开一级追加一列（最多三级） */
  const columns = useMemo(() => {
    const cols: { level: number; nodes: RegionNode[] }[] = [{ level: 1, nodes: tree }];
    expanded.forEach((n) => {
      if (n.children?.length) cols.push({ level: cols.length + 1, nodes: n.children });
    });
    return cols.slice(0, 3);
  }, [tree, expanded]);

  /** 当前所选区域的完整祖先链 id（省 / 市 / 区），用于打开时预展开与整条路径高亮 */
  const pathIds = useMemo(
    () => new Set(collectRegionPathNodes(tree, value).map((n) => n.id)),
    [tree, value],
  );

  /** 按所在容器实时测量：宽度至少容纳全部列；空间不足时向上翻转、左右夹取在视口内 */
  const place = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const n = columns.length || 1;
    const need = n * COL_W + PANEL_PAD;
    const width = Math.min(Math.max(r.width, need), window.innerWidth - 16);
    const below = window.innerHeight - r.bottom - 12;
    const maxHeight = Math.min(320, Math.max(180, below));
    const flip = below < 220 && r.top > below;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    setBox({
      left,
      top: flip ? Math.max(8, r.top - 4 - Math.min(320, r.top - 12)) : r.bottom + 4,
      width,
      colWidth: Math.max(COL_W, (width - PANEL_PAD) / n),
      maxHeight,
    });
  }, [columns.length]);

  // 位置测量 + 首次打开时聚焦检索框（悬停展开导致列数变化时不重复抢焦点）
  useEffect(() => {
    if (!open) {
      focusOnce.current = false;
      setBox(null);
      return undefined;
    }
    place();
    if (focusOnce.current) return undefined;
    focusOnce.current = true;
    const timer = window.setTimeout(() => searchRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open, place]);

  // 点外部 / Esc 关闭；滚动与缩放时重新测量
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (wrapRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, place]);

  // 收起后复位：下次打开始终从「全部省级行政区」开始
  useEffect(() => { if (!open) { setExpanded([]); setKeyword(''); } }, [open]);

  /** 触发框回填：任意层级都显示完整路径，树未就绪时回落服务端 regionName */
  const selected = useMemo(
    () => regionPathLabel(tree, value) || fallbackName || '',
    [tree, value, fallbackName],
  );
  const kw = keyword.trim();
  const searchMode = kw.length > 0;
  const filtered = useMemo(
    () => options.filter((o) => o.label.includes(kw)).slice(0, OPTION_LIMIT),
    [options, kw],
  );

  const close = () => { setOpen(false); };
  /** 点击任意层级即完成选择（等价 antd Cascader 的 changeOnSelect） */
  const commit = (node: RegionNode) => {
    onChange(node.id);
    close();
  };
  /** 悬停展开下一级；叶子节点悬停时收掉其后多余的列 */
  const hoverNode = (depth: number, node: RegionNode) => {
    const hasChildren = !!node.children?.length;
    setExpanded((prev) => {
      if (!hasChildren) return prev.length <= depth ? prev : prev.slice(0, depth);
      if (prev[depth]?.id === node.id) return prev;
      return [...prev.slice(0, depth), node];
    });
  };

  const shellStyle: CSSProperties = variant === 'account'
    ? { ...CONTROL, padding: '6px 12px', fontSize: 13.5 }
    : CONTROL;
  const rowStyle: CSSProperties = {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6,
    width: '100%', textAlign: 'left', border: 'none', boxSizing: 'border-box',
    color: '#2a2118', fontSize: 13, padding: '6px 8px', borderRadius: 6,
    cursor: 'pointer', lineHeight: '20px',
  };

  return (
    <div ref={wrapRef} data-testid="region-wrap" style={{ position: 'relative', width: '100%', minWidth: 0 }}>
      <button
        type="button"
        disabled={disabled}
        data-testid="region-select"
        data-value={value}
        data-label={selected}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          setKeyword('');
          // 打开时预展开到已选路径：列表直接回填已填写的省 / 市 / 区（与运营端 Cascader 一致）
          if (!open) setExpanded(collectRegionPathNodes(tree, value));
          setOpen((v) => !v);
        }}
        style={{
          ...shellStyle, display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          gap: 8, textAlign: 'left', cursor: disabled ? 'not-allowed' : 'pointer',
          ...(disabled ? { background: '#f5f1ea' } : {}),
        }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: selected ? '#2a2118' : '#8a7a64' }}>
          {selected || tr('regionPlaceholder', '请选择所在地')}
        </span>
        <span aria-hidden style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {value && !disabled && (
            <span
              role="button"
              tabIndex={0}
              title={tr('regionClear', '清除选择')}
              data-testid="region-clear"
              onClick={(e) => { e.stopPropagation(); onChange(''); setOpen(false); }}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); onChange(''); setOpen(false); } }}
              style={{ color: '#8a7a64', fontSize: 15, lineHeight: 1 }}
            >
              ×
            </span>
          )}
          <span style={{ color: '#8a7a64', fontSize: 11 }}>▾</span>
        </span>
      </button>
      {open && box && createPortal(
        <div
          ref={panelRef}
          data-testid="region-dropdown"
          data-width-mode="container"
          data-columns={columns.length}
          role="listbox"
          style={{
            position: 'fixed', zIndex: 1000, left: box.left, top: box.top,
            width: box.width, minWidth: box.width, maxWidth: box.width, boxSizing: 'border-box',
            background: '#fff', border: '1px solid rgba(74,60,42,0.18)', borderRadius: 8,
            boxShadow: '0 8px 24px rgba(42,33,24,0.14)', padding: 4,
          }}
        >
          <input
            ref={searchRef}
            data-testid="region-search"
            value={keyword}
            placeholder={tr('regionSearch', '输入省 / 市 / 区名称筛选')}
            onChange={(e) => setKeyword(e.target.value)}
            style={{ ...CONTROL, padding: '7px 10px', fontSize: 13, margin: '2px 2px 4px' }}
          />
          {searchMode ? (
            <div
              data-testid="region-level-list"
              data-level="search"
              style={{ maxHeight: Math.max(120, box.maxHeight - 96), overflowY: 'auto' }}
            >
              {filtered.length === 0 ? (
                <div data-testid="region-empty" style={{ padding: '10px 8px', fontSize: 12.5, color: '#8a7a64' }}>
                  {tr('regionNoMatch', '未找到匹配的行政区')}
                </div>
              ) : filtered.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  role="option"
                  aria-selected={o.id === value}
                  data-testid="region-option"
                  data-value={o.id}
                  data-leaf="1"
                  data-name={o.label}
                  onClick={() => { onChange(o.id); close(); }}
                  style={{ ...rowStyle, background: o.id === value ? '#fff4e8' : 'transparent' }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{o.label}</span>
                </button>
              ))}
            </div>
          ) : (
            <div
              data-testid="region-level-list"
              data-level={String(columns.length)}
              style={{
                display: 'flex', alignItems: 'stretch',
                maxHeight: Math.max(120, box.maxHeight - 96),
              }}
            >
              {columns.map((col, ci) => (
                <div
                  key={col.level}
                  data-testid="region-column"
                  data-level={String(col.level)}
                  style={{
                    width: box.colWidth, flex: '0 0 auto', minWidth: 0,
                    overflowY: 'auto', overflowX: 'hidden', padding: '0 2px',
                    borderRight: ci < columns.length - 1 ? '1px solid rgba(74,60,42,0.10)' : 'none',
                  }}
                >
                  {col.nodes.length === 0 ? (
                    <div data-testid="region-empty" style={{ padding: '10px 8px', fontSize: 12.5, color: '#8a7a64' }}>
                      {tr('regionNoMatch', '未找到匹配的行政区')}
                    </div>
                  ) : col.nodes.map((node) => {
                    const hasChildren = !!node.children?.length;
                    const isSel = node.id === value;
                    const isActive = expanded[ci]?.id === node.id;
                    const onPath = pathIds.has(node.id);
                    return (
                      <button
                        key={node.id}
                        type="button"
                        role="option"
                        aria-selected={isSel}
                        data-testid="region-option"
                        data-value={node.id}
                        data-name={node.name}
                        data-level={col.level}
                        data-column={col.level}
                        data-has-children={hasChildren ? '1' : '0'}
                        data-selected={isSel ? '1' : '0'}
                        data-expanded={isActive ? '1' : '0'}
                        onMouseEnter={() => hoverNode(ci, node)}
                        onClick={() => commit(node)}
                        style={{
                          ...rowStyle,
                          // 已选路径（省 / 市 / 区）整条高亮，与运营端 Cascader 的浅粉路径一致。
                          // 预展开后路径节点同时是「已展开」态，故 onPath 优先级须高于 isActive，
                          // 否则整条路径会被 isActive 的米色 #f6efe4 盖掉，浅粉高亮不生效。
                          background: isSel || onPath ? '#fbeee2' : isActive ? '#f6efe4' : 'transparent',
                          ...(onPath && !isSel ? { fontWeight: 600 } : {}),
                          ...(isSel ? { color: '#D24830', fontWeight: 600 } : {}),
                        }}
                      >
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {node.name}
                        </span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                          {isSel && <span data-testid="region-check" style={{ fontSize: 12 }}>✓</span>}
                          {hasChildren && (
                            <span data-testid="region-arrow" aria-hidden style={{ color: '#8a7a64', fontSize: 12 }}>▸</span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
          <div
            data-testid="region-cascade-hint"
            style={{ marginTop: 4, padding: '5px 6px 1px', borderTop: '1px solid rgba(74,60,42,0.10)', fontSize: 11.5, color: '#8a7a64' }}
          >
            {tr('regionCascadeHint', '悬停展开下一级，点击任意层级即可选中')}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

export const RegionSelect = RegionCascadeSelect;

/* ───────── 证件影像：区域即入口 ───────── */

export function PhotoPreview({ url, onClose }: { url: string; onClose: () => void }) {
  const tr = useMemberText();
  return (
    <div
      data-testid="photo-preview"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, zIndex: 80, display: 'flex', alignItems: 'center',
        justifyContent: 'center', background: 'rgba(30,24,16,0.65)', padding: 24,
      }}
    >
      <div style={{ position: 'relative', maxWidth: '90vw' }} onClick={(e) => e.stopPropagation()}>
        <div style={{ fontSize: 13, color: '#fff', marginBottom: 8 }}>{tr('photoPreviewTitle', '证件影像预览')}</div>
        <img src={url} alt="" style={{ maxHeight: '78vh', maxWidth: '90vw', borderRadius: 10, background: '#fff' }} />
        <button
          type="button"
          onClick={onClose}
          style={{ position: 'absolute', top: -12, right: -12, width: 28, height: 28, borderRadius: '50%', border: 'none', background: '#fff', color: '#2a2118', cursor: 'pointer' }}
        >
          ×
        </button>
      </div>
    </div>
  );
}

/**
 * 证件单面区域（2026-11-12 收口）：直接委托共享 `CertPhotoBox`。
 *
 * 与「业务申请表单 · 主体资质材料」的证件框共用唯一真源：
 *  - 固定 16:10（aspect-ratio），不再写死 72 / 132px 高度；
 *  - 空态虚线大框，有图时 hover 浮出「预览 / 替换 / 删除」；
 *  - data-testid 契约（cert-area-${side} / cert-actions-${side} /
 *    cert-{preview,replace,remove}-${side}）由共享组件保证，历史验收脚本零改动。
 * variant='cell' 仅收窄最大宽度（账户详情双列网格），比例不变。
 */
export function CertPhotoArea({
  label, url, side, onPick, onRemove, onPreview, busy, variant = 'block', readOnly = false,
}: {
  label: string;
  url: string;
  side: 'front' | 'back';
  onPick: (f: File) => void;
  onRemove: () => void;
  onPreview: (url: string) => void;
  busy?: boolean;
  variant?: 'block' | 'cell';
  /** 查看态：16:10 比例不变，仅保留「预览」，避免改了却不落库 */
  readOnly?: boolean;
}) {
  const tr = useMemberText();
  // 共享组件传入的 key 带 `common:member.` 前缀；useMemberText 只接受裸键，故剥离前缀，
  // 让账户详情既有的 i18n 词条继续生效（未登记词条走中文兜底）。
  const trBox = (key: string, fallback: string) =>
    tr(key.replace(/^common:member\./, ''), fallback);
  return (
    <CertPhotoBox
      label={label}
      url={url}
      side={side}
      onPick={onPick}
      onRemove={onRemove}
      onPreview={onPreview}
      busy={busy}
      readOnly={readOnly}
      tr={trBox}
      maxWidth={variant === 'cell' ? 200 : undefined}
    />
  );
}

/* ───────── 民族：可输入可下拉的组合框（56 个民族） ───────── */

/** 56 民族 / 归一函数：从共享包引入并原样再导出，保持原有 import 路径兼容 */
export { NATIONS_56, matchNation };

/**
 * 民族组合框（2026-11-10 账户详情二次收口）：既能手动输入，也能从 56 民族下拉选择。
 *  - 身份证识别回填：识别结果经 matchNation 归一为全称后写入；
 *  - 人工输入：直接在输入框键入（保留任意文本，未命中列表也允许）；
 *  - 列表选择：聚焦展开全部 / 按输入过滤的 56 民族，点击即选中并写回全称。
 * 宽度跟随容器（portal 到 body，不被 Panel 裁剪）。
 */
export function NationCombobox({
  value, onChange, variant = 'profile', disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  variant?: 'profile' | 'account';
  disabled?: boolean;
}) {
  const tr = useMemberText();
  const [open, setOpen] = useState(false);
  const [kw, setKw] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);

  const shellStyle: CSSProperties = variant === 'account'
    ? { ...CONTROL, padding: '6px 12px', fontSize: 13.5 }
    : CONTROL;

  const place = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 12;
    const flip = below < 220 && r.top > below;
    setBox({
      left: r.left,
      top: flip ? Math.max(8, r.top - 4 - Math.min(260, r.top - 12)) : r.bottom + 4,
      width: r.width,
      maxHeight: Math.min(260, Math.max(160, below)),
    });
  }, []);

  useEffect(() => {
    if (!open) { setBox(null); return; }
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (wrapRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    place();
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, place]);

  useEffect(() => { if (!open) setKw(''); }, [open]);

  const q = kw.trim();
  const filtered = useMemo(() => {
    if (!q) return NATIONS_56;
    return NATIONS_56.filter((n) => n.includes(q) || n.replace(/族$/, '').includes(q));
  }, [q]);

  const select = (n: string) => { onChange(n); setKw(''); setOpen(false); };

  return (
    <div ref={wrapRef} data-testid="nation-combo" style={{ position: 'relative', width: '100%', minWidth: 0 }}>
      <input
        data-testid="nation-input"
        data-value={value}
        value={value}
        disabled={disabled}
        placeholder={tr('nationPlaceholder', '请选择或输入民族')}
        onChange={(e) => { onChange(e.target.value); setKw(e.target.value); if (!open) setOpen(true); }}
        onFocus={() => { setKw(''); setOpen(true); }}
        style={{ ...shellStyle, ...(disabled ? { background: '#f5f1ea' } : {}) }}
      />
      {open && box && createPortal(
        <div
          ref={panelRef}
          data-testid="nation-dropdown"
          role="listbox"
          style={{
            position: 'fixed', zIndex: 1000, left: box.left, top: box.top,
            width: box.width, minWidth: box.width, maxWidth: box.width, boxSizing: 'border-box',
            background: '#fff', border: '1px solid rgba(74,60,42,0.18)', borderRadius: 8,
            boxShadow: '0 8px 24px rgba(42,33,24,0.14)', padding: 6,
          }}
        >
          <div data-testid="nation-list" style={{ maxHeight: box.maxHeight - 12, overflowY: 'auto', display: 'grid', gridTemplateColumns: 'repeat(2,1fr)', gap: 4 }}>
            {filtered.length === 0 ? (
              <div data-testid="nation-empty" style={{ gridColumn: '1 / -1', padding: '8px', fontSize: 12.5, color: '#8a7a64' }}>
                {tr('nationNoMatch', '未找到匹配的民族')}
              </div>
            ) : filtered.map((n) => (
              <button
                key={n}
                type="button"
                role="option"
                aria-selected={n === value}
                data-testid="nation-option"
                data-value={n}
                onClick={() => select(n)}
                style={{
                  border: 'none', background: n === value ? '#fff4e8' : 'transparent',
                  color: '#2a2118', fontSize: 12.5, textAlign: 'left',
                  padding: '6px 8px', borderRadius: 6, cursor: 'pointer',
                }}
              >
                {n}
              </button>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

/* ───────── 出生日期：输入框 + 日历组件 ───────── */

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
const parseYmd = (v?: string | null): { y: number; m: number; d: number } | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((v ?? '').trim());
  return m ? { y: +m[1], m: +m[2], d: +m[3] } : null;
};

/**
 * 出生日期选择器（2026-11-10 账户详情二次收口）：输入框直接键入 + 日历快选。
 *  - 身份证识别回填：识别结果经 toDateStr 归一为 YYYY-MM-DD 后写入；
 *  - 人工输入：直接键入 YYYY-MM-DD；
 *  - 日历快选：聚焦展开年月导航 + 日网格，点击即写回 YYYY-MM-DD。
 * 宽度跟随容器（portal 到 body，不被 Panel 裁剪）。
 */
export function BirthDatePicker({
  value, onChange, variant = 'profile', disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  variant?: 'profile' | 'account';
  disabled?: boolean;
}) {
  const tr = useMemberText();
  const today = new Date();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<{ y: number; m: number }>(() => {
    const p = parseYmd(value) ?? { y: today.getFullYear() - 20, m: 1 };
    return { y: p.y, m: p.m };
  });
  const wrapRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);

  const shellStyle: CSSProperties = variant === 'account'
    ? { ...CONTROL, padding: '6px 12px', fontSize: 13.5 }
    : CONTROL;

  const place = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 12;
    const flip = below < 220 && r.top > below;
    setBox({
      left: r.left,
      top: flip ? Math.max(8, r.top - 4 - Math.min(320, r.top - 12)) : r.bottom + 4,
      width: r.width,
      maxHeight: Math.min(320, Math.max(200, below)),
    });
  }, []);

  useEffect(() => {
    if (!open) { setBox(null); return; }
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (wrapRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    place();
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, place]);

  // 关闭后若 value 变化（如识别回填 / 手动输入）同步视图月份，便于再次打开时定位。
  useEffect(() => {
    if (!open) { const p = parseYmd(value); if (p) setView({ y: p.y, m: p.m }); }
  }, [value, open]);

  const daysInMonth = new Date(view.y, view.m, 0).getDate();
  const leadBlanks = new Date(view.y, view.m - 1, 1).getDay();
  const selected = parseYmd(value);
  const isSel = (d: number) => !!selected && selected.y === view.y && selected.m === view.m && selected.d === d;
  const isToday = (d: number) =>
    d === today.getDate() && view.m === today.getMonth() + 1 && view.y === today.getFullYear();

  const stepMonth = (delta: number) => {
    setView((v) => {
      const total = v.y * 12 + (v.m - 1) + delta;
      return { y: Math.floor(total / 12), m: (total % 12) + 1 };
    });
  };
  const pickDay = (d: number) => {
    onChange(`${view.y}-${String(view.m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
    setOpen(false);
  };

  const cells: React.ReactNode[] = [];
  for (let i = 0; i < leadBlanks; i += 1) {
    cells.push(<span key={`b${i}`} style={{ display: 'block' }} />);
  }
  for (let d = 1; d <= daysInMonth; d += 1) {
    cells.push(
      <button
        key={d}
        type="button"
        data-testid="birthdate-day"
        data-day={d}
        aria-selected={isSel(d)}
        onClick={() => pickDay(d)}
        style={{
          border: 'none', borderRadius: 6, cursor: 'pointer', fontSize: 12.5, padding: '5px 0',
          background: isSel(d) ? '#D24830' : 'transparent', color: isSel(d) ? '#fff' : isToday(d) ? '#D24830' : '#2a2118',
          fontWeight: isSel(d) || isToday(d) ? 600 : 400,
        }}
      >
        {d}
      </button>,
    );
  }

  return (
    <div ref={wrapRef} data-testid="birthdate-picker" style={{ position: 'relative', width: '100%', minWidth: 0 }}>
      <input
        data-testid="birthdate-input"
        data-value={value}
        value={value}
        disabled={disabled}
        placeholder={tr('birthPlaceholder', 'YYYY-MM-DD')}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => { const p = parseYmd(value); if (p) setView({ y: p.y, m: p.m }); setOpen(true); }}
        style={{ ...shellStyle, ...(disabled ? { background: '#f5f1ea' } : {}) }}
      />
      {open && box && createPortal(
        <div
          ref={panelRef}
          data-testid="birthdate-calendar"
          role="dialog"
          style={{
            position: 'fixed', zIndex: 1000, left: box.left, top: box.top,
            width: Math.max(box.width, 240), boxSizing: 'border-box',
            background: '#fff', border: '1px solid rgba(74,60,42,0.18)', borderRadius: 8,
            boxShadow: '0 8px 24px rgba(42,33,24,0.14)', padding: 10,
          }}
        >
          <div data-testid="birthdate-nav" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
            <div style={{ display: 'flex', gap: 2 }}>
              <button type="button" data-testid="bd-year-prev" onClick={() => setView((v) => ({ y: v.y - 1, m: v.m }))} style={navBtn}>«</button>
              <button type="button" data-testid="bd-month-prev" onClick={() => stepMonth(-1)} style={navBtn}>‹</button>
            </div>
            <span data-testid="birthdate-title" style={{ fontSize: 13, fontWeight: 600, color: '#2a2118' }}>
              {view.y} 年 {String(view.m).padStart(2, '0')} 月
            </span>
            <div style={{ display: 'flex', gap: 2 }}>
              <button type="button" data-testid="bd-month-next" onClick={() => stepMonth(1)} style={navBtn}>›</button>
              <button type="button" data-testid="bd-year-next" onClick={() => setView((v) => ({ y: v.y + 1, m: v.m }))} style={navBtn}>»</button>
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,1fr)', gap: 2, marginBottom: 4 }}>
            {WEEKDAYS.map((w) => (
              <span key={w} style={{ display: 'block', textAlign: 'center', fontSize: 11, color: '#8a7a64', padding: '2px 0' }}>{w}</span>
            ))}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,1fr)', gap: 2 }}>
            {cells}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

const navBtn: CSSProperties = {
  border: 'none', background: '#f5f1ea', color: '#4c4236', width: 24, height: 24,
  borderRadius: 6, cursor: 'pointer', fontSize: 14, lineHeight: 1,
};
