import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  InvitationHealth,
  ProjectElement,
  ElementBindings,
  VariableMappingDialogProps,
  BlockVerdict,
  HealthCandidate,
} from './types';
import { VariableRow } from './VariableRow';
import { CanvasPicker } from './CanvasPicker';
import { usePickState } from './usePickState';
import { autoMatchVars } from './autoMatch';
import { getProjectPages, seedElementBindings } from './canvasGeom';

/** 三级阻断裁决（纯函数，三端共用同一份语义） */
function computeBlocking(
  health: InvitationHealth,
  mapping: Record<string, string>,
  elementBindings: ElementBindings,
  tk: (k: string, opts?: Record<string, unknown>) => string,
): BlockVerdict {
  const candidates = health.candidates ?? [];
  const varCount = health.vars.length;
  const mappedVarKeys = health.vars.filter((v) => mapping[v.key]).length;
  const elementMapped = Object.keys(elementBindings).length;
  const totalMapped = mappedVarKeys + elementMapped;

  if (candidates.length === 0) {
    return { blocked: true, blockCode: 'NO_USABLE_COLUMN', blockReason: tk('noUsableColumn'), amber: false, amberCount: 0 };
  }
  if (varCount > 0 && totalMapped === 0) {
    return { blocked: true, blockCode: 'NO_MAPPING_AT_ALL', blockReason: tk('noMappingAtAll'), amber: false, amberCount: 0 };
  }
  const guestNameCovered =
    !!mapping['guest_name'] || Object.values(elementBindings).some((e) => e.key === 'guest_name');
  if (varCount > 0 && health.vars.some((v) => v.key === 'guest_name') && !guestNameCovered) {
    return { blocked: true, blockCode: 'REQUIRED_UNMAPPED', blockReason: tk('requiredUnmapped'), amber: false, amberCount: 0 };
  }
  const amber = varCount > 0 && mappedVarKeys > 0 && mappedVarKeys < varCount;
  return { blocked: false, amber, amberCount: varCount - mappedVarKeys };
}

/** health 为 null（对话框已挂载但体检数据尚未返回）时的安全兜底裁决，避免首屏/未加载即崩溃 */
const NO_BLOCK: BlockVerdict = { blocked: false, blockCode: undefined, blockReason: '', amber: false, amberCount: 0 };

/* ── 内联样式表（共享包不依赖宿主 Tailwind：任意值类名不会被生成，见 VariableRow 注释） ── */
const S: Record<string, CSSProperties> = {
  overlay: {
    position: 'fixed',
    inset: 0,
    zIndex: 1300,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'rgba(0,0,0,.6)',
    padding: 16,
  },
  card: {
    width: '100%',
    maxWidth: 672,
    maxHeight: '88vh',
    overflowY: 'auto',
    background: '#fff',
    borderRadius: 8,
    padding: 24,
    boxShadow: '0 12px 32px rgba(15,23,42,.24)',
    boxSizing: 'border-box',
  },
  title: { margin: '0 0 16px', fontSize: 18, fontWeight: 600, color: '#1f2937' },
  tabs: { display: 'flex', gap: 8, marginBottom: 16 },
  tabOn: {
    borderRadius: 6,
    background: '#c81e42',
    color: '#fff',
    border: '1px solid #c81e42',
    padding: '6px 16px',
    fontSize: 14,
    cursor: 'pointer',
  },
  tabOff: {
    borderRadius: 6,
    background: '#fff',
    color: '#374151',
    border: '1px solid #d1d5db',
    padding: '6px 16px',
    fontSize: 14,
    cursor: 'pointer',
  },
  amber: {
    borderRadius: 6,
    background: '#fef3c7',
    color: '#b45309',
    padding: '10px 16px',
    fontSize: 14,
    marginBottom: 16,
  },
  blocked: {
    borderRadius: 6,
    background: '#fef2f2',
    color: '#dc2626',
    padding: '8px 12px',
    fontSize: 12,
    marginBottom: 12,
  },
  varList: { display: 'flex', flexDirection: 'column', gap: 8 },
  noVars: {
    borderRadius: 6,
    background: '#f9fafb',
    color: '#6b7280',
    padding: '24px 16px',
    textAlign: 'center',
    fontSize: 14,
  },
  hint: { marginTop: 12, borderRadius: 4, background: '#f9fafb', color: '#6b7280', fontSize: 12, padding: '4px 12px' },
  footer: { marginTop: 20, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  pagerGroup: { display: 'flex', alignItems: 'center', gap: 8 },
  pagerBtn: {
    borderRadius: 6,
    border: '1px solid #d1d5db',
    background: '#fff',
    color: '#374151',
    padding: '6px 12px',
    fontSize: 14,
    cursor: 'pointer',
  },
  pagerText: { fontSize: 14, color: '#4b5563' },
  actions: { display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto' },
  cancel: {
    borderRadius: 6,
    border: '1px solid #d1d5db',
    background: '#fff',
    color: '#374151',
    padding: '6px 16px',
    fontSize: 14,
    cursor: 'pointer',
  },
  save: {
    borderRadius: 6,
    border: 'none',
    background: '#2563eb',
    color: '#fff',
    padding: '6px 16px',
    fontSize: 14,
    cursor: 'pointer',
  },
};

/**
 * 三端复用的「请柬变量绑定」对话框（S5 / 2026-10-25 界面重构）。
 *
 * - 变量视图：模板预置变量 → 名单列映射，展示**字段名称**；打开时按名称归一化做自动匹配，
 *   命中即预填并标示，未命中留空高亮；用户手动选择后不再被自动结果覆盖。
 * - 画布视图（原「画布点选」）：弹窗内直接渲染作品画布（复用 SchemaRenderer），画布上点选对象 →
 *   虚线描边框 + 浮层选字段；底栏「上一页 / 第X / N页 / 下一页」翻页绑定。
 * - 三级阻断 UI：硬阻断禁用主按钮；琥珀放行列「将留空/隐藏，共 N 张」。
 */
export function VariableMappingDialog(props: VariableMappingDialogProps) {
  const {
    open,
    health,
    elements,
    previewSchema,
    i18nPrefix = 'invitationMapping',
    onClose,
    onSaveMapping,
    onSaveElementBindings,
    onPaired,
  } = props;
  const { t } = useTranslation(['common']);
  const tk = (k: string, opts?: Record<string, unknown>) => t(`common:${i18nPrefix}.${k}`, opts);

  const [mapping, setMapping] = useState<Record<string, string>>({});
  /** 由自动匹配预填的变量 key（用户手动改过即移除，徽章随之消失） */
  const [autoKeys, setAutoKeys] = useState<string[]>([]);
  const pick = usePickState();
  const [mode, setMode] = useState<'variable' | 'element'>('variable');
  const [pageIndex, setPageIndex] = useState(0);
  const [saving, setSaving] = useState(false);
  /** 手动修正过的变量 key：同一会话内即便 health 重算也不回退成自动值 */
  const manualRef = useRef<Set<string>>(new Set());

  const pages = useMemo(() => getProjectPages(previewSchema), [previewSchema]);
  const pageCount = pages.length;

  // 打开/切换项目时重置本地态（health 可能尚未加载，需先判空）
  useEffect(() => {
    if (!open || !health) return;
    const base = health.mapping ?? {};
    // 自动匹配只作用于「原本没有映射」的变量；已有映射（含用户上次的手动结果）优先，绝不被覆盖
    const auto = autoMatchVars(health.vars, health.candidates ?? [], base);
    setMapping({ ...auto.matched, ...base });
    setAutoKeys(auto.matchedKeys);
    manualRef.current = new Set();
    // 画布视图的既有绑定回填：previewSchema 已注入项目级 elementBindings，
    // 与「模板基准 elements」求差得到用户手绑的项（详见 seedElementBindings 注释）
    pick.setBindings(seedElementBindings(previewSchema, elements, health.vars));
    pick.setSelectedId(null);
    setMode(health.vars.length > 0 || pageCount === 0 ? 'variable' : 'element');
    setPageIndex(0);
    setSaving(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, health?.projectId]);

  const verdict = useMemo(
    () => (health ? computeBlocking(health, mapping, pick.bindings, tk) : NO_BLOCK),
    [health, mapping, pick.bindings, tk],
  );

  /** 画布视图可用性：有可渲染页面（elements 快照兜底） */
  const dModeAvailable = pageCount > 0 || (elements ?? []).length > 0;

  // health 为 null（对话框已挂载但体检数据尚未返回）时不渲染，避免读取 null.mapping 崩溃
  if (!open || !health) return null;

  const handleField = (v: { key: string }, fieldKey: string) => {
    setMapping((prev) => {
      const next = { ...prev };
      if (fieldKey) next[v.key] = fieldKey;
      else delete next[v.key];
      return next;
    });
    // 手动结果优先级最高：摘掉自动匹配徽章，本次会话内不再被自动值回填
    manualRef.current.add(v.key);
    setAutoKeys((prev) => (prev.includes(v.key) ? prev.filter((k) => k !== v.key) : prev));
  };

  // 字段配对（保存映射，不耦合生成）。保存成功 → 标记配对完成并关闭对话框。
  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveMapping(mapping);
      await onSaveElementBindings(pick.bindings);
      onPaired?.();
      onClose();
    } catch {
      /* 保存失败：保持对话框打开，由调用方 onSave* 处理错误提示（含 409 容错） */
    } finally {
      setSaving(false);
    }
  };

  // 跳过字段配对（如 NO_MAPPING_AT_ALL：无变量可映射）。直接标记配对完成并关闭。
  const handleSkip = async () => {
    setSaving(true);
    try {
      onPaired?.();
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const canGenerate = !verdict.blocked || verdict.blockCode === 'NO_MAPPING_AT_ALL';

  /** 画布视图翻页 → 清空选中（旧页的描边框/浮层不应留在新页上） */
  const goPage = (next: number) => {
    const clamped = Math.min(Math.max(0, next), Math.max(0, pageCount - 1));
    if (clamped === pageIndex) return;
    setPageIndex(clamped);
    pick.setSelectedId(null);
  };

  return (
    <div style={S.overlay} onClick={onClose}>
      <div
        style={S.card}
        onClick={(e) => e.stopPropagation()}
        data-testid="pairing-dialog"
      >
        <h3 style={S.title}>{tk('title')}</h3>

        {/* 模式切换 */}
        <div style={S.tabs}>
          <button
            data-testid="mode-variable"
            onClick={() => setMode('variable')}
            style={mode === 'variable' ? S.tabOn : S.tabOff}
          >
            {tk('modeVariable')}
          </button>
          <button
            data-testid="mode-canvas"
            onClick={() => dModeAvailable && setMode('element')}
            disabled={!dModeAvailable}
            style={{ ...(mode === 'element' ? S.tabOn : S.tabOff), opacity: dModeAvailable ? 1 : 0.4 }}
          >
            {tk('modeElement')}
          </button>
        </div>

        {/* 阻断/警告条 */}
        {verdict.blocked ? <div style={S.blocked}>{verdict.blockReason}</div> : null}
        {verdict.amber ? (
          <div data-testid="amber-bar" style={S.amber}>
            {tk('willBeEmpty', { count: verdict.amberCount })}
          </div>
        ) : null}

        {/* 主体 */}
        {mode === 'variable' ? (
          <div style={S.varList} data-testid="var-list">
            {health.vars.length === 0 ? (
              <div style={S.noVars}>{tk('noVarsHint')}</div>
            ) : (
              health.vars.map((v, i) => (
                <VariableRow
                  key={v.key}
                  v={v}
                  index={i}
                  autoMatched={autoKeys.includes(v.key)}
                  candidates={health.candidates}
                  value={mapping[v.key]}
                  onChange={(fk) => handleField(v, fk)}
                  i18nPrefix={i18nPrefix}
                />
              ))
            )}
          </div>
        ) : (
          <CanvasPicker
            elements={elements ?? []}
            candidates={health.candidates}
            bindings={pick.bindings}
            previewSchema={previewSchema}
            selectedId={pick.selectedId}
            pageIndex={pageIndex}
            onSelect={pick.setSelectedId}
            onSetField={pick.setField}
            i18nPrefix={i18nPrefix}
          />
        )}

        {/* 非阻断提示 */}
        {health.orphaned.length ? (
          <div style={S.hint}>{tk('orphanedHint', { count: health.orphaned.length })}</div>
        ) : null}
        {health.superseded.length ? (
          <div style={{ ...S.hint, marginTop: 4 }}>{tk('supersededHint', { count: health.superseded.length })}</div>
        ) : null}

        {/* 底部操作：画布视图左侧为翻页条（对齐 image#4），右侧恒为 取消 / 保存配对 */}
        <div style={S.footer}>
          <div style={S.pagerGroup}>
            {mode === 'element' && pageCount > 1 ? (
              <>
                <button
                  data-testid="canvas-page-prev"
                  onClick={() => goPage(pageIndex - 1)}
                  disabled={pageIndex <= 0}
                  style={{ ...S.pagerBtn, opacity: pageIndex <= 0 ? 0.4 : 1 }}
                >
                  {tk('prevPage')}
                </button>
                <span data-testid="canvas-page-indicator" style={S.pagerText}>
                  {tk('pageOf', { current: pageIndex + 1, total: pageCount })}
                </span>
                <button
                  data-testid="canvas-page-next"
                  onClick={() => goPage(pageIndex + 1)}
                  disabled={pageIndex >= pageCount - 1}
                  style={{ ...S.pagerBtn, opacity: pageIndex >= pageCount - 1 ? 0.4 : 1 }}
                >
                  {tk('nextPage')}
                </button>
              </>
            ) : null}
          </div>

          <div style={S.actions}>
            <button onClick={onClose} style={S.cancel}>
              {tk('cancel')}
            </button>
            {verdict.blockCode === 'NO_MAPPING_AT_ALL' ? (
              <button onClick={handleSkip} disabled={saving} style={{ ...S.cancel, opacity: saving ? 0.5 : 1 }}>
                {tk('skipUnified')}
              </button>
            ) : null}
            <button
              data-testid="pairing-save"
              onClick={handleSave}
              disabled={!canGenerate || saving}
              style={{ ...S.save, opacity: !canGenerate || saving ? 0.5 : 1 }}
            >
              {saving ? tk('saving') : tk('save')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export type { InvitationHealth, ProjectElement, ElementBindings, HealthCandidate };
