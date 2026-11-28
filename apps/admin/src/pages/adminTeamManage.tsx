/**
 * 管理总台 · 团队管理（CONSOLE 治理视角）
 *
 * 与「运营端」服务商 `/sp/team`、代理商 `/agent/team` 同源对照：
 *  - SP/AGENT 看【本组织】加入申请队列（where orgType+orgId），可接收/拒绝；
 *  - 总台 ADMIN 是平台治理视角（ALL 作用域），不接收「加入自己」的申请，
 *    而是【跨组织全量监察】所有服务商/代理商的加入申请，并可【代目标组织】执行
 *    接收/拒绝（治理升级，落库到对应组织，与 SP/AGENT 完全同构）。
 *
 * 界面/交互严格沿用 teamManage.tsx（PageHead / Panel / DataTable / statusPill / 查看弹窗 /
 * 拒绝必填），仅因跨组织新增「目标组织」列，并增加组织类型 / 状态 / 关键字筛选。
 *
 * 权限：读 @OrgAccess('CONSOLE')（ADMIN 恒通过）；写 requirePerm team:manage
 * （ADMIN 因 originalRole 恒通过，与总台「员工角色」admin/roles 同源）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useCan, useGo } from '@refinedev/core';
import { Button, Select, Input, message } from 'antd';
import { PageHead } from '../components/ui/PageHead';
import { Panel } from '../components/ui/Panel';
import { DataTable } from '../components/ui/DataTable';
import { T } from '../config/theme';
import { t } from '../i18n/t';
import { dataProvider } from '../providers/dataProvider';
import { type LayerKey } from '../config/permGroups';
import type { OrgType } from '../config/staffRoles';

/** 总台视角固定为 CONSOLE，资源走 admin/team */
function useLayerContext(): { org: OrgType; layer: LayerKey; resource: string } {
  return { org: 'CONSOLE', layer: 'console', resource: 'admin/team' };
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

const orgTypeText = (v?: string) => (v === 'AGENT' ? '代理商' : v === 'CONSOLE' ? '管理总台' : '服务商');

const fmtTime = (v?: string | Date | null) =>
  v ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : '—';

/** 跨组织全量队列（带 orgType / status / q 过滤） */
function useJoinQueueAll(resource: string, orgType: string, status: string, q: string) {
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const qs: string[] = [`status=${encodeURIComponent(status || 'ALL')}`];
      if (orgType) qs.push(`orgType=${encodeURIComponent(orgType)}`);
      if (q.trim()) qs.push(`q=${encodeURIComponent(q.trim())}`);
      const r: any = await dataProvider.custom!({
        url: `${resource}/join-applications?${qs.join('&')}`,
        method: 'get',
      });
      const items = r?.data?.items ?? [];
      setRows(Array.isArray(items) ? items : []);
    } catch (e: any) {
      setRows([]);
      console.error('[adminTeamManage] 跨组织加入申请加载失败', e);
      message.error(e?.message || t('team.queueLoadFailed', '申请员工消息队列加载失败'));
    } finally {
      setLoading(false);
    }
  }, [resource, orgType, status, q]);
  useEffect(() => {
    reload();
  }, [reload]);
  return { rows, loading, reload };
}

export const AdminTeamManagePage = () => {
  const go = useGo();
  const navigate = useNavigate();
  const { resource } = useLayerContext();

  /* ── 流转中心深链定位（2026-11-18 改造）──
   * 总台视角恒为 ADMIN，不走 subject 覆盖；按 ?code=JA-* / ?bizId= 精确命中后直接进入
   * 与服务商 / 代理商同一份「申请详情」页，不再弹 Modal。 */
  const [params] = useSearchParams();
  const fromFlow = params.get('from') === 'flow';
  const focusCode = params.get('code') ?? '';
  const focusTicket = params.get('ticket') ?? '';
  const focusBizId = params.get('bizId') ?? '';
  const focusApplied = useRef(false);

  const [orgType, setOrgType] = useState<string>('CONSOLE');
  const [status, setStatus] = useState<string>('ALL');
  const [q, setQ] = useState<string>('');

  const { rows, loading } = useJoinQueueAll(resource, orgType, status, q);

  // 写操作门控：只读提示沿用既有判定（详情页再判一次）
  const { data: canWrite } = useCan({ resource, action: 'create' });
  const writable = !!canWrite?.can;

  const detailUrl = (row: any) => `/admin/team/join/${encodeURIComponent(row.id)}`;

  const focusHit = useMemo(
    () =>
      fromFlow ? rows.find((r: any) => r.code === focusCode || (!!focusBizId && r.id === focusBizId)) ?? null : null,
    [fromFlow, rows, focusCode, focusBizId],
  );

  useEffect(() => {
    if (!fromFlow || loading || focusApplied.current || !focusHit) return;
    focusApplied.current = true;
    const qs = new URLSearchParams({ from: 'flow', ticket: focusTicket, code: focusCode || focusHit.code });
    if (focusBizId) qs.set('bizId', focusBizId);
    navigate(`${detailUrl(focusHit)}?${qs.toString()}`, { replace: true });
  }, [fromFlow, loading, focusHit, focusTicket, focusCode, focusBizId, navigate]);

  const pendingCount = rows.filter((r) => r.status === 'PENDING').length;

  const columns: any[] = [
    { title: t('team.colCode', '申请编号'), dataIndex: 'code', width: 150, render: (v: string) => <span style={{ fontFamily: 'monospace' }}>{v}</span> },
    { title: t('team.colApplicant', '申请人'), dataIndex: ['user'], width: 120, render: (_: any, r: any) => r.user?.realName || r.user?.nickname || '—' },
    { title: t('team.colPhone', '手机'), dataIndex: ['user', 'phone'], width: 130 },
    {
      title: t('team.colOrg', '目标组织'),
      dataIndex: 'orgName',
      width: 200,
      ellipsis: true,
      render: (_: any, r: any) => (
        <span>
          {r.orgType === 'CONSOLE' ? (
            <span style={{ fontWeight: 600 }}>{r.orgName ?? '管理总台'}</span>
          ) : (
            <>
              <span style={{ color: T.ink3, marginRight: 6 }}>{orgTypeText(r.orgType)}</span>
              <span style={{ fontWeight: 600 }}>{r.orgName ?? r.orgId ?? '—'}</span>
            </>
          )}
        </span>
      ),
    },
    { title: t('team.colLayer', '申请层次'), dataIndex: 'orgType', width: 100, render: (v: string) => orgTypeText(v) },
    { title: t('team.colRegion', '所属区域'), dataIndex: 'regionLabel', width: 150, ellipsis: true, render: (v: string) => v ?? '—' },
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

  return (
    <>
      <PageHead
        title={t('team.manageTitle', '团队管理')}
        sub={
          <>
            {t('team.manageSubConsole', '全平台「加入团队」申请监察台 · 跨组织全量，支持按组织类型 / 状态 / 关键字筛选')}
            <br />
            {t('flow.mirror.stubHint', '该业务页保留原生操作；进度、待办与流转留痕统一在流转中心查看。')}
          </>
        }
        chip="总台 · 治理"
        extra={
          <Button
            type="link"
            style={{ padding: 0 }}
            onClick={() => go({ to: '/admin/flow-tickets?view=handled&kind=TEAM_JOIN' })}
          >
            {t('flow.goCenter', '去流转中心')} →
          </Button>
        }
      />

      {/* 流转中心深链定位回执 */}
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
              ? `正在定位流转中心工单 ${params.get('ticket')}…`
              : focusHit
                ? `已定位：流转中心工单 ${params.get('ticket')} → 申请 ${focusCode || focusHit.code}（已打开该申请详情）`
                : `流转中心工单 ${params.get('ticket')} 对应的申请 ${focusCode || '—'} 不在当前队列。`}
          </span>
          <button
            type="button"
            onClick={() => go({ to: '/admin/flow-tickets?view=handled&kind=TEAM_JOIN' })}
            style={{ border: 'none', background: 'transparent', color: T.accent, cursor: 'pointer', fontSize: 13, fontWeight: 600, padding: 0, whiteSpace: 'nowrap' }}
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
          {t('team.consoleNotice', '总台监察台：可查看全平台所有服务商 / 代理商的「加入团队」申请；接收 / 拒绝将直接作用于目标组织（治理升级）。')}
        </span>
      </div>

      {/* 筛选条 */}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', margin: '4px 0 2px' }}>
        <Select
          value={orgType || 'ALL'}
          style={{ width: 140 }}
          onChange={(v) => setOrgType(v === 'ALL' ? '' : v)}
          options={[
            { value: 'ALL', label: t('team.filterAllOrg', '全部组织') },
            { value: 'CONSOLE', label: t('team.filterConsole', '管理总台') },
            { value: 'AGENT', label: t('team.filterAgent', '代理商') },
            { value: 'PROVIDER', label: t('team.filterProvider', '服务商') },
          ]}
        />
        <Select
          value={status}
          style={{ width: 140 }}
          onChange={(v) => setStatus(v)}
          options={[
            { value: 'ALL', label: t('team.filterAllStatus', '全部状态') },
            { value: 'PENDING', label: STATUS_TEXT.PENDING },
            { value: 'APPROVED', label: STATUS_TEXT.APPROVED },
            { value: 'REJECTED', label: STATUS_TEXT.REJECTED },
            { value: 'WITHDRAWN', label: STATUS_TEXT.WITHDRAWN },
          ]}
        />
        <Input.Search
          allowClear
          placeholder={t('team.searchPlaceholder', '搜索申请人 / 手机号')}
          style={{ width: 260 }}
          onSearch={(v) => setQ(v)}
          onChange={(e) => {
            if (!e.target.value) setQ('');
          }}
        />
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
        <DataTable<any> rowKey="id" dataSource={rows} loading={loading} scroll={{ x: 1200 }} columns={columns} />
      </Panel>
    </>
  );
};

export default AdminTeamManagePage;
