import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { API_URL, authHeaders } from '../../utility';
import { useLayer } from '../../providers/layerContext';
import {
  C,
  CircleTypeBadge,
  CIRCLE_TYPES,
  EmptyRow,
  FeedbackBar,
  Field,
  MemberStatusBadge,
  Modal,
  PageHeader,
  SectionCard,
  TableShell,
  Td,
  Th,
  VisibilityBadge,
  btnDanger,
  btnGhost,
  btnPrimary,
  errText,
  fmtDateTime,
  inputStyle,
  useWcT,
  MEMBER_GENDERS,
  MEMBER_RELATIONS,
  type CircleDetail,
  type MemberView,
} from './socialCircleParts';
import {
  buildCollectDefs,
  buildMemberFormItems,
  buildMemberListColumns,
  collectKeysFromDefs,
  deriveMemberTitle,
  MEMBER_FIELD_BY_COLLECT_KEY,
  MEMBER_FIELD_ORDER,
  type CircleMemberFieldKey,
  type CollectFieldDef,
  type CollectRegistryEntry,
  type MemberFormItem,
  type MemberListColumn,
} from '@h5design/core';
import CollectFieldDesigner from './CollectFieldDesigner';
import { LongTextArea } from '../../components/ui/LongTextArea';

/**
 * 运营端（用户 / 服务商视角）· 社交圈详情 / 名单页
 * 基准 = web 端 `apps/web/src/user/SocialCircleDetail.tsx`。
 * 敏字段列（微信号 / QQ / 家庭住址）由服务端按圈主身份下发，前端开关只控显隐。
 */
export default function UserSocialCircleDetail() {
  const { id: circleId = '' } = useParams();
  const navigate = useNavigate();
  const tt = useWcT();
  const { objectScope, isOwnView, readonly } = useLayer();
  const subject = isOwnView ? undefined : objectScope?.id;
  const canWrite = isOwnView || !readonly;
  const q = subject ? `?subject=${encodeURIComponent(subject)}` : '';

  const [detail, setDetail] = useState<CircleDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  /* ── 圈内名单列显隐（2026-10-22，与 web 端同口径）─────────────────────────
   * 「显示微信号 / QQ / 家庭住址」静态开关 → 带复选框的下拉列表框：
   * 列表框按表格列序收录所有字段列标题，默认勾选 序号 / 姓名 / 工作单位 / 关系；
   * 复选框列与「操作」列恒显。 */
  const COL_DEFAULT_VISIBLE = ['seq', 'name', 'unit', 'relation'];
  const [visibleColIds, setVisibleColIds] = useState<Set<string>>(new Set());
  const [colMenuOpen, setColMenuOpen] = useState(false);
  const colInitRef = useRef(false);

  /** 圈内名单多选（批量删除）与「导入宾客」（外部名单 → 圈内名单，2026-10-22） */
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [importOpen, setImportOpen] = useState(false);
  const [importListId, setImportListId] = useState('');
  const [guestLists, setGuestLists] = useState<Array<{ id: string; name: string; recordCount?: number }>>([]);

  const [draft, setDraft] = useState<null | {
    id: string; isNew: boolean; memberName: string; memberTitle: string; relation: string;
    gender: string; phone: string; unit: string; wechat: string; qq: string; address: string;
    remark: string; extra: Record<string, string>;
  }>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editType, setEditType] = useState('OTHER');
  const [editDesc, setEditDesc] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editVisibility, setEditVisibility] = useState('PRIVATE');
  // 「编辑字段」弹窗：复用创建页 CollectFieldDesigner，回填当前 collectFieldDefs（需求 2）
  const [editFieldsOpen, setEditFieldsOpen] = useState(false);
  const [editFieldKeys, setEditFieldKeys] = useState<string[]>([]);

  /** 拉取「记录性」占位符（编辑字段弹窗的设计器数据源，运营端带 subject） */
  const fetchCollectEntries = useCallback(async (): Promise<CollectRegistryEntry[]> => {
    const res = await fetch(`${API_URL}/console/placeholders?scope=record${subject ? `&subject=${encodeURIComponent(subject)}` : ''}`, { headers: authHeaders() });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const d = await res.json();
    return Array.isArray(d?.items) ? d.items : [];
  }, [subject]);

  const openEditFields = () => {
    setEditFieldKeys(collectKeysFromDefs(detail?.circle.collectFieldDefs));
    setEditFieldsOpen(true);
  };

  const submitEditFields = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const rows = await fetchCollectEntries();
      const defs = buildCollectDefs(rows, editFieldKeys);
      const res = await fetch(`${API_URL}/social-circles/${circleId}${q}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ collectFieldDefs: defs }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { body: payload });
      setNotice(tt('circle.design.saved', '活动设计字段已更新'));
      setEditFieldsOpen(false);
      await load();
    } catch (e) {
      setError(errText(e, tt('circle.actionFailed', '操作失败，请稍后重试')));
    } finally {
      setBusy(false);
    }
  };

  const isCreator = detail?.circle.myRole === 'CREATOR';
  /** Feature B：共享给他人（仅圈主 + SHARED 可见范围 + 可写）才显示「共享」列与每成员复选框 */
  const showShareCol = isCreator && canWrite && detail?.circle.visibility === 'SHARED';

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    setSelected(new Set());
    try {
      // includeHidden=1：编辑页需要看到隐藏成员（带 hidden 标记）才能取消隐藏；
      // 其余下游场景（共享详情页 / 从圈建名单 / 人员选取器）走缺省口径，服务端统一过滤。
      const res = await fetch(`${API_URL}/social-circles/${circleId}${q}${q ? '&' : '?'}includeHidden=1`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setDetail(await res.json());
    } catch (e) {
      setError(errText(e, tt('circle.loadFailed', '加载社交圈失败')));
    } finally {
      setLoading(false);
    }
  }, [circleId, q, tt]);

  useEffect(() => {
    void load();
  }, [load]);

  const api = useCallback(
    async (path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: unknown) => {
      setBusy(true);
      setError('');
      setNotice('');
      try {
        // subject 一律走查询串（GET 语义）；写操作放 body 由后端 effectiveUser 改写
        const res = await fetch(`${API_URL}/social-circles/${circleId}/${path}${q}`, {
          method,
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: body ? JSON.stringify({ ...(body as object), ...(subject ? { subject } : {}) }) : subject ? JSON.stringify({ subject }) : undefined,
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { body: payload });
        return payload;
      } catch (e) {
        setError(errText(e, tt('circle.actionFailed', '操作失败，请稍后重试')));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [circleId, q, subject, tt],
  );

  /** 打开「导入宾客」弹窗时拉取可选名单 */
  const openImport = async () => {
    setImportListId('');
    setImportOpen(true);
    if (guestLists.length) return;
    try {
      const res = await fetch(`${API_URL}/guest-lists${q}`, { headers: authHeaders() });
      if (!res.ok) return;
      const d = await res.json();
      setGuestLists(
        Array.isArray(d) ? d.map((l: { id: string; name: string; recordCount?: number }) => ({ id: l.id, name: l.name, recordCount: l.recordCount })) : [],
      );
    } catch {
      /* 名单拉取失败不阻断弹窗 */
    }
  };

  /** 导入宾客：外部名单 → 圈内名单（服务端按手机号/姓名去重） */
  const runImportMembers = async () => {
    if (!importListId) return;
    const payload = await api('members/import', 'POST', { listId: importListId });
    if (payload) {
      setNotice(tt('circle.imported', '已导入 {{added}} 人，跳过 {{skipped}} 人').replace('{{added}}', String(payload.added ?? 0)).replace('{{skipped}}', String(payload.skipped ?? 0)));
      setImportOpen(false);
      await load();
    }
  };

  /** 批量删除勾选成员（发起人不可删；前端复选框禁用 + 服务端 409 双保险） */
  const batchRemoveMembers = async () => {
    if (selected.size === 0) return;
    const ids = [...selected];
    if (typeof window === 'undefined' || !window.confirm(tt('circle.confirmBatchDelete', '确定删除所选 {{count}} 位成员？此操作不可恢复。').replace('{{count}}', String(ids.length)))) return;
    const payload = await api('members', 'DELETE', { memberIds: ids });
    if (payload) {
      setNotice(tt('circle.batchDeleted', '已删除 {{count}} 位成员').replace('{{count}}', String(payload.deleted ?? ids.length)));
      setSelected(new Set());
      await load();
    }
  };

  const toggleMember = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  /**
   * Feature B：切换成员的「对宾客共享可见」（guestVisible）。
   * 勾选后该成员即出现在对应宾客「我的社交圈 → 已加入」记录里；取消即下架。
   * 静默刷新本地数据（不走 load()，避免清空批量勾选态与表格 loading 抖动）。
   */
  const toggleGuestVisible = async (memberId: string, value: boolean) => {
    const payload = await api(`members/${memberId}`, 'PATCH', { guestVisible: value });
    if (payload) {
      setDetail((prev) =>
        prev ? { ...prev, members: prev.members.map((m) => (m.id === memberId ? { ...m, guestVisible: value } : m)) } : prev,
      );
    }
  };

  /**
   * 成员隐藏（2026-10-24）：勾选后该成员在批量生成 / 共享 / 成员端等下游场景不可见且不参与选择；
   * 过滤在服务端名单查询与批量任务成员筛选环节统一完成（非仅前端隐藏）。
   * 乐观更新先本地置位（与 web 端同口径，避免 PATCH 在途期间复选框回弹抖动）；
   * 失败由 api() 兜错并重拉服务端真值回滚。
   */
  const toggleHidden = async (memberId: string, value: boolean) => {
    setDetail((prev) =>
      prev ? { ...prev, members: prev.members.map((m) => (m.id === memberId ? { ...m, hidden: value } : m)) } : prev,
    );
    const payload = await api(`members/${memberId}`, 'PATCH', { hidden: value });
    if (!payload) {
      await load(); // 失败回滚：以服务端真值为准
    }
  };

  const openDraft = (m: MemberView) =>    setDraft({
      id: m.id, isNew: false, memberName: m.memberName, memberTitle: m.memberTitle ?? '',
      relation: m.relation ?? '', gender: m.gender ?? '', phone: '', unit: m.unit ?? '',
      wechat: m.wechat ?? '', qq: m.qq ?? '', address: m.address ?? '', remark: m.remark ?? '',
      extra: { ...(m.extra ?? {}) },
    });

  /* ── 「活动设计」↔「添加成员」字段联动（与 web 端同契约） ────────
   * 表单渲染哪些控件由本圈「活动设计」勾选的 collectFieldDefs 快照决定；
   * 编辑态把成员已有数据的字段并进渲染集合（防丢数据）；
   * 无专属列的采集 key（桌号/丈夫姓名/夫人姓名）落 extra，采用合并语义（防静默丢）。 */
  const collectDefs = detail?.circle.collectFieldDefs ?? [];

  /** 圈内名单表格列：严格按「活动设计」collectFieldDefs 顺序与字段名（优化二），剔除称谓/性别/名称（名称由恒显列承载） */
  const memberCols = useMemo<MemberListColumn[]>(() => buildMemberListColumns(collectDefs), [collectDefs]);

  /** 可切换列（按表格实际列序）：序号 / 姓名 / 动态字段列 / 状态 / 加入时间；敏感列仅圈主可勾选 */
  const toggleableCols = useMemo<Array<{ id: string; label: string; sensitive?: boolean }>>(() => {
    const cols: Array<{ id: string; label: string; sensitive?: boolean }> = [
      { id: 'seq', label: tt('circle.col.seqNo', '序号') },
      { id: 'name', label: tt('circle.col.memberName', '姓名') },
      ...memberCols.map((c) => ({
        id: c.id,
        label: c.kind === 'relation' ? tt('circle.col.relation', '关系') : c.designLabel,
        sensitive: !!c.sensitive,
      })),
      { id: 'status', label: tt('circle.col.status', '状态') },
      { id: 'joinedAt', label: tt('circle.col.joinedAt', '加入时间') },
    ];
    return cols.filter((c) => !c.sensitive || isCreator);
  }, [memberCols, isCreator, tt]);

  // 列清单就绪（详情加载后，动态字段列已随 collectFieldDefs 落位）按默认勾选项初始化一次；
  // 之后完全由用户勾选决定。注意不能用「列清单非空」判断——固定列（序号/姓名/状态/加入时间）
  // 在详情加载前就存在，会把默认集合固化成缺动态列的子集。
  useEffect(() => {
    if (colInitRef.current || !detail) return;
    colInitRef.current = true;
    setVisibleColIds(new Set(COL_DEFAULT_VISIBLE.filter((id) => toggleableCols.some((c) => c.id === id))));
  }, [toggleableCols, detail]);

  const colVisible = (id: string) => visibleColIds.has(id);
  const toggleCol = (id: string) =>
    setVisibleColIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const visibleCols = useMemo(
    () => memberCols.filter((c) => visibleColIds.has(c.id) && (!c.sensitive || isCreator)),
    [memberCols, visibleColIds, isCreator],
  );
  const fixedVisibleCount = ['seq', 'name', 'status', 'joinedAt'].filter((id) => visibleColIds.has(id)).length;
  const colCount = (isCreator && canWrite ? 1 : 0) + fixedVisibleCount + visibleCols.length + 1 + (showShareCol ? 1 : 0); // [复选框] + 序号/姓名/状态/加入时间 + 动态列 + [共享] + 操作

  /** 圈内名单单元格渲染（按列种类取值；敏感列仅圈主开启开关时可见，已在外层过滤） */
  const renderMemberCell = (m: MemberView, c: MemberListColumn): ReactNode => {
    switch (c.kind) {
      case 'relation':
        return m.relation ? tt(`circle.relation.${m.relation}`, m.relation) : '—';
      case 'phone':
        return m.phoneMasked || '—';
      case 'unit':
        return m.unit || '—';
      case 'wechat':
      case 'qq':
      case 'address':
        return ((m as unknown as Record<string, string | undefined>)[c.key]) || '—';
      case 'remark':
        return m.remark || '—';
      case 'extra':
        return (m.extra?.[c.key] ?? '') || '—';
      default:
        return '—';
    }
  };

  const FIELD_I18N: Record<CircleMemberFieldKey, string> = {
    memberName: 'circle.col.memberName', memberTitle: 'circle.col.title', gender: 'circle.col.gender',
    relation: 'circle.col.relation', phone: 'circle.col.phone', unit: 'circle.col.unit',
    wechat: 'circle.col.wechat', qq: 'circle.col.qq', address: 'circle.col.address', remark: 'circle.col.remark',
  };
  const FIELD_FALLBACK_LABEL: Record<CircleMemberFieldKey, string> = {
    memberName: '姓名', memberTitle: '称谓', gender: '性别', relation: '关系', phone: '联系电话',
    unit: '工作单位', wechat: '微信号', qq: 'QQ 号', address: '家庭住址', remark: '备注',
  };

  const defByMemberField = useMemo(() => {
    const map = new Map<CircleMemberFieldKey, CollectFieldDef>();
    for (const d of collectDefs) {
      const f = MEMBER_FIELD_BY_COLLECT_KEY[d.key];
      if (f && !map.has(f)) map.set(f, d);
    }
    return map;
  }, [collectDefs]);

  const draftHasValue = (
    d: { memberName: string; memberTitle: string; gender: string; relation: string; phone: string; unit: string; wechat: string; qq: string; address: string; remark: string },
    f: CircleMemberFieldKey,
  ): boolean => {
    if (f === 'memberName') return !!d.memberName.trim();
    if (f === 'memberTitle') return !!d.memberTitle.trim();
    if (f === 'gender') return !!d.gender;
    if (f === 'relation') return !!d.relation;
    if (f === 'phone') return !!d.phone.trim();
    if (f === 'unit') return !!d.unit.trim();
    if (f === 'wechat') return !!d.wechat.trim();
    if (f === 'qq') return !!d.qq.trim();
    if (f === 'address') return !!d.address.trim();
    if (f === 'remark') return !!d.remark.trim();
    return false;
  };

  /** 「活动设计」是否勾选了「姓名」（决定「未配姓名」提示的显示，与弹窗是否渲染姓名无关） */
  const nameFieldDesigned = useMemo(
    () => collectDefs.some((d) => MEMBER_FIELD_BY_COLLECT_KEY[d.key] === 'memberName'),
    [collectDefs],
  );

  const formItems = useMemo<MemberFormItem[]>(() => {
    const base = buildMemberFormItems(collectDefs, draft ? Object.keys(draft.extra ?? {}) : []);
    const seenField = new Set(base.filter((i) => i.kind === 'field').map((i) => i.key));
    if (draft && !draft.isNew) {
      for (const f of MEMBER_FIELD_ORDER) {
        if (!seenField.has(f) && draftHasValue(draft, f)) base.push({ kind: 'field', key: f });
      }
    }
    // 优化三（2026-10-20）：编辑态隐藏「姓名」输入项（圈内名单已移除名称列）；
    // 不渲染即不提交，PATCH 保留服务端原值。「添加成员」仍保留姓名。
    return draft?.isNew ? base : base.filter((i) => !(i.kind === 'field' && i.key === 'memberName'));
  }, [collectDefs, draft]);

  const formFields = useMemo(
    () => formItems.filter((i): i is Extract<MemberFormItem, { kind: 'field' }> => i.kind === 'field').map((i) => i.key),
    [formItems],
  );
  const formExtraKeys = useMemo(() => formItems.filter((i) => i.kind === 'extra').map((i) => i.key), [formItems]);

  const nameFallback = (): string => {
    const raw = draft?.memberName ?? '';
    // 与提交归一一致：已填或故意以单空格留空（按需求 2）→ 直接采用（留空归一为 ' '）
    if (raw === ' ' || raw.trim()) return raw.trim() === '' ? ' ' : raw.trim();
    const derived = deriveMemberTitle(draft?.gender, draft?.extra);
    return derived || '待完善';
  };

  const fieldLabel = (f: CircleMemberFieldKey): string => {
    const def = defByMemberField.get(f);
    if (def?.label) return def.label;
    return tt(FIELD_I18N[f], FIELD_FALLBACK_LABEL[f]);
  };

  const extraLabel = (key: string): string => {
    const def = collectDefs.find((d) => d.key === key);
    return def?.label || key;
  };

  const renderMemberField = (f: CircleMemberFieldKey, required = false) => {
    if (!draft) return null;
    const def = defByMemberField.get(f);
    const label = fieldLabel(f);
    const set = (patch: Partial<NonNullable<typeof draft>>) => setDraft({ ...draft, ...patch });
    const reqPlaceholder = tt('circle.design.requiredPlaceholder', '必填（留空请填一个空格）');

    if (def?.kind === 'auto') {
      const derived = deriveMemberTitle(draft.gender, draft.extra);
      return (
        <Field key={f} label={label} hint={tt('circle.design.autoHint', '根据性别自动填充，无需宾客填写')}>
          <input style={{ ...inputStyle, background: C.box, color: C.ink1 }} value={derived || draft.memberTitle} readOnly placeholder="—" />
        </Field>
      );
    }
    if (f === 'gender') {
      return (
        <Field key={f} label={label}>
          <select style={inputStyle} value={draft.gender} onChange={(e) => set({ gender: e.target.value })}>
            <option value="">—</option>
            {MEMBER_GENDERS.map((g) => <option key={g} value={g}>{tt(`circle.gender.${g}`, g)}</option>)}
          </select>
        </Field>
      );
    }
    if (f === 'relation') {
      return (
        <Field key={f} label={tt('circle.col.relation', '关系')}>
          <select style={inputStyle} value={draft.relation} onChange={(e) => set({ relation: e.target.value })}>
            <option value="">—</option>
            {MEMBER_RELATIONS.map((r) => <option key={r} value={r}>{tt(`circle.relation.${r}`, r)}</option>)}
          </select>
        </Field>
      );
    }
    if (f === 'phone') {
      return (
        <Field key={f} label={label}>
          <input style={inputStyle} value={draft.phone} onChange={(e) => set({ phone: e.target.value })} placeholder="13800138000" />
        </Field>
      );
    }
    if (def?.kind === 'textarea') {
      const val = f === 'address' ? draft.address : f === 'remark' ? draft.remark : '';
      return (
        <Field key={f} label={label}>
          <LongTextArea
            style={{ ...inputStyle, resize: 'none', minHeight: 52 }}
            rows={2}
            maxLength={500}
            value={val}
            onChange={(e) => set(f === 'address' ? { address: e.target.value } : { remark: e.target.value })}
            aiScene="note"
          />
        </Field>
      );
    }
    const textVal =
      f === 'memberName' ? draft.memberName : f === 'memberTitle' ? draft.memberTitle : f === 'unit' ? draft.unit
      : f === 'wechat' ? draft.wechat : f === 'qq' ? draft.qq : f === 'address' ? draft.address : f === 'remark' ? draft.remark : '';
    const textPatch = (v: string): Partial<NonNullable<typeof draft>> =>
      f === 'memberName' ? { memberName: v } : f === 'memberTitle' ? { memberTitle: v } : f === 'unit' ? { unit: v }
      : f === 'wechat' ? { wechat: v } : f === 'qq' ? { qq: v } : f === 'address' ? { address: v } : f === 'remark' ? { remark: v } : {};
    return (
      <Field key={f} label={label} required={required}>
        <input style={inputStyle} value={textVal} placeholder={f === 'memberName' ? reqPlaceholder : undefined} onChange={(e) => set(textPatch(e.target.value))} />
      </Field>
    );
  };

  /** 无专属列的采集字段（桌号/丈夫姓名/夫人姓名…）渲染；丈夫/夫人姓名为主要必填 */
  const renderExtraKey = (k: string) => {
    if (!draft) return null;
    const isSpouse = k === 'husband_name' || k === 'wife_name';
    const required = isSpouse;
    const spouseTitle = isSpouse ? deriveMemberTitle(null, { [k]: draft.extra?.[k] ?? '' }) : '';
    const placeholder = required ? tt('circle.design.requiredPlaceholder', '必填（留空请填一个空格）') : undefined;
    return (
      <Field key={`extra-${k}`} label={extraLabel(k)} required={required} hint={isSpouse && spouseTitle ? tt('circle.design.spouseTitleHint', '称谓自动对接：{{title}}', { title: spouseTitle }) : undefined}>
        <input style={inputStyle} value={draft.extra?.[k] ?? ''} placeholder={placeholder} onChange={(e) => setDraft({ ...draft, extra: { ...(draft.extra ?? {}), [k]: e.target.value } })} />
      </Field>
    );
  };

  const submitDraft = async () => {
    if (!draft) return;

    // 需求 2：主要必填字段校验
    const primaryRequired: Array<{ label: string; isEmpty: () => boolean }> = [];
    if (formItems.some((it) => it.kind === 'field' && it.key === 'memberName')) {
      primaryRequired.push({ label: fieldLabel('memberName'), isEmpty: () => (draft.memberName ?? '') === '' });
    }
    for (const it of formItems) {
      if (it.kind === 'extra' && (it.key === 'husband_name' || it.key === 'wife_name')) {
        primaryRequired.push({ label: extraLabel(it.key), isEmpty: () => (draft.extra?.[it.key] ?? '') === '' });
      }
    }
    for (const req of primaryRequired) {
      if (req.isEmpty()) {
        window.alert(
          tt('circle.design.requiredAlert', '「{{field}}」是主要必填项，不能为空。若确实不需要填写，请在该输入框内输入一个空格，提交时会自动以单空格占位。', { field: req.label }),
        );
        return;
      }
    }

    const rendered = new Set(formFields);
    const derivedTitle = deriveMemberTitle(draft.gender, draft.extra);
    const payload: Record<string, unknown> = {};
    if (rendered.has('memberName')) {
      const mn = draft.memberName ?? '';
      payload.memberName = mn.trim() === '' ? ' ' : mn.trim();
    }
    if (rendered.has('memberTitle')) payload.memberTitle = derivedTitle || draft.memberTitle.trim() || null;
    if (rendered.has('gender')) payload.gender = draft.gender || null;
    if (rendered.has('relation')) payload.relation = draft.relation || null;
    if (rendered.has('unit')) payload.unit = draft.unit.trim() || null;
    if (rendered.has('wechat')) payload.wechat = draft.wechat.trim() || null;
    if (rendered.has('qq')) payload.qq = draft.qq.trim() || null;
    if (rendered.has('address')) payload.address = draft.address.trim() || null;
    if (rendered.has('remark')) payload.remark = draft.remark.trim() || null;
    // 电话：服务端仅下发改敏号，客户端无法回填真实号。
    //  - 新增：留空即无电话（null）；
    //  - 编辑且有值：更新；
    //  - 编辑且留空：视为「不改」，不提交 phone，避免把已存电话误清空（数据丢失）。
    if (rendered.has('phone')) {
      const ph = draft.phone.trim();
      if (draft.isNew) payload.phone = ph || null;
      else if (ph) payload.phone = ph;
    }
    // extra 合并语义；husband_name / wife_name 为必填，留白（仅空格）→ 单空格占位
    const mergedExtra: Record<string, string> = { ...(draft.extra ?? {}) };
    for (const k of formExtraKeys) {
      const raw = draft.extra?.[k] ?? '';
      const v = raw.trim();
      if (k === 'husband_name' || k === 'wife_name') {
        if (raw === '') continue;
        mergedExtra[k] = v === '' ? ' ' : v;
      } else if (v) {
        mergedExtra[k] = v;
      } else {
        delete mergedExtra[k];
      }
    }
    payload.extra = mergedExtra;
    // 新增走 members[].name；编辑走 memberName（两套契约，勿混）
    const r = draft.isNew
      ? await api('members', 'POST', { members: [{ name: nameFallback(), ...payload }] })
      : await api(`members/${draft.id}`, 'PATCH', payload);
    if (r) {
      setNotice(tt('circle.memberSaved', '成员资料已保存'));
      setDraft(null);
      await load();
    }
  };

  const members = detail?.members ?? [];
  /** 可勾选成员（发起人锁定不可删）→ 全选判定 */
  const selectableMembers = members.filter((m) => !m.isCreator);
  const allMembersChecked = selectableMembers.length > 0 && selectableMembers.every((m) => selected.has(m.id));
  const toggleAllMembers = () => setSelected(allMembersChecked ? new Set() : new Set(selectableMembers.map((m) => m.id)));

  if (loading) return <div style={{ padding: '64px 0', textAlign: 'center', color: C.ink4, fontSize: 13 }}>{tt('common.loading', '加载中...')}</div>;
  if (error && !detail) return <FeedbackBar tone="error">{error}</FeedbackBar>;
  if (!detail) return null;

  return (
    <div>
      <PageHeader
        title={detail.circle.name}
        subtitle={`${detail.circle.description || tt('circle.noDesc', '暂无简介')} · ${tt('circle.memberCountTotal', '共 {{count}} 人', { count: detail.circle.memberCount })}`}
        actions={
          <>
            <button type="button" style={btnGhost} onClick={() => navigate('/user/social-circles')}>{tt('common.back', '返回')}</button>
            {detail.circle.activity ? (
              /* 一票一活动：已有活动 → 「活动详情」直达活动页全权管理（只读视察亦可查看） */
              <button type="button" style={btnPrimary} onClick={() => navigate(`/user/social-activities/${detail.circle.activity!.id}`)}>
                {tt('circle.action.activityDetail', '活动详情')}
              </button>
            ) : (
              canWrite && (
                <button type="button" style={btnPrimary} onClick={() => navigate(`/user/social-circles/${circleId}/activities/new`)}>
                  {tt('circle.action.startActivity', '发起活动')}
                </button>
              )
            )}
            {canWrite && isCreator && (
              <>
                <button type="button" style={btnGhost} onClick={() => navigate(`/user/social-circles/new?from=${circleId}`)}>
                  {tt('circle.action.recompose', '从本圈人员重组新圈')}
                </button>
                <button
                  type="button"
                  style={btnGhost}
                  onClick={() => {
                    setEditName(detail.circle.name);
                    setEditType(detail.circle.type || 'OTHER');
                    setEditDesc(detail.circle.description ?? '');
                    setEditTags((detail.circle.tags ?? []).join(', '));
                    setEditVisibility(detail.circle.visibility);
                    setEditOpen(true);
                  }}
                >
                  {tt('circle.action.editCircle', '编辑圈信息')}
                </button>
              </>
            )}
          </>
        }
      />

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', fontSize: 12, color: C.ink3, marginBottom: 12 }}>
        <CircleTypeBadge type={detail.circle.type} />
        <VisibilityBadge visibility={detail.circle.visibility} />
        <span>
          {tt('circle.createdAt', '创建于')}：{fmtDateTime(detail.circle.createdAt)}
        </span>
      </div>

      {error && <FeedbackBar tone="error">{error}</FeedbackBar>}
      {notice && <FeedbackBar tone="ok">{notice}</FeedbackBar>}

      {/* 「活动设计」已选采集字段（只读回显；在创建页的「活动设计」区设定） */}
      {detail.circle.collectFieldDefs.length > 0 && (
        <div style={{ marginBottom: 16, border: `1px solid ${C.line}`, borderRadius: 6, background: '#fff', padding: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 8 }}>
            <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600, color: C.ink1 }}>{tt('circle.design.title', '活动设计')}</h3>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ background: C.infoBg, color: C.info, borderRadius: 12, padding: '2px 10px', fontSize: 12, fontWeight: 500 }}>
                {tt('circle.design.selectedCount', '已选 {{count}} 项').replace('{{count}}', String(detail.circle.collectFieldDefs.length))}
              </span>
              {isCreator && canWrite && (
                <button
                  type="button"
                  style={{ ...btnGhost, borderColor: C.info, color: C.info, padding: '2px 10px', fontSize: 12 }}
                  onClick={openEditFields}
                >
                  {tt('circle.design.editFields', '编辑字段')}
                </button>
              )}
            </div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {detail.circle.collectFieldDefs.map((d) => (
              <span
                key={d.key}
                title={d.kind === 'auto' ? tt('circle.design.autoHint', '根据性别自动填充，无需宾客填写') : undefined}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: C.lineSoft, border: `1px solid ${C.line}`, borderRadius: 12, padding: '2px 8px', fontSize: 12, color: C.ink1 }}
              >
                {d.label}
                {d.required && <span style={{ color: C.err }}>*</span>}
                {d.kind === 'auto' && <span style={{ color: C.ink4 }}>· {tt('circle.design.previewHint', '自动填充')}</span>}
              </span>
            ))}
          </div>
        </div>
      )}

      <SectionCard
        title={tt('circle.membersTitle', '圈内名单')}
        desc={isCreator ? tt('circle.membersDescOwner', '你可以在本页添加、编辑、审批与移除成员') : tt('circle.membersDescMember', '仅展示圈内公开信息')}
        actions={
          isCreator && canWrite ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              {/* 列显示下拉：勾选 / 取消勾选动态控制宾客表格列展示（默认：序号 / 姓名 / 工作单位 / 关系） */}
              <div style={{ position: 'relative' }}>
                <button
                  type="button"
                  style={{ ...btnGhost, display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px' }}
                  onClick={() => setColMenuOpen((v) => !v)}
                >
                  {tt('circle.action.colDisplay', '列显示')}
                  <span style={{ fontSize: 10, color: C.ink4 }}>▾</span>
                </button>
                {colMenuOpen && (
                  <>
                    <div style={{ position: 'fixed', inset: 0, zIndex: 10 }} onClick={() => setColMenuOpen(false)} />
                    <div style={{ position: 'absolute', left: 0, top: '100%', zIndex: 20, marginTop: 4, maxHeight: 288, width: 192, overflowY: 'auto', background: '#fff', border: `1px solid ${C.line}`, borderRadius: 6, boxShadow: '0 10px 15px -3px rgba(0,0,0,.1)', padding: '4px 0' }}>
                      {toggleableCols.map((c) => (
                        <label key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 12px', fontSize: 12, color: C.ink2, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={colVisible(c.id)}
                            onChange={() => toggleCol(c.id)}
                            style={{ width: 14, height: 14, cursor: 'pointer' }}
                          />
                          {c.label}
                        </label>
                      ))}
                    </div>
                  </>
                )}
              </div>
              <button
                type="button"
                style={btnPrimary}
                onClick={() => setDraft({ id: '', isNew: true, memberName: '', memberTitle: '', relation: '', gender: '', phone: '', unit: '', wechat: '', qq: '', address: '', remark: '', extra: {} })}
              >
                {tt('circle.action.addMember', '添加成员')}
              </button>
              {/* 导入宾客（绿色）：外部名单 → 圈内名单；与「活动分享采集」并列为圈内名单的两类来源 */}
              <button
                type="button"
                style={{ borderRadius: 4, border: 'none', background: '#16a34a', color: '#fff', padding: '6px 12px', fontSize: 13, cursor: 'pointer' }}
                onClick={() => void openImport()}
              >
                {tt('circle.action.importGuests', '导入宾客')}
              </button>
              {/* 批量删除（红色实底）：紧邻导入宾客右侧，仅作用于勾选记录 */}
              <button
                type="button"
                style={{ borderRadius: 4, border: 'none', background: '#c81e42', color: '#fff', padding: '6px 14px', fontSize: 14, cursor: 'pointer', opacity: selected.size === 0 ? 0.5 : 1 }}
                disabled={busy || selected.size === 0}
                onClick={() => void batchRemoveMembers()}
              >
                {tt('circle.action.batchDelete', '批量删除')}
                {selected.size > 0 ? `（${selected.size}）` : ''}
              </button>
            </div>
          ) : null
        }
      >
        <TableShell
          head={
            <tr>
              {isCreator && canWrite && (
                <Th style={{ width: 32 }}>
                  <input
                    type="checkbox"
                    checked={allMembersChecked}
                    onChange={toggleAllMembers}
                    aria-label={tt('circle.selectAll', '全选')}
                    style={{ cursor: 'pointer' }}
                  />
                </Th>
              )}
              {colVisible('seq') && (
                <Th style={{ width: 56, whiteSpace: 'nowrap' }}>{tt('circle.col.seqNo', '序号')}</Th>
              )}
              {/* 姓名列（2026-10-22 恢复）：圈内名单合流「分享采集 + 外部导入」，无姓名列无法辨认记录归属 */}
              {colVisible('name') && <Th>{tt('circle.col.memberName', '姓名')}</Th>}
              {visibleCols.map((c) => (
                <Th key={c.id}>{c.kind === 'relation' ? tt('circle.col.relation', '关系') : c.designLabel}</Th>
              ))}
              {colVisible('status') && <Th>{tt('circle.col.status', '状态')}</Th>}
              {colVisible('joinedAt') && <Th>{tt('circle.col.joinedAt', '加入时间')}</Th>}
              {/* Feature B：共享给他人（仅 SHARED 圈 + 圈主）末位「共享」列 */}
              {showShareCol && (
                <Th style={{ width: 56, whiteSpace: 'nowrap' }}>{tt('circle.col.share', '共享')}</Th>
              )}
              <Th>{tt('circle.col.actions', '操作')}</Th>
            </tr>
          }
        >
          {members.length === 0 ? (
            <EmptyRow colSpan={colCount} text={tt('circle.empty.members', '圈内还没有成员')} />
          ) : (
            members.map((m, i) => (
              <tr key={m.id}>
                {isCreator && canWrite && (
                  <Td>
                    <input
                      type="checkbox"
                      checked={selected.has(m.id)}
                      onChange={() => toggleMember(m.id)}
                      disabled={m.isCreator}
                      aria-label={m.memberName}
                      style={{ cursor: m.isCreator ? 'not-allowed' : 'pointer' }}
                    />
                  </Td>
                )}
                {colVisible('seq') && <Td style={{ color: C.ink4 }}>{i + 1}</Td>}
                {colVisible('name') && (
                  <Td style={{ color: C.ink1, fontWeight: 500 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      {m.memberName || '—'}
                      {/* 成员隐藏（2026-10-24）：隐藏行加弱提示徽章，避免误以为记录丢失 */}
                      {m.hidden && (
                        <span
                          title={tt('circle.hide.badgeHint', '该成员已被隐藏：批量生成、共享等下游场景不可见，取消勾选「隐藏」即恢复')}
                          style={{ background: '#f3f4f6', color: C.ink4, borderRadius: 4, padding: '1px 8px', fontSize: 12, fontWeight: 400 }}
                        >
                          {tt('circle.hide.badge', '已隐藏')}
                        </span>
                      )}
                    </span>
                  </Td>
                )}
                {visibleCols.map((c) => (
                  <Td key={c.id}>{renderMemberCell(m, c)}</Td>
                ))}
                {colVisible('status') && <Td><MemberStatusBadge status={m.status} /></Td>}
                {colVisible('joinedAt') && <Td style={{ color: C.ink4 }}>{fmtDateTime(m.joinedAt)}</Td>}
                {/* Feature B：共享给他人复选框（SHARED 圈 + 圈主）：勾选即对该宾客可见 */}
                {showShareCol && (
                  <Td>
                    <input
                      type="checkbox"
                      checked={!!m.guestVisible}
                      disabled={busy}
                      onChange={(e) => void toggleGuestVisible(m.id, e.target.checked)}
                      aria-label={tt('circle.share.toGuest', '共享给他人')}
                      title={tt('circle.share.toGuestHint', '勾选后该成员对已共享宾客可见')}
                      style={{ cursor: busy ? 'not-allowed' : 'pointer', accentColor: '#16a34a' }}
                    />
                  </Td>
                )}
                <Td>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {isCreator && canWrite ? (
                      <>
                        {m.status === 'PENDING' && (
                          <button type="button" style={btnPrimary} disabled={busy} onClick={() => void api(`members/${m.id}`, 'PATCH', { status: 'JOINED' }).then((r) => r && load())}>
                            {tt('circle.action.approve', '通过')}
                          </button>
                        )}
                        <button type="button" style={btnGhost} onClick={() => openDraft(m)}>{tt('circle.action.editMember', '编辑资料')}</button>
                        {/* 优化一：「发起人」标记由原「名称」列移至操作列行尾（「编辑资料」之后）；发起人不可移除，故占移除位 */}
                        {m.isCreator ? (
                          <span style={{ fontSize: 12, color: '#c0392b' }}>{tt('circle.role.creator', '发起人')}</span>
                        ) : (
                          <button
                            type="button"
                            style={{ ...btnGhost, color: C.err, borderColor: '#fecaca' }}
                            onClick={() => void api(`members/${m.id}`, 'DELETE').then((r) => { if (r) { setNotice(tt('circle.memberRemoved', '成员已移除')); void load(); } })}
                          >
                            {tt('circle.action.removeMember', '移除')}
                          </button>
                        )}
                        {/* 成员隐藏（2026-10-24）：操作列末位复选框；对普通成员与发起人记录同样生效 */}
                        <label
                          title={tt('circle.hide.hint', '勾选后该成员在批量生成、共享等下游场景不可见且不参与选择')}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, color: C.ink3, cursor: 'pointer', userSelect: 'none' }}
                        >
                          <input
                            type="checkbox"
                            data-testid={`hide-${m.id}`}
                            checked={!!m.hidden}
                            disabled={busy}
                            onChange={(e) => void toggleHidden(m.id, e.target.checked)}
                            aria-label={tt('circle.hide.aria', '隐藏成员 {{name}}').replace('{{name}}', m.memberName || '')}
                            style={{ cursor: busy ? 'not-allowed' : 'pointer', accentColor: '#0089e6' }}
                          />
                          {tt('circle.action.hide', '隐藏')}
                        </label>
                      </>
                    ) : (
                      <span style={{ fontSize: 12, color: C.ink4 }}>—</span>
                    )}
                  </div>
                </Td>
              </tr>
            ))
          )}
        </TableShell>
      </SectionCard>

      {isCreator && canWrite && (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 13, color: C.ink3 }}>
          <span>{tt('circle.dangerZone', '危险操作：')}</span>
          <button
            type="button"
            style={btnGhost}
            disabled={busy}
            onClick={() => void api(detail.circle.archivedAt ? 'unarchive' : 'archive', 'POST').then((r) => { if (r) { setNotice(detail.circle.archivedAt ? tt('circle.unarchivedOk', '已恢复') : tt('circle.archivedOk', '已归档')); void load(); } })}
          >
            {detail.circle.archivedAt ? tt('circle.action.unarchive', '恢复归档') : tt('circle.action.archive', '归档')}
          </button>
          <button
            type="button"
            style={{ ...btnGhost, color: C.err, borderColor: '#fecaca' }}
            onClick={() => {
              if (!window.confirm(tt('circle.confirmDelete', '删除后该社交圈将进入回收站，成员名单一并隐藏。你可以在「回收站」中恢复它，或将其彻底删除。确定删除？'))) return;
              void (async () => {
                const res = await fetch(`${API_URL}/social-circles/${circleId}${subject ? `?subject=${encodeURIComponent(subject)}` : ''}`, { method: 'DELETE', headers: authHeaders() });
                if (res.ok) navigate('/user/social-circles');
                else setError(errText({ message: `HTTP ${res.status}` }, tt('circle.actionFailed', '操作失败')));
              })();
            }}
          >
            {tt('circle.action.deleteCircle', '删除社交圈')}
          </button>
        </div>
      )}

      {/* ─── 成员资料编辑 / 新增（字段由「活动设计」动态生成） ─── */}
      {/* ─── 导入宾客弹窗（外部名单 → 圈内名单；与活动分享采集同为成员来源，2026-10-22） ─── */}
      {importOpen && (
        <Modal title={tt('circle.action.importGuests', '导入宾客')} onClose={() => setImportOpen(false)}>
          <div style={{ display: 'grid', gap: 12 }}>
            <Field label={tt('circle.col.list', '宾客名单')} hint={tt('circle.importHint', '从既有宾客名单批量导入为圈内成员；手机号 / 姓名重复的记录会自动跳过。')}>
              <select style={inputStyle} value={importListId} onChange={(e) => setImportListId(e.target.value)}>
                <option value="">—</option>
                {guestLists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                    {typeof l.recordCount === 'number' ? `（${l.recordCount}）` : ''}
                  </option>
                ))}
              </select>
            </Field>
            <p style={{ background: C.warnBg, color: C.warn, borderRadius: 4, padding: '8px 12px', fontSize: 12 }}>
              {tt('circle.importNotice', '导入的人员直接计入圈内名单（状态：已加入）；分享采集的宾客也会自动汇入本名单。')}
            </p>
          </div>
          <div style={{ marginTop: 16, display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" style={btnGhost} onClick={() => setImportOpen(false)}>{tt('common.cancel', '取消')}</button>
            <button type="button" style={btnPrimary} disabled={busy || !importListId} onClick={() => void runImportMembers()}>
              {busy ? tt('common.saving', '保存中...') : tt('common.confirm', '确认')}
            </button>
          </div>
        </Modal>
      )}

      {draft && (
        <Modal title={draft.isNew ? tt('circle.action.addMember', '添加成员') : tt('circle.action.editMember', '编辑资料')} onClose={() => setDraft(null)}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            {formItems.map((it) =>
              it.kind === 'field' ? (
                renderMemberField(it.key, it.key === 'memberName')
              ) : (
                renderExtraKey(it.key)
              ),
            )}
          </div>

          {/* 未配置姓名采集时的可见提示 */}
          {!nameFieldDesigned && (
            <p style={{ marginTop: 12, border: `1px solid #fde68a`, background: '#fffbeb', borderRadius: 4, padding: '8px 12px', fontSize: 12, color: '#b45309' }}>
              {tt('circle.design.noNameFieldHint', '本圈未采集「姓名」字段，成员姓名将不被记录与展示；需要姓名可在「活动设计」中勾选后重建。')}
            </p>
          )}

          <div style={{ marginTop: 16, display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" style={btnGhost} onClick={() => setDraft(null)}>{tt('common.cancel', '取消')}</button>
            <button type="button" style={btnPrimary} disabled={busy} onClick={() => void submitDraft()}>
              {tt('common.confirm', '确认')}
            </button>
          </div>
        </Modal>
      )}

      {/* ─── 活动设计「编辑字段」弹窗（复用创建页 CollectFieldDesigner，回填当前 collectFieldDefs，需求 2） ─── */}
      {editFieldsOpen && (
        <Modal title={tt('circle.design.title', '活动设计')} onClose={() => setEditFieldsOpen(false)}>
          <CollectFieldDesigner value={editFieldKeys} onChange={setEditFieldKeys} fetchEntries={fetchCollectEntries} disabled={!canWrite} />
          <div style={{ marginTop: 16, display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" style={btnGhost} onClick={() => setEditFieldsOpen(false)}>{tt('common.cancel', '取消')}</button>
            <button type="button" style={btnPrimary} disabled={busy} onClick={() => void submitEditFields()}>
              {tt('common.confirm', '确认')}
            </button>
          </div>
        </Modal>
      )}

      {/* ─── 圈信息编辑（优化四：补齐「名称 / 类型」，与创建页字段口径一致） ─── */}
      {editOpen && (
        <Modal title={tt('circle.action.editCircle', '编辑圈信息')} onClose={() => setEditOpen(false)}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Field label={tt('circle.col.name', '名称')}>
              <input style={inputStyle} value={editName} onChange={(e) => setEditName(e.target.value)} placeholder={tt('circle.namePlaceholder', '如：王家婚礼亲友团')} />
            </Field>
            <Field label={tt('circle.col.type', '类型')}>
              <select style={inputStyle} value={editType} onChange={(e) => setEditType(e.target.value)}>
                {CIRCLE_TYPES.map((c) => (
                  <option key={c} value={c}>{tt(`circle.type.${c}`, c)}</option>
                ))}
              </select>
            </Field>
            <Field label={tt('circle.col.desc', '简介')}>
              <LongTextArea
                style={{ ...inputStyle, resize: 'none', minHeight: 52 }}
                rows={2}
                maxLength={1000}
                value={editDesc}
                onChange={(e) => setEditDesc(e.target.value)}
                aiScene="note"
              />
            </Field>
            <Field label={tt('circle.col.tags', '标签')} hint={tt('circle.tagsHint', '多个标签用逗号分隔')}>
              <input style={inputStyle} value={editTags} onChange={(e) => setEditTags(e.target.value)} />
            </Field>
            <Field label={tt('circle.col.visibility', '可见范围')} hint={tt('circle.visibilityHint', '仅本人可见：不出现在他人的「可加入」列表')}>
              <select style={inputStyle} value={editVisibility} onChange={(e) => setEditVisibility(e.target.value)}>
                <option value="PRIVATE">{tt('circle.visibility.PRIVATE', '仅本人可见')}</option>
                <option value="SHARED">{tt('circle.visibility.SHARED', '共享给他人')}</option>
              </select>
            </Field>
          </div>
          <div style={{ marginTop: 16, display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" style={btnGhost} onClick={() => setEditOpen(false)}>{tt('common.cancel', '取消')}</button>
            <button
              type="button"
              style={btnPrimary}
              disabled={busy || !editName.trim()}
              onClick={() => {
                void (async () => {
                  const res = await fetch(`${API_URL}/social-circles/${circleId}${subject ? `?subject=${encodeURIComponent(subject)}` : ''}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json', ...authHeaders() },
                    body: JSON.stringify({
                      name: editName.trim(),
                      type: editType,
                      description: editDesc.trim() || null,
                      tags: editTags.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
                      visibility: editVisibility,
                    }),
                  });
                  if (res.ok) {
                    setNotice(tt('circle.circleSaved', '社交圈信息已保存'));
                    setEditOpen(false);
                    await load();
                  } else {
                    const payload = await res.json().catch(() => ({}));
                    setError(errText({ body: payload, message: `HTTP ${res.status}` }, tt('circle.actionFailed', '操作失败')));
                  }
                })();
              }}
            >
              {tt('common.confirm', '确认')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
