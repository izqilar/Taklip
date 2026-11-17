/**
 * CollectFieldDesigner — 「活动设计」字段采集选择器（运营端用户 / 服务商视角）
 * ----------------------------------------------------------------------------
 * 位置：运营端「创建社交圈」页，「基础信息」与「人员来源」之间。
 * 基准 = web 端 `apps/web/src/user/CollectFieldDesigner.tsx`，交互逻辑完全一致，
 * 仅样式体系不同（本端用内联样式 + C.* 色板，不用 Tailwind）。
 *
 * 职责：
 *   ① 复选框列表：从占位符管理拉取「记录性」（scope=record）字段标签，供多选；
 *   ② 实时预览：按所选字段性质动态渲染控件（姓名=文本框 / 性别=单选 /
 *      称谓=按性别自动填充 / 地址备注=多行 / 图像日期=对应控件）；
 *   ③ 已选摘要：chips + 计数，可点 chip 移除。
 *
 * ⚠️ 数据获取经 fetchEntries 注入：运营端需带 `?subject=`（监督窗口），
 *    故组件本身不关心作用域；disabled 对应只读闸门 canWrite。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { buildCollectDefs, type CollectFieldDef, type CollectRegistryEntry } from '@h5design/core';
import { C, inputStyle, btnGhost, useWcT } from './socialCircleParts';
import { LongTextArea } from '../../components/ui/LongTextArea';

export interface CollectFieldDesignerProps {
  /** 受控：当前选中的占位符 key 集合 */
  value: string[];
  onChange: (keys: string[]) => void;
  /** 注入数据获取（作用域差异由调用方处理）；返回记录性占位符条目 */
  fetchEntries: () => Promise<CollectRegistryEntry[]>;
  /** 只读（subject 监督闸门） */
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

/** 性别选项显示名（值与 core GENDER_VALUES 对齐） */
const GENDER_LABELS: Record<string, string> = { M: '男', F: '女', U: '保密' };

const readonlyInput: React.CSSProperties = {
  ...inputStyle,
  background: C.box,
  color: C.ink1,
};

/** 按控件种类渲染预览控件（只读：这是给设计者看的「宾客填写视角」） */
function PreviewControl({ def, tt }: { def: CollectFieldDef; tt: (k: string, f: string) => string }) {
  const ph = def.hint || (def.kind === 'auto' ? '' : `请输入${def.label}`);

  if (def.kind === 'auto') {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, border: `1px dashed ${C.line}`, background: C.box, borderRadius: 4, padding: '6px 10px', fontSize: 13, color: C.ink3 }}>
        <span aria-hidden>🎯</span>
        <span>
          {def.autoFrom === 'gender'
            ? tt('circle.design.autoByGender', '先生 / 女士（按性别自动填充）')
            : tt('circle.design.autoGeneric', '自动填充，无需填写')}
        </span>
      </div>
    );
  }

  if (def.kind === 'radio') {
    return (
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 16, padding: '6px 0' }}>
        {(def.values ?? []).map((v, i) => (
          <label key={v} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 13, color: C.ink1, cursor: 'default' }}>
            <input type="radio" name={`preview-${def.key}`} checked={i === 0} readOnly />
            {GENDER_LABELS[v] ?? v}
          </label>
        ))}
      </div>
    );
  }

  if (def.kind === 'textarea') {
    return (
      <LongTextArea
        readOnly
        rows={2}
        maxLength={2000}
        placeholder={ph}
        style={{ ...readonlyInput, resize: 'none', minHeight: 52 }}
        aiScene="note"
      />
    );
  }

  if (def.kind === 'image') {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, border: `1px dashed ${C.line}`, background: C.box, borderRadius: 4, padding: '10px', fontSize: 13, color: C.ink4 }}>
        <span aria-hidden>🖼</span>
        {tt('circle.design.imagePlaceholder', '上传图片')}
      </div>
    );
  }

  if (def.kind === 'date' || def.kind === 'datetime') {
    return <input readOnly type={def.kind === 'datetime' ? 'datetime-local' : 'date'} placeholder={ph} style={readonlyInput} />;
  }

  return <input readOnly type="text" placeholder={ph} maxLength={def.maxLen} style={readonlyInput} />;
}

export default function CollectFieldDesigner({ value, onChange, fetchEntries, disabled = false }: CollectFieldDesignerProps) {
  const tt = useWcT();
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
        setError(tt('circle.design.loadFailed', '可采集字段加载失败，请重试'));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [fetchEntries, nonce, tt]);

  const previewDefs = buildCollectDefs(entries, value);

  const [open, setOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (ev: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(ev.target as Node)) setOpen(false);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const toggle = useCallback(
    (key: string, checked: boolean) => {
      if (checked) {
        const next = [...value, key];
        // 需求 3：勾选「姓名」时，自动在其后紧邻生成「称谓」「性别」字段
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
    onChange(Array.from(new Set([...entries.map((e) => e.key), ...value])));
  }, [entries, value, onChange]);

  const clearAll = useCallback(() => {
    // 必填项只是默认勾选，不再是锁定项（婚礼可分别署名）；清空即全部取消
    onChange([]);
  }, [onChange]);

  return (
    <div style={{ marginTop: 16, border: `1px solid ${C.line}`, borderRadius: 6, background: '#fff', padding: 14 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, marginBottom: 12 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600, color: C.ink1 }}>{tt('circle.design.title', '活动设计')}</h3>
          <p style={{ margin: '4px 0 0', fontSize: 12, color: C.ink3 }}>
            {tt('circle.design.desc', '选择需要向宾客采集的信息字段；勾选后即时预览宾客实际要填写的内容。')}
          </p>
        </div>
        <span style={{ flexShrink: 0, background: C.infoBg, color: C.info, borderRadius: 12, padding: '2px 10px', fontSize: 12, fontWeight: 500 }}>
          {tt('circle.design.selectedCount', '已选 {{count}} 项').replace('{{count}}', String(value.length))}
        </span>
      </div>

      {loading && <p style={{ padding: '24px 0', textAlign: 'center', fontSize: 13, color: C.ink4 }}>{tt('circle.design.loading', '正在加载可采集字段…')}</p>}

      {!loading && error && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, border: `1px solid ${C.err}`, background: C.errBg, borderRadius: 4, padding: '8px 12px' }}>
          <span style={{ fontSize: 12, color: C.err }}>{error}</span>
          <button type="button" style={{ ...btnGhost, padding: '2px 10px', fontSize: 12, borderColor: C.err, color: C.err }} onClick={() => setNonce((n) => n + 1)}>
            {tt('circle.design.retry', '重试')}
          </button>
        </div>
      )}

      {!loading && !error && entries.length === 0 && (
        <p style={{ padding: '24px 0', textAlign: 'center', fontSize: 13, color: C.ink4 }}>
          {tt('circle.design.empty', '暂无可采集字段（占位符管理中尚无「记录性」字段）')}
        </p>
      )}

      {!loading && !error && entries.length > 0 && (
        <>
          {/* ① 可采集字段：带复选框的下拉列表框（紧凑收纳，节省屏占） */}
          <div ref={pickerRef} style={{ position: 'relative', marginBottom: 8 }}>
            <button
              type="button"
              onClick={() => !disabled && setOpen((o) => !o)}
              disabled={disabled}
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', ...btnGhost, padding: '8px 12px', opacity: disabled ? 0.6 : 1 }}
            >
              <span style={{ fontSize: 13, fontWeight: 500, color: C.ink2 }}>{tt('circle.design.pickTitle', '可采集字段')}</span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ background: C.infoBg, color: C.info, borderRadius: 12, padding: '1px 8px', fontSize: 12, fontWeight: 500 }}>
                  {tt('circle.design.dropdownCount', '已选 {{count}} / {{total}} 项', { count: value.length, total: entries.length })}
                </span>
                <span aria-hidden style={{ fontSize: 11, color: C.ink3 }}>{open ? '▲' : '▼'}</span>
              </span>
            </button>

            {!open && (
              <p style={{ margin: '4px 0 0', fontSize: 12, color: C.ink4 }}>{tt('circle.design.dropdownHint', '点击展开，勾选要采集的字段')}</p>
            )}

            {open && !disabled && (
              <div style={{ position: 'absolute', zIndex: 50, top: 'calc(100% + 4px)', left: 0, right: 0, background: '#fff', border: `1px solid ${C.line}`, borderRadius: 6, boxShadow: '0 4px 16px rgba(0,0,0,.12)', maxHeight: 256, overflowY: 'auto', padding: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
                  <span style={{ fontSize: 12, fontWeight: 500, color: C.ink2 }}>{tt('circle.design.pickTitle', '可采集字段')}</span>
                  <span style={{ display: 'flex', gap: 6 }}>
                    <button type="button" style={{ ...btnGhost, padding: '2px 10px', fontSize: 12 }} onClick={selectAll} disabled={disabled}>
                      {tt('circle.design.selectAll', '全选')}
                    </button>
                    <button type="button" style={{ ...btnGhost, padding: '2px 10px', fontSize: 12 }} onClick={clearAll} disabled={disabled}>
                      {tt('circle.design.clearAll', '清空')}
                    </button>
                  </span>
                </div>

                {entries.map((e) => {
                  const checked = value.includes(e.key);
                  const isRequired = e.requiredDef === true;
                  const kind = buildCollectDefs([e], [e.key])[0]?.kind ?? 'text';
                  return (
                    <label
                      key={e.key}
                      title={isRequired ? tt('circle.design.defaultBadgeHint', '默认勾选，可取消（婚礼可分别署名）') : undefined}
                      style={{
                        display: 'flex', alignItems: 'flex-start', gap: 8, padding: '6px 4px', borderRadius: 4, fontSize: 13,
                        cursor: disabled ? 'not-allowed' : 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={disabled}
                        onChange={(ev) => toggle(e.key, ev.target.checked)}
                        style={{ marginTop: 2 }}
                      />
                      <span style={{ minWidth: 0, flex: 1 }}>
                        <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
                          <span style={{ color: C.ink1 }}>{e.label || e.key}</span>
                          {isRequired && (
                            <span style={{ background: C.infoBg, color: C.info, borderRadius: 3, padding: '0 4px', fontSize: 10, fontWeight: 500 }}>
                              {tt('circle.design.defaultBadge', '默认')}
                            </span>
                          )}
                        </span>
                        <span style={{ display: 'block', marginTop: 2, fontSize: 11, color: C.ink4 }}>{KIND_LABEL[kind]}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          {/* ② 实时预览：按字段性质动态渲染控件 */}
          <div style={{ marginTop: 14, border: `1px solid ${C.info}`, background: C.infoBg, borderRadius: 6, padding: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 500, color: C.ink1 }}>{tt('circle.design.previewTitle', '实时预览')}</span>
              <span style={{ fontSize: 11, color: C.ink4 }}>{tt('circle.design.previewHint', '宾客填写视角')}</span>
            </div>
            {previewDefs.length === 0 ? (
              <p style={{ padding: '16px 0', textAlign: 'center', fontSize: 12, color: C.ink4 }}>{tt('circle.design.emptyPreview', '尚未选择任何字段')}</p>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 12 }}>
                {previewDefs.map((def) => (
                  <div key={def.key}>
                    <label style={{ display: 'block', marginBottom: 4, fontSize: 12, color: C.ink3 }}>
                      {def.label}
                      {def.required && <span style={{ marginLeft: 2, color: C.err }}>*</span>}
                    </label>
                    <PreviewControl def={def} tt={tt} />
                    {def.kind === 'auto' && (
                      <p style={{ margin: '4px 0 0', fontSize: 11, color: C.ink4 }}>{tt('circle.design.autoHint', '根据性别自动填充，无需宾客填写')}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* ③ 已选摘要 */}
          {value.length > 0 && (
            <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
              {value.map((k) => {
                const e = entries.find((x) => x.key === k);
                const isRequired = e?.requiredDef === true;
                return (
                  <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: C.infoBg, border: `1px solid ${C.line}`, borderRadius: 12, padding: '2px 8px', fontSize: 12, color: C.info }}>
                    {e?.label || k}
                    {!disabled && (
                      <button
                        type="button"
                        style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: C.info, fontSize: 12, padding: 0 }}
                        onClick={() => toggle(k, false)}
                        aria-label={tt('common.cancel', '取消')}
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
