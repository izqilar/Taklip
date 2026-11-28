/**
 * 资格申请 · 业务申请流水（原型 u-apply，路由 /user/apply）
 *
 * 定位调整：原「申请方式」+「申请说明」两个模块已**合并打包**为独立页面「业务申请表单」
 * （/user/apply-form，见 ApplyForm.tsx）。本页保留：
 *  身份卡（头像 / 账号编号 / 手机号 / 当前身份徽章 / 已加入团队）
 *  → 我的申请（业务申请流水：在途可撤回，含驳回意见、进度详情、补充资料提交）
 *  → 「新建业务申请」入口（跳转表单页）
 *
 * 双隧道入口（用户→服务商/代理商的资格通道）：
 *  ① 加入（JOIN）：加入已有服务商 / 代理商团队，**身份仍是普通用户**
 *  ② 入驻（SETTLE）：资格升级，成为服务商 / 代理商主体，**平台身份 User.role 变更**
 *
 * ⚠️ 术语：正式文案统一用「入驻」（settle in），不用「入住」（hotel check-in）。
 */
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/client';
import { useAuthStore } from '@/store/authStore';
import { statusMeta, DOWNGRADE_REASON_LABELS, ROLE_LEVEL, isValidDowngradeTarget, joinStatusMeta, regionShortLabel, joinParts, roleLabelMeta, buildApplyContentFields } from '@h5design/qualification';
import {
  UpgradeProgressTracker,
  TransitionTimeline,
  StageRequirementsPanel,
  ApplyContentPanel,
  responsibleLabel,
} from '@h5design/qualification-ui';
import {
  PageHead,
  Panel,
  StatusBadge,
  EmptyState,
  maskPhone,
  cleanCode,
} from './shared';
import { CertUpload } from './CertUpload';

/** CONSOLE = 管理总台（虚拟团队，仅「加入」隧道）：与 web 业务申请表单 / 运营端同枚举 */
type OrgLayer = 'PROVIDER' | 'AGENT' | 'CONSOLE';

interface MyApplication {
  id: string;
  code: string;
  kind: 'JOIN' | 'SETTLE';
  /** 加入：团队名；入驻：服务商 / 代理商（目标层） */
  orgName: string;
  layer: OrgLayer;
  status: string;
  createdAt: string;
  reviewNote?: string | null;
  /** 提交时身份快照（升级前以 USER 发起的申请，升级后仍可见，便于区分历史归属） */
  roleSnapshot?: string | null;
  /** 区域完整行政链（主体名称第 3 段取末级短名） */
  regionLabel?: string | null;
  /** 原始记录（重提时回填材料用） */
  raw?: any;
}

/**
 * 状态链（状态机数据缺失时的降级展示，如 JOIN 隧道没有五步管线）。
 *
 * 节点文案与配色**全部取自共享内核 `statusMeta`**，仅是对现有 status 字段的投影，
 * 不新增状态、不新增流转规则 —— 与「不重复实现状态机」一致。
 */
function StatusChain({
  t,
  kind,
  status,
  createdAt,
  reviewedAt,
}: {
  t: any;
  kind: 'JOIN' | 'SETTLE';
  status: string;
  createdAt: string;
  reviewedAt?: string | null;
}) {
  // JOIN / SETTLE 状态语义不同（JOIN 无五步阶段机），元信息各取自共享内核，禁止本地推断
  const meta = kind === 'JOIN' ? joinStatusMeta(status) : statusMeta(status);
  const DOT: Record<string, string> = {
    DONE: 'border-[#14676b] bg-[#14676b] text-white',
    ACTIVE: 'border-[#D24830] bg-[#D24830] text-white',
    FAILED: 'border-[#c02b33] bg-[#c02b33] text-white',
    MUTED: 'border-[#c9bda8] bg-[#e6ded0] text-[#6e5f4a]',
  };
  const resultState =
    status === 'APPROVED' ? 'DONE' : status === 'REJECTED' ? 'FAILED' : 'MUTED';
  const nodes = [
    {
      key: 'submit',
      label: t('userCenter.apply.chainSubmitted', { defaultValue: '已提交' }),
      state: 'DONE',
      at: createdAt ?? null,
    },
    {
      key: 'waiting',
      label: t('userCenter.apply.chainWaiting', { defaultValue: '待受理' }),
      state: reviewedAt ? 'DONE' : status === 'PENDING' ? 'ACTIVE' : 'MUTED',
      at: reviewedAt ?? null,
    },
    ...(meta.terminal
      ? [
          {
            key: 'result',
            label: applyStatusLabel(t, kind, status),
            state: resultState,
            at: reviewedAt ?? null,
          },
        ]
      : []),
  ];
  /** 当前所处节点：终态为结果节点，否则为「待受理」节点 —— 高亮展示 */
  const currentKey = meta.terminal ? 'result' : 'waiting';

  return (
    <div className="flex flex-wrap items-start">
      {nodes.map((n, i) => (
        <div key={n.key} className="flex items-start">
          <div className="w-[66px] shrink-0 text-center">
            <div
              className={`mx-auto flex h-[26px] w-[26px] items-center justify-center rounded-full border-2 text-[12px] font-bold ${
                DOT[n.state] ?? DOT.MUTED
              } ${n.key === currentKey ? 'ring-2 ring-[#D24830]/25' : ''}`}
            >
              {n.state === 'DONE' ? '✓' : n.state === 'FAILED' ? '✕' : i + 1}
            </div>
            <div
              className={`mt-1 text-[12px] font-semibold ${
                n.key === currentKey ? 'text-[#2a2118]' : 'text-[#4c4236]'
              }`}
            >
              {n.label}
            </div>
            {n.at ? (
              <div className="mt-0.5 text-[10.5px] text-[#8b7c68]">
                {new Date(n.at).toLocaleString('zh-CN', {
                  hour12: false,
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </div>
            ) : null}
          </div>
          {i < nodes.length - 1 && (
            <div className="mt-[12px] h-[2px] w-[26px] shrink-0 bg-[rgba(74,60,42,0.18)]" />
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * 可「编辑原申请内容并重新提交」的状态集合 —— **双隧道统一口径**。
 *
 * ⚠️ 历史缺陷：此前编辑按钮外层加了 `m.kind === 'SETTLE'` 门禁，导致 JOIN 隧道
 * （加入团队申请）即便处于「已撤回 / 已驳回」也**完全不渲染按钮**，
 * 用户看到的是「无入口」而非「置灰」，业务卡死（见截图红框 JA-* 记录）。
 * 现 JOIN / SETTLE 共用同一判断，且两端 resubmit 接口的状态守卫与此完全一致。
 *
 * · WITHDRAWN：用户提交后上层未处理即主动撤回 → 必须可编辑，否则流程终止
 * · REJECTED ：上层驳回并给出意见 → 依意见修改后再次提交
 * · 其余（PENDING / FIRST_PENDING 审核中、FIRST_PASSED / FINAL_PENDING 审批中、
 *        APPROVED 已通过、ACCEPTED 已接收）→ 置灰不可点
 */
const EDITABLE_STATUSES = ['REJECTED', 'WITHDRAWN'];

/**
 * 双隧道状态 → 徽章色调 + 文案。
 *
 * 口径**唯一**取自共享内核：JOIN 隧道 `joinStatusMeta`、入驻/资格升级 `statusMeta`
 * （运营端 `components/user/applyDetail.tsx` 的 applyStatusView 是同一实现的镜像，
 * 两端由此不会再出现「一端显示待接收、另一端直出 PENDING」）。
 */
const toneOf = (tone: string): 'warn' | 'ok' | 'bad' | 'mut' =>
  tone === 'ok' ? 'ok' : tone === 'bad' ? 'bad' : tone === 'muted' ? 'mut' : 'warn';

const applyStatusMetaOf = (kind: 'JOIN' | 'SETTLE', status?: string) =>
  kind === 'JOIN' ? joinStatusMeta(status ?? '') : statusMeta(status ?? '');

const applyStatusLabel = (t: any, kind: 'JOIN' | 'SETTLE', status?: string): string => {
  if (!status) return '—';
  const meta = applyStatusMetaOf(kind, status);
  if (!meta.i18nKey) return meta.label;
  return t(meta.i18nKey, { defaultValue: meta.label });
};

const applyStatusOf = (t: any, kind: 'JOIN' | 'SETTLE', status?: string) => ({
  tone: toneOf(applyStatusMetaOf(kind, status).tone),
  label: applyStatusLabel(t, kind, status),
});

/**
 * 「我的申请」主体名称（第 3 列）：
 *  · JOIN（加入团队）：团队名 · 角色层 · 区域短名（如「马俊 · 代理商 · 昌吉」）
 *  · SETTLE（入驻升级）：成为 + 角色层 · 区域短名（如「成为代理商 · 昌吉」）
 * 区域取完整行政链的末级短名（内核 regionShortLabel），与运营端同一口径。
 */
const applySubjectName = (m: MyApplication, t: any): string => {
  const layerKey = m.layer === 'AGENT' ? 'agent' : m.layer === 'CONSOLE' ? 'console' : 'provider';
  const layer = t(`userCenter.apply.layer.${layerKey}`, {
    defaultValue: m.layer === 'AGENT' ? '代理商' : m.layer === 'CONSOLE' ? '管理总台' : '服务商',
  });
  const region = regionShortLabel(m.regionLabel);
  return m.kind === 'JOIN'
    ? joinParts(m.orgName, layer, region)
    : joinParts(`${t('userCenter.apply.become', { defaultValue: '成为' })}${layer}`, region);
};

/**
 * 「申请内容」板块字段 —— 按「业务申请表单」字段动态派生（共享真源，运营端 RowDetail 同款）。
 * 值优先取详情响应（申请单落库值），列表行模型仅作兜底；空字段由共享真源统一占位，
 * 保证加入 / 入驻 × 服务商 / 代理商四条链路的板块布局一致、不重复、不错位。
 */
const applyContentFieldsOf = (m: MyApplication, detail: any, t: any) =>
  buildApplyContentFields({
    kind: m.kind,
    layer: m.layer,
    orgName: detail?.orgName ?? m.orgName ?? null,
    regionLabel: detail?.regionLabel ?? m.regionLabel ?? null,
    reason: detail?.reason ?? m.raw?.reason ?? null,
    serviceScopes: detail?.serviceScopes ?? m.raw?.serviceScopes ?? null,
    tr: (k, fb) => t(`userCenter.apply.${k}`, { defaultValue: fb }),
    scopeLabel: (v) => t(`common:userCenter.svc.${v.toLowerCase()}`, { defaultValue: v }),
  });

export default function Apply() {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);

  const [mine, setMine] = useState<MyApplication[]>([]);
  const [teams, setTeams] = useState<string[]>([]);
  const [loadingMine, setLoadingMine] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  /** 详情面板内的「补充资料」上传态 */
  const [supplementFiles, setSupplementFiles] = useState<string[]>([]);
  const [submittingSupplement, setSubmittingSupplement] = useState(false);
  /** 角色降级（DOWNGRADE）：我的降级申请列表 + 发起弹窗态 */
  const [downgrades, setDowngrades] = useState<any[]>([]);
  const [loadingDowngrades, setLoadingDowngrades] = useState(false);
  const [showDgModal, setShowDgModal] = useState(false);
  const [dgTargetRole, setDgTargetRole] = useState('');
  const [dgReason, setDgReason] = useState<keyof typeof DOWNGRADE_REASON_LABELS | ''>('');
  const [dgSuccessor, setDgSuccessor] = useState('');
  const [dgToAdmin, setDgToAdmin] = useState(false);
  const [dgSubmitting, setDgSubmitting] = useState(false);
  const [dgError, setDgError] = useState('');
  /** 降级进度详情展开：记录展开的降级 id 与详情数据 */
  const [dgDetailId, setDgDetailId] = useState<string | null>(null);
  const [dgDetail, setDgDetail] = useState<any | null>(null);
  const [dgDetailLoading, setDgDetailLoading] = useState(false);
  /** 申请进度详情展开：记录当前展开的 SETTLE 申请 id 与详情数据 */
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detail, setDetail] = useState<any | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  /** 申请人展示（字段化表格第 1 列）：当前登录用户即「我的申请」的申请人 */
  const applicantName = (user as any)?.nickname || t('userCenter.accountFallback', { defaultValue: '用户' });
  /**
   * 角色文案统一走内核角色表（roleLabelMeta）：
   * 历史缺陷 —— 此处只把 USER 映射为「普通用户」，服务商账号在表格里直出 `SERVICE_PROVIDER`。
   */
  const roleMeta = roleLabelMeta((user as any)?.role);
  const roleText = t(`userCenter.apply.${roleMeta.key}`, { defaultValue: roleMeta.label });
  const applicantRoleLabel = roleText;

  /* ── 初始化 ── */
  useEffect(() => {
    // 注册即入驻（/onboarding）带入的预填资料：表单已迁至独立页，此处转交过去渲染。
    // 仅认**导航 state**（即时交接），不读 sessionStorage —— 否则残留预填会让每次进入
    // 本列表页都被重定向到表单页，导致用户无法停留在申请流水页。
    const incoming = (location.state as any)?.prefill;
    if (incoming) {
      navigate('/user/apply-form', { replace: true, state: { prefill: incoming } });
      return;
    }
    loadMine();
    loadDowngrades();
    // 提交 / 重提完成后由表单页带回来的回执提示
    const back = (location.state as any)?.toast;
    if (back) setToast(back);
    // 当前已加入的团队（身份卡徽章展示）
    api
      .get<any>('/api/user/dashboard')
      .then((d: any) => setTeams(Array.isArray(d?.teams) ? d.teams.map((x: any) => x.name ?? x.orgName) : []))
      .catch(() => setTeams([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loadMine() {
    setLoadingMine(true);
    const [joins, quals] = await Promise.all([
      api.get<any[]>('/api/user/join-applications').catch(() => [] as any[]),
      api.get<any[]>('/api/user/qualifications').catch(() => [] as any[]),
    ]);
    setMine([
      ...(joins ?? []).map((j) => ({
        id: j.id,
        code: j.code ?? cleanCode(j.id),
        kind: 'JOIN' as const,
        orgName: j.orgName ?? '—',
        layer: j.orgType as OrgLayer,
        status: j.status,
        createdAt: j.createdAt,
        reviewNote: j.reviewNote,
        regionLabel: j.regionLabel ?? null,
        raw: j,
      })),
      ...(quals ?? []).map((q) => ({
        id: q.id,
        code: q.code ?? cleanCode(q.id),
        kind: 'SETTLE' as const,
        orgName: q.kind === 'agent' ? t('userCenter.apply.layer.agent') : t('userCenter.apply.layer.provider'),
        layer: (q.kind === 'agent' ? 'AGENT' : 'PROVIDER') as OrgLayer,
        status: q.status,
        createdAt: q.createdAt,
        reviewNote: q.reviewNote,
        regionLabel: q.regionLabel ?? null,
        roleSnapshot: (q as any).applicantRoleAtSubmission ?? null,
        raw: q,
      })),
    ]);
    setLoadingMine(false);
  }

  /** 角色降级列表（本人） */
  async function loadDowngrades() {
    if ((user as any)?.role === 'USER') {
      setDowngrades([]);
      return;
    }
    setLoadingDowngrades(true);
    try {
      const list = await api.get<any[]>('/api/user/downgrades').catch(() => [] as any[]);
      setDowngrades(Array.isArray(list) ? list : []);
    } finally {
      setLoadingDowngrades(false);
    }
  }

  /** 当前角色可降级到的目标层级（低于当前 role 的全部 lower 层级） */
  function downgradeTargetOptions(): { value: string; label: string }[] {
    const cur = ROLE_LEVEL[(user as any)?.role];
    if (cur === undefined) return [];
    return (['AGENT', 'SERVICE_PROVIDER', 'USER'] as const)
      .filter((r) => ROLE_LEVEL[r] < cur)
      .map((r) => ({ value: r, label: r === 'USER' ? t('userCenter.apply.identityUser', { defaultValue: '普通用户' }) : r }));
  }

  /** 发起自愿降级（三步：发起冻结 → 指定接管人/转交Admin → 总台审核） */
  async function submitDowngrade() {
    setDgError('');
    const fromRole = (user as any)?.role;
    if (!dgTargetRole || !isValidDowngradeTarget(fromRole, dgTargetRole)) {
      setDgError(t('userCenter.apply.dgTargetInvalid', { defaultValue: '请选择低于当前角色的目标层级' }));
      return;
    }
    if (!dgReason) {
      setDgError(t('userCenter.apply.dgReasonRequired', { defaultValue: '请选择降级原因' }));
      return;
    }
    if (!dgSuccessor && !dgToAdmin) {
      setDgError(t('userCenter.apply.dgSuccessorRequired', { defaultValue: '须指定接管人或选择转交总台接管' }));
      return;
    }
    setDgSubmitting(true);
    try {
      await api.post('/api/user/downgrades', {
        targetRole: dgTargetRole,
        reason: dgReason,
        successorId: dgToAdmin ? undefined : dgSuccessor || undefined,
        toAdmin: dgToAdmin,
      });
      setShowDgModal(false);
      setDgTargetRole('');
      setDgReason('');
      setDgSuccessor('');
      setDgToAdmin(false);
      setToast(t('userCenter.apply.dgSubmitted', { defaultValue: '降级申请已提交：账户已冻结，待总台审核通过后撤销角色' }));
      await loadDowngrades();
      await loadMine();
    } catch (e: any) {
      setDgError(e?.message || t('userCenter.apply.submitFailed'));
    } finally {
      setDgSubmitting(false);
    }
  }

  /** 展开/收起某条降级申请的进度详情 */
  async function loadDgDetail(id: string) {
    if (dgDetailId === id) {
      setDgDetailId(null);
      setDgDetail(null);
      return;
    }
    setDgDetailId(id);
    setDgDetail(null);
    setDgDetailLoading(true);
    try {
      const r = await api.get<any>(`/api/user/downgrades/${id}`);
      setDgDetail(r ?? null);
    } catch {
      setDgDetail(null);
    } finally {
      setDgDetailLoading(false);
    }
  }

  /** 驳回 / 撤回后「编辑原申请内容并重新提交」：跳转独立表单页并锁定原申请（就地重提，不新建） */
  function editResubmit(m: MyApplication) {
    navigate(`/user/apply-form?edit=${encodeURIComponent(m.id)}&kind=${m.kind}`);
  }

  /**
   * 撤回（仅「待上层处理」阶段可撤，服务端两级守卫同口径）。
   * 撤回是终止性操作（会消解上层待办且上层列表不再展示），故**必须二次确认**。
   */
  async function withdraw(id: string, kind: 'JOIN' | 'SETTLE') {
    const confirmed = window.confirm(
      t('userCenter.apply.withdrawConfirm', {
        defaultValue:
          '确认撤回该申请？\n\n撤回后：\n· 本单不再进入上层审批，上层待办 / 历史列表中不再显示\n· 你仍可点击「编辑并重新提交」，修改内容后沿用原单号再次提交',
      }),
    );
    if (!confirmed) return;
    setError('');
    setToast('');
    try {
      if (kind === 'JOIN') {
        await api.del<{ ok: boolean }>(`/api/user/join-applications/${id}`);
      } else {
        await api.del<{ ok: boolean }>(`/api/user/qualifications/${id}`);
      }
      setToast(
        t('userCenter.apply.withdrawnHint', {
          defaultValue: '已撤回：该申请不再进入上层审批，可点击「编辑并重新提交」修改后再次提交（沿用原单号）',
        }),
      );
      await loadMine();
    } catch (e: any) {
      setError(e?.message || t('userCenter.apply.withdrawFailed'));
    }
  }

  /**
   * 在「状态机相关记录」（详情面板）内直接提交补充资料：仅追加 attachments，
   * 复用 `/resubmit` 端点（服务端从原单合并其余字段），提交后随原申请重新进入审核。
   */
  async function submitSupplement(m: MyApplication) {
    if (supplementFiles.length === 0) return;
    const existing = Array.isArray(m.raw?.attachments) ? (m.raw.attachments as string[]) : [];
    const merged = Array.from(new Set([...existing, ...supplementFiles])).filter(Boolean);
    setSubmittingSupplement(true);
    try {
      await api.post(`/api/user/qualifications/${m.id}/resubmit`, { attachments: merged });
      setSupplementFiles([]);
      setToast(t('userCenter.apply.supplementSubmitted', { defaultValue: '补充资料已提交，申请已重新进入审核' }));
      await loadMine();
      const r = await api.get<any>(`/api/user/qualifications/${m.id}`).catch(() => null);
      if (r) setDetail(r);
    } catch (e: any) {
      setError(e?.message || t('userCenter.apply.submitFailed'));
    } finally {
      setSubmittingSupplement(false);
    }
  }

  /**
   * 展开 / 收起某条申请的进度详情（懒加载全量装配数据）。
   *
   * 两条隧道共用：SETTLE 走 `pipeline.assemble()` 详情（含 progress / stageChecks / transitions）；
   * JOIN 走加入申请详情（同构响应体，progress 为 null、transitions 由审计字段装配）。
   */
  async function loadDetail(id: string, kind: 'JOIN' | 'SETTLE') {
    if (detailId === id) {
      setDetailId(null);
      setDetail(null);
      return;
    }
    setDetailId(id);
    setDetail(null);
    setDetailLoading(true);
    try {
      const url =
        kind === 'JOIN' ? `/api/user/join-applications/${id}` : `/api/user/qualifications/${id}`;
      const r = await api.get<any>(url);
      setDetail(r ?? null);
    } catch {
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* 🔴 2026-11-13 第七轮：页头不展示昵称标签（与运营端同口径）。
            姓名 / 编号 / 角色 / 手机号统一由下方「我的身份」身份卡承载，避免同一信息在页头重复。 */}
        <PageHead
          title={t('common:userCenter.menu.apply')}
          sub={t('userCenter.apply.sub')}
        />
        {/* 新建 = 全新表单：带 fresh 标记，表单据此丢弃 sessionStorage 里旧的入驻预填，
            并只从「账户详情 / 身份认证资料」的权威数据回填，避免重复创建时串入上一轮资料 */}
        <button
          type="button"
          onClick={() => navigate('/user/apply-form', { state: { fresh: true } })}
          className="rounded-lg bg-[#D24830] px-4 py-2 text-sm font-medium text-white transition hover:bg-[#B23A22]"
        >
          {t('userCenter.apply.newApply', { defaultValue: '新建业务申请' })}
        </button>
        {(user as any)?.role && (user as any).role !== 'USER' && (
          <button
            type="button"
            disabled={downgrades.some((d) => d.status === 'DOWNGRADE_PENDING')}
            onClick={() => setShowDgModal(true)}
            className="rounded-lg border border-[rgba(74,60,42,0.18)] px-4 py-2 text-sm font-medium text-[#4c4236] transition hover:border-[#D24830]/40 hover:text-[#D24830] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t('userCenter.apply.dgApply', { defaultValue: '申请降级' })}
          </button>
        )}
      </div>

      {toast && (
        <div className="rounded-[10px] border border-[#14676b]/30 bg-[rgba(20,103,107,0.06)] px-3 py-2.5 text-[12.5px] text-[#0f5a4e]">
          {toast}
        </div>
      )}
      {error && (
        <div className="rounded-[10px] border border-[#c02b33]/30 bg-[rgba(192,43,51,0.06)] px-3 py-2.5 text-[12.5px] text-[#8f1d24]">
          {error}
        </div>
      )}

      {/* ── 身份卡 ── */}
      <Panel title={t('userCenter.apply.identityTitle')}>
        <div className="flex flex-wrap items-center gap-4 px-4 py-4">
          <span
            className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-full text-lg font-bold text-white"
            style={{ background: 'linear-gradient(135deg,#D24830,#B23A22)' }}
          >
            {(user as any)?.avatar ? (
              <img src={(user as any).avatar} alt="" className="h-14 w-14 rounded-full object-cover" />
            ) : (
              (user?.nickname || 'U').slice(0, 1)
            )}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[15px] font-semibold text-[#2a2118]">{user?.nickname || t('userCenter.accountFallback')}</span>
              <StatusBadge tone="accent">{cleanCode((user as any)?.id ?? '')}</StatusBadge>
              <StatusBadge tone={(user as any)?.role === 'USER' ? 'mut' : 'ok'}>{roleText}</StatusBadge>
            </div>
            <div className="mt-1 text-[12.5px] text-[#6e5f4a]">{maskPhone((user as any)?.phone)}</div>
            {teams.length > 0 && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12px] text-[#6e5f4a]">
                <span>{t('userCenter.apply.joinedTeams')}</span>
                {teams.map((n) => (
                  <StatusBadge key={n} tone="ok">
                    {n}
                  </StatusBadge>
                ))}
              </div>
            )}
          </div>
        </div>
      </Panel>

      {/* ── 我的申请（业务申请流水） ── */}
      <Panel title={t('userCenter.apply.myTitle')} hint={t('userCenter.apply.myHint')}>
        <div className="px-4 py-3">
          {loadingMine ? (
            <div className="py-6 text-center text-[13px] text-[#6e5f4a]">{t('common:userCenter.loading')}</div>
          ) : mine.length === 0 ? (
            <EmptyState text={t('common:userCenter.empty')} />
          ) : (
            <div className="overflow-hidden rounded-[10px] border border-[#eef0f3]">
              <div className="grid grid-cols-[13fr_10fr_9fr_19fr_11fr_16fr_22fr] items-center gap-x-3 border-b border-[#eef0f3] bg-[#f2f3f5] px-3 py-2.5 text-[12.5px] font-semibold text-[#1f2329]">
                <div>{t('userCenter.apply.col.code', { defaultValue: '单号' })}</div>
                <div>{t('userCenter.apply.col.applicant', { defaultValue: '申请人' })}</div>
                <div>{t('userCenter.apply.col.type', { defaultValue: '申请类型' })}</div>
                <div>{t('userCenter.apply.col.subject', { defaultValue: '主体名称' })}</div>
                <div>{t('userCenter.apply.col.status', { defaultValue: '业务状态' })}</div>
                <div>{t('userCenter.apply.col.createdAt', { defaultValue: '申请时间' })}</div>
                <div className="text-right">{t('userCenter.apply.col.action', { defaultValue: '操作' })}</div>
              </div>
              <ul className="divide-y divide-[#eef0f3]">
              {mine.map((m) => (
                <li key={m.id} className="bg-white">
                  <div className="grid grid-cols-[13fr_10fr_9fr_19fr_11fr_16fr_22fr] items-center gap-x-3 px-3 py-[13px] text-[13px]">
                    {/* 单号（业务申请单号，双端同源；列宽有限时用 title 保留全号） */}
                    <div
                      className="min-w-0 truncate font-mono text-[12px] text-[#4e5969]"
                      title={m.code}
                    >
                      {m.code}
                    </div>
                    {/* 列宽有限：长姓名会被省略号截断，故用 title 保留全名（运营端同款处理） */}
                    <div
                      className="min-w-0 truncate text-[13px] text-[#2a2118]"
                      title={`${applicantName} · ${applicantRoleLabel}`}
                    >
                      {applicantName}
                      <span className="ml-1.5 text-[12px] text-[#86909c]">· {applicantRoleLabel}</span>
                    </div>
                    <div>
                      <StatusBadge tone={m.kind === 'JOIN' ? 'accent' : 'warn'}>
                        {m.kind === 'JOIN' ? t('userCenter.apply.mode.join') : t('userCenter.apply.mode.settle')}
                      </StatusBadge>
                    </div>
                    <div className="min-w-0 truncate text-[13px] text-[#2a2118]" title={applySubjectName(m, t)}>
                      {applySubjectName(m, t)}
                    </div>
                    {/* 提交时身份快照：升级前以 USER 发起的申请，升级后仍以原身份归属展示，
                        直观区分「这份申请是我当初以什么身份提交的」（账户中心聚合视图口径）。 */}
                    <div>
                      <StatusBadge tone={applyStatusOf(t, m.kind, m.status).tone}>
                        {applyStatusOf(t, m.kind, m.status).label}
                      </StatusBadge>
                    </div>
                    <div className="whitespace-nowrap text-[12px] text-[#6e5f4a]">
                      {new Date(m.createdAt).toLocaleString('zh-CN', { hour12: false })}
                    </div>
                    <div className="flex flex-wrap justify-end gap-1.5">
                      {(() => {
                        const canWithdraw =
                          m.kind === 'JOIN' ? m.status === 'PENDING' : m.status === 'FIRST_PENDING';
                        return (
                          <button
                            type="button"
                            disabled={!canWithdraw}
                            onClick={() => canWithdraw && withdraw(m.id, m.kind)}
                            title={
                              canWithdraw
                                ? t('userCenter.apply.withdrawTip', {
                                    defaultValue: '撤回后本单不再进入上层审批，可编辑后沿用原单号重提',
                                  })
                                : t('userCenter.apply.withdrawDisabled', { defaultValue: '当前状态不可撤回' })
                            }
                            className={
                              canWithdraw
                                ? 'rounded-[7px] border border-[#e5e6eb] px-2.5 py-[2px] leading-5 text-[12.5px] text-[#4e5969] transition hover:border-[#D24830]/40 hover:text-[#D24830]'
                                : 'cursor-not-allowed rounded-[7px] border border-[#eef0f3] px-2.5 py-[2px] leading-5 text-[12.5px] text-[#c0c4cc]'
                            }
                          >
                            {t('userCenter.apply.withdraw')}
                          </button>
                        );
                      })()}
                      {(() => {
                        const canEditResubmit = EDITABLE_STATUSES.includes(m.status);
                        const tip = canEditResubmit
                          ? m.status === 'WITHDRAWN'
                            ? t('userCenter.apply.editResubmitTipWithdrawn', {
                                defaultValue: '已撤回：修改内容后重新提交，沿用原单号与审批流',
                              })
                            : t('userCenter.apply.editResubmitTip', {
                                defaultValue: '依据驳回意见修改原申请内容并重新提交',
                              })
                          : t('userCenter.apply.editResubmitDisabled', {
                              defaultValue: '仅被驳回 / 已撤回的申请可编辑并重新提交',
                            });
                        return (
                          <button
                            type="button"
                            disabled={!canEditResubmit}
                            onClick={() => canEditResubmit && editResubmit(m)}
                            title={tip}
                            className={
                              canEditResubmit
                                ? 'rounded-[7px] border border-[#D24830]/40 px-2.5 py-[2px] leading-5 text-[12.5px] text-[#D24830] transition hover:bg-[rgba(210,72,48,0.08)]'
                                : 'cursor-not-allowed rounded-[7px] border border-[#eef0f3] px-2.5 py-[2px] leading-5 text-[12.5px] text-[#c0c4cc]'
                            }
                          >
                            {t('userCenter.apply.editResubmit', { defaultValue: '编辑并重新提交' })}
                          </button>
                        );
                      })()}
                      <button
                        type="button"
                        onClick={() => loadDetail(m.id, m.kind)}
                        className={`rounded-[7px] border px-2.5 py-[2px] leading-5 text-[12.5px] transition hover:border-[#D24830]/40 hover:text-[#D24830] ${
                          detailId === m.id
                            ? 'border-[#D24830]/40 text-[#D24830]'
                            : 'border-[#e5e6eb] text-[#4e5969]'
                        }`}
                      >
                        {detailId === m.id
                          ? t('userCenter.apply.progressCollapse', { defaultValue: '收起进度' })
                          : t('userCenter.apply.progressView', { defaultValue: '查看进度' })}
                      </button>
                    </div>
                  </div>
                  {m.reviewNote && (
                    <div className="mt-1.5 rounded-md bg-[rgba(192,43,51,0.06)] px-2.5 py-1.5 text-[12.5px] text-[#8f1d24]">
                      {t('userCenter.apply.reviewNote')}：{m.reviewNote}
                    </div>
                  )}
                  {detailId === m.id && (
                    <div className="border-t border-[rgba(74,60,42,0.08)] px-3 py-3">
                      {detailLoading ? (
                        <div className="py-3 text-center text-[12.5px] text-[#6e5f4a]">
                          {t('common:userCenter.loading')}
                        </div>
    ) : detail ? (
      <div className="space-y-1.5">
        {/* ⓪ 申请内容：位于「状态」板块上方，字段按「业务申请表单」填写内容动态生成 */}
        <ApplyContentPanel
          title={t('userCenter.apply.contentTitle', { defaultValue: '申请内容' })}
          fields={applyContentFieldsOf(m, detail, t)}
        />
        {/* ① 状态：状态流转链路（高亮当前节点）。
                              有 progress 用原五步链路组件；无（如 JOIN 隧道）回落到状态链，
                              节点文案取自共享内核 statusMeta，不另建状态机。 */}
                          <Panel title={t('userCenter.apply.progressStatusTitle', { defaultValue: '状态' })} titleBg="#d4f5ff">
                            <div className="px-3 py-2.5">
                              {detail.progress ? (
                                <div className="-mx-1 overflow-x-auto px-1 pb-1">
                                  <UpgradeProgressTracker progress={detail.progress} />
                                </div>
                              ) : (
                                <StatusChain
                                  t={t}
                                  kind={m.kind}
                                  status={detail.status ?? m.status}
                                  createdAt={detail.createdAt ?? m.createdAt}
                                  reviewedAt={detail.reviewedAt ?? null}
                                />
                              )}
                            </div>
                          </Panel>

                          {/* ② 当前阶段要求：事项 + 责任人 + 截止时间（数据均来自服务端 progress） */}
                          <Panel
                            title={t('userCenter.apply.progressStageReq', {
                              defaultValue: '当前阶段要求',
                            })}
                            titleBg="#fff3dc"
                          >
                            <div className="px-3 py-2.5">
                              {detail.progress ? (
                                <>
                                  <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] leading-snug text-[#6e5f4a]">
                                    <span>
                                      {t('userCenter.apply.stageResponsible', { defaultValue: '当前处理方' })}：
                                      <span className="font-semibold text-[#2a2118]">
                                        {responsibleLabel(detail.progress.responsible)}
                                      </span>
                                    </span>
                                    {(() => {
                                      const cur = detail.progress.steps?.[detail.progress.currentStep - 1];
                                      if (!cur?.dueAt) return null;
                                      return (
                                        <span>
                                          {t('userCenter.apply.stageDueAt', { defaultValue: '截止时间' })}：
                                          <span className="tabular-nums">
                                            {new Date(cur.dueAt).toLocaleString('zh-CN', { hour12: false })}
                                          </span>
                                          {cur.overdue ? (
                                            <span className="ml-1 text-[#c02b33]">
                                              {t('userCenter.apply.stageOverdue', { defaultValue: '已超时' })}
                                            </span>
                                          ) : null}
                                        </span>
                                      );
                                    })()}
                                  </div>
                                  <StageRequirementsPanel
                                    stage={detail.progress.steps?.[detail.progress.currentStep - 1]?.stage}
                                    kind={m.layer === 'AGENT' ? 'agent' : 'provider'}
                                    stageChecks={detail.stageChecks ?? []}
                                  />
                                </>
                              ) : (
                                <div className="py-1 text-[12.5px] leading-snug text-[#6e5f4a]">
                                  {t('userCenter.apply.stageReqEmpty', {
                                    defaultValue: '该类型申请无阶段校验要求，等待受理方处理即可',
                                  })}
                                </div>
                              )}
                            </div>
                          </Panel>

                          {/* ③ 流转记录：操作人 / 时间 / 动作 / 意见 */}
                          <Panel
                            title={t('userCenter.apply.progressTimeline', { defaultValue: '流转记录' })}
                            titleBg="#ffedfb"
                          >
                            <div className="px-3 py-2.5">
                              {(detail.transitions ?? []).length ? (
                                <TransitionTimeline transitions={detail.transitions ?? []} />
                              ) : (
                                <div className="py-1 text-[12.5px] text-[#6e5f4a]">
                                  {t('userCenter.apply.transitionEmpty', { defaultValue: '暂无流转记录' })}
                                </div>
                              )}
                            </div>
                          </Panel>
                          {/* 补充资料：仅入驻隧道，驳回态与撤回态同走「原单编辑重提」通道（服务端 /resubmit） */}
                          {m.kind === 'SETTLE' && EDITABLE_STATUSES.includes(m.status) && (
                            <Panel
                              title={t('userCenter.apply.supplementTitle', { defaultValue: '补充资料提交' })}
                            >
                              <div className="space-y-2.5 px-3 py-2.5">
                                <p className="text-[12px] leading-snug text-[#6e5f4a]">
                                  {t('userCenter.apply.supplementHint', {
                                    defaultValue: '可补充资质图片、Word、PDF 等材料；提交后将随原申请重新进入审核',
                                  })}
                                </p>
                                <CertUpload
                                  value={supplementFiles}
                                  onChange={setSupplementFiles}
                                  tone="light"
                                  accept="image/*,.pdf,.doc,.docx"
                                  hint={t('userCenter.apply.supplementHintPh', { defaultValue: '支持图片 / Word / PDF' })}
                                />
                                <div className="flex justify-end">
                                  <button
                                    type="button"
                                    disabled={supplementFiles.length === 0 || submittingSupplement}
                                    onClick={() => submitSupplement(m)}
                                    className="rounded-lg bg-[#D24830] px-4 py-1.5 text-[13px] font-medium text-white transition hover:bg-[#B23A22] disabled:opacity-50"
                                  >
                                    {submittingSupplement
                                      ? t('common:userCenter.loading')
                                      : t('userCenter.apply.supplementSubmit', { defaultValue: '提交补充资料' })}
                                  </button>
                                </div>
                              </div>
                            </Panel>
                          )}
                        </div>
                      ) : (
                        <div className="py-3 text-center text-[12.5px] text-[#8f1d24]">
                          {t('userCenter.apply.progressLoadFailed', { defaultValue: '进度加载失败' })}
                        </div>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
          )}
        </div>
      </Panel>

      {/* ── 角色降级（DOWNGRADE）：仅当前角色高于普通用户可见 ── */}
      {(user as any)?.role && (user as any).role !== 'USER' && (
        <Panel
          title={t('userCenter.apply.dgTitle', { defaultValue: '角色降级' })}
          hint={t('userCenter.apply.dgHint', {
            defaultValue: '如需自愿降级、工作调动或关闭业务，可申请撤销当前角色；须先指定接管人或转交总台，审核通过后生效',
          })}
        >
          <div className="px-4 py-3">
            {loadingDowngrades ? (
              <div className="py-6 text-center text-[13px] text-[#6e5f4a]">{t('common:userCenter.loading')}</div>
            ) : downgrades.length === 0 ? (
              <EmptyState text={t('userCenter.apply.dgEmpty', { defaultValue: '暂无降级申请' })} />
            ) : (
              <ul className="space-y-2">
                {downgrades.map((d) => (
                  <li
                    key={d.id}
                    className="rounded-[10px] border border-[rgba(74,60,42,0.10)] bg-[#faf7f1] px-3 py-2.5"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[12.5px] text-[#4c4236]">{d.code}</span>
                      <span className="text-[13px] text-[#2a2118]">
                        {d.fromRole}
                        {' → '}
                        {d.targetRole}
                      </span>
                      <StatusBadge tone={d.status === 'APPROVED' ? 'ok' : d.status === 'REJECTED' ? 'bad' : 'warn'}>
                        {d.status === 'DOWNGRADE_PENDING'
                          ? t('userCenter.apply.dgPending', { defaultValue: '待审核·已冻结' })
                          : d.status === 'APPROVED'
                            ? t('userCenter.apply.dgApproved', { defaultValue: '已降级' })
                            : t('userCenter.apply.dgRejected', { defaultValue: '已驳回·维持原角色' })}
                      </StatusBadge>
                      <StatusBadge tone="mut">{DOWNGRADE_REASON_LABELS[d.reason as keyof typeof DOWNGRADE_REASON_LABELS] ?? d.reason}</StatusBadge>
                      {d.toAdmin ? (
                        <StatusBadge tone="mut">{t('userCenter.apply.dgToAdmin', { defaultValue: '转交总台接管' })}</StatusBadge>
                      ) : d.successorId ? (
                        <StatusBadge tone="mut">{t('userCenter.apply.dgSuccessor', { defaultValue: '接管人' })}：{d.successorId}</StatusBadge>
                      ) : null}
                      <span className="ml-auto text-[12px] text-[#6e5f4a]">
                        {new Date(d.createdAt).toLocaleString('zh-CN', { hour12: false })}
                      </span>
                      <button
                        type="button"
                        onClick={() => loadDgDetail(d.id)}
                        className={`rounded-lg border px-3 py-1 text-[12.5px] transition hover:border-[#D24830]/40 hover:text-[#D24830] ${
                          dgDetailId === d.id
                            ? 'border-[#D24830]/40 text-[#D24830]'
                            : 'border-[rgba(74,60,42,0.16)] text-[#4c4236]'
                        }`}
                      >
                        {dgDetailId === d.id
                          ? t('userCenter.apply.progressCollapse', { defaultValue: '收起进度' })
                          : t('userCenter.apply.progressView', { defaultValue: '查看进度' })}
                      </button>
                    </div>
                    {dgDetailId === d.id && (
                      <div className="mt-2">
                        {dgDetailLoading ? (
                          <div className="py-3 text-center text-[12.5px] text-[#6e5f4a]">{t('common:userCenter.loading')}</div>
                        ) : dgDetail ? (
                          dgDetail.transitions?.length ? (
                            <TransitionTimeline transitions={dgDetail.transitions ?? []} />
                          ) : (
                            <div className="py-1 text-[12.5px] text-[#6e5f4a]">
                              {t('userCenter.apply.transitionEmpty', { defaultValue: '暂无流转记录' })}
                            </div>
                          )
                        ) : (
                          <div className="py-3 text-center text-[12.5px] text-[#8f1d24]">
                            {t('userCenter.apply.progressLoadFailed', { defaultValue: '进度加载失败' })}
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Panel>
      )}

      {/* ── 申请降级弹窗 ── */}
      {showDgModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4" onClick={() => setShowDgModal(false)}>
          <div
            className="w-full max-w-[440px] rounded-2xl bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-[15px] font-semibold text-[#2a2118]">
                {t('userCenter.apply.dgModalTitle', { defaultValue: '申请角色降级' })}
              </h3>
              <button type="button" onClick={() => setShowDgModal(false)} className="text-[20px] leading-none text-[#9a8e7c]">
                ×
              </button>
            </div>
            <p className="mb-4 text-[12.5px] leading-snug text-[#6e5f4a]">
              {t('userCenter.apply.dgModalHint', {
                defaultValue: '降级将先冻结账户并阻断新业务，待总台审核通过后撤销当前角色。须先选择接管人或转交总台，避免资产与在途业务成为孤儿。',
              })}
            </p>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-[12.5px] font-medium text-[#4c4236]">
                  {t('userCenter.apply.dgTarget', { defaultValue: '目标层级' })}
                </label>
                <select
                  value={dgTargetRole}
                  onChange={(e) => setDgTargetRole(e.target.value)}
                  className="w-full rounded-lg border border-[rgba(74,60,42,0.20)] px-3 py-2 text-[13px] text-[#2a2118]"
                >
                  <option value="">{t('userCenter.apply.dgTargetPlaceholder', { defaultValue: '请选择降级到的层级' })}</option>
                  {downgradeTargetOptions().map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[12.5px] font-medium text-[#4c4236]">
                  {t('userCenter.apply.dgReason', { defaultValue: '降级原因（必填）' })}
                </label>
                <select
                  value={dgReason}
                  onChange={(e) => setDgReason(e.target.value as keyof typeof DOWNGRADE_REASON_LABELS)}
                  className="w-full rounded-lg border border-[rgba(74,60,42,0.20)] px-3 py-2 text-[13px] text-[#2a2118]"
                >
                  <option value="">{t('userCenter.apply.dgReasonPlaceholder', { defaultValue: '请选择降级原因' })}</option>
                  {(Object.keys(DOWNGRADE_REASON_LABELS) as (keyof typeof DOWNGRADE_REASON_LABELS)[])
                    .filter((r) => r !== 'DISCIPLINE')
                    .map((r) => (
                      <option key={r} value={r}>
                        {DOWNGRADE_REASON_LABELS[r]}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[12.5px] font-medium text-[#4c4236]">
                  {t('userCenter.apply.dgSuccessor', { defaultValue: '接管人（可选）' })}
                </label>
                <input
                  value={dgSuccessor}
                  onChange={(e) => {
                    setDgSuccessor(e.target.value);
                    if (e.target.value) setDgToAdmin(false);
                  }}
                  disabled={dgToAdmin}
                  placeholder={t('userCenter.apply.dgSuccessorPh', { defaultValue: '接管人账户 ID' })}
                  className="w-full rounded-lg border border-[rgba(74,60,42,0.20)] px-3 py-2 text-[13px] text-[#2a2118] disabled:bg-[#f1ede5]"
                />
              </div>
              <label className="flex items-center gap-2 text-[13px] text-[#4c4236]">
                <input
                  type="checkbox"
                  checked={dgToAdmin}
                  onChange={(e) => {
                    setDgToAdmin(e.target.checked);
                    if (e.target.checked) setDgSuccessor('');
                  }}
                />
                {t('userCenter.apply.dgToAdmin', { defaultValue: '转交总台接管（无指定接管人时）' })}
              </label>
            </div>
            {dgError && (
              <div className="mt-3 rounded-[10px] border border-[#c02b33]/30 bg-[rgba(192,43,51,0.06)] px-3 py-2.5 text-[12.5px] text-[#8f1d24]">
                {dgError}
              </div>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowDgModal(false)}
                className="rounded-lg border border-[rgba(74,60,42,0.16)] px-4 py-2 text-[13px] text-[#4c4236] transition hover:bg-[#f1ede5]"
              >
                {t('userCenter.apply.cancel')}
              </button>
              <button
                type="button"
                disabled={dgSubmitting}
                onClick={submitDowngrade}
                className="rounded-lg bg-[#D24830] px-4 py-2 text-[13px] font-medium text-white transition hover:bg-[#B23A22] disabled:opacity-50"
              >
                {dgSubmitting
                  ? t('common:userCenter.loading')
                  : t('userCenter.apply.dgSubmit', { defaultValue: '提交降级申请' })}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
