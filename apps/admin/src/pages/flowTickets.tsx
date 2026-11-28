/**
 * 流转中心（运营端统一收件箱）—— 多层角色交互流转状态机的 ADMIN / AGENT / SP / USER 四视角共用页面（任务 T31，文档 §19）。
 *
 * 数据：GET /api/flow/tickets（列表，读侧自带 ADMIN=ALL 作用域）；GET /api/flow/tickets/:id（详情）。
 * 操作：POST /api/flow/tickets/:id/transition —— 唯一写入口（FlowPipelineService.transition），
 *       前端不本地推导状态跳转，可用动作集一律来自服务端 availableActions。
 *
 * 可视化组件：@h5design/flow-ui（FlowTicketList / FlowTicketDetail，内联样式零 Tailwind 依赖），
 * 状态与动作术语同源于 @h5design/flow-core；文案走 i18n `flow.*` 键，缺键回落组件内中文兜底。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Input, Modal, message as antdMessage } from 'antd';
import { LongTextArea } from '../components/ui/LongTextArea';
import { PageHead } from '../components/ui/PageHead';
import { Panel } from '../components/ui/Panel';
import { API_URL, authHeaders } from '../utility';
import { getAccessInfo } from '../providers/accessControlProvider';
import { withSubject } from '../providers/dataProvider';
import { getSubject } from '../providers/scopeStore';
import { useLayer } from '../providers/layerContext';
import type { LayerKey } from '../config/permGroups';
import { t } from '../i18n/t';
import { FlowTicketDetail, FlowTicketList, kindLabel } from '@h5design/flow-ui';
import type { FlowAction } from '@h5design/flow-core';

type ViewKey = 'initiated' | 'handled' | 'watch';
const VIEWS: ViewKey[] = ['initiated', 'handled', 'watch'];
const asView = (v: string | null): ViewKey | null => (v && (VIEWS as string[]).includes(v) ? (v as ViewKey) : null);

/** 工单列表每页条数（客户端分页，对齐设计稿：列表卡片内可见有限条数 + 底部分页条） */
const PAGE_SIZE = 5;

/**
 * 裸打开（无 ?view= 深链）时的默认视图：受理方层看「待我处理」，申请人层看「我发起的」。
 * 依据**当前视角层**而非登录角色 —— 四个视角共用 /admin/flow-tickets 路由，
 * ADMIN 视察用户视角时登录角色仍是 ADMIN，按角色判定会误落到 handled 空集。
 * 菜单深链已带 view 的仍以深链为准。
 */
const defaultViewForLayer = (layer: LayerKey): ViewKey =>
  layer === 'console' || layer === 'agent' ? 'handled' : 'initiated';

/**
 * 领域投影单的「前往处理」落点（散页降级 R1：流转中心只读看进度，操作回领域页）。
 *
 * 为什么按角色分支：同一个 bizDomain 在不同层级端有各自的路由（提现：总台终审 / 代理商一审 /
 * 服务商自有），服务端不该知道前端路由，因此由前端结合当前角色解析。
 * 未命中映射时不给按钮 —— 宁可少一个入口，也不要跳到 404。
 */
const DOMAIN_ENTRY: Record<
  string,
  { route: string; labelKey: string; labelFallback: string } | { byRole: Record<string, string>; labelKey: string; labelFallback: string }
> = {
  qualification: {
    route: '/admin/qualifications',
    labelKey: 'flow.mirror.goto.qualification',
    labelFallback: '前往入驻审批',
  },
  team_join: {
    // 按「被加入组织」类型分路由：服务商 → /sp/team，代理商 → /agent/team，管理总台 → /admin/team。
    // 不能用固定 /agent/team —— 服务商（如阿迪力）点「前往团队加入审核 →」会错落到代理商团队页，
    // 导致其「申请员工消息队列」看不到对应申请（JA-20261105-9DM7 不显示）。
    // 🔴 管理总台是虚拟团队 orgId='console'；镜像单把其受理方角色标成 SERVICE_PROVIDER，
    // 单靠 byRole 会跳到 /sp/team 而队列为空 —— 须在 readonlyHint 按 orgId 折算为 ADMIN 落点。
    byRole: { SERVICE_PROVIDER: '/sp/team', AGENT: '/agent/team', ADMIN: '/admin/team' },
    labelKey: 'flow.mirror.goto.teamJoin',
    labelFallback: '前往团队加入审核',
  },
  recruit_lead: {
    route: '/agent/invest',
    labelKey: 'flow.mirror.goto.recruit',
    labelFallback: '前往招商申请',
  },
  cashout: {
    byRole: { ADMIN: '/admin/withdrawals', AGENT: '/agent/withdraw-review', SERVICE_PROVIDER: '/sp/withdraw' },
    labelKey: 'flow.mirror.goto.cashout',
    labelFallback: '前往提现审核',
  },
};

function resolveDomainEntry(bizDomain: string | null | undefined, role: string | undefined) {
  const entry = bizDomain ? DOMAIN_ENTRY[bizDomain] : undefined;
  if (!entry) return null;
  const route = 'route' in entry ? entry.route : entry.byRole[role ?? ''] ?? '';
  if (!route) return null;
  return { route, labelKey: entry.labelKey, labelFallback: entry.labelFallback };
}

interface TicketRow {
  id: string;
  code: string;
  title: string;
  titleKey?: string | null;
  titleParams?: Record<string, string> | null;
  kind: string;
  status: string;
  updatedAt: string;
  summary?: string | null;
}

interface TransitionRow {
  seq: number;
  action: string;
  fromStatus: string;
  toStatus: string;
  actorRole?: string | null;
  reason?: string | null;
  reasonCode?: string | null;
  createdAt: string;
}

interface TicketDetail extends TicketRow {
  availableActions: FlowAction[];
  transitions: TransitionRow[];
  participants?: Array<{ userId: string; role: string; seat: string }>;
  /** 镜像单（领域投影）：恒无可用动作，操作回领域页 */
  mirrorOnly?: boolean;
  bizDomain?: string | null;
  /** 领域对象 id（如 TeamJoinApplication.id）—— 详情跳转定位所选工单的唯一锚点 */
  bizId?: string | null;
}

async function flowApi<T>(path: string, init?: RequestInit): Promise<T> {
  // 视察窗口：ADMIN 带 subject 时 flow/* 的 GET 必须按被视察者角色/辖区读，
  // 否则服务端按 ADMIN 自身作用域返回，列表页（尤其 handled 视图）与详情口径不一致。
  // 写操作（transition）不注入 subject —— 那仍是当前登录者的真实动作。
  const url = withSubject(path, init?.method ?? 'GET');
  const res = await fetch(`${API_URL}${url}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...authHeaders(), ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    let code = '';
    try {
      code = (await res.json())?.code ?? '';
    } catch {
      /* ignore */
    }
    throw new Error(code || `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

/** 需要填写原因的动作（与服务端 §9.3 约束一致：REJECT / REQUEST_SUPPLEMENT / CLOSE 必填） */
const REASON_REQUIRED: FlowAction[] = ['REJECT', 'REQUEST_SUPPLEMENT', 'CLOSE'];

/** 分页按钮：禁用态灰显、不可点击，与 i18n 文案解耦（纯展示组件） */
function PagerButton({
  disabled,
  onClick,
  children,
}: {
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      style={{
        border: '1px solid #e5e6eb',
        background: disabled ? '#f2f3f5' : '#fff',
        color: disabled ? '#bbb' : '#4a4a52',
        cursor: disabled ? 'not-allowed' : 'pointer',
        padding: '4px 12px',
        borderRadius: 8,
        fontSize: 13,
        lineHeight: 1.4,
        transition: 'background 0.15s, border-color 0.15s',
      }}
    >
      {children}
    </button>
  );
}

export const FlowTicketsPage = () => {
  const navigate = useNavigate();
  const { view: activeLayer } = useLayer();
  // 深链支持：/admin/flow-tickets?view=handled&kind=WITHDRAWAL_REVIEW
  // （提现 / 招商等散页的「去流转中心 →」入口用它落到本业务、本视图，避免用户再手动筛）
  const [params, setParams] = useSearchParams();
  const [rows, setRows] = useState<TicketRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TicketDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  // 当前登录者角色：仅用于把镜像单的「前往处理」落到正确层级端（提现三层各有一条路由）
  const [role, setRole] = useState<string | undefined>(undefined);
  // 当前登录者 id：用于判定「我在这张单里是受理方还是发起人」。
  // ADMIN 视察窗口下 GET 按 ?subject= 折算成被视察者，故席位比对须用同一口径。
  const [loginId, setLoginId] = useState<string>('');
  // 三视图（§14.3）：我发起的 / 待我处理 / 我参与。handled 视图含辖内无 handler 的镜像单（决策 12）
  const [view, setView] = useState<ViewKey>(() => asView(params.get('view')) ?? defaultViewForLayer(activeLayer));
  // 业务类型筛选（?kind=）：仅前端过滤，不改服务端作用域
  const [kindFilter, setKindFilter] = useState<string>(() => params.get('kind') ?? '');
  // 工单列表客户端分页页码（列表已在本地按 view 全量拉取 + 本地类型筛选，分页直接对 filtered 切片）
  const [page, setPage] = useState(1);
  // 检索：searchInput 为输入框受控值，searchTerm 为已提交的检索词（点「检索」或回车后生效）
  const [searchInput, setSearchInput] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  // 分页跳转输入框受控值（用户输入目标页码、回车跳转）
  const [jumpValue, setJumpValue] = useState('1');

  /** 视图 / 筛选变化同步回 URL（保证刷新与分享后落点一致） */
  const syncQuery = useCallback(
    (next: { view?: ViewKey; kind?: string | null }) => {
      const q = new URLSearchParams(params);
      if (next.view) q.set('view', next.view);
      if (next.kind !== undefined) {
        if (next.kind) q.set('kind', next.kind);
        else q.delete('kind');
      }
      setParams(q, { replace: true });
    },
    [params, setParams],
  );

  /** 流语文案适配器：把 fallback 与插值参数一并交给 i18next（titleKey 渲染需要插值） */
  const flowT = useCallback(
    (key: string, fallback: string, extra?: Record<string, string>) =>
      t(key, { ...(extra ?? {}), defaultValue: fallback }),
    [],
  );

  useEffect(() => {
    void getAccessInfo().then((info) => {
      setRole(info?.role);
      setLoginId(info?.id ?? '');
    });
  }, []);

  /** 切换视图 / 类型筛选 / 检索词时回到第一页，避免停留在已不存在的页码上 */
  useEffect(() => {
    setPage(1);
  }, [view, kindFilter, searchTerm]);

  const loadList = useCallback(
    async (v: ViewKey) => {
      setLoading(true);
      try {
        // ⚠️ 分页参数名是 `size` 不是 `take`：parseListQuery 只读 `size`，`take` 会被静默忽略并按
        //    defaultPageSize(=20) 截断。maxPageSize=100，故取上限 100。
        // 检索词通过 ?q= 透传到服务端（服务端按单号/标题/ID + 发起人用户名/手机/昵称解析）。
        const qs = new URLSearchParams({ size: '100', view: v });
        if (searchTerm) qs.set('q', searchTerm);
        const data = await flowApi<{ items: TicketRow[] }>(`/flow/tickets?${qs.toString()}`);
        setRows(data.items ?? []);
        setSelectedId((cur) => cur ?? data.items?.[0]?.id ?? null);
      } catch (e: any) {
        antdMessage.error(t('flow.loadFailed', '工单加载失败') + (e?.message ? ` (${e.message})` : ''));
      } finally {
        setLoading(false);
      }
    },
    [searchTerm],
  );

  useEffect(() => {
    void loadList(view);
  }, [loadList, view]);

  /**
   * 切换工单时详情必须与当前选中单严格绑定：
   * ① 立刻清空旧 detail，避免详情面板 /「前往处理」按钮仍拿着上一张单的
   *    bizDomain / participants / bizId（加载中点击会跳到错误的申请）；
   * ② 用 latestDetailReq 丢弃过期响应，防止慢请求覆盖快请求。
   */
  const latestDetailReq = useRef<string>('');
  const loadDetail = useCallback(async (id: string) => {
    latestDetailReq.current = id;
    setDetailLoading(true);
    setDetail(null);
    try {
      const data = await flowApi<TicketDetail>(`/flow/tickets/${id}`);
      if (latestDetailReq.current === id) setDetail(data);
    } catch (e: any) {
      if (latestDetailReq.current !== id) return;
      antdMessage.error(t('flow.loadFailed', '工单加载失败') + (e?.message ? ` (${e.message})` : ''));
      setDetail(null);
    } finally {
      if (latestDetailReq.current === id) setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
    else setDetail(null);
  }, [selectedId, loadDetail]);

  /** 动作提交：必填原因的动作弹 Modal 收原因，其余直接确认提交 */
  const onAction = useCallback(
    (action: FlowAction) => {
      if (!selectedId) return;
      const submit = async (reason?: string) => {
        try {
          await flowApi(`/flow/tickets/${selectedId}/transition`, {
            method: 'POST',
            body: JSON.stringify({ action, ...(reason ? { reason } : {}) }),
          });
          antdMessage.success(t('flow.actionOk', '操作成功'));
          await loadDetail(selectedId);
          await loadList(view);
        } catch (e: any) {
          antdMessage.error(t('flow.actionFailed', '操作失败') + (e?.message ? ` (${e.message})` : ''));
        }
      };

      if (REASON_REQUIRED.includes(action)) {
        let reason = '';
        Modal.confirm({
          title: t(`flow.action.${action}`, action),
          content: (
            <LongTextArea
              placeholder={t('flow.reasonPlaceholder', '请填写原因（将写入流转留痕）')}
              rows={3}
              onChange={(e) => {
                reason = e.target.value;
              }}
              aiScene="note"
            />
          ),
          okText: t('flow.confirm', '确认'),
          cancelText: t('flow.cancel', '取消'),
          onOk: () => {
            if (!reason.trim()) {
              antdMessage.warning(t('flow.reasonRequired', '该动作必须填写原因'));
              return Promise.reject();
            }
            return submit(reason.trim());
          },
        });
      } else {
        void submit();
      }
    },
    [selectedId, loadDetail, loadList, view],
  );

  /** 深链类型筛选：仅作用于展示，服务端作用域（ALL/REGION/SELF）不变 */
  const filtered = useMemo(
    () => (kindFilter ? rows.filter((r) => r.kind === kindFilter) : rows),
    [rows, kindFilter],
  );

  /**
   * 选中项校准：类型筛选后若当前选中单不在过滤结果里，详情就会显示「列表里看不到的单」。
   * 深链（?kind=）落地时列表来自全类型查询，必现此问题 —— 这里自愈到过滤后的第一条。
   */
  useEffect(() => {
    if (!filtered.length) return;
    if (!selectedId || !filtered.some((r) => r.id === selectedId)) {
      setSelectedId(filtered[0].id);
    }
  }, [filtered, selectedId]);

  /** 客户端分页：列表已在本地按 view 全量拉取（size=100），类型筛选也在本地完成，
   *  故分页直接对 filtered 切片，无需额外请求。「共 x 条」即当前视图/筛选后的总数。 */
  const pager = useMemo(() => {
    const total = filtered.length;
    const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const current = Math.min(Math.max(1, page), pageCount);
    return { total, pageCount, current };
  }, [filtered.length, page]);

  /** 当前页码变化（上/下一页、重置、跳转后）同步到跳转输入框，避免输入框滞后 */
  useEffect(() => {
    setJumpValue(String(pager.current));
  }, [pager.current]);

  /** 提交检索词（点「检索」或回车）：写入 searchTerm 触发列表重新拉取，并回到第一页 */
  const commitSearch = useCallback(() => {
    setSearchTerm(searchInput.trim());
    setPage(1);
  }, [searchInput]);

  /** 分页跳转输入：用户输入目标页码、回车后跳转到对应页（clamp 到 [1, pageCount]） */
  const goToPage = useCallback(() => {
    const n = parseInt(jumpValue, 10);
    if (Number.isFinite(n) && n >= 1) {
      setPage(Math.min(n, pager.pageCount));
    } else {
      setJumpValue(String(pager.current));
    }
  }, [jumpValue, pager.pageCount, pager.current]);

  const pageItems = useMemo(
    () => filtered.slice((pager.current - 1) * PAGE_SIZE, pager.current * PAGE_SIZE),
    [filtered, pager.current],
  );

  const listView = useMemo(
    () =>
      pageItems.map((r) => ({
        id: r.id,
        code: r.code,
        title: r.title,
        titleKey: r.titleKey ?? null,
        titleParams: r.titleParams ?? null,
        kind: r.kind as never,
        status: r.status as never,
        updatedAt: r.updatedAt,
      })),
    [pageItems],
  );

  /**
   * 镜像单只读说明 + 「前往处理」深链。
   *
   * 2026-11-13 第八轮修复（服务商流转中心 ↔ 团队加入申请错误关联）：
   * 旧实现 `navigate(entry.route)` 不带任何工单参数，且落点只按 COUNTERPART 角色判定，
   * 于是「我发起的」「我参与」里任何一张 TEAM_JOIN 镜像单都跳到同一个 /sp/team
   * 组织队列 —— 该队列只按当前服务商 orgId 取数（与所选工单无关），表现为
   * 「不管点哪张单，跳转页都只显示 JA-20261105-9DM7」。
   * 两条修正：
   *   ① 参数：把 FL 单号 / JA 业务编号 / 领域对象 id 随跳转带过去，目标页按此定位；
   *   ② 席位：申请人（INITIATOR）没有审核权，落点改为「我的申请」页并展开对应申请；
   *      受理方（COUNTERPART）才落团队审核页。ADMIN 视察时按 ?subject= 折算同一口径。
   */
  const readonlyHint = useMemo(() => {
    if (!detail?.mirrorOnly) return null;
    const counterpart = detail.participants?.find((p) => p.seat === 'COUNTERPART');
    const initiator = detail.participants?.find((p) => p.seat === 'INITIATOR');
    const actorId = getSubject() ?? loginId;
    const isCounterpart = !!actorId && counterpart?.userId === actorId;
    const isInitiator = !!actorId && initiator?.userId === actorId;

    const isTeamJoin = detail.bizDomain === 'team_join';
    // 🔴 加入管理总台：业务单 orgType=CONSOLE / orgId='console'，镜像单受理方角色却是 SERVICE_PROVIDER。
    // 按角色映射会落到 /sp/team，而总台的加入申请只在 /admin/team 的跨组织队列里 —— 与侧边栏
    // 「团队管理」入口不一致，且队列为空。按固定的虚拟组织 id 折算落点，两个入口即同一页面。
    const isConsoleJoin = isTeamJoin && counterpart?.userId === 'console';
    const entryRole = isConsoleJoin ? 'ADMIN' : counterpart?.role ?? role;
    const fallbackEntry = resolveDomainEntry(detail.bizDomain, entryRole);
    const entry =
      isTeamJoin && isInitiator && !isCounterpart
        ? { route: '/user/apply', labelKey: 'flow.mirror.goto.myApply', labelFallback: '查看我的申请' }
        : fallbackEntry;

    // 业务展示编号（JA-* / QA-*）优先取 titleParams.code，缺失时从中文兜底标题提取
    const bizCode =
      String(detail.titleParams?.code ?? '') ||
      detail.title.match(/\b(?:JA|QA)-\d{6,8}-[A-Z0-9_]{4,}\b/)?.[0] ||
      '';
    const qs = new URLSearchParams({ from: 'flow', ticket: detail.code });
    if (bizCode) qs.set('code', bizCode);
    if (detail.bizId) qs.set('bizId', detail.bizId);
    // 受理方组织 id：ADMIN 切「代理商视角」却点开一张「加入服务商团队」的工单时，
    // 团队管理页必须按该工单的受理组织取队列，而不是按当前被视察的代理商对象，
    // 否则跨层请求被组织门控拒绝（403）或队列为空、定位不到 JA 申请。
    // 管理总台无「组织成员视图」，不带 org；否则深链参数会被误当成视察对象。
    if (isTeamJoin && counterpart?.userId && !isConsoleJoin) qs.set('org', counterpart.userId);

    return {
      note: t('flow.mirror.readonly', '该工单由业务侧自动生成，此处仅查看进度与留痕，操作请在原业务页完成。'),
      actionLabel: entry ? `${t(entry.labelKey, entry.labelFallback)} →` : undefined,
      onOpen: entry ? () => navigate(`${entry.route}?${qs.toString()}`) : undefined,
    };
  }, [detail, role, loginId, navigate, t]);

  const detailView = useMemo(() => {
    if (!detail) return null;
    const initiator = detail.participants?.find((p) => p.seat === 'INITIATOR');
    const handler = detail.participants?.find((p) => p.seat === 'ASSIGNEE');
    return {
      id: detail.id,
      code: detail.code,
      title: detail.title,
      titleKey: detail.titleKey ?? null,
      titleParams: detail.titleParams ?? null,
      kind: detail.kind,
      status: detail.status as never,
      summary: detail.summary,
      initiatorName: initiator?.role ?? null,
      handlerName: handler?.role ?? null,
      updatedAt: detail.updatedAt,
      availableActions: detail.availableActions ?? [],
      transitions: (detail.transitions ?? []).map((tr) => ({
        seq: tr.seq,
        action: tr.action as never,
        fromStatus: tr.fromStatus as never,
        toStatus: tr.toStatus as never,
        actorRole: tr.actorRole,
        note: tr.reason,
        reasonCode: tr.reasonCode,
        createdAt: tr.createdAt,
      })),
    };
  }, [detail]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <PageHead
        title={t('flow.adminTitle', '流转中心')}
        sub={t('flow.adminSub', '多层角色交互流转 · 编排留痕与统一入口')}
      />
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div style={{ display: 'inline-flex', gap: 4, padding: 4, borderRadius: 8, background: '#f2f3f5' }}>
        {(
          [
            ['initiated', t('flow.viewInitiated', '我发起的')],
            ['handled', t('flow.viewHandled', '待我处理')],
            ['watch', t('flow.viewWatch', '我参与')],
          ] as const
        ).map(([v, label]) => (
          <button
            key={v}
            type="button"
            onClick={() => {
              setView(v);
              syncQuery({ view: v, kind: kindFilter || null });
            }}
            style={{
              border: 'none',
              cursor: 'pointer',
              padding: '5px 14px',
              borderRadius: 6,
              fontSize: 13,
              fontWeight: view === v ? 600 : 400,
              background: view === v ? '#fff' : 'transparent',
              color: view === v ? '#1f2329' : '#6b7280',
              boxShadow: view === v ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
            }}
          >
            {label}
          </button>
        ))}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <Input
            allowClear
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onPressEnter={commitSearch}
            placeholder={t('flow.searchPlaceholder', '检索单号 / 用户名 / 手机号 / ID / 昵称')}
            style={{ width: 300, minWidth: 300, flex: '0 0 auto' }}
          />
          <button
            type="button"
            onClick={commitSearch}
            style={{
              border: '1px solid #2f6bff',
              background: '#2f6bff',
              color: '#fff',
              cursor: 'pointer',
              padding: '5px 16px',
              borderRadius: 8,
              fontSize: 13,
            }}
          >
            {t('flow.searchBtn', '检索')}
          </button>
        </div>
      </div>
      {kindFilter && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#4a4a52' }}>
          <span>
            {t('flow.filterKind', '类型筛选')}：
            <strong>{kindLabel(kindFilter, flowT)}</strong>
          </span>
          <button
            type="button"
            onClick={() => {
              setKindFilter('');
              syncQuery({ kind: null });
            }}
            style={{
              border: '1px solid #e5e6eb',
              background: '#fff',
              cursor: 'pointer',
              padding: '2px 10px',
              borderRadius: 999,
              fontSize: 12,
              color: '#4a4a52',
            }}
          >
            {t('flow.filterClear', '清除筛选')}
          </button>
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(280px, 380px) minmax(0, 1fr)', gap: 12, alignItems: 'start' }}>
        <Panel
          title={t('flow.listTitle', '工单列表')}
          hint={loading ? t('status.loading', '加载中…') : `${filtered.length}`}
          bodyStyle={{ padding: '6px 16px 0' }}
        >
          <FlowTicketList
            items={listView}
            t={flowT}
            onSelect={setSelectedId}
            selectedId={selectedId ?? undefined}
          />
          {pager.total > 0 && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginTop: 8,
                marginLeft: -16,
                marginRight: -16,
                padding: '10px 16px',
                borderTop: '1px solid #e5e6eb',
                background: '#f6f7f9',
                fontSize: 13,
                color: '#6b7280',
              }}
            >
              <span>
                {t('flow.totalCount', { n: pager.total, defaultValue: `共 ${pager.total} 条` })}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <PagerButton
                  disabled={pager.current <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  {t('flow.prevPage', '上一页')}
                </PagerButton>
                <input
                  value={jumpValue}
                  onChange={(e) => setJumpValue(e.target.value.replace(/[^\d]/g, ''))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') goToPage();
                  }}
                  onBlur={goToPage}
                  title={t('flow.pageJumpTitle', '输入页码后回车跳转')}
                  inputMode="numeric"
                  style={{
                    width: 44,
                    textAlign: 'center',
                    color: '#1f2329',
                    border: '1px solid #e5e6eb',
                    borderRadius: 6,
                    padding: '3px 4px',
                    fontSize: 13,
                    outline: 'none',
                  }}
                />
                <PagerButton
                  disabled={pager.current >= pager.pageCount}
                  onClick={() => setPage((p) => Math.min(pager.pageCount, p + 1))}
                >
                  {t('flow.nextPage', '下一页')}
                </PagerButton>
              </div>
            </div>
          )}
        </Panel>
        <Panel title={t('flow.detailTitle', '工单详情')}>
          {detailLoading && !detailView ? (
            <div style={{ padding: 24, color: '#999', fontSize: 13 }}>{t('status.loading', '加载中…')}</div>
          ) : detailView ? (
            <FlowTicketDetail
              ticket={detailView}
              t={flowT}
              onAction={onAction}
              readonlyHint={readonlyHint}
            />
          ) : (
            <div style={{ padding: 24, color: '#999', fontSize: 13 }}>{t('flow.emptyDetail', '左侧选择工单查看详情')}</div>
          )}
        </Panel>
      </div>
    </div>
  );
};
