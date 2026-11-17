/**
 * CollectFieldDesigner — 「活动设计」字段采集选择器（Web 端）
 * ----------------------------------------------------------------------------
 * 位置：创建社交圈页，「基础信息」与「人员来源」之间。
 *
 * 职责（规范 docs/社交圈活动设计-字段采集选择器开发文档.md §3.4）：
 *   ① 字段选择器：**带复选框的下拉列表框**——12 个记录性占位符平铺会占掉近一屏，
 *     故收纳进下拉，触发器只显示「已选 N 项」，勾选在弹出层内完成；
 *   ② 实时预览：按所选字段的性质动态渲染控件（姓名=文本框 / 性别=单选 /
 *      称谓=按性别自动填充 / 地址备注=多行 / 图像日期=对应控件）；
 *   ③ 已选摘要：chips + 计数，可点 chip 移除。
 *
 * 设计原则：
 *   - 纯受控组件：value/onChange 由页面持有，提交时直接取用，无第二份状态副本；
 *   - 数据获取经 fetchEntries 注入：Web 端用 authFetch，运营端需带 ?subject=，
 *     故组件本身不关心作用域，可被两端复用同一份交互逻辑；
 *   - **必填项只是默认勾选，不再是锁定项**（2026-10-20 起）：婚礼场景常需
 *     「夫妇分别署名」——不采集合并的「姓名」而改采「丈夫姓名 / 夫人姓名」，
 *     故 requiredDef 字段默认勾选但允许取消，注册表语义不受影响；
 *   - 加载/错误/空三态完备，拉取失败不阻塞页面其余部分（与来源列表容错口径一致）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { buildCollectDefs, type CollectFieldDef, type CollectRegistryEntry } from '@h5design/core';
import { LongTextInput } from '@h5design/long-text';

export interface CollectFieldDesignerProps {
  /** 受控：当前选中的占位符 key 集合 */
  value: string[];
  onChange: (keys: string[]) => void;
  /** 注入数据获取（作用域差异由调用方处理）；返回记录性占位符条目 */
  fetchEntries: () => Promise<CollectRegistryEntry[]>;
  /** 只读（运营端 subject 监督闸门） */
  disabled?: boolean;
}

/** 控件类型小字（复选框旁的类型提示） */
const KIND_LABEL: Record<CollectFieldDef['kind'], string> = {
  text: '文本框',
  textarea: '多行文本',
  radio: '单选',
  select: '下拉',
  date: '日期',
  datetime: '日期时间',
  image: '图片',
  auto: '自动填充',
};

/** 性别选项显示名（radio 用；值与 core GENDER_VALUES 对齐） */
const GENDER_LABELS: Record<string, string> = { M: '男', F: '女', U: '保密' };

/** 按控件种类渲染预览控件（只读：这是给设计者看的「宾客填写视角」） */
function PreviewControl({ def }: { def: CollectFieldDef }) {
  const { t } = useTranslation(['common']);
  const ph = def.hint || (def.kind === 'auto' ? '' : `请输入${def.label}`);

  if (def.kind === 'auto') {
    return (
      <div className="flex items-center gap-2 rounded border border-dashed border-gray-300 bg-gray-50 px-2.5 py-1.5 text-sm text-gray-500">
        <span aria-hidden>🎯</span>
        <span>
          {def.autoFrom === 'gender'
            ? t('common:userCenter.circle.design.autoByGender', {
                defaultValue: '先生 / 女士（按性别自动填充）',
              })
            : t('common:userCenter.circle.design.autoGeneric', { defaultValue: '自动填充，无需填写' })}
        </span>
      </div>
    );
  }

  if (def.kind === 'radio') {
    const values = def.values ?? [];
    return (
      <div className="flex flex-wrap items-center gap-4 px-0.5 py-1.5">
        {values.map((v, i) => (
          <label key={v} className="flex items-center gap-1.5 text-sm text-gray-700">
            <input type="radio" name={`preview-${def.key}`} checked={i === 0} readOnly className="accent-[#0089e6]" />
            {GENDER_LABELS[v] ?? v}
          </label>
        ))}
      </div>
    );
  }

  if (def.kind === 'textarea') {
    return (
      <LongTextInput
        value=""
        onChange={() => {}}
        rows={2}
        placeholder={ph}
        maxLength={2000}
        textareaProps={{ readOnly: true }}
      />
    );
  }

  if (def.kind === 'image') {
    return (
      <div className="flex items-center gap-2 rounded border border-dashed border-gray-300 bg-gray-50 px-2.5 py-3 text-sm text-gray-400">
        <span aria-hidden>🖼</span>
        {t('common:userCenter.circle.design.imagePlaceholder', { defaultValue: '上传图片' })}
      </div>
    );
  }

  if (def.kind === 'date' || def.kind === 'datetime') {
    return (
      <input
        readOnly
        type={def.kind === 'datetime' ? 'datetime-local' : 'date'}
        placeholder={ph}
        className="w-full rounded border border-gray-300 bg-gray-50 px-2.5 py-1.5 text-sm text-gray-700"
      />
    );
  }

  return (
    <input
      readOnly
      type="text"
      placeholder={ph}
      maxLength={def.maxLen}
      className="w-full rounded border border-gray-300 bg-gray-50 px-2.5 py-1.5 text-sm text-gray-700 placeholder:text-gray-400"
    />
  );
}

export default function CollectFieldDesigner({ value, onChange, fetchEntries, disabled = false }: CollectFieldDesignerProps) {
  const { t } = useTranslation(['common']);
  const [entries, setEntries] = useState<CollectRegistryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [nonce, setNonce] = useState(0); // 重试计数（变一次即重新拉取）

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    void (async () => {
      try {
        const rows = await fetchEntries();
        if (!alive) return;
        setEntries(Array.isArray(rows) ? rows : []);
      } catch {
        if (!alive) return;
        setError(t('common:userCenter.circle.design.loadFailed', { defaultValue: '可采集字段加载失败，请重试' }));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [fetchEntries, nonce, t]);

  const previewDefs = buildCollectDefs(entries, value);

  const toggle = useCallback(
    (key: string, checked: boolean) => {
      if (checked) {
        const next = [...value, key];
        // 需求 3：勾选「姓名」时，自动在其后紧邻生成「称谓」「性别」字段
        // （称谓按性别自动填充，见 core deriveMemberTitle / inferTitle）
        if (key === 'guest_name') {
          let at = next.indexOf('guest_name');
          if (!next.includes('guest_title')) {
            next.splice(at + 1, 0, 'guest_title');
            at += 1;
          }
          if (!next.includes('gender')) next.splice(at + 1, 0, 'gender');
        }
        onChange(next);
      } else {
        onChange(value.filter((k) => k !== key));
      }
    },
    [value, onChange],
  );

  const selectAll = useCallback(() => {
    const all = entries.map((e) => e.key);
    onChange(Array.from(new Set([...all, ...value])));
  }, [entries, value, onChange]);

  // 必填项只是「默认勾选」，不再是锁定项（婚礼可分别署名，见组件头注释）
  const clearAll = useCallback(() => {
    onChange([]);
  }, [onChange]);

  const selectedCount = value.length;

  return (
    <div className="mt-4 rounded border border-gray-200 bg-white p-4">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-gray-800">
            {t('common:userCenter.circle.design.title', { defaultValue: '活动设计' })}
          </h3>
          <p className="mt-1 text-xs text-gray-500">
            {t('common:userCenter.circle.design.desc', {
              defaultValue: '选择需要向宾客采集的信息字段；勾选后即时预览宾客实际要填写的内容。',
            })}
          </p>
        </div>
        <span className="shrink-0 rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700">
          {t('common:userCenter.circle.design.selectedCount', {
            count: selectedCount,
            defaultValue: '已选 {{count}} 项',
          })}
        </span>
      </div>

      {loading && (
        <p className="py-6 text-center text-sm text-gray-400">
          {t('common:userCenter.circle.design.loading', { defaultValue: '正在加载可采集字段…' })}
        </p>
      )}

      {!loading && error && (
        <div className="flex items-center gap-3 rounded border border-red-200 bg-red-50 px-3 py-2">
          <span className="text-xs text-red-600">{error}</span>
          <button
            type="button"
            onClick={() => setNonce((n) => n + 1)}
            className="rounded border border-red-300 px-2 py-0.5 text-xs text-red-600 hover:bg-red-100"
          >
            {t('common:userCenter.circle.design.retry', { defaultValue: '重试' })}
          </button>
        </div>
      )}

      {!loading && !error && entries.length === 0 && (
        <p className="py-6 text-center text-sm text-gray-400">
          {t('common:userCenter.circle.design.empty', { defaultValue: '暂无可采集字段（占位符管理中尚无「记录性」字段）' })}
        </p>
      )}

      {!loading && !error && entries.length > 0 && (
        <>
          {/* ① 字段选择器：带复选框的下拉列表框（平铺 12 项会占掉近一屏，故收纳） */}
          <FieldPickerDropdown
            entries={entries}
            value={value}
            disabled={disabled}
            onToggle={toggle}
            onSelectAll={selectAll}
            onClearAll={clearAll}
          />

          {/* ② 实时预览：按字段性质动态渲染控件 */}
          <div className="mt-4 rounded border border-blue-100 bg-blue-50/40 p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-gray-700">
                {t('common:userCenter.circle.design.previewTitle', { defaultValue: '实时预览' })}
              </span>
              <span className="text-[11px] text-gray-400">
                {t('common:userCenter.circle.design.previewHint', { defaultValue: '宾客填写视角' })}
              </span>
            </div>
            {previewDefs.length === 0 ? (
              <p className="py-4 text-center text-xs text-gray-400">
                {t('common:userCenter.circle.design.emptyPreview', { defaultValue: '尚未选择任何字段' })}
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {previewDefs.map((def) => (
                  <div key={def.key}>
                    <label className="mb-1 block text-xs text-gray-500">
                      {def.label}
                      {def.required && <span className="ml-0.5 text-red-400">*</span>}
                    </label>
                    <PreviewControl def={def} />
                    {def.kind === 'auto' && (
                      <p className="mt-1 text-[11px] text-gray-400">
                        {t('common:userCenter.circle.design.autoHint', {
                          defaultValue: '根据性别自动填充，无需宾客填写',
                        })}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* ③ 已选摘要 */}
          {value.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {value.map((k) => {
                const e = entries.find((x) => x.key === k);
                return (
                  <span
                    key={k}
                    className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 text-xs text-blue-700"
                  >
                    {e?.label || k}
                    {!disabled && (
                      <button
                        type="button"
                        onClick={() => toggle(k, false)}
                        className="text-blue-400 hover:text-blue-700"
                        aria-label={t('common:button.cancel', { defaultValue: '取消' })}
                      >
                        ✕
                      </button>
                    )}
                  </span>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/* ─────────────────────────── 字段选择器（下拉收纳） ─────────────────────────── */

/**
 * 带复选框的下拉列表框。
 *
 * 为什么不用平铺网格：记录性占位符有 12 项，平铺会占掉近一屏，把「人员来源」
 * 等更重要的区域挤出首屏。收纳后创建页视觉重心回到活动本身。
 *
 * 交互口径：
 *  - 触发器一行：左「可采集字段」+ 右「已选 N / 共 M 项」+ 箭头；
 *  - 弹出层内是全量复选框列表（可滚动，max-h-64），顶部带全选 / 清空；
 *  - 点击弹出层外或按 Esc 关闭；弹出层内点击不冒泡关闭；
 *  - 必填项（requiredDef）默认勾选但**可取消**，徽标改「默认」+ tooltip 说明，
 *    不再用「必填」徽标造成"不能改"的误解（婚礼可分别署名）。
 */
function FieldPickerDropdown({
  entries,
  value,
  disabled,
  onToggle,
  onSelectAll,
  onClearAll,
}: {
  entries: CollectRegistryEntry[];
  value: string[];
  disabled: boolean;
  onToggle: (key: string, checked: boolean) => void;
  onSelectAll: () => void;
  onClearAll: () => void;
}) {
  const { t } = useTranslation(['common']);
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (ev: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(ev.target as Node)) setOpen(false);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const checkedCount = value.length;

  return (
    <div ref={boxRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        aria-expanded={open}
        aria-haspopup="listbox"
        className={`flex w-full items-center justify-between gap-2 rounded border px-3 py-2 text-left text-sm transition ${
          open ? 'border-[#0089e6]' : 'border-gray-300 hover:border-gray-400'
        } ${disabled ? 'cursor-not-allowed opacity-60' : 'bg-white'}`}
      >
        <span className="min-w-0 flex-1 truncate text-gray-700">
          {t('common:userCenter.circle.design.pickTitle', { defaultValue: '可采集字段' })}
        </span>
        <span className="shrink-0 text-xs text-gray-400">
          {t('common:userCenter.circle.design.dropdownCount', {
            count: checkedCount,
            total: entries.length,
            defaultValue: '已选 {{count}} / {{total}} 项',
          })}
        </span>
        <span className={`shrink-0 text-xs text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden>
          ▾
        </span>
      </button>

      {open && !disabled && (
        <div
          role="listbox"
          aria-multiselectable
          className="absolute left-0 right-0 top-full z-20 mt-1 max-h-64 overflow-y-auto rounded border border-gray-200 bg-white py-1 shadow-lg"
        >
          <div className="flex items-center justify-between gap-2 border-b border-gray-100 px-3 py-1.5">
            <span className="text-[11px] font-medium text-gray-500">
              {t('common:userCenter.circle.design.dropdownHint', {
                defaultValue: '勾选需要向宾客采集的字段；带「默认」徽标的为建议项，可取消',
              })}
            </span>
            <span className="flex shrink-0 gap-2">
              <button
                type="button"
                onClick={onSelectAll}
                className="rounded border border-gray-300 px-2 py-0.5 text-[11px] text-gray-600 hover:bg-gray-50"
              >
                {t('common:userCenter.circle.design.selectAll', { defaultValue: '全选' })}
              </button>
              <button
                type="button"
                onClick={onClearAll}
                className="rounded border border-gray-300 px-2 py-0.5 text-[11px] text-gray-600 hover:bg-gray-50"
              >
                {t('common:userCenter.circle.design.clearAll', { defaultValue: '清空' })}
              </button>
            </span>
          </div>
          {entries.map((e) => {
            const checked = value.includes(e.key);
            const isDefault = e.requiredDef === true;
            const kind = buildCollectDefs([e], [e.key])[0]?.kind ?? 'text';
            return (
              <label
                key={e.key}
                className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-gray-50"
                title={
                  isDefault
                    ? t('common:userCenter.circle.design.defaultBadgeHint', {
                        defaultValue: '该字段在占位符管理中设为必填，创建时默认勾选；可取消勾选',
                      })
                    : undefined
                }
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(ev) => onToggle(e.key, ev.target.checked)}
                  className="accent-[#0089e6]"
                />
                <span className="min-w-0 flex-1 truncate text-gray-800">{e.label || e.key}</span>
                {isDefault && (
                  <span className="shrink-0 rounded bg-amber-50 px-1 text-[10px] font-medium text-amber-600">
                    {t('common:userCenter.circle.design.defaultBadge', { defaultValue: '默认' })}
                  </span>
                )}
                <span className="shrink-0 text-[11px] text-gray-400">{KIND_LABEL[kind]}</span>
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}
