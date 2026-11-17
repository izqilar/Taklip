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
import { useLocation, useSearchParams } from 'react-router-dom';
import { useCan, useGo } from '@refinedev/core';
import { Button, Modal, Select, Input, message } from 'antd';
import { LongTextArea } from '../components/ui/LongTextArea';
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
import { roleOptionsOf } from './staffTeamPages';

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

/**
 * 总台视角恒为 ADMIN，无视察 subject（与 SP/AGENT 不同：后者在 ADMIN 视察窗口下需覆盖 subject）。
 * 此处 getSubject() 在纯总台视角恒为空，故返回 ''，列表/写操作均不带 subject 参数。
 */
function flowSubjectOf(): string {
  if (getStoredUser<{ role?: string }>()?.role !== 'ADMIN' || !getSubject()) return '';
  return '';
}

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

/** 查看：回放用户提交的申请单（含目标组织） */
function JoinViewModal({ open, record, onClose }: { open: boolean; record: any; onClose: () => void }) {
  if (!record) return null;
  const fields: { label: string; value: any }[] = [
    { label: '申请编号', value: record.code ?? record.id },
    { label: '申请类型', value: '加入（身份仍为普通用户）' },
    { label: '申请层次', value: orgTypeText(record.orgType) },
    {
      label: '目标组织',
      value:
        record.orgType === 'CONSOLE'
          ? record.orgName ?? '管理总台'
          : `${orgTypeText(record.orgType)} · ${record.orgName ?? record.orgId ?? '—'}`,
    },
    { label: '申请人', value: record.user?.realName || record.user?.nickname || '—' },
    { label: '手机号', value: record.user?.phone ?? '—' },
    { label: '所属区域', value: record.regionLabel ?? '—' },
    { label: '提交时间', value: fmtTime(record.createdAt) },
    { label: '状态', value: statusPill(record.status) },
    { label: '申请说明', value: record.reason ?? '—' },
  ];
  return (
    <Modal open={open} title="加入申请详情" onCancel={onClose} footer={null} width={580}>
      <dl style={{ display: 'grid', gridTemplateColumns: '92px 1fr', rowGap: 10, columnGap: 12, fontSize: 13 }}>
        {fields.map((f, i) => (
          <div key={i} style={{ display: 'contents' }}>
            <dt style={{ color: T.ink3, margin: 0 }}>{f.label}</dt>
            <dd style={{ margin: 0, color: T.ink1, fontWeight: 600, wordBreak: 'break-all' }}>{f.value}</dd>
          </div>
        ))}
      </dl>
      <div style={{ marginTop: 18, textAlign: 'right' }}>
        <Button onClick={onClose}>{t('button.close', '关闭')}</Button>
      </div>
    </Modal>
  );
}

/** 拒绝：必填拒绝详情，内容投递到申请人「业务消息」 */
function RejectModal({
  open,
  loading,
  onCancel,
  onSubmit,
}: {
  open: boolean;
  loading: boolean;
  onCancel: () => void;
  onSubmit: (note: string) => void;
}) {
  const [note, setNote] = useState('');
  useEffect(() => {
    if (open) setNote('');
  }, [open]);
  const submit = () => {
    const v = note.trim();
    if (!v) {
      message.warning(t('team.rejectNoteRequired', '请填写拒绝详情'));
      return;
    }
    onSubmit(v);
  };
  return (
    <Modal
      open={open}
      title="拒绝详情"
      onCancel={onCancel}
      onOk={submit}
      confirmLoading={loading}
      okText="确认拒绝并反馈"
      cancelText={t('button.cancel', '取消')}
      okButtonProps={{ danger: true }}
    >
      <div style={{ fontSize: 12.5, color: T.ink3, marginBottom: 8 }}>
        填写的内容会作为业务消息投递给申请人，请写清拒绝原因。
      </div>
      <LongTextArea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        rows={4}
        maxLength={300}
        placeholder="例如：当前排期已满，暂不接受新成员…"
        style={{ width: '100%', borderRadius: 8, border: '1px solid rgba(74,60,42,0.16)', padding: 10, fontSize: 13 }}
        aiScene="review_opinion"
      />
    </Modal>
  );
}

export const AdminTeamManagePage = () => {
  const go = useGo();
  const { org, layer, resource } = useLayerContext();

  /* ── 流转中心深链定位（与 SP/AGENT 同构）──
   * 总台视角恒为 ADMIN，不走 subject 覆盖；按 ?code=JA-* / ?bizId= 精确命中并自动打开详情。 */
  const [params] = useSearchParams();
  const fromFlow = params.get('from') === 'flow';
  const focusCode = params.get('code') ?? '';
  const focusBizId = params.get('bizId') ?? '';
  const sub = flowSubjectOf();
  const focusApplied = useRef(false);

  const [orgType, setOrgType] = useState<string>('CONSOLE');
  const [status, setStatus] = useState<string>('ALL');
  const [q, setQ] = useState<string>('');

  const { rows, loading, reload } = useJoinQueueAll(resource, orgType, status, q);

  // 写操作门控：复用 accessControlProvider 对 `admin/team` 的判定（ADMIN 恒可写）
  const { data: canWrite } = useCan({ resource, action: 'create' });
  const writable = !!canWrite?.can;

  const [viewRec, setViewRec] = useState<any>(null);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [acting, setActing] = useState(false);
  const [staffRole, setStaffRole] = useState<string | undefined>(undefined);
  const [acceptRec, setAcceptRec] = useState<any>(null);

  const focusHit = useMemo(
    () =>
      fromFlow ? rows.find((r: any) => r.code === focusCode || (!!focusBizId && r.id === focusBizId)) ?? null : null,
    [fromFlow, rows, focusCode, focusBizId],
  );

  useEffect(() => {
    if (!fromFlow || loading || focusApplied.current) return;
    focusApplied.current = true;
    if (focusHit) setViewRec(focusHit);
  }, [fromFlow, loading, focusHit]);

  // 接收时岗位下拉：按【目标组织】的岗位池（申请归属服务商/代理商，而非总台）
  const acceptRoleOpts = useMemo(
    () => (acceptRec ? roleOptionsOf(acceptRec.orgType as OrgType, undefined).map((r) => ({ value: r, label: r })) : []),
    [acceptRec],
  );

  const pendingCount = rows.filter((r) => r.status === 'PENDING').length;

  const accept = async (id: string, idRole?: string) => {
    setActing(true);
    try {
      await dataProvider.custom!({
        url: `${resource}/join-applications/${id}/accept${sub ? `?${sub}` : ''}`,
        method: 'post',
        payload: idRole ? { staffRole: idRole } : {},
      });
      message.success(t('team.accepted', '已接收，成员已加入对应组织「员工角色」列表'));
      setAcceptRec(null);
      await reload();
    } catch (e: any) {
      message.error(e?.message || t('team.acceptFailed', '接收失败'));
    } finally {
      setActing(false);
      setStaffRole(undefined);
    }
  };

  const reject = async (note: string) => {
    if (!rejectId) return;
    setActing(true);
    try {
      await dataProvider.custom!({
        url: `${resource}/join-applications/${rejectId}/reject${sub ? `?${sub}` : ''}`,
        method: 'post',
        payload: { reviewNote: note },
      });
      message.success(t('team.rejected', '已拒绝，拒绝详情已发送给申请人'));
      setRejectOpen(false);
      setRejectId(null);
      await reload();
    } catch (e: any) {
      message.error(e?.message || t('team.rejectFailed', '拒绝失败'));
    } finally {
      setActing(false);
    }
  };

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
      width: 190,
      render: (_: any, r: any) => (
        <div style={{ display: 'flex', gap: 12 }}>
          <span onClick={() => setViewRec(r)} style={{ color: T.ink2, cursor: 'pointer', fontSize: 13, whiteSpace: 'nowrap' }}>
            {t('action.view', '查看')}
          </span>
          {writable && r.status === 'PENDING' && (
            <>
              <span
                onClick={() => Modal.confirm({
                  title: t('team.confirmAccept', '确认接收该申请？'),
                  content: (
                    <div style={{ marginTop: 8 }}>
                      <div style={{ fontSize: 12.5, color: T.ink3, marginBottom: 6 }}>
                        {t('team.acceptNoteConsole', '接收后将代表目标组织把该用户加入其团队（默认最小权限岗位，可在该组织「员工角色」页调整）。')}
                      </div>
                      <Select
                        style={{ width: '100%' }}
                        placeholder={t('team.defaultRole', '默认岗位')}
                        options={roleOptionsOf(r.orgType as OrgType, undefined).map((x) => ({ value: x, label: x }))}
                        onChange={(v) => setStaffRole(v)}
                      />
                    </div>
                  ),
                  okText: t('team.accept', '接收'),
                  cancelText: t('button.cancel', '取消'),
                  onOk: () => accept(r.id, staffRole),
                })}
                style={{ color: T.accent, cursor: 'pointer', fontSize: 13, whiteSpace: 'nowrap' }}
              >
                {t('team.accept', '接收')}
              </span>
              <span
                onClick={() => {
                  setRejectId(r.id);
                  setRejectOpen(true);
                }}
                style={{ color: '#c0392b', cursor: 'pointer', fontSize: 13, whiteSpace: 'nowrap' }}
              >
                {t('team.reject', '拒绝')}
              </span>
            </>
          )}
        </div>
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

      <JoinViewModal open={!!viewRec} record={viewRec} onClose={() => setViewRec(null)} />
      <RejectModal open={rejectOpen} loading={acting} onCancel={() => setRejectOpen(false)} onSubmit={reject} />
    </>
  );
};

export default AdminTeamManagePage;
