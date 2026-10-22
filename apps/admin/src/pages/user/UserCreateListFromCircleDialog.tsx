import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { API_URL, authHeaders } from '../../utility';

/**
 * 运营端（用户视角）· 「从社交圈创建名单」弹窗（2026-10-22）
 *
 * 唯一基准 = web 端 `apps/web/src/user/CreateListFromCircleDialog.tsx`，逐模块对齐
 * （布局 / 字段口径 / 默认勾选 / 交互）。差异仅在运行环境约束：
 *  - admin Vite 不代理 /api → 一律绝对 `API_URL` + `authHeaders()`；
 *  - 用户视角 = ADMIN 监督窗口，`objectScope.id` 作 `subject` 透传（?subject= + body.subject）；
 *  - 只读监督（readonly）时隐藏写操作（入口按钮在 UserGuestLists 里已按 canWrite 禁用）。
 */

/** 弹窗内的字段选项（成员字段或 extra 键，与后端 usedCircleFieldKeys 同一套 id） */
interface FieldOption {
  id: string;
  label: string;
}

/** 成员字段中文标签（对齐设计稿用词：关系 → 「社交关系」） */
const MEMBER_FIELD_LABELS: Record<string, string> = {
  memberName: '姓名',
  memberTitle: '称谓',
  gender: '性别',
  relation: '社交关系',
  phone: '手机号',
  unit: '工作单位',
  wechat: '微信号',
  qq: 'QQ 号',
  address: '家庭住址',
  remark: '备注',
};

/** extra 键中文标签兜底（「活动设计」快照优先） */
const EXTRA_LABEL_FALLBACK: Record<string, string> = {
  husband_name: '丈夫姓名',
  wife_name: '夫人姓名',
  table_no: '桌号',
};

/** 字段规范展示序（设计稿列序：丈夫/夫人姓名在前，社交关系在手机号之后） */
const FIELD_DISPLAY_ORDER = [
  'husband_name',
  'wife_name',
  'memberName',
  'memberTitle',
  'gender',
  'unit',
  'phone',
  'relation',
  'wechat',
  'qq',
  'address',
  'table_no',
  'remark',
];

/** 恒默认勾选字段 */
const DEFAULT_ALWAYS = ['unit', 'phone', 'relation'];

const C = {
  brand: '#c81e42',
  green: '#16a34a',
  greenHover: '#15803d',
  ink1: '#1f2937',
  ink2: '#4b5563',
  ink3: '#6b7280',
  ink4: '#9ca3af',
  line: '#e5e7eb',
  lineSoft: '#f3f4f6',
  head: '#f9fafb',
  titleBar: '#3f3f46',
  err: '#dc2626',
  errBg: '#fef2f2',
};

const inputStyle: React.CSSProperties = {
  borderRadius: 4,
  border: `1px solid #d1d5db`,
  padding: '6px 10px',
  fontSize: 14,
  outline: 'none',
  background: '#fff',
};

const th: React.CSSProperties = { background: C.head, textAlign: 'left', color: C.ink3, fontWeight: 500, padding: '8px 12px' };
const td: React.CSSProperties = { padding: '8px 12px', borderBottom: `1px solid ${C.lineSoft}` };

const RELATION_LABELS: Record<string, string> = {
  KIN: '亲戚',
  COLLEAGUE: '同事',
  CLASSMATE: '同学',
  FRIEND: '朋友',
  OTHER: '其他',
};

const GENDER_LABELS: Record<string, string> = { M: '男', F: '女', U: '未知' };

export interface FromCircleCreated {
  id: string;
  name: string;
  created: number;
}

export default function UserCreateListFromCircleDialog({
  circles,
  q,
  canWrite,
  onClose,
  onCreated,
}: {
  circles: Array<{ id: string; name: string }>;
  q: string;
  canWrite: boolean;
  onClose: () => void;
  onCreated: (list: FromCircleCreated) => void;
}) {
  const [circleId, setCircleId] = useState('');
  const [detail, setDetail] = useState<{
    circle: { id: string; name: string; collectFieldDefs: Array<{ key: string; label?: string }> };
    members: Array<Record<string, unknown>>;
  } | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [selectedFieldIds, setSelectedFieldIds] = useState<Set<string>>(new Set());
  const [selectedMemberIds, setSelectedMemberIds] = useState<Set<string>>(new Set());
  /** 「移除」按钮：仅从弹窗预览中移除（不动社交圈数据），建名单时一并排除 */
  const [removedMemberIds, setRemovedMemberIds] = useState<Set<string>>(new Set());
  const [fieldMenuOpen, setFieldMenuOpen] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  /** 运营端为内联样式（无 CSS hover），用轻量状态驱动 取消按钮 / 标签 × 的 hover+focus 视觉 */
  const [hoverCancel, setHoverCancel] = useState(false);
  const [hoverTag, setHoverTag] = useState<string | null>(null);

  const members = detail?.members ?? [];

  /** 字段标签：成员字段用固定词表；extra 键优先「活动设计」设计期 label */
  const labelOf = useCallback(
    (id: string): string => {
      if (MEMBER_FIELD_LABELS[id]) return MEMBER_FIELD_LABELS[id];
      const def = detail?.circle.collectFieldDefs?.find((d) => d.key === id);
      return def?.label || EXTRA_LABEL_FALLBACK[id] || id;
    },
    [detail],
  );

  /** 该圈已使用的字段（规范序 + 自定义 extra 键按首现序追加）——字段下拉的数据源 */
  const fieldOptions = useMemo<FieldOption[]>(() => {
    const used = new Set<string>();
    const extras: string[] = [];
    for (const m of members) {
      const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
      if (str(m.memberName)) used.add('memberName');
      if (str(m.memberTitle)) used.add('memberTitle');
      if (str(m.gender)) used.add('gender');
      if (str(m.relation)) used.add('relation');
      if (str(m.phoneMasked)) used.add('phone');
      if (str(m.unit)) used.add('unit');
      if (str(m.wechat)) used.add('wechat');
      if (str(m.qq)) used.add('qq');
      if (str(m.address)) used.add('address');
      if (str(m.remark)) used.add('remark');
      const extra = (m.extra ?? {}) as Record<string, unknown>;
      for (const [k, v] of Object.entries(extra)) {
        if (str(v)) {
          used.add(k);
          if (!FIELD_DISPLAY_ORDER.includes(k) && !extras.includes(k)) extras.push(k);
        }
      }
    }
    const ordered = [...FIELD_DISPLAY_ORDER.filter((k) => used.has(k)), ...extras.filter((k) => used.has(k))];
    return ordered.map((id) => ({ id, label: labelOf(id) }));
  }, [members, labelOf]);

  /** 默认勾选：恒选三项 + 身份字段（夫妻成对选夫妻，否则选姓名） */
  const applyDefaultSelection = useCallback((usedIds: string[]): Set<string> => {
    const used = new Set(usedIds);
    const next = new Set<string>();
    for (const k of DEFAULT_ALWAYS) if (used.has(k)) next.add(k);
    if (used.has('husband_name') && used.has('wife_name')) {
      next.add('husband_name');
      next.add('wife_name');
    } else if (used.has('memberName')) {
      next.add('memberName');
    }
    return next;
  }, []);

  /** 每个圈子只做一次默认勾选初始化（之后完全由用户勾选决定） */
  const fieldInitRef = useRef('');
  useEffect(() => {
    if (!detail || !circleId) return;
    if (fieldInitRef.current === circleId) return;
    fieldInitRef.current = circleId;
    setSelectedFieldIds(applyDefaultSelection(fieldOptions.map((f) => f.id)));
  }, [detail, circleId, fieldOptions, applyDefaultSelection]);

  /** 切换社交圈：重拉详情、清空勾选与移除 */
  const selectCircle = useCallback(
    async (id: string) => {
      setCircleId(id);
      setDetail(null);
      setSelectedMemberIds(new Set());
      setRemovedMemberIds(new Set());
      setSelectedFieldIds(new Set());
      setFieldMenuOpen(false);
      setError('');
      if (!id) return;
      setLoadingDetail(true);
      try {
        const res = await fetch(`${API_URL}/social-circles/${id}${q}`, { headers: authHeaders() });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        setDetail(await res.json());
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoadingDetail(false);
      }
    },
    [q],
  );

  /** 已选字段（规范序）→ 驱动标签行与表格列 */
  const visibleFields = useMemo(
    () => fieldOptions.filter((f) => selectedFieldIds.has(f.id)),
    [fieldOptions, selectedFieldIds],
  );

  /** 预览行 = 圈内成员 − 已移除 */
  const rows = useMemo(() => members.filter((m) => !removedMemberIds.has(String(m.id))), [members, removedMemberIds]);

  const allRowsChecked = rows.length > 0 && rows.every((m) => selectedMemberIds.has(String(m.id)));
  const toggleAllRows = () => setSelectedMemberIds(allRowsChecked ? new Set() : new Set(rows.map((m) => String(m.id))));
  const toggleMember = (id: string) =>
    setSelectedMemberIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleField = (id: string) =>
    setSelectedFieldIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  /** 单元格取值（手机号用服务端脱敏值；关系/性别走中文表） */
  const cellValue = (m: Record<string, unknown>, id: string): string => {
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    switch (id) {
      case 'memberName':
        return str(m.memberName) || '—';
      case 'memberTitle':
        return str(m.memberTitle) || '—';
      case 'gender':
        return GENDER_LABELS[str(m.gender)] || '—';
      case 'relation':
        return RELATION_LABELS[str(m.relation)] || '—';
      case 'phone':
        return str(m.phoneMasked) || '—';
      case 'unit':
        return str(m.unit) || '—';
      case 'wechat':
        return str(m.wechat) || '—';
      case 'qq':
        return str(m.qq) || '—';
      case 'address':
        return str(m.address) || '—';
      case 'remark':
        return str(m.remark) || '—';
      default:
        return str((m.extra as Record<string, unknown> | undefined)?.[id]) || '—';
    }
  };

  const submit = async () => {
    if (!circleId || selectedFieldIds.size === 0 || selectedMemberIds.size === 0) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch(`${API_URL}/social-circles/${circleId}/create-guest-list${q}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          // ★ 按规范序发送（visibleFields 已按 FIELD_DISPLAY_ORDER 过滤），
          //   不能用 Set 展开序——用户来回勾选会改变迭代序，导致列序漂移。
          fieldKeys: visibleFields.map((f) => f.id),
          memberIds: [...selectedMemberIds],
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload?.message || `HTTP ${res.status}`);
      onCreated({ id: payload?.id ?? '', name: payload?.name ?? '', created: payload?.created ?? 0 });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  /** 取消：清空本次已选（字段 / 成员 / 移除）后关闭弹窗，不创建名单、不保留已选内容 */
  const cancel = useCallback(() => {
    setSelectedFieldIds(new Set());
    setSelectedMemberIds(new Set());
    setRemovedMemberIds(new Set());
    setFieldMenuOpen(false);
    setError('');
    onClose();
  }, [onClose]);

  const canCreate = canWrite && !!circleId && selectedFieldIds.size > 0 && selectedMemberIds.size > 0 && !busy;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 50,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(0,0,0,0.4)',
        padding: 16,
      }}
      onClick={onClose}
    >
      <div
        style={{
          maxHeight: '86vh',
          width: '100%',
          maxWidth: 768,
          overflowY: 'auto',
          borderRadius: 8,
          background: '#fff',
          boxShadow: '0 20px 25px -5px rgba(0,0,0,0.1)',
        }}
        onClick={(e) => e.stopPropagation()}
        data-testid="from-circle-dialog"
      >
        {/* 深色标题栏 */}
        <div style={{ background: C.titleBar, padding: '12px 20px', fontSize: 16, fontWeight: 600, color: '#fff' }}>
          从社交圈创建名单
        </div>

        <div style={{ padding: 20 }}>
          {/* 选择行：社交圈下拉 | 字段复选下拉（含已选计数） | 创建名单（绿） */}
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
            <select
              value={circleId}
              onChange={(e) => void selectCircle(e.target.value)}
              data-testid="from-circle-select"
              style={{ ...inputStyle, width: 224, flexShrink: 0, color: C.ink2 }}
            >
              <option value="">请选择社交圈名称</option>
              {circles.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>

            {/* 字段复选下拉 */}
            <div style={{ position: 'relative', flexShrink: 0 }}>
              <button
                type="button"
                data-testid="from-circle-fields-btn"
                disabled={!circleId}
                onClick={() => setFieldMenuOpen((v) => !v)}
                style={{
                  ...inputStyle,
                  width: 224,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  cursor: circleId ? 'pointer' : 'not-allowed',
                  opacity: circleId ? 1 : 0.5,
                }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>请选择所需字段</span>
                <span style={{ marginLeft: 'auto', fontSize: 12, color: C.ink4, whiteSpace: 'nowrap' }}>
                  已选 {selectedFieldIds.size} / {fieldOptions.length} 项
                </span>
                <span style={{ fontSize: 10, lineHeight: 1, color: C.ink4 }}>▾</span>
              </button>
              {fieldMenuOpen && circleId && (
                <>
                  <div style={{ position: 'fixed', inset: 0, zIndex: 10 }} onClick={() => setFieldMenuOpen(false)} />
                  <div
                    style={{
                      position: 'absolute',
                      left: 0,
                      top: '100%',
                      zIndex: 20,
                      marginTop: 4,
                      maxHeight: 288,
                      width: 224,
                      overflowY: 'auto',
                      borderRadius: 4,
                      border: `1px solid ${C.line}`,
                      background: '#fff',
                      padding: '4px 0',
                      boxShadow: '0 10px 15px -3px rgba(0,0,0,0.1)',
                    }}
                  >
                    {fieldOptions.length === 0 ? (
                      <div style={{ padding: '16px 12px', textAlign: 'center', fontSize: 12, color: C.ink4 }}>
                        该社交圈暂无可用字段
                      </div>
                    ) : (
                      fieldOptions.map((f) => (
                        <label
                          key={f.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            padding: '6px 12px',
                            fontSize: 12,
                            color: C.ink2,
                            cursor: 'pointer',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={selectedFieldIds.has(f.id)}
                            onChange={() => toggleField(f.id)}
                            style={{ width: 14, height: 14, accentColor: '#0089e6', cursor: 'pointer' }}
                          />
                          {f.label}
                        </label>
                      ))
                    )}
                  </div>
                </>
              )}
            </div>

            {/* 主/次按钮组：创建名单（绿） + 取消（次级），整体右对齐 */}
            <div style={{ marginLeft: 'auto', flexShrink: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                onClick={() => void submit()}
                disabled={!canCreate}
                data-testid="from-circle-create"
                style={{
                  flexShrink: 0,
                  borderRadius: 4,
                  border: 'none',
                  background: C.green,
                  color: '#fff',
                  padding: '8px 20px',
                  fontSize: 14,
                  fontWeight: 500,
                  cursor: canCreate ? 'pointer' : 'not-allowed',
                  opacity: canCreate ? 1 : 0.5,
                }}
              >
                {busy ? '保存中...' : '创建名单'}
              </button>
              <button
                type="button"
                onClick={cancel}
                disabled={busy}
                data-testid="from-circle-cancel"
                aria-label="取消"
                onMouseEnter={() => setHoverCancel(true)}
                onMouseLeave={() => setHoverCancel(false)}
                onFocus={() => setHoverCancel(true)}
                onBlur={() => setHoverCancel(false)}
                style={{
                  flexShrink: 0,
                  borderRadius: 4,
                  border: `1px solid ${hoverCancel ? C.ink4 : '#d1d5db'}`,
                  background: hoverCancel ? C.lineSoft : '#fff',
                  color: hoverCancel ? C.ink1 : C.ink2,
                  padding: '8px 20px',
                  fontSize: 14,
                  cursor: busy ? 'not-allowed' : 'pointer',
                  opacity: busy ? 0.5 : 1,
                  outline: 'none',
                }}
              >
                取消
              </button>
            </div>
          </div>

          {/* 字段标签行：已选字段的视觉回声（设计稿第二行） */}
          {visibleFields.length > 0 && (
            <div style={{ marginTop: 12, display: 'flex', flexWrap: 'wrap', gap: 8 }} data-testid="from-circle-field-tags">
              {visibleFields.map((f) => (
                <span
                  key={f.id}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    borderRadius: 4,
                    border: `1px solid #d1d5db`,
                    background: '#fff',
                    padding: '4px 4px 4px 12px',
                    fontSize: 12,
                    color: C.ink3,
                  }}
                >
                  {f.label}
                  <button
                    type="button"
                    onClick={() => toggleField(f.id)}
                    data-testid={`from-circle-tag-remove-${f.id}`}
                    aria-label={`移除字段 ${f.label}`}
                    title={`移除字段 ${f.label}`}
                    onMouseEnter={() => setHoverTag(f.id)}
                    onMouseLeave={() => setHoverTag(null)}
                    onFocus={() => setHoverTag(f.id)}
                    onBlur={() => setHoverTag(null)}
                    style={{
                      width: 16,
                      height: 16,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      borderRadius: '50%',
                      border: 'none',
                      background: hoverTag === f.id ? C.errBg : 'transparent',
                      color: hoverTag === f.id ? C.err : C.ink4,
                      fontSize: 11,
                      lineHeight: 1,
                      cursor: 'pointer',
                      outline: hoverTag === f.id ? `1px solid ${C.err}` : 'none',
                    }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}

          {error && (
            <div style={{ marginTop: 12, borderRadius: 4, background: C.errBg, padding: '8px 12px', fontSize: 12, color: C.err }}>
              {error}
            </div>
          )}

          {/* 圈内名单 */}
          <div style={{ marginTop: 20 }}>
            <h4 style={{ margin: 0, fontSize: 14, fontWeight: 600, color: C.ink1 }}>圈内名单</h4>
            <p style={{ margin: '2px 0 0', fontSize: 12, color: C.ink3 }}>你可以在本页添加和移除成员操作。</p>

            <div style={{ marginTop: 12, overflowX: 'auto', borderRadius: 4, border: `1px solid ${C.line}` }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
                <thead>
                  <tr>
                    <th style={{ ...th, width: 40 }}>
                      <input
                        type="checkbox"
                        checked={allRowsChecked}
                        onChange={toggleAllRows}
                        disabled={rows.length === 0}
                        aria-label="全选"
                        style={{ width: 16, height: 16, accentColor: '#0089e6', cursor: 'pointer' }}
                      />
                    </th>
                    <th style={{ ...th, width: 56 }}>序号</th>
                    {visibleFields.map((f) => (
                      <th key={f.id} style={{ ...th, whiteSpace: 'nowrap' }}>
                        {f.label}
                      </th>
                    ))}
                    <th style={{ ...th, width: 80 }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {!circleId || loadingDetail || rows.length === 0 ? (
                    <tr>
                      <td colSpan={visibleFields.length + 3} style={{ ...td, padding: '40px 12px', textAlign: 'center', color: C.ink4 }}>
                        {!circleId ? '请先选择社交圈' : loadingDetail ? '加载中...' : '该社交圈暂无成员'}
                      </td>
                    </tr>
                  ) : (
                    rows.map((m, i) => (
                      <tr key={String(m.id)}>
                        <td style={td}>
                          <input
                            type="checkbox"
                            checked={selectedMemberIds.has(String(m.id))}
                            onChange={() => toggleMember(String(m.id))}
                            aria-label={String(m.memberName ?? '')}
                            style={{ width: 16, height: 16, accentColor: '#0089e6', cursor: 'pointer' }}
                          />
                        </td>
                        <td style={{ ...td, color: C.ink4 }}>{i + 1}</td>
                        {visibleFields.map((f) => (
                          <td key={f.id} style={{ ...td, whiteSpace: 'nowrap', color: C.ink2 }}>
                            {cellValue(m, f.id)}
                          </td>
                        ))}
                        <td style={td}>
                          <button
                            type="button"
                            onClick={() =>
                              setRemovedMemberIds((prev) => {
                                const next = new Set(prev);
                                next.add(String(m.id));
                                return next;
                              })
                            }
                            style={{
                              borderRadius: 4,
                              border: '1px solid #fecaca',
                              background: '#fff',
                              padding: '4px 10px',
                              fontSize: 12,
                              color: C.err,
                              cursor: 'pointer',
                            }}
                          >
                            移除
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
