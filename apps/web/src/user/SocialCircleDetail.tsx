/**
 * SocialCircleDetail — 社交圈详情 / 名单页（规范 §7.3）
 *
 * 圈内名单字段口径（规范结论）：
 *  - 恒显列：复选框（圈主）/ 序号 / 姓名 / 状态 / 加入时间 / 操作
 *    （2026-10-22：姓名列恢复——圈内名单已合流「活动分享采集」与「外部名单导入」，
 *      无姓名列无法辨认记录归属；「发起人」标记仍挂「操作」列行尾）；
 *  - 数据列由「活动设计」collectFieldDefs 严格按字段名与顺序驱动（buildMemberListColumns），剔除称谓/性别与姓名；
 *  - 敏感列（微信号 / QQ 号 / 家庭住址，kind=wechat/qq/address）由「列显示」下拉复选框控制，
 *    仅圈主可勾选（前端显隐 + 服务端对非圈主不下发，双重边界）。
 *
 * 圈主专属能力：添加成员 / 编辑成员资料 / 审批待加入 / 移除成员 / 编辑圈信息 /
 * 归档恢复 / 软删除；普通成员只能看名单与退出。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { authFetch, ApiError } from '@/api/client';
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
import { LongTextInput } from '@h5design/long-text';
import {
  CircleTypeBadge,
  CIRCLE_TYPES,
  EmptyRow,
  FeedbackBar,
  GhostButton,
  MemberStatusBadge,
  PageHeader,
  PrimaryButton,
  SectionCard,
  TableShell,
  Td,
  Th,
  VisibilityBadge,
  errText,
  fmtDateTime,
  MEMBER_GENDERS,
  MEMBER_RELATIONS,
  type CircleDetail,
  type MemberView,
} from './socialCircleParts';

interface MemberDraft {
  id: string;
  memberName: string;
  memberTitle: string;
  relation: string;
  gender: string;
  phone: string;
  unit: string;
  wechat: string;
  qq: string;
  address: string;
  remark: string;
  /** 无专属列的采集字段（桌号/丈夫姓名/夫人姓名等），key→value */
  extra: Record<string, string>;
}

const emptyDraft = (): MemberDraft => ({
  id: '',
  memberName: '',
  memberTitle: '',
  relation: '',
  gender: '',
  phone: '',
  unit: '',
  wechat: '',
  qq: '',
  address: '',
  remark: '',
  extra: {},
});

export default function SocialCircleDetail() {
  const { circleId = '' } = useParams();
  const { t } = useTranslation(['common']);
  const navigate = useNavigate();

  const [detail, setDetail] = useState<CircleDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  /* ── 圈内名单列显隐（2026-10-22 产品定稿）─────────────────────────────────
   * 「显示微信号 / QQ / 家庭住址」静态开关 → 带复选框的下拉列表框：
   * 列表框按表格列序收录所有字段列标题（序号 / 姓名 / 动态字段列 / 状态 / 加入时间），
   * 默认勾选 序号 / 姓名 / 工作单位 / 关系，其余默认收起；勾选状态完全由用户驱动。
   * 复选框列与「操作」列恒显（操作列承载行内按钮，隐藏会导致无法编辑 / 移除）。 */
  const COL_DEFAULT_VISIBLE = ['seq', 'name', 'unit', 'relation'];
  const [visibleColIds, setVisibleColIds] = useState<Set<string>>(new Set());
  const [colMenuOpen, setColMenuOpen] = useState(false);
  const colInitRef = useRef(false);

  /** 圈内名单多选（批量删除）与「导入宾客」（外部名单 → 圈内名单） */
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [importOpen, setImportOpen] = useState(false);
  const [importListId, setImportListId] = useState('');
  const [guestLists, setGuestLists] = useState<Array<{ id: string; name: string; recordCount?: number }>>([]);

  // 成员资料编辑弹窗
  const [draft, setDraft] = useState<MemberDraft | null>(null);
  const [draftIsNew, setDraftIsNew] = useState(false);
  // 圈信息编辑
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editType, setEditType] = useState('OTHER');
  const [editDesc, setEditDesc] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editVisibility, setEditVisibility] = useState('PRIVATE');
  // 「编辑字段」弹窗：复用创建页 CollectFieldDesigner，回填当前 collectFieldDefs（需求 2）
  const [editFieldsOpen, setEditFieldsOpen] = useState(false);
  const [editFieldKeys, setEditFieldKeys] = useState<string[]>([]);

  /** 拉取「记录性」占位符（编辑字段弹窗的设计器数据源） */
  const fetchCollectEntries = useCallback(async (): Promise<CollectRegistryEntry[]> => {
    const res = await authFetch('/api/console/placeholders?scope=record');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const d = await res.json();
    return Array.isArray(d?.items) ? d.items : [];
  }, [t]);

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
      const res = await authFetch(`/api/social-circles/${circleId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ collectFieldDefs: defs }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`, undefined, payload);
      setNotice(t('common:userCenter.circle.design.saved', { defaultValue: '活动设计字段已更新' }));
      setEditFieldsOpen(false);
      await load();
    } catch (e) {
      setError(errText(e, t('common:userCenter.circle.actionFailed', { defaultValue: '操作失败，请稍后重试' })));
    } finally {
      setBusy(false);
    }
  };

  const isCreator = detail?.circle.myRole === 'CREATOR';
  /** Feature B：共享给他人（仅圈主 + SHARED 可见范围）才显示「共享」列与每成员复选框 */
  const showShareCol = isCreator && detail?.circle.visibility === 'SHARED';

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    setSelected(new Set());
    try {
      // includeHidden=1：编辑页需要看到隐藏成员（带 hidden 标记）才能取消隐藏；
      // 其余下游场景（共享详情页 / 从圈建名单 / 人员选取器）走缺省口径，服务端统一过滤。
      const res = await authFetch(`/api/social-circles/${circleId}?includeHidden=1`);
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`);
      setDetail(await res.json());
    } catch (e) {
      setError(errText(e, t('common:userCenter.circle.loadFailed', { defaultValue: '加载社交圈失败' })));
    } finally {
      setLoading(false);
    }
  }, [circleId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const post = useCallback(
    async (path: string, body?: unknown, okMsg?: string) => {
      setBusy(true);
      setError('');
      setNotice('');
      try {
        const res = await authFetch(`/api/social-circles/${circleId}/${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`, undefined, payload);
        if (okMsg) setNotice(okMsg);
        await load();
        return payload;
      } catch (e) {
        setError(errText(e, t('common:userCenter.circle.actionFailed', { defaultValue: '操作失败，请稍后重试' })));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [circleId, load, t],
  );

  const patchMember = useCallback(
    async (memberId: string, body: Record<string, unknown>) => {
      setBusy(true);
      setError('');
      setNotice('');
      try {
        const res = await authFetch(`/api/social-circles/${circleId}/members/${memberId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`, undefined, payload);
        setNotice(t('common:userCenter.circle.memberSaved', { defaultValue: '成员资料已保存' }));
        setDraft(null);
        await load();
        return payload;
      } catch (e) {
        setError(errText(e, t('common:userCenter.circle.actionFailed', { defaultValue: '操作失败，请稍后重试' })));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [circleId, load, t],
  );

  /** Feature B：切换成员的「对宾客共享可见」（guestVisible）；静默刷新，不弹通用成功条 */
  const toggleGuestVisible = async (memberId: string, value: boolean) => {
    // 乐观更新：先本地置位。受控复选框若等请求回来再置位，会在 setBusy 重渲染期间
    // 瞬间回弹成未勾选（用户视角 = 闪一下），故先改本地状态再发请求。
    setDetail((prev) =>
      prev ? { ...prev, members: prev.members.map((m) => (m.id === memberId ? { ...m, guestVisible: value } : m)) } : prev,
    );
    setBusy(true);
    setError('');
    try {
      const res = await authFetch(`/api/social-circles/${circleId}/members/${memberId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guestVisible: value }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`, undefined, payload);
      await load();
    } catch (e) {
      setError(errText(e, t('common:userCenter.circle.actionFailed', { defaultValue: '操作失败，请稍后重试' })));
      await load(); // 失败回滚：以服务端真值为准
    } finally {
      setBusy(false);
    }
  };

  /** 成员隐藏（2026-10-24）：勾选后该成员在批量生成 / 共享 / 成员端等下游场景不可见且不参与选择；
   *  过滤在服务端名单查询与批量任务成员筛选环节统一完成。乐观更新 + 失败回滚，与 guestVisible 同口径。 */
  const toggleHidden = async (memberId: string, value: boolean) => {
    setDetail((prev) =>
      prev ? { ...prev, members: prev.members.map((m) => (m.id === memberId ? { ...m, hidden: value } : m)) } : prev,
    );
    setBusy(true);
    setError('');
    try {
      const res = await authFetch(`/api/social-circles/${circleId}/members/${memberId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hidden: value }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`, undefined, payload);
      await load();
    } catch (e) {
      setError(errText(e, t('common:userCenter.circle.actionFailed', { defaultValue: '操作失败，请稍后重试' })));
      await load(); // 失败回滚：以服务端真值为准
    } finally {
      setBusy(false);
    }
  };

  /** 打开「导入宾客」弹窗时拉取可选名单（外部名单 → 圈内名单的导入源） */
  const openImport = async () => {
    setImportListId('');
    setImportOpen(true);
    if (guestLists.length) return;
    try {
      const res = await authFetch('/api/guest-lists');
      if (!res.ok) return;
      const d = await res.json();
      setGuestLists(
        Array.isArray(d)
          ? d.map((l: { id: string; name: string; recordCount?: number }) => ({ id: l.id, name: l.name, recordCount: l.recordCount }))
          : [],
      );
    } catch {
      /* 名单拉取失败不阻断弹窗，用户可重试 */
    }
  };

  /** 导入宾客：把名单记录写入圈内名单（joinSource=MANUAL / status=JOINED，服务端去重） */
  const runImportMembers = async () => {
    if (!importListId) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await authFetch(`/api/social-circles/${circleId}/members/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ listId: importListId }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`, undefined, payload);
      setNotice(
        t('common:userCenter.circle.imported', {
          added: payload?.added ?? 0,
          skipped: payload?.skipped ?? 0,
          defaultValue: '已导入 {{added}} 人，跳过 {{skipped}} 人（重复或信息不全）',
        }),
      );
      setImportOpen(false);
      await load();
    } catch (e) {
      setError(errText(e, t('common:userCenter.circle.actionFailed', { defaultValue: '操作失败，请稍后重试' })));
    } finally {
      setBusy(false);
    }
  };

  /** 批量删除选中成员（仅作用于勾选项；发起人由服务端 409 兜底，前端禁用其复选框） */
  const batchRemoveMembers = async () => {
    if (selected.size === 0) return;
    const ids = [...selected];
    const msg = t('common:userCenter.circle.confirmBatchDelete', {
      count: ids.length,
      defaultValue: '确定删除所选 {{count}} 位成员？删除后其圈内资料将一并移除，此操作不可恢复。',
    });
    if (typeof window === 'undefined' || typeof window.confirm !== 'function' || !window.confirm(msg)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await authFetch(`/api/social-circles/${circleId}/members`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ memberIds: ids }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`, undefined, payload);
      setNotice(
        t('common:userCenter.circle.batchDeleted', {
          count: payload?.deleted ?? ids.length,
          defaultValue: '已删除 {{count}} 位成员',
        }),
      );
      setSelected(new Set());
      await load();
    } catch (e) {
      setError(errText(e, t('common:userCenter.circle.actionFailed', { defaultValue: '操作失败，请稍后重试' })));
    } finally {
      setBusy(false);
    }
  };

  const toggleMember = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const openMemberDraft = (m: MemberView) => {
    setDraftIsNew(false);
    setDraft({
      id: m.id,
      memberName: m.memberName,
      memberTitle: m.memberTitle ?? '',
      relation: m.relation ?? '',
      gender: m.gender ?? '',
      phone: '',
      unit: m.unit ?? '',
      wechat: m.wechat ?? '',
      qq: m.qq ?? '',
      address: m.address ?? '',
      remark: m.remark ?? '',
      extra: { ...(m.extra ?? {}) },
    });
  };

  /* ── 「活动设计」↔「添加成员」字段联动 ─────────────────────────────────────
   * 表单渲染哪些控件，由本圈创建时「活动设计」勾选的采集字段决定（collectFieldDefs 快照），
   * 而不是一份写死的字段清单。两端共用 core 的 memberFieldsFromDefs / unmappedCollectKeys，
   * 保证设计页与添加页口径一致。
   *
   * 两条防丢数据规则：
   *  ① 编辑态把「成员已有数据的字段」并进渲染集合——配置后来变窄，旧数据依然看得见、改得掉；
   *  ② extra 采用合并语义：表单里的值覆盖旧值，空串表示删除该键；未出现在表单里的旧键保留。
   */
  const collectDefs = detail?.circle.collectFieldDefs ?? [];

  /** 圈内名单表格列：严格按「活动设计」collectFieldDefs 顺序与字段名（优化二），剔除称谓/性别/名称（名称列已整体移除，优化一） */
  const memberCols = useMemo<MemberListColumn[]>(() => buildMemberListColumns(collectDefs), [collectDefs]);

  /** 可切换列（按表格实际列序）：序号 / 姓名 / 动态字段列 / 状态 / 加入时间；敏感列仅圈主可勾选 */
  const toggleableCols = useMemo<Array<{ id: string; label: string; sensitive?: boolean }>>(() => {
    const cols: Array<{ id: string; label: string; sensitive?: boolean }> = [
      { id: 'seq', label: t('common:userCenter.circle.col.seqNo', { defaultValue: '序号' }) },
      { id: 'name', label: t('common:userCenter.circle.col.memberName', { defaultValue: '姓名' }) },
      ...memberCols.map((c) => ({
        id: c.id,
        label: c.kind === 'relation' ? t('common:userCenter.circle.col.relation', { defaultValue: '关系' }) : c.designLabel,
        sensitive: !!c.sensitive,
      })),
      { id: 'status', label: t('common:userCenter.circle.col.status', { defaultValue: '状态' }) },
      { id: 'joinedAt', label: t('common:userCenter.circle.col.joinedAt', { defaultValue: '加入时间' }) },
    ];
    return cols.filter((c) => !c.sensitive || isCreator);
  }, [memberCols, isCreator, t]);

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
  const listColCount = (isCreator ? 1 : 0) + fixedVisibleCount + visibleCols.length + 1 + (showShareCol ? 1 : 0); // [复选框] + 序号/姓名/状态/加入时间 + 动态列 + 操作 + 共享

  /** 圈内名单单元格渲染（按列种类取值；敏感列仅圈主开启开关时可见，已在外层过滤） */
  const renderMemberCell = (m: MemberView, c: MemberListColumn): ReactNode => {
    switch (c.kind) {
      case 'relation':
        return m.relation ? t(`common:userCenter.circle.relation.${m.relation}`) : '—';
      case 'phone':
        return m.phoneMasked || '—';
      case 'unit':
        return m.unit || '—';
      case 'wechat':
      case 'qq':
      case 'address':
        return (m as unknown as Record<string, string | undefined>)[c.key] || '—';
      case 'remark':
        return m.remark || '—';
      case 'extra':
        return (m.extra?.[c.key] ?? '') || '—';
      default:
        return '—';
    }
  };

  /** 成员字段 → 采集快照（拿设计期的 label / kind，保证两页标签与控件口径一致） */
  const defByMemberField = useMemo(() => {
    const map = new Map<CircleMemberFieldKey, CollectFieldDef>();
    for (const d of collectDefs) {
      const f = MEMBER_FIELD_BY_COLLECT_KEY[d.key];
      if (f && !map.has(f)) map.set(f, d);
    }
    return map;
  }, [collectDefs]);

  const draftHasValue = (d: MemberDraft, f: CircleMemberFieldKey): boolean => {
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

  /** 本次弹窗要渲染的有序表单项（成员字段与 extra 键按「活动设计」选择顺序交错，需求 1） */
  const formItems = useMemo<MemberFormItem[]>(() => {
    const base = buildMemberFormItems(collectDefs, draft ? Object.keys(draft.extra ?? {}) : []);
    const seenField = new Set(base.filter((i) => i.kind === 'field').map((i) => i.key));
    if (draft && !draftIsNew) {
      // 编辑态：把成员已有数据的字段并进渲染集合（防丢数据），追加到末尾
      for (const f of MEMBER_FIELD_ORDER) {
        if (!seenField.has(f) && draftHasValue(draft, f)) base.push({ kind: 'field', key: f });
      }
    }
    // 优化三（2026-10-20）：编辑态隐藏「姓名」输入项——「圈内名单」已移除名称列，
    // 姓名不再由「编辑资料」弹窗维护；不渲染即不提交，PATCH 保留服务端原值。
    // 「添加成员」仍保留姓名（入列标识），不受影响。
    return draftIsNew ? base : base.filter((i) => !(i.kind === 'field' && i.key === 'memberName'));
  }, [collectDefs, draft, draftIsNew]);

  /** 成员字段（取自 formItems） */
  const formFields = useMemo(
    () => formItems.filter((i): i is Extract<MemberFormItem, { kind: 'field' }> => i.kind === 'field').map((i) => i.key),
    [formItems],
  );
  /** 无专属列的采集 key（桌号/丈夫姓名/夫人姓名…）→ extra 输入 */
  const formExtraKeys = useMemo(() => formItems.filter((i) => i.kind === 'extra').map((i) => i.key), [formItems]);

  /** 未配置姓名采集时，成员仍要能入列（服务端对无姓名且无 userId 的条目会跳过） */
  const nameFallback = (): string => {
    const raw = draft?.memberName ?? '';
    // 与提交归一一致：已填或故意以单空格留空（按需求 2）→ 直接采用（留空归一为 ' '）
    if (raw === ' ' || raw.trim()) return raw.trim() === '' ? ' ' : raw.trim();
    const derived = deriveMemberTitle(draft?.gender, draft?.extra);
    return derived || '待完善';
  };

  /** 字段标签：优先用「活动设计」设计期快照的 label，保证两页口径一致 */
  const fieldLabel = (f: CircleMemberFieldKey): string => {
    const def = defByMemberField.get(f);
    if (def?.label) return def.label;
    return t(FIELD_I18N[f], { defaultValue: FIELD_FALLBACK_LABEL[f] });
  };

  /** extra 键的显示名：优先取采集快照 label，否则用 key 本身 */
  const extraLabel = (key: string): string => {
    const def = collectDefs.find((d) => d.key === key);
    return def?.label || key;
  };

  /** 按字段种类渲染控件（与「活动设计」预览的控件口径保持一致） */
  const renderMemberField = (f: CircleMemberFieldKey, required = false) => {
    if (!draft) return null;
    const def = defByMemberField.get(f);
    const label = fieldLabel(f);
    const set = (patch: Partial<MemberDraft>) => setDraft({ ...draft, ...patch });
    const reqPlaceholder = t('common:userCenter.circle.design.requiredPlaceholder', { defaultValue: '必填（留空请填一个空格）' });

    // 称谓类（auto）：不采集，按性别/夫妻姓名自动填充——只读展示，提交时写派生值（需求 3）
    if (def?.kind === 'auto') {
      const derived = deriveMemberTitle(draft.gender, draft.extra);
      return (
        <Field key={f} label={label} hint={t('common:userCenter.circle.design.autoHint', { defaultValue: '根据性别自动填充，无需宾客填写' })}>
          <input className={INPUT} value={derived || draft.memberTitle} readOnly placeholder="—" />
        </Field>
      );
    }

    if (f === 'gender') {
      return (
        <Field key={f} label={label}>
          <select className={INPUT} value={draft.gender} onChange={(e) => set({ gender: e.target.value })}>
            <option value="">—</option>
            {MEMBER_GENDERS.map((g) => (
              <option key={g} value={g}>
                {t(`common:userCenter.circle.gender.${g}`)}
              </option>
            ))}
          </select>
        </Field>
      );
    }

    if (f === 'relation') {
      return (
        <Field key={f} label={t('common:userCenter.circle.col.relation', { defaultValue: '关系' })}>
          <select className={INPUT} value={draft.relation} onChange={(e) => set({ relation: e.target.value })}>
            <option value="">—</option>
            {MEMBER_RELATIONS.map((r) => (
              <option key={r} value={r}>
                {t(`common:userCenter.circle.relation.${r}`)}
              </option>
            ))}
          </select>
        </Field>
      );
    }

    if (f === 'phone') {
      return (
        <Field key={f} label={label}>
          <input className={INPUT} value={draft.phone} onChange={(e) => set({ phone: e.target.value })} placeholder="13800138000" />
        </Field>
      );
    }

    if (def?.kind === 'textarea') {
      const val = f === 'address' ? draft.address : f === 'remark' ? draft.remark : '';
      return (
        <Field key={f} label={label} className="sm:col-span-2">
          <LongTextInput
            value={val}
            onChange={(v) => set(f === 'address' ? { address: v } : { remark: v })}
            rows={2}
            maxLength={500}
            aiScene="note"
          />
        </Field>
      );
    }

    const textVal =
      f === 'memberName'
        ? draft.memberName
        : f === 'memberTitle'
          ? draft.memberTitle
          : f === 'unit'
            ? draft.unit
            : f === 'wechat'
              ? draft.wechat
              : f === 'qq'
                ? draft.qq
                : f === 'address'
                  ? draft.address
                  : f === 'remark'
                    ? draft.remark
                    : '';
    const textPatch = (v: string): Partial<MemberDraft> =>
      f === 'memberName'
        ? { memberName: v }
        : f === 'memberTitle'
          ? { memberTitle: v }
          : f === 'unit'
            ? { unit: v }
            : f === 'wechat'
              ? { wechat: v }
              : f === 'qq'
                ? { qq: v }
                : f === 'address'
                  ? { address: v }
                  : f === 'remark'
                    ? { remark: v }
                    : {};

    return (
      <Field key={f} label={label} required={required}>
        <input className={INPUT} value={textVal} placeholder={f === 'memberName' ? reqPlaceholder : undefined} onChange={(e) => set(textPatch(e.target.value))} />
      </Field>
    );
  };

  /** 无专属列的采集字段（桌号/丈夫姓名/夫人姓名…）渲染；丈夫/夫人姓名为主要必填 */
  const renderExtraKey = (k: string) => {
    if (!draft) return null;
    const isSpouse = k === 'husband_name' || k === 'wife_name';
    const required = isSpouse;
    const spouseTitle = isSpouse ? deriveMemberTitle(null, { [k]: draft.extra?.[k] ?? '' }) : '';
    const placeholder = required
      ? t('common:userCenter.circle.design.requiredPlaceholder', { defaultValue: '必填（留空请填一个空格）' })
      : undefined;
    return (
      <Field
        key={`extra-${k}`}
        label={extraLabel(k)}
        required={required}
        hint={isSpouse && spouseTitle ? t('common:userCenter.circle.design.spouseTitleHint', { defaultValue: '称谓自动对接：{{title}}', title: spouseTitle }) : undefined}
      >
        <input
          className={INPUT}
          value={draft.extra?.[k] ?? ''}
          placeholder={placeholder}
          onChange={(e) => setDraft({ ...draft, extra: { ...(draft.extra ?? {}), [k]: e.target.value } })}
        />
      </Field>
    );
  };

  const submitMemberDraft = async () => {
    if (!draft) return;

    // 需求 2：主要必填字段校验（姓名 / 丈夫姓名 / 夫人姓名，仅校验弹窗中出现的）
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
          t('common:userCenter.circle.design.requiredAlert', {
            defaultValue:
              '「{{field}}」是主要必填项，不能为空。若确实不需要填写，请在该输入框内输入一个空格，提交时会自动以单空格占位。',
            field: req.label,
          }),
        );
        return;
      }
    }

    // 注意两套契约的字段名差异：
    //  - 新增走 POST /members，成员项用 `name`（后端 AddMembersDto.members[].name）；
    //  - 编辑走 PATCH /members/:mid，用 `memberName`。
    // 另外只提交「本次渲染了的字段」：PATCH 对 undefined 字段不动，未渲染字段的旧值不会被清空。
    const rendered = new Set(formFields);
    const derivedTitle = deriveMemberTitle(draft.gender, draft.extra);
    const payload: Record<string, unknown> = {};
    if (rendered.has('memberName')) {
      const mn = draft.memberName ?? '';
      payload.memberName = mn.trim() === '' ? ' ' : mn.trim(); // 必填留白（仅空格）→ 单空格占位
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
    //  - 新增：留空即「无电话」（null）；
    //  - 编辑且填值：更新；
    //  - 编辑且留空：视为「不改」，不提交 phone，避免把已存的电话误清空（数据丢失）。
    if (rendered.has('phone')) {
      const ph = draft.phone.trim();
      if (draftIsNew) payload.phone = ph || null;
      else if (ph) payload.phone = ph;
    }
    // extra 合并语义；husband_name / wife_name 为必填，留白（仅空格）→ 单空格占位
    const mergedExtra: Record<string, string> = { ...(draft.extra ?? {}) };
    for (const k of formExtraKeys) {
      const raw = draft.extra?.[k] ?? '';
      const v = raw.trim();
      if (k === 'husband_name' || k === 'wife_name') {
        if (raw === '') continue; // 已在提交前校验拦截，理论不可达；保险
        mergedExtra[k] = v === '' ? ' ' : v;
      } else if (v) {
        mergedExtra[k] = v;
      } else {
        delete mergedExtra[k];
      }
    }
    payload.extra = mergedExtra;

    if (draftIsNew) {
      const r = await post(
        'members',
        { members: [{ name: nameFallback(), ...payload }] },
        t('common:userCenter.circle.memberAdded', { defaultValue: '成员已添加' }),
      );
      if (r) setDraft(null);
    } else {
      await patchMember(draft.id, payload as Parameters<typeof patchMember>[1]);
    }
  };

  const submitCircleEdit = async () => {
    const res = await authFetch(`/api/social-circles/${circleId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: editName.trim(),
        type: editType,
        description: editDesc.trim() || null,
        tags: editTags
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean),
        visibility: editVisibility,
      }),
    });
    if (res.ok) {
      setNotice(t('common:userCenter.circle.circleSaved', { defaultValue: '社交圈信息已保存' }));
      setEditOpen(false);
      await load();
    } else {
      const payload = await res.json().catch(() => ({}));
      setError(errText(new ApiError(res.status, `HTTP ${res.status}`, undefined, payload), t('common:userCenter.circle.actionFailed', { defaultValue: '操作失败，请稍后重试' })));
    }
  };

  const members = detail?.members ?? [];

  /** 可勾选成员（发起人锁定不可删）→ 全选判定与「序号」列左侧全选框 */
  const selectableMembers = members.filter((m) => !m.isCreator);
  const allMembersChecked = selectableMembers.length > 0 && selectableMembers.every((m) => selected.has(m.id));
  const toggleAllMembers = () => setSelected(allMembersChecked ? new Set() : new Set(selectableMembers.map((m) => m.id)));

  if (loading) return <div className="py-16 text-center text-sm text-gray-400">{t('common:status.loading', { defaultValue: '加载中...' })}</div>;
  if (error && !detail) return <FeedbackBar tone="error">{error}</FeedbackBar>;
  if (!detail) return null;

  return (
    <div>
      <PageHeader
        title={detail.circle.name}
        subtitle={`${detail.circle.description || t('common:userCenter.circle.noDesc', { defaultValue: '暂无简介' })} · ${t('common:userCenter.circle.memberCountTotal', { count: detail.circle.memberCount })}`}
        actions={
          <>
            <GhostButton onClick={() => navigate('/user/social-circles')}>{t('common:button.back', { defaultValue: '返回' })}</GhostButton>
            {detail.circle.activity ? (
              /* 一票一活动：已有活动 → 「活动详情」直达活动页全权管理（服务端同口径禁止重复发起） */
              <Link
                to={`/user/social-activities/${detail.circle.activity.id}`}
                className="rounded bg-[#0089e6] px-3 py-1.5 text-sm text-white transition hover:bg-[#0074c2]"
              >
                {t('common:userCenter.circle.action.activityDetail', { defaultValue: '活动详情' })}
              </Link>
            ) : (
              <Link
                to={`/user/social-circles/${circleId}/activities/new`}
                className="rounded bg-[#0089e6] px-3 py-1.5 text-sm text-white transition hover:bg-[#0074c2]"
              >
                {t('common:userCenter.circle.action.startActivity', { defaultValue: '发起活动' })}
              </Link>
            )}
            {isCreator && (
              <>
                <GhostButton
                  onClick={() => navigate(`/user/social-circles/new?from=${circleId}`)}
                >
                  {t('common:userCenter.circle.action.recompose', { defaultValue: '从本圈人员重组新圈' })}
                </GhostButton>
                <GhostButton onClick={() => {
                  setEditName(detail.circle.name);
                  setEditType(detail.circle.type || 'OTHER');
                  setEditDesc(detail.circle.description ?? '');
                  setEditTags((detail.circle.tags ?? []).join(', '));
                  setEditVisibility(detail.circle.visibility);
                  setEditOpen(true);
                }}>
                  {t('common:userCenter.circle.action.editCircle', { defaultValue: '编辑圈信息' })}
                </GhostButton>
              </>
            )}
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2 text-xs text-gray-500">
        <CircleTypeBadge type={detail.circle.type} />
        <VisibilityBadge visibility={detail.circle.visibility} />
        <span>
          {t('common:userCenter.circle.createdAt', { defaultValue: '创建于' })}：{fmtDateTime(detail.circle.createdAt)}
        </span>
      </div>

      {error && <FeedbackBar tone="error">{error}</FeedbackBar>}
      {notice && <FeedbackBar tone="ok">{notice}</FeedbackBar>}

      {/* 「活动设计」已选采集字段（只读回显；在创建页的「活动设计」区设定） */}
      {detail.circle.collectFieldDefs.length > 0 && (
        <div className="mb-4 rounded border border-gray-200 bg-white p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-gray-800">
              {t('common:userCenter.circle.design.title', { defaultValue: '活动设计' })}
            </h3>
            <div className="flex items-center gap-2">
              <span className="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700">
                {t('common:userCenter.circle.design.selectedCount', {
                  count: detail.circle.collectFieldDefs.length,
                  defaultValue: '已选 {{count}} 项',
                })}
              </span>
              {isCreator && (
                <button
                  type="button"
                  onClick={openEditFields}
                  className="rounded border border-[#0089e6] px-2.5 py-1 text-xs font-medium text-[#0089e6] transition hover:bg-blue-50"
                >
                  {t('common:userCenter.circle.design.editFields', { defaultValue: '编辑字段' })}
                </button>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {detail.circle.collectFieldDefs.map((d) => (
              <span
                key={d.key}
                className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2.5 py-1 text-xs text-gray-700"
                title={d.kind === 'auto' ? t('common:userCenter.circle.design.autoHint', { defaultValue: '根据性别自动填充，无需宾客填写' }) : undefined}
              >
                {d.label}
                {d.required && <span className="text-red-400">*</span>}
                {d.kind === 'auto' && (
                  <span className="text-gray-400">
                    · {t('common:userCenter.circle.design.previewHint', { defaultValue: '自动填充' })}
                  </span>
                )}
              </span>
            ))}
          </div>
        </div>
      )}

      <SectionCard
        title={t('common:userCenter.circle.membersTitle', { defaultValue: '圈内名单' })}
        desc={isCreator ? t('common:userCenter.circle.membersDescOwner', { defaultValue: '本名单同时收录「活动分享采集」与「外部名单导入」两类宾客；可添加、编辑、审批、导入与批量删除；敏字段列仅你可见。' }) : t('common:userCenter.circle.membersDescMember', { defaultValue: '仅展示圈内公开信息；微信号、QQ 号与家庭住址等敏字段仅发起人可见。' })}
        actions={
          isCreator && (
            <div className="flex flex-wrap items-center gap-2">
              {/* 列显示下拉：勾选 / 取消勾选动态控制宾客表格列展示（默认：序号 / 姓名 / 工作单位 / 关系） */}
              <div className="relative">
                <button
                  type="button"
                  className="flex items-center gap-1 rounded border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-700 transition hover:bg-gray-50"
                  onClick={() => setColMenuOpen((v) => !v)}
                >
                  {t('common:userCenter.circle.action.colDisplay', { defaultValue: '列显示' })}
                  <span className="text-[10px] leading-none text-gray-400">▾</span>
                </button>
                {colMenuOpen && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setColMenuOpen(false)} />
                    <div className="absolute left-0 top-full z-20 mt-1 max-h-72 w-48 overflow-y-auto rounded border border-gray-200 bg-white py-1 shadow-lg">
                      {toggleableCols.map((c) => (
                        <label
                          key={c.id}
                          className="flex cursor-pointer select-none items-center gap-2 px-3 py-1.5 text-xs text-gray-700 hover:bg-gray-50"
                        >
                          <input
                            type="checkbox"
                            className="h-3.5 w-3.5 cursor-pointer accent-[#0089e6]"
                            checked={colVisible(c.id)}
                            onChange={() => toggleCol(c.id)}
                          />
                          {c.label}
                        </label>
                      ))}
                    </div>
                  </>
                )}
              </div>
              <PrimaryButton
                onClick={() => {
                  setDraftIsNew(true);
                  setDraft(emptyDraft());
                }}
              >
                {t('common:userCenter.circle.action.addMember', { defaultValue: '添加成员' })}
              </PrimaryButton>
              {/* 导入宾客（绿色）：外部名单 → 圈内名单；与「活动分享采集」并列为圈内名单的两类人员来源 */}
              <button
                type="button"
                onClick={() => void openImport()}
                className="rounded bg-[#16a34a] px-3 py-1.5 text-sm text-white transition hover:bg-[#15803d]"
              >
                {t('common:userCenter.circle.action.importGuests', { defaultValue: '导入宾客' })}
              </button>
              {/* 批量删除（红色实底）：紧邻导入宾客右侧，仅作用于勾选记录 */}
              <button
                type="button"
                disabled={busy || selected.size === 0}
                onClick={() => void batchRemoveMembers()}
                className="rounded bg-[#c81e42] px-3 py-1.5 text-sm text-white transition hover:bg-[#a81635] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t('common:userCenter.circle.action.batchDelete', { defaultValue: '批量删除' })}
                {selected.size > 0 ? `（${selected.size}）` : ''}
              </button>
            </div>
          )
        }
      >
        <TableShell
          head={
            <tr>
              {isCreator && (
                <Th className="w-10">
                  <input
                    type="checkbox"
                    className="h-4 w-4 cursor-pointer accent-[#0089e6]"
                    checked={allMembersChecked}
                    onChange={toggleAllMembers}
                    aria-label={t('common:userCenter.circle.selectAll', { defaultValue: '全选' })}
                  />
                </Th>
              )}
              {colVisible('seq') && (
                <Th className="w-14 whitespace-nowrap">{t('common:userCenter.circle.col.seqNo', { defaultValue: '序号' })}</Th>
              )}
              {/* 姓名列（恢复）：圈内名单同时承载「分享采集」与「外部导入」两类人员，
                  没有姓名列就无法辨认记录归属（对齐规范默认列：序号 / 姓名 / 动态列 / 状态 / 加入时间 / 操作） */}
              {colVisible('name') && <Th>{t('common:userCenter.circle.col.memberName', { defaultValue: '姓名' })}</Th>}
              {visibleCols.map((c) => (
                <Th key={c.id}>{c.kind === 'relation' ? t('common:userCenter.circle.col.relation', { defaultValue: '关系' }) : c.designLabel}</Th>
              ))}
              {colVisible('status') && <Th>{t('common:userCenter.circle.col.status', { defaultValue: '状态' })}</Th>}
              {colVisible('joinedAt') && <Th>{t('common:userCenter.circle.col.joinedAt', { defaultValue: '加入时间' })}</Th>}
              <Th>{t('common:userCenter.circle.col.actions', { defaultValue: '操作' })}</Th>
              {/* Feature B：共享给他人（仅 SHARED 圈 + 圈主）末位「共享」列 */}
              {showShareCol && <Th className="whitespace-nowrap">{t('common:userCenter.circle.col.share', { defaultValue: '共享' })}</Th>}
            </tr>
          }
        >
          {members.length === 0 ? (
            <EmptyRow colSpan={listColCount} text={t('common:userCenter.circle.empty.members', { defaultValue: '圈内还没有成员' })} />
          ) : (
            members.map((m, i) => (
              <tr key={m.id} className="hover:bg-gray-50">
                {isCreator && (
                  <Td>
                    <input
                      type="checkbox"
                      className="h-4 w-4 cursor-pointer accent-[#0089e6]"
                      checked={selected.has(m.id)}
                      onChange={() => toggleMember(m.id)}
                      disabled={m.isCreator}
                      title={m.isCreator ? t('common:userCenter.circle.creatorLocked', { defaultValue: '发起人不可删除' }) : undefined}
                      aria-label={m.memberName}
                    />
                  </Td>
                )}
                {colVisible('seq') && <Td className="text-gray-400">{i + 1}</Td>}
                {colVisible('name') && (
                  <Td className="font-medium text-gray-800">
                    <span className="inline-flex items-center gap-1.5">
                      {m.memberName || '—'}
                      {/* 成员隐藏（2026-10-24）：隐藏行加弱提示徽章，避免圈主误以为记录丢失 */}
                      {m.hidden && (
                        <span
                          className="rounded bg-gray-100 px-1.5 py-0.5 text-xs font-normal text-gray-400"
                          title={t('common:userCenter.circle.hide.badgeHint', { defaultValue: '该成员已被隐藏：批量生成、共享等下游场景不可见，取消勾选「隐藏」即恢复' })}
                        >
                          {t('common:userCenter.circle.hide.badge', { defaultValue: '已隐藏' })}
                        </span>
                      )}
                    </span>
                  </Td>
                )}
                {visibleCols.map((c) => (
                  <Td key={c.id}>{renderMemberCell(m, c)}</Td>
                ))}
                {colVisible('status') && <Td><MemberStatusBadge status={m.status} /></Td>}
                {colVisible('joinedAt') && <Td className="text-gray-500">{fmtDateTime(m.joinedAt)}</Td>}
                <Td className="whitespace-nowrap">
                  <div className="flex flex-wrap items-center gap-2">
                    {isCreator ? (
                      <>
                        {m.status === 'PENDING' && (
                          <PrimaryButton onClick={() => void patchMember(m.id, { status: 'JOINED' })} disabled={busy}>
                            {t('common:userCenter.circle.action.approve', { defaultValue: '通过' })}
                          </PrimaryButton>
                        )}
                        <GhostButton onClick={() => openMemberDraft(m)}>{t('common:userCenter.circle.action.editMember', { defaultValue: '编辑资料' })}</GhostButton>
                        {/* 优化一：「发起人」标记由原「名称」列移至操作列行尾（「编辑资料」之后）；发起人不可移除，故占移除位 */}
                        {m.isCreator ? (
                          <span className="text-xs text-[#c0392b]">{t('common:userCenter.circle.role.creator', { defaultValue: '发起人' })}</span>
                        ) : (
                          <GhostButton
                            tone="danger"
                            onClick={() => {
                              void authFetch(`/api/social-circles/${circleId}/members/${m.id}`, { method: 'DELETE' })
                                .then(async (res) => {
                                  if (!res.ok) {
                                    const p = await res.json().catch(() => ({}));
                                    throw new ApiError(res.status, `HTTP ${res.status}`, undefined, p);
                                  }
                                  setNotice(t('common:userCenter.circle.memberRemoved', { defaultValue: '成员已移除' }));
                                  await load();
                                })
                                .catch((e) => setError(errText(e, t('common:userCenter.circle.actionFailed', { defaultValue: '操作失败，请稍后重试' }))));
                            }}
                          >
                            {t('common:userCenter.circle.action.removeMember', { defaultValue: '移除' })}
                          </GhostButton>
                        )}
                        {/* 成员隐藏（2026-10-24）：操作列末位复选框；对普通成员与发起人记录同样生效 */}
                        <label
                          className="flex cursor-pointer select-none items-center gap-1 text-xs text-gray-500"
                          title={t('common:userCenter.circle.hide.hint', { defaultValue: '勾选后该成员在批量生成、共享等下游场景不可见且不参与选择' })}
                        >
                          <input
                            data-testid={`hide-${m.id}`}
                            type="checkbox"
                            className="h-3.5 w-3.5 cursor-pointer accent-[#0089e6]"
                            checked={!!m.hidden}
                            onChange={(e) => void toggleHidden(m.id, e.target.checked)}
                            aria-label={t('common:userCenter.circle.hide.aria', { name: m.memberName || '', defaultValue: '隐藏成员 {{name}}' })}
                          />
                          {t('common:userCenter.circle.action.hide', { defaultValue: '隐藏' })}
                        </label>
                      </>
                    ) : (
                      m.userId === detail.circle.ownerId && (
                        <span className="text-xs text-gray-400">{t('common:userCenter.circle.role.creator', { defaultValue: '发起人' })}</span>
                      )
                    )}
                  </div>
                </Td>
                {/* Feature B：共享给他人复选框（SHARED 圈 + 圈主） */}
                {showShareCol && (
                  <Td className="text-center">
                    <input
                      data-testid={`guest-visible-${m.id}`}
                      type="checkbox"
                      className="h-4 w-4 cursor-pointer accent-[#0089e6]"
                      checked={!!m.guestVisible}
                      onChange={(e) => void toggleGuestVisible(m.id, e.target.checked)}
                      title={t('common:userCenter.circle.share.toggleHint', { defaultValue: '勾选后该成员对宾客可见（显示在宾客「已加入」名单中）' })}
                      aria-label={t('common:userCenter.circle.share.toggleAria', { name: m.memberName || '', defaultValue: '共享成员 {{name}}' })}
                    />
                  </Td>
                )}
              </tr>
            ))
          )}
        </TableShell>
      </SectionCard>

      {isCreator && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-gray-500">
          <span>{t('common:userCenter.circle.dangerZone', { defaultValue: '危险操作：' })}</span>
          <GhostButton
            onClick={() => void post(detail.circle.archivedAt ? 'unarchive' : 'archive', undefined, detail.circle.archivedAt ? t('common:userCenter.circle.unarchivedOk', { defaultValue: '已恢复' }) : t('common:userCenter.circle.archivedOk', { defaultValue: '已归档' }))}
            disabled={busy}
          >
            {detail.circle.archivedAt ? t('common:userCenter.circle.action.unarchive', { defaultValue: '恢复归档' }) : t('common:userCenter.circle.action.archive', { defaultValue: '归档' })}
          </GhostButton>
          <GhostButton
            tone="danger"
            onClick={() => {
              if (!window.confirm(t('common:userCenter.circle.confirmDelete', { defaultValue: '删除后该社交圈将进入回收站，成员名单一并隐藏。你可以在「回收站」中恢复它，或将其彻底删除。确定删除？' }))) return;
              void authFetch(`/api/social-circles/${circleId}`, { method: 'DELETE' })
                .then(async (res) => {
                  if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`);
                  navigate('/user/social-circles');
                })
                .catch((e) => setError(errText(e, t('common:userCenter.circle.actionFailed', { defaultValue: '操作失败，请稍后重试' }))));
            }}
          >
            {t('common:userCenter.circle.action.deleteCircle', { defaultValue: '删除社交圈' })}
          </GhostButton>
        </div>
      )}

      {/* ─── 成员资料编辑 / 新增弹窗（字段由「活动设计」动态生成） ─── */}
      {draft && (
        <Modal title={draftIsNew ? t('common:userCenter.circle.action.addMember', { defaultValue: '添加成员' }) : t('common:userCenter.circle.action.editMember', { defaultValue: '编辑资料' })} onClose={() => setDraft(null)}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {formItems.map((it) =>
              it.kind === 'field' ? (
                renderMemberField(it.key, it.key === 'memberName')
              ) : (
                renderExtraKey(it.key)
              ),
            )}
          </div>

          {/* 未配置姓名采集时的可见提示（服务端对无姓名且无 userId 的条目会跳过，故回落占位名） */}
          {!nameFieldDesigned && (
            <p className="mt-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
              {t('common:userCenter.circle.design.noNameFieldHint', {
                defaultValue: '本圈未采集「姓名」字段，成员姓名将不被记录与展示；需要姓名可在「活动设计」中勾选后重建。',
              })}
            </p>
          )}

          <div className="mt-4 flex justify-end gap-2">
            <GhostButton onClick={() => setDraft(null)}>{t('common:button.cancel', { defaultValue: '取消' })}</GhostButton>
            <PrimaryButton onClick={() => void submitMemberDraft()} disabled={busy}>
              {t('common:button.confirm', { defaultValue: '确认' })}
            </PrimaryButton>
          </div>
        </Modal>
      )}

      {/* ─── 导入宾客弹窗（外部名单 → 圈内名单；与活动分享采集同为成员来源） ─── */}
      {importOpen && (
        <Modal title={t('common:userCenter.circle.action.importGuests', { defaultValue: '导入宾客' })} onClose={() => setImportOpen(false)}>
          <div className="grid grid-cols-1 gap-3">
            <Field
              label={t('common:userCenter.circle.col.list', { defaultValue: '宾客名单' })}
              hint={t('common:userCenter.circle.importHint', {
                defaultValue: '从既有宾客名单批量导入为圈内成员；手机号 / 姓名重复的记录会自动跳过。',
              })}
            >
              <select className={INPUT} value={importListId} onChange={(e) => setImportListId(e.target.value)}>
                <option value="">—</option>
                {guestLists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                    {typeof l.recordCount === 'number' ? `（${l.recordCount}）` : ''}
                  </option>
                ))}
              </select>
            </Field>
            <p className="rounded bg-amber-50 px-3 py-2 text-xs text-amber-700">
              {t('common:userCenter.circle.importNotice', {
                defaultValue: '导入的人员直接计入圈内名单（状态：已加入）；分享采集的宾客也会自动汇入本名单。',
              })}
            </p>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <GhostButton onClick={() => setImportOpen(false)}>{t('common:button.cancel', { defaultValue: '取消' })}</GhostButton>
            <PrimaryButton onClick={() => void runImportMembers()} disabled={busy || !importListId}>
              {busy ? t('common:status.saving', { defaultValue: '保存中...' }) : t('common:button.confirm', { defaultValue: '确认' })}
            </PrimaryButton>
          </div>
        </Modal>
      )}

      {/* ─── 活动设计「编辑字段」弹窗（复用创建页 CollectFieldDesigner，回填当前 collectFieldDefs，需求 2） ─── */}
      {editFieldsOpen && (
        <Modal title={t('common:userCenter.circle.design.title', { defaultValue: '活动设计' })} onClose={() => setEditFieldsOpen(false)}>
          <CollectFieldDesigner value={editFieldKeys} onChange={setEditFieldKeys} fetchEntries={fetchCollectEntries} />
          <div className="mt-4 flex justify-end gap-2">
            <GhostButton onClick={() => setEditFieldsOpen(false)}>{t('common:button.cancel', { defaultValue: '取消' })}</GhostButton>
            <PrimaryButton onClick={() => void submitEditFields()} disabled={busy}>
              {t('common:button.confirm', { defaultValue: '确认' })}
            </PrimaryButton>
          </div>
        </Modal>
      )}

      {/* ─── 圈信息编辑弹窗（优化四：补齐「名称 / 类型」，与创建页字段口径一致） ─── */}
      {editOpen && (
        <Modal title={t('common:userCenter.circle.action.editCircle', { defaultValue: '编辑圈信息' })} onClose={() => setEditOpen(false)}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t('common:userCenter.circle.col.name', { defaultValue: '名称' })}>
              <input className={INPUT} value={editName} onChange={(e) => setEditName(e.target.value)} placeholder={t('common:userCenter.circle.namePlaceholder', { defaultValue: '如：王家婚礼亲友团' })} />
            </Field>
            <Field label={t('common:userCenter.circle.col.type', { defaultValue: '类型' })}>
              <select className={INPUT} value={editType} onChange={(e) => setEditType(e.target.value)}>
                {CIRCLE_TYPES.map((c) => (
                  <option key={c} value={c}>
                    {t(`common:userCenter.circle.type.${c}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('common:userCenter.circle.col.desc', { defaultValue: '简介' })}>
              <LongTextInput value={editDesc} onChange={(v) => setEditDesc(v)} rows={2} maxLength={1000} aiScene="note" />
            </Field>
            <Field label={t('common:userCenter.circle.col.tags', { defaultValue: '标签' })} hint={t('common:userCenter.circle.tagsHint', { defaultValue: '多个标签用逗号分隔，如：北京, 婚礼, 2027' })}>
              <input className={INPUT} value={editTags} onChange={(e) => setEditTags(e.target.value)} />
            </Field>
            <Field label={t('common:userCenter.circle.col.visibility', { defaultValue: '可见范围' })} hint={t('common:userCenter.circle.visibilityHint', { defaultValue: '仅本人可见：不出现在他人的「可加入」列表；共享后他人可申请加入。' })}>
              <select className={INPUT} value={editVisibility} onChange={(e) => setEditVisibility(e.target.value)}>
                <option value="PRIVATE">{t('common:userCenter.circle.visibility.PRIVATE', { defaultValue: '仅本人可见' })}</option>
                <option value="SHARED">{t('common:userCenter.circle.visibility.SHARED', { defaultValue: '共享给他人' })}</option>
              </select>
            </Field>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <GhostButton onClick={() => setEditOpen(false)}>{t('common:button.cancel', { defaultValue: '取消' })}</GhostButton>
            <PrimaryButton onClick={() => void submitCircleEdit()} disabled={busy || !editName.trim()}>
              {t('common:button.confirm', { defaultValue: '确认' })}
            </PrimaryButton>
          </div>
        </Modal>
      )}

      {/* 注：原「快速添加成员」弹窗（姓名/电话/关系三个写死字段）已移除——
          它与「添加成员」按钮打开的弹窗功能重复，且写死字段与「活动设计」配置脱节，
          会造成"设计页勾了 8 项、快速添加只给 3 个框"的口径分裂。统一走上面的动态表单。 */}
    </div>
  );
}

/* ─────────────────────────── 弹窗与表单零件 ─────────────────────────── */

const INPUT = 'w-full rounded border border-gray-300 px-2.5 py-1.5 text-sm focus:border-[#0089e6] focus:outline-none';

function Field({ label, children, className = '', hint, required = false }: { label: string; children: React.ReactNode; className?: string; hint?: string; required?: boolean }) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1 block text-xs text-gray-500">
        {label}
        {required && <span className="ml-0.5 text-red-400">*</span>}
      </span>
      {children}
      {hint && <span className="mt-1 block text-[11px] leading-snug text-gray-400">{hint}</span>}
    </label>
  );
}

function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div
        className="max-h-[86vh] w-full max-w-2xl overflow-y-auto rounded-lg bg-white p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="mb-4 text-base font-semibold text-gray-800">{title}</h3>
        {children}
      </div>
    </div>
  );
}

/* ─────────────────── 动态成员表单：字段渲染助手 ─────────────────── */

/** 成员字段 → i18n 键（标签优先取「活动设计」快照里的设计期 label，见 renderMemberField） */
const FIELD_I18N: Record<CircleMemberFieldKey, string> = {
  memberName: 'common:userCenter.circle.col.memberName',
  memberTitle: 'common:userCenter.circle.col.title',
  gender: 'common:userCenter.circle.col.gender',
  relation: 'common:userCenter.circle.col.relation',
  phone: 'common:userCenter.circle.col.phone',
  unit: 'common:userCenter.circle.col.unit',
  wechat: 'common:userCenter.circle.col.wechat',
  qq: 'common:userCenter.circle.col.qq',
  address: 'common:userCenter.circle.col.address',
  remark: 'common:userCenter.circle.col.remark',
};

/** 成员字段 → 兜底标签（i18n 键缺失时用，保证永不显示空 label） */
const FIELD_FALLBACK_LABEL: Record<CircleMemberFieldKey, string> = {
  memberName: '姓名',
  memberTitle: '称谓',
  gender: '性别',
  relation: '关系',
  phone: '联系电话',
  unit: '工作单位',
  wechat: '微信号',
  qq: 'QQ 号',
  address: '家庭住址',
  remark: '备注',
};
