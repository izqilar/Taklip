import { useCallback, useEffect, useMemo, useState } from 'react';
import { toColumnDefs, deriveColumnsFromRecords, type GuestFieldDef } from '@h5design/core';
import {
  apiGet,
  apiPost,
  useSpScope,
  type BatchProjectView,
  type GuestListRow,
  type GuestRow,
  type GuestSelectionView,
  type ProjectResults,
} from './invitationShared';

/**
 * 「宾客名单选择」弹窗（用户视角）
 *
 * 唯一基准 = web 端 `apps/web/src/user/PersonPickerDialog.tsx`（§18.3）：
 *  - 顶部：宾客名单下拉（名称（人数））+ 搜索姓名/单位/桌号 + 全选 / 反选 + 「已选 N 人」；
 *  - 锁定名单时下拉禁用并显示琥珀色提示「已锁定名单，修改不影响已生成请柬」；
 *  - 人员表：勾选列 + 前 5 个标准字段（姓名/称谓/性别/单位/桌号），点行即选，选中行淡蓝底；
 *  - 底栏：左「免费赠样 3 人；剩余可生成 N」，右「取消 / 确认选择」。
 *
 * 数据链路：listGuestLists → listGuestRecords → createBatchProject(拿 projectId/locked/remaining)
 *          → getGuestSelection 继承勾选 → 确认时 setGuestSelection 落库并回传 {projectId,listId,selectedRecordIds}。
 *
 * 作用域：用户视角 = ADMIN 监督窗口，`subject` 透传（服务端 subjectId 口径）。
 */

export interface PickedPersons {
  projectId: string;
  listId: string;
  selectedRecordIds: string[];
}

/** 多源人员选取回传的人员（跨源按 userId 去重后的一条） */
export interface PickedMember {
  userId?: string;
  name: string;
  memberTitle?: string | null;
  gender?: string | null;
  unit?: string | null;
  phone?: string | null;
  wechat?: string | null;
  qq?: string | null;
  address?: string | null;
  relation?: string | null;
  /** 名单行原始结构化数据（含 husband_name/wife_name 等）；圈成员为 undefined。供婚礼活动导入校验复用 */
  raw?: Record<string, unknown>;
}

interface Props {
  open: boolean;
  templateId: string;
  onClose: () => void;
  onConfirm?: (picked: PickedPersons) => void;
  /**
   * 既有批量项目 id（切换模板时由调用方置空）。
   * 有值时透传给 `POST /invitations/projects` 强制复用该项目，避免换名单因
   * (templateId, listId) 查重不命中而新建项目 —— 新建会让已购人次作废。
   */
  projectId?: string;
  /** ORG=自营样板 / CLIENT=代客；不传则走用户视角（仅 subject） */
  ownerType?: 'ORG' | 'CLIENT';
  /** CLIENT 时必带客户 id */
  clientId?: string;
  /**
   * 选取模式：
   *  - 'batch'（默认）：批量渲染人员选取，回写 {projectId, listId, selectedRecordIds}；
   *  - 'multi'：社交圈多源人员选取（已加入的圈 / 我创建的圈 / 宾客名单），跨源按 userId 去重，
   *    回传 onConfirmMulti(members)。
   */
  mode?: 'batch' | 'multi';
  /** 多源模式下回传选取的人员 */
  onConfirmMulti?: (members: PickedMember[]) => void;
}

const C = {
  brand: '#c81e42',
  red: '#ef4444',
  blue: '#2563eb',
  ink1: '#1f2937',
  ink2: '#4b5563',
  ink3: '#6b7280',
  ink4: '#9ca3af',
  line: '#e5e7eb',
  lineSoft: '#f3f4f6',
  head: '#f9fafb',
  warnBg: '#fffbeb',
  warnInk: '#b45309',
  err: '#dc2626',
};

const inputStyle: React.CSSProperties = {
  borderRadius: 4,
  border: '1px solid #d1d5db',
  padding: '6px 10px',
  fontSize: 14,
  outline: 'none',
  background: '#fff',
};
const ghostBtn: React.CSSProperties = {
  borderRadius: 4,
  border: '1px solid #d1d5db',
  background: '#fff',
  padding: '6px 14px',
  fontSize: 14,
  cursor: 'pointer',
};

export function BatchUserPersonPicker({ open, templateId, onClose, onConfirm, projectId, ownerType, clientId }: Props & { onConfirm: (picked: PickedPersons) => void }) {
  // 服务商作用域：统一经 useSpScope 拼 subject + ownerType + clientId（修复 SP 页 400 根因）
  const { scopeQuery, scopeBody } = useSpScope();
  const clientIdForScope = ownerType === 'CLIENT' ? clientId : undefined;
  const q = useCallback(
    (p: string) => scopeQuery(p, ownerType, clientIdForScope),
    [scopeQuery, ownerType, clientIdForScope],
  );
  const body = useCallback(
    (extra?: Record<string, unknown>) => ({
      ...scopeBody,
      ...(ownerType ? { ownerType } : {}),
      ...(clientIdForScope ? { clientId: clientIdForScope } : {}),
      ...extra,
    }),
    [scopeBody, ownerType, clientIdForScope],
  );

  const [lists, setLists] = useState<GuestListRow[]>([]);
  const [listId, setListId] = useState('');
  const [rows, setRows] = useState<GuestRow[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [batchProjectId, setBatchProjectId] = useState('');
  const [locked, setLocked] = useState(false);
  const [remaining, setRemaining] = useState(3);
  /** 已成功渲染的宾客：后端 RENDERED_RECORD_IMMUTABLE —— 从名单移除任意一条即 409，UI 上禁掉取消勾选 */
  const [renderedIds, setRenderedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [keyword, setKeyword] = useState('');
  /** 名单字段定义（来自 listGuestRecords 响应 columnDefs，按所选模板字段结构渲染表头/取数） */
  const [columns, setColumns] = useState<GuestFieldDef[]>([]);

  /* ── 加载名单列表 ── */
  useEffect(() => {
    if (!open) return;
    let alive = true;
    (async () => {
      try {
        const ls = await apiGet<GuestListRow[]>(q('/guest-lists'));
        if (!alive) return;
        setLists(ls ?? []);
        if (ls?.length && !listId) setListId(ls[0].id);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, q]);

  /* ── 加载名单人员 + 复用/创建批量项目 + 继承勾选 ── */
  useEffect(() => {
    if (!open || !listId || !templateId) return;
    let alive = true;
    setLoading(true);
    (async () => {
      try {
        const res = await apiGet<{ records?: GuestRow[]; columnDefs?: GuestFieldDef[] }>(q(`/guest-lists/${listId}/records?page=1&size=200`));
        if (!alive) return;
        setRows(res?.records ?? []);
        setColumns(res?.columnDefs ?? []);
        // 当前名单人员 id（用于默认全选，修复「复用已锁定项目渲染新名单」误报 NOTHING_TO_RENDER）
        const currentListIds = (res?.records ?? []).map((r) => String(r.id));

        const p = await apiPost<BatchProjectView>(q('/invitations/projects'), {
          templateId,
          listId,
          // 有既有项目时强制复用，换名单不再新建项目（新建会让已购人次作废）
          ...(projectId ? { projectId } : {}),
          ...body(),
        });
        if (!alive) return;
        setBatchProjectId(p.id);
        setLocked(!!p.locked);
        setRemaining(p.remaining ?? 0);

        const sel = await apiGet<GuestSelectionView>(q(`/invitations/projects/${p.id}/selection`));
        if (!alive || !sel) return;
        // 保留服务端返回的全量勾选（含其他名单的宾客）：提交时必须一并带回，否则这些
        // 已锁定 id 会被判为「被移除」→ 409 RENDERED_RECORD_IMMUTABLE（增删分离口径：
        // 新增不限量，移除已生成记录一律拒绝）。只有当前名单的人员渲染成行，
        // 其他名单的 id 仍留在提交集合中。
        // 默认勾选当前名单全部人员：复用已锁定项目渲染「新名单」时，继承勾选只含旧名单记录，
        // 若不默认勾选当前名单，用户只点下拉不逐行打勾就确认 → 提交集合只剩已渲染旧记录 →
        // 后端 targets 全为已渲染 → 误报 NOTHING_TO_RENDER。当前名单人员默认全选，
        // 用户仍可手动取消；已锁定记录由 setSelection 并集保留、不会被移除（增删分离不变量）。
        const inherited = (sel.selectedRecordIds ?? []).filter(Boolean).map(String);
        setSelected(Array.from(new Set([...currentListIds, ...inherited])));

        // 取回逐行结果：已成功渲染的宾客不可移除（后端移除即 409 RENDERED_RECORD_IMMUTABLE），
        // 在 UI 上禁掉其取消勾选，避免用户点到必然报错的操作
        try {
          const rs = await apiGet<ProjectResults>(q(`/invitations/projects/${p.id}/results`));
          setRenderedIds(new Set((rs.results ?? []).filter((r) => r.status === 'ok').map((r) => r.recordId)));
        } catch {
          /* 拉取失败时不禁用任何勾选，交由后端 409 提示兜底 */
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, listId, templateId, projectId]);

  /** 实际渲染的列：优先用名单字段定义（按所选模板结构）；缺失时按记录实际字段键推导，避免 ext_* 名单整列空白 */
  const cols = useMemo(() => {
    if (Array.isArray(columns) && columns.length) return columns;
    const derived = deriveColumnsFromRecords(rows);
    return derived.length ? derived : toColumnDefs([]);
  }, [columns, rows]);

  const filtered = useMemo(() => {
    const k = keyword.trim().toLowerCase();
    if (!k) return rows;
    return rows.filter((r) =>
      cols.some((d) => ((r.data?.[d.key] ?? '') as string).toLowerCase().includes(k)),
    );
  }, [rows, keyword, cols]);

  const selectedSet = useMemo(() => new Set(selected), [selected]);

  /**
   * 名单冻结后是否仍可调整勾选：
   * 只要「剩余可渲染额度 > 0」就允许改名单/追加宾客（后端按并集落库，新增不计入
   * MINOR_EDIT 限额）；额度耗尽才保持只读，提示先购买渲染人次。
   */
  const canEdit = !(locked && remaining <= 0);

  const toggle = useCallback(
    (id: string) => {
      if (!canEdit) return;
      // 已渲染宾客不可取消勾选（后端移除已生成记录会 409），只允许保持勾选
      if (renderedIds.has(id)) return;
      setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    },
    [canEdit, renderedIds],
  );

  const selectAll = useCallback(() => {
    if (!canEdit) return;
    const ordered = filtered.map((r) => r.id);
    setSelected((prev) => [...new Set([...prev, ...ordered])]);
  }, [filtered, canEdit]);

  const invert = useCallback(() => {
    if (!canEdit) return;
    const inView = new Set(filtered.map((r) => r.id));
    setSelected((prev) => {
      const prevSet = new Set(prev);
      const next = filtered.filter((r) => !prevSet.has(r.id)).map((r) => r.id);
      // 已渲染宾客即使在当前视图内也要保留，避免反选把它们移除而触发 409
      const keep = prev.filter((id) => !inView.has(id) || renderedIds.has(id));
      return [...keep, ...next];
    });
  }, [filtered, canEdit, renderedIds]);

  const confirm = useCallback(async () => {
    setError('');
    if (!batchProjectId) return;
    if (!selected.length) {
      setError('请至少勾选 1 人');
      return;
    }
    setSubmitting(true);
    try {
      // 冻结态同样必须写库：后端按「已锁定 ids ∪ 本次提交 ids」取并集并校验对称差，
      // 跳过提交会让新追加的宾客进不了 selection（跨名单累加失效）。
      // 后端会补回已锁定的旧记录，故以响应体的 selectedRecordIds 为准，不在本地自算。
      const saved = await apiPost<{ selectedRecordIds?: string[] }>(
        q(`/invitations/projects/${batchProjectId}/selection`),
        { listId, selectedRecordIds: selected, ...body() },
      );
      const finalIds = saved?.selectedRecordIds?.length ? saved.selectedRecordIds : selected;
      onConfirm({ projectId: batchProjectId, listId, selectedRecordIds: finalIds });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchProjectId, selected, listId, locked, onConfirm, onClose, q, body]);

  if (!open) return null;

  const cellStyle: React.CSSProperties = { padding: '8px 8px', color: '#374151' };
  const thStyle: React.CSSProperties = {
    background: C.head,
    textAlign: 'left',
    color: C.ink3,
    fontWeight: 500,
    padding: '8px 8px',
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(0,0,0,0.4)',
        padding: 16,
      }}
    >
      <div
        style={{
          display: 'flex',
          maxHeight: '80vh',
          width: '100%',
          maxWidth: 768,
          flexDirection: 'column',
          overflow: 'hidden',
          borderRadius: 8,
          background: '#fff',
          boxShadow: '0 20px 48px rgba(0,0,0,0.2)',
        }}
      >
        {/* 标题 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderBottom: `1px solid ${C.line}`,
            padding: '12px 20px',
          }}
        >
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600, color: C.ink1 }}>宾客名单选择</h3>
          <button
            onClick={onClose}
            style={{ border: 'none', background: 'none', padding: 4, color: C.ink3, cursor: 'pointer', fontSize: 14 }}
          >
            ✕
          </button>
        </div>

        {/* 工具条 */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 12,
            borderBottom: `1px solid ${C.lineSoft}`,
            padding: '12px 20px',
          }}
        >
          <label style={{ fontSize: 14, color: C.ink2 }}>宾客名单</label>
          <select
            value={listId}
            disabled={!canEdit || !lists.length}
            onChange={(e) => setListId(e.target.value)}
            style={{ ...inputStyle, minWidth: 180, background: canEdit ? '#fff' : '#f3f4f6' }}
          >
            {lists.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}（{l.recordCount}）
              </option>
            ))}
          </select>
          <input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索姓名/单位/桌号"
            style={{ ...inputStyle, flex: '1 1 160px', minWidth: 160 }}
          />
          <button onClick={selectAll} disabled={!canEdit} style={{ ...ghostBtn, opacity: canEdit ? 1 : 0.5 }}>
            全选
          </button>
          <button onClick={invert} disabled={!canEdit} style={{ ...ghostBtn, opacity: canEdit ? 1 : 0.5 }}>
            反选
          </button>
          <span style={{ fontSize: 14, color: C.ink3 }}>已选 {selected.length} 人</span>
        </div>

        {locked && (
          <div style={{ background: C.warnBg, padding: '8px 20px', fontSize: 12, color: C.warnInk }}>
            {canEdit
              ? `名单已锁定，已生成的宾客不会被移除；剩余 ${remaining} 人次，可继续追加宾客`
              : '名单已锁定且剩余渲染额度为 0，请先购买渲染人次'}
          </div>
        )}

        {/* 人员表 */}
        <div style={{ minHeight: 0, flex: 1, overflow: 'auto', padding: '12px 20px' }}>
          {loading ? (
            <div style={{ padding: '32px 0', textAlign: 'center', fontSize: 14, color: C.ink4 }}>…</div>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
              <thead>
                <tr>
                  <th style={{ ...thStyle, width: 40 }} />
                  {cols.map((d) => (
                    <th key={d.key} style={thStyle}>
                      {d.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => {
                  const on = selectedSet.has(r.id);
                  return (
                    <tr
                      key={r.id}
                      onClick={() => toggle(r.id)}
                      style={{
                        cursor: canEdit ? 'pointer' : 'default',
                        borderBottom: `1px solid ${C.lineSoft}`,
                        background: on ? 'rgba(219,234,254,0.6)' : undefined,
                      }}
                    >
                      <td style={{ padding: '8px 8px' }}>
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={!canEdit || renderedIds.has(r.id)}
                          title={renderedIds.has(r.id) ? '已生成的宾客不可从名单移除' : ''}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() => toggle(r.id)}
                          style={{ width: 16, height: 16, accentColor: C.blue }}
                        />
                      </td>
                      {cols.map((d) => (
                        <td key={d.key} style={cellStyle}>
                          {r.data?.[d.key] ?? ''}
                        </td>
                      ))}
                    </tr>
                  );
                })}
                {!filtered.length && (
                  <tr>
                    <td colSpan={cols.length + 1} style={{ padding: '32px 0', textAlign: 'center', color: C.ink4 }}>
                      暂无人员，请先导入或在线添加
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>

        {error && <div style={{ padding: '0 20px 8px', fontSize: 12, color: C.err }}>{error}</div>}

        {/* 底栏 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderTop: `1px solid ${C.line}`,
            padding: '12px 20px',
          }}
        >
          <span style={{ fontSize: 12, color: C.ink3 }}>免费赠样 3 人；剩余可生成 {remaining}</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={onClose} style={ghostBtn}>
              取消
            </button>
            <button
              onClick={confirm}
              disabled={submitting || !selected.length || !batchProjectId}
              style={{
                borderRadius: 4,
                border: 'none',
                background: C.red,
                color: '#fff',
                padding: '6px 16px',
                fontSize: 14,
                cursor: submitting || !selected.length || !batchProjectId ? 'not-allowed' : 'pointer',
                opacity: submitting || !selected.length || !batchProjectId ? 0.5 : 1,
              }}
            >
              {submitting ? '处理中…' : '确认选择'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * `UserPersonPickerDialog` 薄分发器：
 *  - 默认 / mode='batch' → `BatchUserPersonPicker`（批量渲染人员选取，既有契约不变）；
 *  - mode='multi' → `MultiSourcePersonPicker`（社交圈多源人员选取，§7.5）。
 * 两者各自持有自己的 hooks，互不干扰，避免在单一组件内因提前 return 而违反 hooks 规则。
 */
export function UserPersonPickerDialog(props: Props) {
  if (props.mode === 'multi') {
    return (
      <MultiSourcePersonPicker
        open={props.open}
        onClose={props.onClose}
        onConfirm={props.onConfirmMulti ?? (() => {})}
        ownerType={props.ownerType}
        clientId={props.clientId}
      />
    );
  }
  return (
    <BatchUserPersonPicker
      open={props.open}
      templateId={props.templateId ?? ''}
      onClose={props.onClose}
      onConfirm={props.onConfirm ?? (() => {})}
      projectId={props.projectId}
      ownerType={props.ownerType}
      clientId={props.clientId}
    />
  );
}

export default UserPersonPickerDialog;

/**
 * 社交圈多源人员选取弹窗（规范 §7.5）：从「已加入的圈 / 我创建的圈 / 宾客名单」多选来源，
 * 拉取各来源成员后**跨源按 userId 去重**（无 userId 的名单行按姓名去重），用户勾选后回传
 * `PickedMember[]`。Modal 骨架与批量选取保持一致（遮罩 + 居中卡片 + 底部双按钮）。
 *
 * 数据链路（统一经 useSpScope 拼 subject + ownerType + clientId，与批量选取同口径）：
 *  GET /api/social-circles/picker-sources → 三来源清单；
 *  GET /api/social-circles/:id/members       → 圈内成员；
 *  GET /api/guest-lists/:id/records?size=500 → 名单行。
 */
export function MultiSourcePersonPicker({
  open,
  onClose,
  onConfirm,
  ownerType,
  clientId,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: (members: PickedMember[]) => void;
  ownerType?: 'ORG' | 'CLIENT';
  clientId?: string;
}) {
  const { scopeQuery } = useSpScope();
  const clientIdForScope = ownerType === 'CLIENT' ? clientId : undefined;
  const q = useCallback(
    (path: string) => scopeQuery(path, ownerType, clientIdForScope),
    [scopeQuery, ownerType, clientIdForScope],
  );

  const [sources, setSources] = useState<{
    circlesJoined: Array<{ id: string; name: string; type: string; memberCount: number }>;
    circlesOwned: Array<{ id: string; name: string; type: string; memberCount: number }>;
    guestLists: Array<{ id: string; name: string; recordCount: number }>;
  } | null>(null);
  const [enabled, setEnabled] = useState<Set<string>>(new Set());
  const [personsBySource, setPersonsBySource] = useState<Record<string, PickedMember[]>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [keyword, setKeyword] = useState('');

  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

  // 加载三来源清单
  useEffect(() => {
    if (!open) return;
    let alive = true;
    (async () => {
      try {
        const d = await apiGet<{
          circlesJoined?: Array<{ id: string; name: string; type: string; memberCount: number }>;
          circlesOwned?: Array<{ id: string; name: string; type: string; memberCount: number }>;
          guestLists?: Array<{ id: string; name: string; recordCount: number }>;
        }>(q('/social-circles/picker-sources'));
        if (!alive) return;
        setSources({
          circlesJoined: d?.circlesJoined ?? [],
          circlesOwned: d?.circlesOwned ?? [],
          guestLists: d?.guestLists ?? [],
        });
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, q]);

  const sourceGroups = useMemo(() => {
    const s = sources;
    if (!s) return [];
    return [
      { kind: 'circleJoined', label: '已加入的圈', items: s.circlesJoined },
      { kind: 'circleOwned', label: '我创建的圈', items: s.circlesOwned },
      { kind: 'guestList', label: '宾客名单', items: s.guestLists },
    ];
  }, [sources]);

  const toggleSource = useCallback((key: string) => {
    setEnabled((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  // 拉取已启用来源的成员 / 名单行
  useEffect(() => {
    if (!open) return;
    let alive = true;
    (async () => {
      setLoading(true);
      try {
        const entries = await Promise.all(
          Array.from(enabled).map(async (key) => {
            const [kind, id] = key.split('::');
            if (kind === 'guestList') {
              const d = await apiGet<{ records?: Array<{ id: string; data?: Record<string, unknown> }> }>(
                q(`/guest-lists/${id}/records?page=1&size=500`),
              );
              const rows = Array.isArray(d?.records) ? d.records : [];
              const people: PickedMember[] = rows
                .map((r): PickedMember | null => {
                  const data = (r.data ?? {}) as Record<string, unknown>;
                  const name = str(data.guest_name) || [str(data.husband_name), str(data.wife_name)].filter(Boolean).join(' ');
                  if (!name) return null;
                  return {
                    userId: undefined,
                    name,
                    memberTitle: str(data.guest_title) || null,
                    gender: str(data.gender) || null,
                    unit: str(data.unit) || null,
                    phone: str(data.phone) || null,
                    wechat: str(data.wechat) || null,
                    qq: str(data.qq) || null,
                    address: str(data.address) || null,
                    raw: data,
                  };
                })
                .filter((x): x is PickedMember => x !== null);
              return [key, people] as const;
            }
            // 圈内成员
            const members = await apiGet<Array<Record<string, unknown>>>(q(`/social-circles/${id}/members`));
            const arr: Array<Record<string, unknown>> = Array.isArray(members) ? members : [];
            const people: PickedMember[] = arr.map((m) => ({
              userId: m.userId ? String(m.userId) : undefined,
              name: str(m.memberName) || str(m.name) || '未命名',
              memberTitle: str(m.memberTitle) || null,
              gender: str(m.gender) || null,
              unit: str(m.unit) || null,
              phone: str(m.phoneMasked) || null,
              wechat: str(m.wechat) || null,
              qq: str(m.qq) || null,
              address: str(m.address) || null,
            }));
            return [key, people] as const;
          }),
        );
        if (!alive) return;
        const map: Record<string, PickedMember[]> = {};
        for (const [k, v] of entries) map[k] = v;
        setPersonsBySource(map);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, open, q]);

  // 跨源去重：userId 优先，无 userId 的名单行按姓名去重
  const combined = useMemo(() => {
    const dedup = new Map<string, { person: PickedMember; fromKey: string }>();
    for (const [srcKey, people] of Object.entries(personsBySource)) {
      for (const p of people) {
        const dk = p.userId ? `u:${p.userId}` : `n:${p.name}`;
        if (!dedup.has(dk)) dedup.set(dk, { person: p, fromKey: srcKey });
      }
    }
    return Array.from(dedup.entries()).map(([dk, v]) => ({ dk, ...v }));
  }, [personsBySource]);

  const filtered = useMemo(() => {
    const k = keyword.trim().toLowerCase();
    if (!k) return combined;
    return combined.filter((c) => c.person.name.toLowerCase().includes(k));
  }, [combined, keyword]);

  const selectedSet = useMemo(() => selected, [selected]);

  const togglePerson = useCallback((dk: string) => {
    setSelected((prev) =>
      prev.has(dk) ? (() => { const n = new Set(prev); n.delete(dk); return n; })() : new Set([...prev, dk]),
    );
  }, []);

  const confirm = useCallback(() => {
    setError('');
    const chosen = combined.filter((c) => selected.has(c.dk)).map((c) => c.person);
    if (!chosen.length) {
      setError('请至少选择 1 人');
      return;
    }
    onConfirm(chosen);
    onClose();
  }, [combined, selected, onConfirm, onClose]);

  if (!open) return null;

  const thStyle: React.CSSProperties = {
    background: C.head,
    textAlign: 'left',
    color: C.ink3,
    fontWeight: 500,
    padding: '8px 8px',
  };
  const cellStyle: React.CSSProperties = { padding: '8px 8px', color: '#374151' };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(0,0,0,0.4)',
        padding: 16,
      }}
    >
      <div
        style={{
          display: 'flex',
          maxHeight: '82vh',
          width: '100%',
          maxWidth: 768,
          flexDirection: 'column',
          overflow: 'hidden',
          borderRadius: 8,
          background: '#fff',
          boxShadow: '0 20px 48px rgba(0,0,0,0.2)',
        }}
      >
        {/* 标题 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderBottom: `1px solid ${C.line}`,
            padding: '12px 20px',
          }}
        >
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600, color: C.ink1 }}>选取人员</h3>
          <button
            onClick={onClose}
            style={{ border: 'none', background: 'none', padding: 4, color: C.ink3, cursor: 'pointer', fontSize: 14 }}
          >
            ✕
          </button>
        </div>

        <div style={{ display: 'flex', minHeight: 0, flex: 1, overflow: 'hidden' }}>
          {/* 左：来源清单 */}
          <div
            style={{
              width: '33%',
              overflow: 'auto',
              borderRight: `1px solid ${C.lineSoft}`,
              background: C.head,
              padding: 12,
            }}
          >
            <p style={{ margin: '0 0 8px', fontSize: 12, color: C.ink3 }}>勾选来源后，下方展示去重后的全部人员</p>
            {sourceGroups.map((g) => (
              <div key={g.kind} style={{ marginBottom: 12 }}>
                <div style={{ marginBottom: 4, fontSize: 12, fontWeight: 600, color: C.ink2 }}>{g.label}</div>
                {g.items.length === 0 && <div style={{ padding: '0 4px', fontSize: 12, color: C.ink4 }}>暂无</div>}
                {g.items.map((it) => {
                  const key = `${g.kind === 'guestList' ? 'guestList' : g.kind}::${it.id}`;
                  const on = enabled.has(key);
                  return (
                    <label
                      key={it.id}
                      style={{ display: 'flex', cursor: 'pointer', alignItems: 'center', gap: 8, borderRadius: 4, padding: '4px 4px', fontSize: 14, background: on ? '#fff' : undefined }}
                    >
                      <input type="checkbox" checked={on} onChange={() => toggleSource(key)} style={{ width: 16, height: 16, accentColor: C.blue }} />
                      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: C.ink2 }}>{it.name}</span>
                      <span style={{ fontSize: 12, color: C.ink4 }}>
                        {(it as { memberCount?: number; recordCount?: number }).memberCount ??
                          (it as { recordCount?: number }).recordCount ??
                          0}
                      </span>
                    </label>
                  );
                })}
              </div>
            ))}
          </div>

          {/* 右：去重后的人员表 */}
          <div style={{ display: 'flex', minHeight: 0, flex: 1, flexDirection: 'column', overflow: 'hidden' }}>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 12,
                borderBottom: `1px solid ${C.lineSoft}`,
                padding: '8px 16px',
              }}
            >
              <input
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="搜索姓名"
                style={{ ...inputStyle, flex: '1 1 140px', minWidth: 140 }}
              />
              <span style={{ fontSize: 14, color: C.ink3 }}>已选 {selected.size} 人</span>
            </div>
            <div style={{ minHeight: 0, flex: 1, overflow: 'auto', padding: '8px 16px' }}>
              {loading ? (
                <div style={{ padding: '32px 0', textAlign: 'center', fontSize: 14, color: C.ink4 }}>…</div>
              ) : (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
                  <thead>
                    <tr>
                      <th style={{ ...thStyle, width: 40 }} />
                      <th style={thStyle}>姓名</th>
                      <th style={thStyle}>称谓</th>
                      <th style={thStyle}>单位</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((c) => {
                      const on = selectedSet.has(c.dk);
                      return (
                        <tr
                          key={c.dk}
                          onClick={() => togglePerson(c.dk)}
                          style={{
                            cursor: 'pointer',
                            borderBottom: `1px solid ${C.lineSoft}`,
                            background: on ? 'rgba(219,234,254,0.6)' : undefined,
                          }}
                        >
                          <td style={{ padding: '8px 8px' }}>
                            <input
                              type="checkbox"
                              checked={on}
                              onChange={() => togglePerson(c.dk)}
                              onClick={(e) => e.stopPropagation()}
                              style={{ width: 16, height: 16, accentColor: C.blue }}
                            />
                          </td>
                          <td style={cellStyle}>{c.person.name}</td>
                          <td style={cellStyle}>{c.person.memberTitle || '—'}</td>
                          <td style={cellStyle}>{c.person.unit || '—'}</td>
                        </tr>
                      );
                    })}
                    {!filtered.length && !loading && (
                      <tr>
                        <td colSpan={4} style={{ padding: '32px 0', textAlign: 'center', color: C.ink4 }}>
                          勾选左侧来源以载入人员
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>

        {error && <div style={{ padding: '0 20px 8px', fontSize: 12, color: C.err }}>{error}</div>}

        {/* 底栏 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderTop: `1px solid ${C.line}`,
            padding: '12px 20px',
          }}
        >
          <span style={{ fontSize: 12, color: C.ink3 }}>跨源按姓名 / 账号自动去重</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={onClose} style={ghostBtn}>
              取消
            </button>
            <button
              onClick={confirm}
              disabled={!selected.size}
              style={{
                borderRadius: 4,
                border: 'none',
                background: C.red,
                color: '#fff',
                padding: '6px 16px',
                fontSize: 14,
                cursor: !selected.size ? 'not-allowed' : 'pointer',
                opacity: !selected.size ? 0.5 : 1,
              }}
            >
              确认选择
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
