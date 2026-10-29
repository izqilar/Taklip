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
import type { MemberView, SharedCircleView } from './socialCircleParts';

/* ── 共享名单（服务商代客）适配层 ──
 * 数据源 GET /social-circles/shared-with-me?kind=PROVIDER：成员内联于响应，服务端已按
 * 圈主授权 fieldKeys 脱敏（phone 视图键为 phoneMasked，extra 仅含授权键）。
 * 成员→名单行映射键与服务端 MEMBER_TO_GUEST_KEY 同口径（memberName→guest_name 等），
 * 保证表头与取值一致。 */
const EXTRA_LABEL_FALLBACK: Record<string, string> = { husband_name: '丈夫姓名', wife_name: '夫人姓名', table_no: '桌号' };

/** 共享圈成员 → 弹窗人员行（phone 列展示脱敏号，与「宾客名单」页只读查看弹窗同口径） */
function shareMemberRows(sc: SharedCircleView): GuestRow[] {
  return sc.members.map((m, i) => {
    const data: Record<string, string | null> = {};
    const put = (k: string, v: string | null | undefined) => {
      if (v != null && v !== '') data[k] = v;
    };
    put('guest_name', m.memberName);
    put('guest_title', m.memberTitle);
    put('gender', m.gender);
    put('relationship', m.relation);
    put('phone', m.phoneMasked);
    put('work_unit', m.unit);
    for (const [k, v] of Object.entries(m.extra ?? {})) put(k, v);
    return { id: m.id, seq: i + 1, data };
  });
}

/** 共享圈列定义：仅对「至少一位成员有值」的可见字段建列（与脱敏后的可见性一致） */
function shareMemberColumns(sc: SharedCircleView): GuestFieldDef[] {
  const defs: GuestFieldDef[] = [];
  const push = (key: string, label: string) => {
    if (!defs.some((d) => d.key === key)) defs.push({ key, label, type: 'string', required: false, example: '' });
  };
  const has = (pred: (m: MemberView) => unknown) => sc.members.some((m) => !!pred(m));
  if (has((m) => (m.memberName ?? '').trim())) push('guest_name', '姓名');
  if (has((m) => (m.memberTitle ?? '').trim())) push('guest_title', '称谓');
  if (has((m) => !!m.gender)) push('gender', '性别');
  if (has((m) => (m.relation ?? '').trim())) push('relationship', '社交关系');
  if (has((m) => !!m.phoneMasked)) push('phone', '手机号');
  if (has((m) => (m.unit ?? '').trim())) push('work_unit', '工作单位');
  const extraKeys = new Set<string>();
  for (const m of sc.members) for (const [k, v] of Object.entries(m.extra ?? {})) if ((v ?? '').trim()) extraKeys.add(k);
  for (const k of extraKeys) {
    const def = sc.circle.collectFieldDefs.find((d) => d.key === k);
    push(k, def?.label || EXTRA_LABEL_FALLBACK[k] || k);
  }
  return defs;
}

/**
 * 可物化字段（确认时传给 create-guest-list 的 fieldKeys）：
 * 从脱敏后的成员数据反推圈主有效授权键（有值才建列），并剔除手机号——
 * 接收方视野只有脱敏号，物化名单不能落明文（服务端同口径再剔一次，双保险）。
 */
function shareSafeFieldKeys(sc: SharedCircleView): string[] {
  const keys = new Set<string>();
  for (const m of sc.members) {
    if ((m.memberName ?? '').trim()) keys.add('memberName');
    if ((m.memberTitle ?? '').trim()) keys.add('memberTitle');
    if (m.gender) keys.add('gender');
    if ((m.relation ?? '').trim()) keys.add('relation');
    if (m.phoneMasked) keys.add('phone');
    if ((m.unit ?? '').trim()) keys.add('unit');
    for (const [k, v] of Object.entries(m.extra ?? {})) if ((v ?? '').trim()) keys.add(k);
  }
  keys.delete('phone');
  return [...keys];
}

/**
 * 「宾客名单选择」弹窗（用户视角）
 *
 * 唯一基准 = web 端 `apps/web/src/user/PersonPickerDialog.tsx`（§18.3）：
 *  - 顶部：宾客名单下拉（名称（人数））+ 搜索姓名/单位/桌号 + 全选 / 反选 + 「已选 N 人」；
 *  - SP 视角（ownerType 有值）额外显示「归属」单选（自营名单 ORG / 代客名单 CLIENT），
 *    名单下拉按所选归属映射对应组的名单（2026-10-24：修复不传 ownerType 回落 SELF 域导致名单为空）；
 *  - 代客归属下拉 = 自建 CLIENT 名单 + 「共享名单」分组（2026-10-24：用户共享给本服务商的社交圈，
 *    GET /social-circles/shared-with-me?kind=PROVIDER，成员内联脱敏视图；与「宾客名单」页代客区同源）。
 *    共享选项无 GuestList id，确认时经 POST /social-circles/:id/create-guest-list 物化为名下
 *    代客名单（服务端按圈主授权白名单剔除手机号）后再走标准批量项目链路；
 *    🔴 物化名单带 sourceCircleId 溯源，来源圈仍有效共享时**仅归「共享名单」分组**，
 *       不进「自建代客名单」分组——修复同名单跨组重复展示（共享撤销后自动回自建组）。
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
   * 弹窗内「归属」单选切换回调（2026-10-24）：SP 视角在弹窗内直接切换 自营(ORG)/代客(CLIENT) 时
   * 上浮给父级，用于同步页面级归属选择器并重置向导态（名单下拉据此映射对应归属组的名单）。
   * 用户视角（ownerType 缺省）不显示单选、也不会触发。
   */
  onScopeChange?: (ownerType: 'ORG' | 'CLIENT') => void;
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

export function BatchUserPersonPicker({ open, templateId, onClose, onConfirm, projectId, ownerType, clientId, onScopeChange }: Props & { onConfirm: (picked: PickedPersons) => void }) {
  // 服务商作用域：统一经 useSpScope 拼 subject + ownerType + clientId（修复 SP 页 400 根因）
  const { scopeQuery, scopeBody } = useSpScope();
  /**
   * 弹窗内「归属」单选（2026-10-24）：
   *  - SP 视角（ownerType 有值）在弹窗内直接切换 自营名单(ORG) / 代客名单(CLIENT)，
   *    宾客名单下拉据此映射对应归属组的名单名称（服务端 listWhere 按 ownerType 隔离）。
   *  - 修复根因：父级此前不传 ownerType → 服务端 resolveScope 回落 SELF 域 →
   *    SP 名下无 SELF 名单 → 下拉为空且禁用、人员表空、确认选择不可点（控件全部失效）。
   *  - 用户视角（ownerType 缺省）不显示单选，q/body 不带 ownerType，行为与改造前一致。
   *  - 单选变更经 onScopeChange 上浮：父级同步归属选择器并重置向导态。
   */
  const [scope, setScope] = useState<'ORG' | 'CLIENT'>(ownerType ?? 'ORG');
  // 受控同步：父级归属选择器 / 深链还原导致 prop 变更时跟随（避免弹窗内单选与页面选择器漂移）
  useEffect(() => {
    if (ownerType) setScope(ownerType);
  }, [ownerType]);

  const switchScope = useCallback(
    (next: 'ORG' | 'CLIENT') => {
      if (next === scope) return;
      setScope(next);
      // 归属切换 → 旧作用域的名单/勾选/批量项目全部失效，重置选取态；
      // 名单列表由 q 变更自动重拉（effect 依赖 q），无需在此处手动请求。
      setSourceKey('');
      setRows([]);
      setSelected([]);
      setBatchProjectId('');
      setRenderedIds(new Set());
      setKeyword('');
      setError('');
      onScopeChange?.(next);
    },
    [scope, onScopeChange],
  );

  const clientIdForScope = scope === 'CLIENT' ? clientId : undefined;
  const q = useCallback(
    (p: string) => scopeQuery(p, ownerType ? scope : undefined, clientIdForScope),
    [scopeQuery, ownerType, scope, clientIdForScope],
  );
  const body = useCallback(
    (extra?: Record<string, unknown>) => ({
      ...scopeBody,
      ...(ownerType ? { ownerType: scope } : {}),
      ...(clientIdForScope ? { clientId: clientIdForScope } : {}),
      ...extra,
    }),
    [scopeBody, ownerType, scope, clientIdForScope],
  );

  const [lists, setLists] = useState<GuestListRow[]>([]);
  /** 代客共享名单（2026-10-24）：用户共享给本服务商的社交圈，与自建 CLIENT 名单合并进下拉 */
  const [sharedCircles, setSharedCircles] = useState<SharedCircleView[]>([]);
  /**
   * 「自建代客名单」分组口径（2026-10-24 修复同名单跨组重复展示）：
   * 共享圈确认后会物化为同名 CLIENT 名单（createGuestListFromCircle，带 sourceCircleId 溯源），
   * 若不剔除，物化名单会与共享圈同时出现在「自建代客名单 / 共享名单」两个分组。
   * 规则：sourceCircleId 命中**当前仍有效**的共享圈 → 仅归「共享名单」分组（源头）；
   * 共享被撤销后该圈不在 sharedCircles → 物化名单自动回到「自建」分组（每组恒现一次）。
   */
  const sharedCircleIds = useMemo(() => new Set(sharedCircles.map((sc) => sc.circle.id)), [sharedCircles]);
  const selfBuiltLists = useMemo(
    () => lists.filter((l) => !l.sourceCircleId || !sharedCircleIds.has(l.sourceCircleId)),
    [lists, sharedCircleIds],
  );
  /**
   * 下拉选中源：'list:<guestListId>' = 自建名单；'share:<shareId>' = 代客共享名单。
   * 共享源无 GuestList id（批量项目模型只认 listId），其成员内联于 shared-with-me 响应；
   * 确认时物化为名下代客名单后再走标准批量链路（见 confirm）。
   */
  const [sourceKey, setSourceKey] = useState('');
  const listId = sourceKey.startsWith('list:') ? sourceKey.slice(5) : '';
  const shareSel = useMemo(() => {
    if (!sourceKey.startsWith('share:')) return null;
    const sid = sourceKey.slice(6);
    return sharedCircles.find((s) => s.shareId === sid) ?? null;
  }, [sourceKey, sharedCircles]);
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
        // 默认选中第一条**自建**名单（物化名单归「共享名单」分组，不当默认值）；
        // sharedCircles 可能尚未到位，遗漏由下方 reconcile effect 兜底重置。
        const first = (ls ?? []).find((l) => !l.sourceCircleId || !sharedCircleIds.has(l.sourceCircleId)) ?? ls?.[0];
        if (ls?.length && !sourceKey && first) setSourceKey(`list:${first.id}`);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, q]);

  /**
   * 选中源 reconcile（2026-10-24）：当前选中项被分组规则剔除时重置——
   *  1. sharedCircles 后到：列表 effect 默认选中了物化名单，共享数据到位后需改指自建名单；
   *  2. 共享撤销/恢复：物化名单在两分组间迁移，选中项可能瞬时不可见。
   * 不命中任何可选源时清空（下拉呈现占位，由用户显式选择）。
   */
  useEffect(() => {
    if (!sourceKey) return;
    if (sourceKey.startsWith('list:')) {
      const id = sourceKey.slice(5);
      if (!selfBuiltLists.some((l) => l.id === id)) {
        setSourceKey(selfBuiltLists[0] ? `list:${selfBuiltLists[0].id}` : '');
      }
    } else if (sourceKey.startsWith('share:')) {
      const sid = sourceKey.slice(6);
      if (!sharedCircles.some((s) => s.shareId === sid)) setSourceKey('');
    }
  }, [sourceKey, selfBuiltLists, sharedCircles]);

  /* ── 加载代客共享名单（仅 SP 视角 + 代客归属）──
   * GET /social-circles/shared-with-me?kind=PROVIDER，成员内联（脱敏口径）。
   * 不带 ownerType：该接口只认 subject（ADMIN 监督窗经 effectiveUserAsRole 落主）。
   * 拉取失败不阻断主流程：合并下拉退化为纯自建名单。 */
  useEffect(() => {
    if (!open || !ownerType || scope !== 'CLIENT') {
      setSharedCircles([]);
      return;
    }
    let alive = true;
    (async () => {
      try {
        const d = await apiGet<SharedCircleView[]>(scopeQuery('/social-circles/shared-with-me?kind=PROVIDER'));
        if (alive) setSharedCircles(Array.isArray(d) ? d : []);
      } catch {
        if (alive) setSharedCircles([]);
      }
    })();
    return () => {
      alive = false;
    };
  }, [open, ownerType, scope, scopeQuery]);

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
          // 有既有项目时强制复用，换名单不再新建项目（新建会让已购人次作废）。
          // 仅当弹窗归属与父级传入归属一致才复用：切换过「归属」单选后必须走新建，
          // 否则拿旧作用域的 projectId 去新作用域建/复用会因 projectWhere 不命中而 404。
          ...(projectId && scope === ownerType ? { projectId } : {}),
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

  /* ── 共享名单行列（成员内联映射，无 records 请求）── */
  const shareRows = useMemo(() => (shareSel ? shareMemberRows(shareSel) : []), [shareSel]);
  const shareCols = useMemo(() => (shareSel ? shareMemberColumns(shareSel) : []), [shareSel]);
  // 选中共享名单 → 默认勾选其全员（与自建名单「当前名单默认全选」口径一致，用户仍可手动取消）
  useEffect(() => {
    if (shareSel) setSelected(shareSel.members.map((m) => m.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shareSel?.shareId]);

  const displayRows = shareSel ? shareRows : rows;
  const displayCols = shareSel ? shareCols : cols;

  const filtered = useMemo(() => {
    const k = keyword.trim().toLowerCase();
    if (!k) return displayRows;
    return displayRows.filter((r) =>
      displayCols.some((d) => ((r.data?.[d.key] ?? '') as string).toLowerCase().includes(k)),
    );
  }, [displayRows, keyword, displayCols]);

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
    if (!selected.length) {
      setError('请至少勾选 1 人');
      return;
    }
    if (!shareSel && !batchProjectId) return;
    setSubmitting(true);
    try {
      let finalListId = listId;
      if (shareSel) {
        // 共享名单 → 物化为名下代客名单（服务端按圈主授权白名单剔除手机号），再走标准批量链路。
        // 批量项目模型只认 GuestList listId，共享圈无 listId，故确认时一次性物化；
        // 物化记录 id 与圈成员 id 不同源，落库勾选以物化结果为准。
        const safeKeys = shareSafeFieldKeys(shareSel);
        if (!safeKeys.length) {
          setError('该共享名单未开放可用于批量生成的字段（手机号不随共享下发）');
          return;
        }
        const created = await apiPost<{ id: string; name: string }>(
          `/social-circles/${shareSel.circle.id}/create-guest-list`,
          { fieldKeys: safeKeys, memberIds: selected, name: shareSel.circle.name, ...body() },
        );
        finalListId = created.id;
      }
      if (!finalListId) {
        setError('请先选择宾客名单');
        return;
      }
      const p = await apiPost<BatchProjectView>(q('/invitations/projects'), {
        templateId,
        listId: finalListId,
        // 有既有项目时强制复用，换名单不再新建项目（新建会让已购人次作废）。
        // 仅当弹窗归属与父级传入归属一致才复用：切换过「归属」单选后必须走新建，
        // 否则拿旧作用域的 projectId 去新作用域建/复用会因 projectWhere 不命中而 404。
        // 共享名单物化出的必然是全新 listId，同样走新建（不复用旧项目）。
        ...(projectId && !shareSel && scope === ownerType ? { projectId } : {}),
        ...body(),
      });
      let ids = selected;
      if (shareSel) {
        // 物化会跳过「勾选字段均无数据」的成员，故以物化名单的全员记录为勾选集合
        const rec = await apiGet<{ records?: GuestRow[] }>(q(`/guest-lists/${finalListId}/records?page=1&size=500`));
        ids = (rec?.records ?? []).map((r) => String(r.id));
        if (!ids.length) {
          setError('物化名单无可选人员');
          return;
        }
      }
      // 冻结态同样必须写库：后端按「已锁定 ids ∪ 本次提交 ids」取并集并校验对称差，
      // 跳过提交会让新追加的宾客进不了 selection（跨名单累加失效）。
      // 后端会补回已锁定的旧记录，故以响应体的 selectedRecordIds 为准，不在本地自算。
      const saved = await apiPost<{ selectedRecordIds?: string[] }>(
        q(`/invitations/projects/${p.id}/selection`),
        { listId: finalListId, selectedRecordIds: ids, ...body() },
      );
      const finalIds = saved?.selectedRecordIds?.length ? saved.selectedRecordIds : ids;
      onConfirm({ projectId: p.id, listId: finalListId, selectedRecordIds: finalIds });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchProjectId, selected, listId, shareSel, locked, onConfirm, onClose, q, body]);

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
      data-testid="person-picker-modal"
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

        {/* 归属单选（SP 视角专属，2026-10-24）：自营名单(ORG) / 代客名单(CLIENT)，宾客名单下拉据此映射 */}
        {ownerType && (
          <div
            data-testid="picker-scope-switch"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 16,
              borderBottom: `1px solid ${C.lineSoft}`,
              padding: '10px 20px',
            }}
          >
            <span style={{ fontSize: 14, color: C.ink2 }}>归属</span>
            <label
              data-testid="picker-scope-org"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 14, color: C.ink1, cursor: 'pointer' }}
            >
              <input
                type="radio"
                name="picker-owner-type"
                checked={scope === 'ORG'}
                onChange={() => switchScope('ORG')}
                style={{ accentColor: '#D24830' }}
              />
              自营名单
            </label>
            <label
              data-testid="picker-scope-client"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 14, color: C.ink1, cursor: 'pointer' }}
            >
              <input
                type="radio"
                name="picker-owner-type"
                checked={scope === 'CLIENT'}
                onChange={() => switchScope('CLIENT')}
                style={{ accentColor: '#D24830' }}
              />
              代客名单
            </label>
          </div>
        )}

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
            data-testid="picker-list-select"
            value={sourceKey}
            disabled={!canEdit || (!selfBuiltLists.length && !sharedCircles.length)}
            onChange={(e) => setSourceKey(e.target.value)}
            style={{ ...inputStyle, minWidth: 180, background: canEdit ? '#fff' : '#f3f4f6' }}
          >
            {sharedCircles.length > 0 ? (
              /* 代客归属：自建名单与共享名单分两组，清晰区分（共享组无 GuestList id，值为 share:<shareId>）。
                 自建组已剔除「来源圈仍有效共享」的物化名单（sourceCircleId 命中），杜绝同名单跨组重复。 */
              <>
                <optgroup label="自建代客名单">
                  {selfBuiltLists.map((l) => (
                    <option key={l.id} value={`list:${l.id}`}>
                      {l.name}（{l.recordCount}）
                    </option>
                  ))}
                </optgroup>
                <optgroup label="共享名单">
                  {sharedCircles.map((sc) => (
                    <option key={sc.shareId} value={`share:${sc.shareId}`}>
                      {sc.circle.name}（{sc.members.length}）
                    </option>
                  ))}
                </optgroup>
              </>
            ) : (
              selfBuiltLists.map((l) => (
                <option key={l.id} value={`list:${l.id}`}>
                  {l.name}（{l.recordCount}）
                </option>
              ))
            )}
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

        {/* 共享名单只读提示（2026-10-24）：成员为脱敏视图；确认时物化为名下代客名单 */}
        {shareSel && (
          <div style={{ background: C.warnBg, padding: '8px 20px', fontSize: 12, color: C.warnInk }}>
            共享名单（由 {shareSel.owner?.realName || shareSel.owner?.nickname || '用户'} 共享，只读）：手机号不随共享下发；确认后物化为名下的代客名单并继续批量生成
          </div>
        )}

        {/* 人员表 */}
        <div style={{ minHeight: 0, flex: 1, overflow: 'auto', padding: '12px 20px' }}>
          {loading ? (
            <div style={{ padding: '32px 0', textAlign: 'center', fontSize: 14, color: C.ink4 }}>…</div>
          ) : (
            <table data-testid="picker-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
              <thead>
                <tr>
                  <th style={{ ...thStyle, width: 40 }} />
                  {displayCols.map((d) => (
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
                      {displayCols.map((d) => (
                        <td key={d.key} style={cellStyle}>
                          {r.data?.[d.key] ?? ''}
                        </td>
                      ))}
                    </tr>
                  );
                })}
                {!filtered.length && (
                  <tr>
                    <td colSpan={displayCols.length + 1} style={{ padding: '32px 0', textAlign: 'center', color: C.ink4 }}>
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
              disabled={submitting || !selected.length || (!batchProjectId && !shareSel)}
              style={{
                borderRadius: 4,
                border: 'none',
                background: C.red,
                color: '#fff',
                padding: '6px 16px',
                fontSize: 14,
                cursor: submitting || !selected.length || (!batchProjectId && !shareSel) ? 'not-allowed' : 'pointer',
                opacity: submitting || !selected.length || (!batchProjectId && !shareSel) ? 0.5 : 1,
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
      onScopeChange={props.onScopeChange}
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
