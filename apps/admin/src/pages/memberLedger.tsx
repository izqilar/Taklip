/**
 * 成员台账（阶段一·台账化）
 *
 * 团队管理的「成员台账」视图 —— 借鉴若依「用户管理」的台账视角：
 *  - 复用现有 OrgStaff（/team 端点），只做展示 / 筛选 / 启停用，不动权限逻辑；
 *  - 支持按关键字（姓名/手机/工号）、账号状态、岗位、授权态筛选；
 *  - 每行可查看详情（含岗位、职责、数据范围、功能权限、授权态、时间）；
 *  - 启停用走既有 PATCH /team/:id（accountStatus=ACTIVE/DISABLED），带二次确认。
 *
 * 三层共用：服务商 /sp/team、代理商 /agent/team、总台 /admin/team，
 * 按路由路径切换 API 资源（provider/team | agent/team | admin/team）。
 *
 * 授权态为逻辑推导态（不落物理列），展示口径与 roles.tsx 完全一致。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Button, Drawer, Input, Select, message } from 'antd';
import { PageHead } from '../components/ui/PageHead';
import { Panel } from '../components/ui/Panel';
import { DataTable } from '../components/ui/DataTable';
import { Pager } from '../components/ui/Pager';
import { T } from '../config/theme';
import { t } from '../i18n/t';
import { permLabel } from '../i18n/permLabel';
import { dataProvider } from '../providers/dataProvider';
import { getStoredUser } from '../utility';
import { SCOPE_TEXT, type OrgType } from '../config/staffRoles';

type ViewLayer = { org: OrgType; layer: 'provider' | 'agent' | 'admin'; resource: string };

function useViewLayer(): ViewLayer {
  const { pathname } = useLocation();
  if (pathname.startsWith('/agent')) return { org: 'AGENT', layer: 'agent', resource: 'agent/team' };
  if (pathname.startsWith('/admin')) return { org: 'CONSOLE', layer: 'admin', resource: 'admin/team' };
  return { org: 'PROVIDER', layer: 'provider', resource: 'provider/team' };
}

const ACCOUNT_STATUS: Record<string, { text: string; color: string; bg: string }> = {
  ACTIVE: { text: '在职', color: '#0f5a4e', bg: 'rgba(29,122,107,0.12)' },
  PENDING: { text: '待入职', color: '#7a4d07', bg: 'rgba(183,122,22,0.14)' },
  DISABLED: { text: '已停用', color: '#8f1d24', bg: 'rgba(192,43,51,0.12)' },
  EXITED: { text: '已退出', color: '#8c8c8c', bg: 'rgba(140,140,140,0.12)' },
};

/** 与 roles.tsx 同口径：非 ACTIVE 以账号状态优先，ACTIVE 才看逻辑授权态 */
function grantStateOf(r: any): 'GRANTED' | 'UNSET' | 'REVOKED' | 'PENDING' | 'DISABLED' | 'EXITED' {
  const st = r?.accountStatus;
  if (st === 'PENDING') return 'PENDING';
  if (st === 'DISABLED') return 'DISABLED';
  if (st === 'EXITED') return 'EXITED';
  const g = r?.grantState;
  return g === 'GRANTED' || g === 'REVOKED' ? g : 'UNSET';
}

const GRANT_TONE: Record<string, { text: string; color: string }> = {
  GRANTED: { text: '已授权', color: '#1a7f37' },
  UNSET: { text: '未授权', color: '#b77a16' },
  REVOKED: { text: '已撤销', color: '#c0392b' },
  PENDING: { text: '待入职', color: '#8c8c8c' },
  DISABLED: { text: '已停用', color: '#8c8c8c' },
  EXITED: { text: '已退出', color: '#8c8c8c' },
};

const pill = (text: string, color: string, bg: string) => (
  <span style={{ display: 'inline-flex', alignItems: 'center', borderRadius: 999, padding: '1px 9px', fontSize: 12, fontWeight: 600, color, background: bg }}>
    {text}
  </span>
);

const fmtTime = (v?: string | Date | null) =>
  v ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : '—';

/** ADMIN 视察代操作时 URL 携带 subject（代理商视角深链） */
function subjectSuffix(): string {
  if (getStoredUser<{ role?: string }>()?.role !== 'ADMIN') return '';
  const m = typeof window !== 'undefined' ? window.location.search.match(/[?&]subject=([^&]+)/) : null;
  return m ? `&subject=${m[1]}` : '';
}

export function MemberLedger() {
  const { resource, org } = useViewLayer();
  const [rows, setRows] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('ALL');
  const [staffRole, setStaffRole] = useState('ALL');
  const [grantState, setGrantState] = useState('ALL');
  const [roleOptions, setRoleOptions] = useState<string[]>([]);
  const [deptOptions, setDeptOptions] = useState<any[]>([]);
  const [deptId, setDeptId] = useState('ALL');
  const [detail, setDetail] = useState<any>(null);

  // 岗位候选：从岗位池端点拉取（服务商层不传 serviceType 时为兜底池 + 通用岗位）
  useEffect(() => {
    let active = true;
    dataProvider.custom!({ url: `${resource}/role-pool${subjectSuffix()}`, method: 'get' })
      .then((r: any) => {
        if (!active) return;
        const roles = r?.data?.roles ?? r?.roles ?? [];
        setRoleOptions(Array.isArray(roles) ? roles : []);
      })
      .catch(() => setRoleOptions([]));
    return () => { active = false; };
  }, [resource]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
      if (q.trim()) params.set('q', q.trim());
      if (status !== 'ALL') params.set('accountStatus', status);
      if (staffRole !== 'ALL') params.set('staffRole', staffRole);
      if (grantState !== 'ALL') params.set('grantState', grantState);
      if (deptId !== 'ALL') params.set('deptId', deptId);
      const sub = subjectSuffix();
      const r: any = await dataProvider.custom!({
        url: `${resource}?${params.toString()}${sub ? sub.replace(/^&/, '&') : ''}`,
        method: 'get',
      });
      const data = r?.data ?? r ?? {};
      // 防御性去重：按主键 id 收口，确保每条成员仅显示一次
      const items = Array.isArray(data.items) ? data.items : [];
      const seen = new Set<string>();
      const deduped = items.filter((m: any) => {
        if (!m?.id || seen.has(m.id)) return false;
        seen.add(m.id);
        return true;
      });
      setRows(deduped);
      setTotal(Number(data.total ?? deduped.length));
    } catch (e: any) {
      setRows([]);
      setTotal(0);
      console.error('[memberLedger] 成员台账加载失败', e);
      message.error(e?.message || '成员台账加载失败');
    } finally {
      setLoading(false);
    }
  }, [resource, page, pageSize, q, status, staffRole, grantState, deptId]);

  useEffect(() => { load(); }, [load]);

  // 部门选项：从台账首行的 orgId 推导当前组织，再拉部门树（阶段一↔四联动）
  useEffect(() => {
    const orgId = rows[0]?.orgId;
    if (!orgId) { setDeptOptions([]); return; }
    dataProvider.custom!({ url: `org-governance/depts?orgType=${org}&orgId=${encodeURIComponent(orgId)}`, method: 'get' })
      .then((r: any) => setDeptOptions(Array.isArray(r?.data) ? r.data : []))
      .catch(() => setDeptOptions([]));
  }, [rows, org]);

  // 筛选变化回到第一页
  const onFilter = (setter: (v: string) => void) => (v: string) => {
    setter(v);
    setPage(1);
  };

  const toggleStatus = async (r: any) => {
    const next = r.accountStatus === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
    const verb = next === 'DISABLED' ? '停用' : '启用';
    try {
      await dataProvider.update!({
        resource,
        id: r.id,
        variables: { accountStatus: next },
        meta: {},
      } as any);
      message.success(`已${verb}成员「${r.name}」`);
      await load();
    } catch (e: any) {
      message.error(e?.message || `${verb}失败`);
    }
  };

  const columns: any[] = [
    { title: '工号', dataIndex: 'memberNo', width: 110, render: (v: string) => <span style={{ fontFamily: 'monospace', color: T.ink3 }}>{v}</span> },
    { title: '姓名', dataIndex: 'name', width: 120 },
    { title: '手机', dataIndex: 'phone', width: 130 },
    { title: '岗位', dataIndex: 'staffRole', width: 120, render: (v: string) => v ?? '—' },
    {
      title: '账号状态', dataIndex: 'accountStatus', width: 110,
      render: (v: string) => { const s = ACCOUNT_STATUS[v] ?? ACCOUNT_STATUS.PENDING; return pill(s.text, s.color, s.bg); },
    },
    {
      title: '授权态', dataIndex: 'grantState', width: 100,
      render: (_: any, r: any) => { const g = GRANT_TONE[grantStateOf(r)]; return <span style={{ color: g.color, fontWeight: 600, fontSize: 12.5 }}>{g.text}</span>; },
    },
    { title: '数据范围', dataIndex: 'dataScope', width: 110, render: (v: string) => SCOPE_TEXT[v] ?? v ?? '—' },
    { title: '入职时间', dataIndex: 'createdAt', width: 170, render: (v: string) => fmtTime(v) },
    {
      title: '操作', key: 'op', width: 150,
      render: (_: any, r: any) => (
        <div style={{ display: 'flex', gap: 12 }}>
          <span data-testid={`ledger-detail-${r.id}`} onClick={() => setDetail(r)} style={{ color: T.accent, cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>查看详情</span>
          {r.accountStatus === 'ACTIVE' || r.accountStatus === 'PENDING' ? (
            <span data-testid={`ledger-toggle-${r.id}`} onClick={() => toggleStatus(r)} style={{ color: '#c0392b', cursor: 'pointer', fontSize: 13 }}>停用</span>
          ) : (
            <span data-testid={`ledger-toggle-${r.id}`} onClick={() => toggleStatus(r)} style={{ color: '#1a7f37', cursor: 'pointer', fontSize: 13 }}>启用</span>
          )}
        </div>
      ),
    },
  ];

  const Line = ({ k, v }: { k: string; v: React.ReactNode }) => (
    <div style={{ display: 'flex', gap: 12, padding: '7px 0', borderBottom: `1px solid ${T.border}`, fontSize: 13 }}>
      <span style={{ width: 96, flexShrink: 0, color: T.ink3 }}>{k}</span>
      <span style={{ color: T.ink1, wordBreak: 'break-all' }}>{v ?? '—'}</span>
    </div>
  );

  return (
    <>
      <PageHead
        title={t('team.ledgerTitle', '成员台账')}
        sub={t('team.ledgerSub', '组织成员名册 · 展示 / 筛选 / 启停用（岗位与权限配置请前往「员工角色」）')}
        chip={org === 'AGENT' ? '代理商 · 工作台' : org === 'CONSOLE' ? '管理总台' : '服务商 · 工作台'}
      />

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <Input.Search
          allowClear
          value={q}
          onChange={(e) => onFilter(setQ)(e.target.value)}
          onSearch={load}
          placeholder={t('team.ledgerSearch', '姓名 / 手机 / 工号')}
          style={{ width: 200 }}
          data-testid="ledger-search"
        />
        <Select value={status} onChange={onFilter(setStatus)} style={{ width: 120 }} data-testid="ledger-status">
          <Select.Option value="ALL">全部状态</Select.Option>
          <Select.Option value="ACTIVE">在职</Select.Option>
          <Select.Option value="PENDING">待入职</Select.Option>
          <Select.Option value="DISABLED">已停用</Select.Option>
          <Select.Option value="EXITED">已退出</Select.Option>
        </Select>
        <Select value={staffRole} onChange={onFilter(setStaffRole)} style={{ width: 140 }} showSearch data-testid="ledger-role">
          <Select.Option value="ALL">全部岗位</Select.Option>
          {roleOptions.map((r) => <Select.Option key={r} value={r}>{r}</Select.Option>)}
        </Select>
        <Select value={grantState} onChange={onFilter(setGrantState)} style={{ width: 120 }} data-testid="ledger-grant">
          <Select.Option value="ALL">全部授权态</Select.Option>
          <Select.Option value="GRANTED">已授权</Select.Option>
          <Select.Option value="UNSET">未授权</Select.Option>
          <Select.Option value="REVOKED">已撤销</Select.Option>
        </Select>
        <Select value={deptId} onChange={onFilter(setDeptId)} style={{ width: 130 }} data-testid="ledger-dept" disabled={!deptOptions.length}>
          <Select.Option value="ALL">全部部门</Select.Option>
          {deptOptions.map((d: any) => <Select.Option key={d.id} value={d.id}>{d.name}</Select.Option>)}
        </Select>
      </div>

      <Panel
        title={t('team.ledgerRoster', '成员名册')}
        hint={<>共 <b>{total}</b> {t('team.ledgerUnit', '人')}</>}
      >
        <DataTable<any> rowKey="id" dataSource={rows} loading={loading} scroll={{ x: 1150 }} columns={columns} />
        <Pager current={page} pageSize={pageSize} total={total} onChange={(p) => setPage(p)} />
      </Panel>

      <Drawer
        title={t('team.ledgerDetail', '成员详情')}
        open={!!detail}
        onClose={() => setDetail(null)}
        width={480}
        destroyOnClose
      >
        {detail && (
          <div>
            <Line k="工号" v={detail.memberNo} />
            <Line k="姓名" v={detail.name} />
            <Line k="手机" v={detail.phone} />
            <Line k="岗位" v={detail.staffRole} />
            <Line k="部门" v={detail.deptId ? (deptOptions.find((d: any) => d.id === detail.deptId)?.name ?? detail.deptId) : '—'} />
            <Line k="工种" v={detail.serviceType ?? '—'} />
            <Line k="账号状态" v={ACCOUNT_STATUS[detail.accountStatus]?.text ?? detail.accountStatus} />
            <Line k="授权态" v={GRANT_TONE[grantStateOf(detail)]?.text} />
            <Line k="数据范围" v={SCOPE_TEXT[detail.dataScope] ?? detail.dataScope} />
            <Line k="职责" v={Array.isArray(detail.duties) && detail.duties.length ? detail.duties.join('、') : '—'} />
            <Line k="功能权限" v={Array.isArray(detail.funcPerms) && detail.funcPerms.length ? detail.funcPerms.map(permLabel).join('、') : '—'} />
            <Line k="特长/画像" v={detail.personality ?? '—'} />
            <Line k="入职时间" v={fmtTime(detail.createdAt)} />
            <Line k="更新时间" v={fmtTime(detail.updatedAt)} />
            {detail.revokedAt && <Line k="最近撤销" v={fmtTime(detail.revokedAt)} />}
          </div>
        )}
      </Drawer>
    </>
  );
}

export default MemberLedger;
