/**
 * 团队管理（原型 .rlist / 2026-09-23 由「团队与角色」拆分而出）
 *
 * 职责：本组织的**人员引入入口** —— 处理来自 web 端「入驻申请」加入隧道的申请队列。
 *      · 查看：弹窗回放用户申请单（字段与 web 端申请页一一对应）
 *      · 接收：生成组织内员工档案 OrgStaff，记录随即出现在「员工角色」页
 *              （身份仍是普通用户；定岗在审批侧，默认岗位取最小权限内置岗位）
 *      · 拒绝：必填拒绝详情，原样以站内业务消息投递给申请人
 *
 * 说明：本页面仅处理「加入」隧道；「入驻」（资格升级）由总台 ADMIN 审批。
 *      与 roles.tsx（员工角色）分工：前者管「进人」，后者管「已进人员的岗位与权限」。
 *
 * 三层共用：服务商 `/sp/team` 与代理商 `/agent/team` 走同一份实现，
 *           仅按当前视角切换 API 资源（provider/team | agent/team），保证两侧行为一致。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useCan, useGo } from '@refinedev/core';
import { Button, message } from 'antd';
import { PageHead } from '../components/ui/PageHead';
import { Panel } from '../components/ui/Panel';
import { DataTable } from '../components/ui/DataTable';
import { T } from '../config/theme';
import { t } from '../i18n/t';
import { dataProvider } from '../providers/dataProvider';
import { getSubject } from '../providers/scopeStore';
import { getStoredUser } from '../utility';
import { type LayerKey } from '../config/permGroups';
import type { OrgType } from '../config/staffRoles';
import { MemberLedger } from './memberLedger';

/** 由路由路径判定当前视角（/agent → 代理商，其余按服务商处理） */
function useLayerContext(): { org: OrgType; layer: LayerKey; resource: string } {
  const { pathname } = useLocation();
  if (pathname.startsWith('/agent')) return { org: 'AGENT', layer: 'agent', resource: 'agent/team' };
  return { org: 'PROVIDER', layer: 'provider', resource: 'provider/team' };
}

const STATUS_TEXT: Record<string, string> = {
  PENDING: '待接收',
  APPROVED: '已接收',
  REJECTED: '已拒绝',
  WITHDRAWN: '已撤回',
};

const statusTone = (s: string): { bg: string; fg: string } => {
  if (s === 'APPROVED') return { bg: 'rgba(29,122,107,0.12)', fg: '#0f5a4e' };
  if (s === 'REJECTED' || s === 'WITHDRAWN') return { bg: 'rgba(192,43,51,0.12)', fg: '#8f1d24' };
  return { bg: 'rgba(183,122,22,0.14)', fg: '#7a4d07' };
};

const statusPill = (s: string) => (
  <span
    style={{
      display: 'inline-flex',
      alignItems: 'center',
      borderRadius: 999,
      padding: '1px 9px',
      fontSize: 12,
      fontWeight: 600,
      background: statusTone(s).bg,
      color: statusTone(s).fg,
    }}
  >
    {STATUS_TEXT[s] ?? s}
  </span>
);

const fmtTime = (v?: string | Date | null) =>
  v ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : '—';

/**
 * 流转中心深链专属视察对象覆盖。
 *
 * 场景：超级管理员切「代理商视角」后，流转中心「待我处理」按 REGION 作用域也能看到
 * 辖区内「加入服务商团队」的 TEAM_JOIN 镜像单。点「前往团队加入审核」落到 /sp/team 时，
 * 全局视察对象仍是该代理商（AGENT），provider 层既跨层被门控拒绝、也查不到服务商的队列。
 * 因此深链携带工单 COUNTERPART 的组织 id，这里把 subject 精确覆盖为「受理组织」，
 * 让队列与写操作都落到正确的组织上；其余场景一律沿用 withSubject 的全局视察对象。
 */
function flowSubjectOf(focusOrg: string): string {
  if (!focusOrg) return '';
  if (getStoredUser<{ role?: string }>()?.role !== 'ADMIN' || !getSubject()) return '';
  return `subject=${encodeURIComponent(focusOrg)}`;
}

/** 阶段一·台账化：审批队列 / 成员台账 视图切换（内联风格，与项目 UI 一致） */
function TabSwitch({ tab, onChange }: { tab: 'queue' | 'ledger'; onChange: (v: 'queue' | 'ledger') => void }) {
  const item = (key: 'queue' | 'ledger', label: string) => (
    <button
      type="button"
      data-testid={`team-tab-${key}`}
      onClick={() => onChange(key)}
      style={{
        border: 'none',
        background: 'transparent',
        padding: '8px 2px',
        marginRight: 22,
        cursor: 'pointer',
        fontSize: 14,
        fontWeight: 600,
        color: tab === key ? T.accent : T.ink3,
        borderBottom: tab === key ? `2px solid ${T.accent}` : '2px solid transparent',
      }}
    >
      {label}
    </button>
  );
  return (
    <div style={{ display: 'flex', borderBottom: `1px solid ${T.border}`, marginBottom: 14 }}>
      {item('queue', t('team.tabQueue', '入团审批'))}
      {item('ledger', t('team.tabLedger', '成员台账'))}
    </div>
  );
}

/** 队列数据 */
function useJoinQueue(resource: string, focusOrg: string) {
  const [rows, setRows] = useState<any[]>([]);
  // 首次渲染即处于加载中：流转中心深链需要等队列真正返回后再定位，
  // 否则 useEffect 会在挂载帧把「空队列」误判成「未命中」。
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const sub = flowSubjectOf(focusOrg);
      const r: any = await dataProvider.custom!({
        url: `${resource}/join-applications?status=ALL${sub ? `&${sub}` : ''}`,
        method: 'get',
      });
      const items = r?.data?.items ?? [];
      setRows(Array.isArray(items) ? items : []);
    } catch (e: any) {
      // 禁止把 403/500 静默伪装成「0 条」：这正是「申请已生成但队列空白」难以定位的根因之一。
      // 保留空态避免脏数据渲染，同时把真实错误显式暴露给使用者与控制台。
      setRows([]);
      console.error('[teamManage] 申请员工消息队列加载失败', e);
      message.error(e?.message || t('team.queueLoadFailed', '申请员工消息队列加载失败'));
    } finally {
      setLoading(false);
    }
  }, [resource, focusOrg]);
  useEffect(() => {
    reload();
  }, [reload]);
  return { rows, loading, reload };
}

export const TeamManagePage = () => {
  const go = useGo();
  const navigate = useNavigate();
  const { layer, resource } = useLayerContext();
  // 阶段一·台账化：审批队列 / 成员台账 双视图。深链（from=flow）强制落在审批页。
  const [params0] = useSearchParams();
  const [tab, setTab] = useState<'queue' | 'ledger'>(params0.get('from') === 'flow' ? 'queue' : 'queue');

  /* ── 流转中心深链定位（2026-11-18 改造）──
   * 工单携带 ?code=JA-* / ?bizId= 精确命中本组织队列后，直接进入统一的「申请详情」页，
   * 不再在列表页弹「加入申请详情」Modal；列表只保留「去处理」入口，所有处理动作在详情页完成。
   * ?org=<COUNTERPART.userId> 仍用于超级管理员视察跨层工单时覆盖 subject。 */
  const [params] = useSearchParams();
  const fromFlow = params.get('from') === 'flow';
  const focusCode = params.get('code') ?? '';
  const focusTicket = params.get('ticket') ?? '';
  const focusBizId = params.get('bizId') ?? '';
  /** 工单受理组织 id：超级管理员视察跨层工单时精确覆盖 subject */
  const focusOrg = fromFlow ? params.get('org') ?? '' : '';
  const sub = flowSubjectOf(focusOrg);
  const focusApplied = useRef(false);

  const { rows, loading } = useJoinQueue(resource, focusOrg);

  // 写操作门控：只读提示沿用既有 accessControlProvider 判定（详情页再判一次）
  const { data: canWrite } = useCan({ resource, action: 'create' });
  const writable = !!canWrite?.can;

  const returnTo = layer === 'agent' ? '/agent/team' : '/sp/team';
  const detailUrl = (row: any) => {
    const q: string[] = [];
    if (sub) q.push(sub);
    return `${returnTo}/join/${encodeURIComponent(row.id)}${q.length ? `?${q.join('&')}` : ''}`;
  };

  const focusHit = useMemo(
    () =>
      fromFlow
        ? rows.find((r: any) => r.code === focusCode || (!!focusBizId && r.id === focusBizId)) ?? null
        : null,
    [fromFlow, rows, focusCode, focusBizId],
  );

  useEffect(() => {
    if (!fromFlow || loading || focusApplied.current || !focusHit) return;
    focusApplied.current = true;
    const q = new URLSearchParams({
      from: 'flow',
      ticket: focusTicket,
      code: focusCode || focusHit.code,
    });
    if (focusBizId) q.set('bizId', focusBizId);
    if (sub) q.set('subject', sub.replace(/^subject=/, ''));
    navigate(`${returnTo}/join/${encodeURIComponent(focusHit.id)}?${q.toString()}`, { replace: true });
  }, [fromFlow, loading, focusHit, focusTicket, focusCode, focusBizId, sub, navigate, returnTo]);

  const pendingCount = rows.filter((r) => r.status === 'PENDING').length;

  const columns: any[] = [
    { title: t('team.colCode', '申请编号'), dataIndex: 'code', width: 150, render: (v: string) => <span style={{ fontFamily: 'monospace' }}>{v}</span> },
    { title: t('team.colApplicant', '申请人'), dataIndex: ['user'], width: 140, render: (_: any, r: any) => r.user?.realName || r.user?.nickname || '—' },
    { title: t('team.colPhone', '手机'), dataIndex: ['user', 'phone'], width: 140 },
    { title: t('team.colLayer', '申请层次'), dataIndex: 'orgType', width: 110, render: (v: string) => (v === 'AGENT' ? '代理商' : '服务商') },
    { title: t('team.colRegion', '所属区域'), dataIndex: 'regionLabel', width: 160, ellipsis: true, render: (v: string) => v ?? '—' },
    { title: t('team.colCreatedAt', '申请时间'), dataIndex: 'createdAt', width: 170, render: (v: string) => fmtTime(v) },
    { title: t('col.status', '状态'), dataIndex: 'status', width: 100, render: (v: string) => statusPill(v) },
    {
      title: t('col.action', '操作'),
      key: 'op',
      width: 110,
      render: (_: any, r: any) => (
        <span
          data-testid={`join-review-${r.code || r.id}`}
          onClick={() => navigate(detailUrl(r))}
          style={{ color: T.accent, cursor: 'pointer', fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap' }}
        >
          {t('team.goReview', '去处理')}
        </span>
      ),
    },
  ];

  if (tab === 'ledger') {
    return (
      <>
        <TabSwitch tab={tab} onChange={setTab} />
        <MemberLedger />
      </>
    );
  }

  return (
    <>
      <TabSwitch tab={tab} onChange={setTab} />
      <PageHead
        title={t('team.manageTitle', '团队管理')}
        sub={
          <>
            {t('team.manageSub', '申请员工消息队列 · 成员来源：web 端「入驻申请」加入隧道')}
            <br />
            {t('flow.mirror.stubHint', '该业务页保留原生操作；进度、待办与流转留痕统一在流转中心查看。')}
          </>
        }
        chip={layer === 'agent' ? '代理商 · 工作台' : '服务商 · 工作台'}
        extra={
          <Button
            type="link"
            style={{ padding: 0 }}
            // 深链落到「待我处理 + 团队加入」，避免用户进入后再手动筛选（散页降级 R1）
            onClick={() => go({ to: '/admin/flow-tickets?view=handled&kind=TEAM_JOIN' })}
          >
            {t('flow.goCenter', '去流转中心')} →
          </Button>
        }
      />

      {/* 流转中心深链定位回执：明确显示本次跳转绑定的是哪张工单，未命中时不误展示他人申请 */}
      {fromFlow && (
        <div
          data-testid="flow-focus-notice"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
            padding: '10px 14px',
            borderRadius: T.rMd,
            background: focusHit ? 'rgba(20,103,107,.08)' : 'rgba(183,122,22,.10)',
            border: `1px solid ${focusHit ? 'rgba(20,103,107,.28)' : 'rgba(183,122,22,.30)'}`,
            color: T.ink1,
            fontSize: 13,
          }}
        >
          <span data-testid="flow-focus-text">
            {loading
              ? `正在定位流转中心工单 ${focusTicket}…`
              : focusHit
                ? `已定位：流转中心工单 ${focusTicket} → 申请 ${focusCode || focusHit.code}（已打开该申请详情）`
                : `流转中心工单 ${focusTicket} 对应的申请 ${focusCode || '—'} 不在本团队队列；该申请由其他团队受理，或由您向其他团队发起，请在「我的申请」中查看。`}
          </span>
          <button
            type="button"
            onClick={() => go({ to: '/admin/flow-tickets?view=handled&kind=TEAM_JOIN' })}
            style={{
              border: 'none',
              background: 'transparent',
              color: T.accent,
              cursor: 'pointer',
              fontSize: 13,
              fontWeight: 600,
              padding: 0,
              whiteSpace: 'nowrap',
            }}
          >
            返回流转中心 →
          </button>
        </div>
      )}

      <div
        style={{
          display: 'flex',
          gap: 10,
          alignItems: 'flex-start',
          padding: '11px 14px',
          borderRadius: T.rMd,
          background: T.accent2Soft,
          color: T.accent2,
          fontSize: 13,
        }}
      >
        <span>
          {t('team.manageNotice', '「加入」仅建立团队成员关系，申请人身份仍是普通用户；资格升级（成为服务商 / 代理商）请走「入驻」由总台审批。')}
        </span>
      </div>

      <Panel
        title={t('team.queueTitle', '申请员工消息队列')}
        hint={
          <>
            {t('team.pendingCount', '待接收')} <b style={{ color: T.accent }}>{pendingCount}</b> {t('team.queueUnit', '条')} ·{' '}
            {t('team.totalCount', '累计')} <b>{rows.length}</b> {t('team.queueUnit', '条')}
            {!writable && <span style={{ color: T.ink3 }}> · {t('team.readonlyHint', '只读（需团队管理权限）')}</span>}
          </>
        }
      >
        <DataTable<any> rowKey="id" dataSource={rows} loading={loading} scroll={{ x: 1100 }} columns={columns} />
      </Panel>
    </>
  );
};

export default TeamManagePage;
