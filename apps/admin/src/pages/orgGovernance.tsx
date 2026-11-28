/**
 * 组织与权限治理后台（阶段二~四）
 * 关联文档：docs/组织与权限治理改造方案.md
 *
 * 三个独立页面组件：
 *  - OrgPostsPage    岗位字典（阶段二）：列表 / 新建 / 编辑 / 启停用 / 删除（seed 仅保留后端初始化能力，UI 不再暴露入口）
 *  - RoleTemplatesPage 角色模板（阶段三）：列表 / 新建 / 编辑 / 删除 / 批量授予
 *  - OrgDeptsPage    组织部门树（阶段四）：列表 / 新建 / 编辑 / 删除
 *
 * 全部通过 /api/org-governance/* 端点；写操作受服务层红线校验（ADMIN 治理）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AutoComplete, Button, Drawer, Form, Input, Select, Switch, Checkbox, TreeSelect, Radio, message, Modal } from 'antd';
import { getStoredUser } from '../utility';
import { PageHead } from '../components/ui/PageHead';
import { Panel } from '../components/ui/Panel';
import { DataTable } from '../components/ui/DataTable';
import { LongTextArea } from '../components/ui/LongTextArea';
import {
  buildCollapsibleDeptTree, deptNameColumn, expandKeysForTree, flattenDeptTree, deptSwitcherIcon,
  formatDeptDate,
} from '../components/dept/CollapsibleDeptTree';
import { PlatformDeptTree } from '../components/dept/PlatformDeptTree';
import { T } from '../config/theme';
import { t } from '../i18n/t';
import { permLabel } from '../i18n/permLabel';
import { dataProvider } from '../providers/dataProvider';
import { useLayer } from '../providers/layerContext';
import { SCOPE_TEXT, SCOPE_OPTS_BY_ORG, staffPermPool as coreStaffPermPool, type OrgType } from '../config/staffRoles';
import { MenuPermTree } from '../components/perm/MenuPermTree';
import {
  DEPT_ROOT, parentValueOf, PROVIDER_AGENT_NODE_PREFIX,
  ORG_NODE_PREFIX, orgNodeId,
  DEPT_LABELS, DEPT_RULES, STAFF_CANDIDATES_PATH, staffScopeHint,
  type StaffCandidate,
} from '../config/deptFormFields';

const API = 'org-governance';
const ORG_LABEL: Record<string, string> = { PROVIDER: '服务商', AGENT: '代理商', CONSOLE: '管理总台' };

/**
 * 角色管理 v2.2：权限范围仅两档，「角色表单」与「数据权限域」弹窗共用这一真源。
 *  - all    → 授予该层全量权限，表单隐藏权限树与视图切换；
 *  - custom → 由权限树指定具体权限范围。
 * ⚠️ 不得在任一处另起选项数组，否则两处口径会再次漂移。
 */
const DATA_SCOPE_OPTIONS = [
  { value: 'all', label: '全部数据权限' },
  { value: 'custom', label: '自定义数据权限' },
];
const DATA_SCOPE_LABEL: Record<string, string> = Object.fromEntries(DATA_SCOPE_OPTIONS.map((o) => [o.value, o.label]));
/** 存量数据范围（self/dept/deptAndBelow/service/provider/region/agent）归入「自定义」展示 */
const legacyScopeKey = (v: string) => (v in DATA_SCOPE_LABEL ? v : 'custom');
/** 角色模板两档均可跨三层选择：all = 当前层级全部可用数据权限（授予成员时由 core 收窄到本层），custom = 权限树自定义 */
const dataScopeAllowed = (_org: string, v: string) => v === 'custom' || v === 'all';
/** 角色表单与数据权限域弹窗共用同一数据源（单一真源，避免两处口径漂移） */
const scopeSelectOptions = (org: string) => DATA_SCOPE_OPTIONS.map((o) => ({
  ...o,
  disabled: !dataScopeAllowed(org, o.value),
  label: dataScopeAllowed(org, o.value) ? o.label : `${o.label}（当前组织层不支持）`,
}));

// 权限键 → 自然语言文案：统一走 i18n 公共 helper（岗位字典列 / 角色模板列 / 下拉框共用单一真源）
export { permLabel } from '../i18n/permLabel';
const permOptions = (keys: string[]) => keys.map((p) => ({ label: permLabel(p), value: p }));

const pill = (text: string, color: string, bg: string) => (
  <span style={{ display: 'inline-flex', borderRadius: 999, padding: '1px 9px', fontSize: 12, fontWeight: 600, color, background: bg }}>{text}</span>
);

/**
 * 治理模块通用作用域（v1.2 分层下沉契约）：
 * 三个工作台（总台/代理/服务商）挂载同一组页面组件，靠 scope 固化组织层与只读语义。
 *  - orgType = 'ALL'：总台平台视角，保留组织层/组织ID选择器；
 *  - orgType = 具体层：嵌入代理/服务商工作台，隐藏层选择器，orgId 由调用方（当前身份）注入；
 *  - readOnly：岗位字典等平台级配置在下层只读（后端写端点亦为 ADMIN-only 双保险）；
 *  - chip：页面角标，区分所属工作台。
 *
 * 🔴 组织归属不信任前端：后端按 JWT 身份收窄/校验 orgId（scopeReadOrg / assertOrgManager），
 *    这里的 orgId 仅用于查询参数与展示，越权请求会被服务端 403 拒绝。
 */
export interface GovernanceScope {
  orgType: 'ALL' | 'PROVIDER' | 'AGENT' | 'CONSOLE';
  orgId?: string;
  readOnly?: boolean;
  chip?: string;
}
const PLATFORM_SCOPE: GovernanceScope = { orgType: 'ALL', chip: '管理总台 · 平台设置' };

async function gov(path: string, method: 'get' | 'post' | 'patch' | 'delete' = 'get', payload?: any) {
  const r: any = await dataProvider.custom!({ url: `${API}${path}`, method, payload });
  return r?.data ?? r;
}

/* ══════════════════════ 阶段二：岗位字典 ══════════════════════ */
/**
 * createLayer：分层新建岗位的能力开关（v1.3）。
 *  - 不传（总台平台视角）：保留原有任意层新建能力；
 *  - 'AGENT' / 'PROVIDER'：下层工作台受限新建——只能建本层岗位，组织层在表单里锁定，
 *    后端 createPost 同时按 JWT 身份强制校验 orgType（防前端篡改），总台能力不受影响。
 */
export function OrgPostsPage({ scope = PLATFORM_SCOPE, createLayer }: { scope?: GovernanceScope; createLayer?: 'AGENT' | 'PROVIDER' } = {}) {
  const readOnly = !!scope.readOnly;
  // 分层新建：下层模块 readOnly 仍为真（平台级种子/内置岗位不可改），但允许受限新建本层岗位
  const canCreate = !readOnly || !!createLayer;
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  // 🔴 v1.6：顶部组织层由「下拉」改为三单选（管理总台/代理商/服务商），默认管理总台 CONSOLE。
  //    下层工作台 scope.orgType 已锁定具体层，单选组不渲染，沿用该层。
  const [orgType, setOrgType] = useState<GovernanceScope['orgType']>(scope.orgType === 'ALL' ? 'CONSOLE' : scope.orgType);
  // 默认仅看启用：停用项为历史冗余数据，避免干扰日常维护；可通过筛选切换查看 / 恢复
  const [status, setStatus] = useState('ACTIVE');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [form] = Form.useForm();

  /* 岗位名称下拉：三视角（总台 / 代理商 / 服务商）共用字典管理「岗位名称」Tab 的 name 列。
   * 🔴 不保留任何硬编码名称；每次展开下拉都重新拉取，字典更新后即时生效。 */
  const [postNames, setPostNames] = useState<string[]>([]);
  const [postNamesState, setPostNamesState] = useState<'loading' | 'ready' | 'error'>('loading');
  const loadPostNames = useCallback(async () => {
    setPostNamesState('loading');
    try {
      const r: any = await dataProvider.custom!({ url: 'console/platform-dicts/post-name-options', method: 'get' });
      const names = Array.isArray(r?.data) ? r.data : [];
      setPostNames(names.filter((n: unknown): n is string => typeof n === 'string' && !!n.trim()));
      setPostNamesState('ready');
    } catch {
      setPostNames([]);
      setPostNamesState('error');
    }
  }, []);
  useEffect(() => { void loadPostNames(); }, [loadPostNames]);
  const postNameOptions = useMemo(() => {
    const names: string[] = [];
    const add = (v?: string) => { if (v && !names.includes(v)) names.push(v); };
    postNames.forEach(add);
    // 编辑态回显：历史岗位名可能已被字典停用/删除，保留当前值避免回显空白或丢失原值
    if (editing?.name) add(String(editing.name));
    return names.map((v) => ({ value: v, label: v }));
  }, [postNames, editing]);
  const postNameEmpty = postNamesState === 'error'
    ? <span>岗位名称字典加载失败，<a onClick={() => void loadPostNames()}>点击重试</a></span>
    : postNamesState === 'loading'
      ? '岗位名称加载中…'
      : '暂无岗位名称，请先在「字典管理 → 岗位名称」维护';

  // 🔴 v1.7：表单不再收集组织层，候选池由「编辑行归属 / 下层 createLayer / 页面顶部视角」唯一决定。
  //    数据范围候选与 core / 服务端 validDataScope 白名单同源。
  const effectiveOrg = ((editing?.orgType as OrgType) ?? createLayer ?? (orgType as OrgType)) as OrgType;
  const formScope = Form.useWatch('dataScope', form);
  const scopeOptions = useMemo(() => {
    const opts = (SCOPE_OPTS_BY_ORG[effectiveOrg] ?? []).map((o) => ({
      value: o.value,
      label: t(o.labelKey, SCOPE_TEXT[o.value] ?? o.value),
    }));
    const allowed = new Set(opts.map((o) => o.value));
    if (formScope && !allowed.has(formScope)) {
      opts.unshift({ value: formScope, label: `${SCOPE_TEXT[formScope] ?? formScope}（存量）` });
    }
    return opts;
  }, [effectiveOrg, formScope]);

  // 🔴 v1.6：岗位编码不再手动输入/回填——由后端在 createPost 时按 `${层代号}::${名称}` 隐式生成，
  //    并写入列表「岗位编码」字段（dataIndex='code'）。层代号 PROVIDER→SP（与 seed 规则一致）。

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (orgType !== 'ALL') qs.set('orgType', orgType);
      if (status !== 'ALL') qs.set('status', status);
      const data: any = await gov(`/posts?${qs.toString()}`);
      const items = Array.isArray(data) ? data : [];
      const seen = new Set<string>();
      setRows(items.filter((x: any) => { if (seen.has(x.id)) return false; seen.add(x.id); return true; }));
    } catch (e: any) { message.error(e?.message || '岗位列表加载失败'); }
    finally { setLoading(false); }
  }, [orgType, status]);
  useEffect(() => { load(); }, [load]);

  const openForm = (r?: any) => {
    // 分层新建：下层工作台 readOnly 为真，但允许受限新建本层岗位
    if (readOnly && !canCreate) return;
    setEditing(r ?? null);
    form.resetFields();
    // 🔴 v1.7：岗位编码/排序/组织层均已从表单移除，编辑/新建均不再回填这些字段。
    if (r) form.setFieldsValue({ name: r.name, status: r.status, dataScope: r.dataScope, remark: r.remark });
    else form.setFieldsValue({ status: 'ACTIVE', dataScope: 'self', name: undefined, remark: undefined });
    setFormOpen(true);
  };

  // 顶部视角切换后，新建表单的默认数据范围回到最小集，避免沿用上一层的非法候选。
  useEffect(() => {
    if (formOpen && !editing) form.setFieldValue('dataScope', 'self');
  }, [formOpen, editing, orgType, createLayer, form]);

  const submit = async () => {
    const v = await form.validateFields();
    const { refCode: _refCode, perms: _perms, serviceType: _svc, code: _code, sort: _sort, orgType: _orgType, ...postPayload } = v;
    void _refCode; void _perms; void _svc; void _code; void _sort; void _orgType;
    try {
      if (editing) {
        await gov(`/posts/${editing.id}`, 'patch', postPayload);
        message.success('岗位已更新');
      } else {
        // 🔴 v1.7：组织层取页面顶部视角（下层工作台由 createLayer 锁定），不再信任表单字段。
        const layer = (createLayer ?? orgType) as OrgType;
        // 🔴 v1.6：岗位编码由后端 createPost 隐式生成（${层代号}::${名称}），前端不再传 code。
        await gov('/posts', 'post', { ...postPayload, orgType: layer });
        message.success('岗位已新建');
      }
      setFormOpen(false);
      await load();
    } catch (e: any) { message.error(e?.message || '保存失败'); }
  };

  /** 状态滑块：开启=启用(ACTIVE)、关闭=停用(DISABLED)。 */
  const doToggleStatus = async (row: any, checked: boolean) => {
    try {
      await gov(`/posts/${row.id}`, 'patch', { status: checked ? 'ACTIVE' : 'DISABLED' });
      message.success(checked ? '已启用' : '已停用');
      await load();
    } catch (e: any) { message.error(e?.message || '状态更新失败'); }
  };

  const doDelete = (r: any) => {
    Modal.confirm({
      title: `确认删除岗位「${r.name}」？`,
      content: r.builtin ? '内置岗位不可删除，仅可停用。' : '删除后不可恢复（若有成员使用会被拒绝）。',
      okText: '删除', okButtonProps: { danger: true, disabled: r.builtin },
      onOk: async () => {
        try { await gov(`/posts/${r.id}`, 'delete'); message.success('已删除'); await load(); }
        catch (e: any) { message.error(e?.message || '删除失败'); throw e; }
      },
    });
  };

  const columns: any[] = [
    { title: '序号', key: 'seq', width: 64, render: (_: any, __: any, i: number) => i + 1 },
    { title: '岗位编码', dataIndex: 'code', width: 220, render: (v: string) => <span style={{ fontFamily: 'monospace', fontSize: 12, color: T.ink3 }}>{v}</span> },
    { title: '名称', dataIndex: 'name', width: 120 },
    { title: '组织层', dataIndex: 'orgType', width: 100, render: (v: string) => ORG_LABEL[v] ?? v },
    { title: '数据范围', dataIndex: 'dataScope', width: 100, render: (v: string) => SCOPE_TEXT[v] ?? v },
    { title: '来源', dataIndex: 'builtin', width: 90, render: (v: boolean) => v ? pill('内置', '#5b6b7b', 'rgba(91,107,123,.12)') : pill('自定义', '#7a4d07', 'rgba(183,122,22,.14)') },
    { title: '状态', dataIndex: 'status', width: 96, render: (v: string, r: any) => (
      <Switch size="small" checked={v === 'ACTIVE'} disabled={readOnly} checkedChildren="启用" unCheckedChildren="停用"
        onChange={(checked) => doToggleStatus(r, checked)} />
    ) },
    ...(readOnly ? [] : [{ title: '操作', key: 'op', width: 130, render: (_: any, r: any) => (
      <div style={{ display: 'flex', gap: 10 }}>
        <span onClick={() => openForm(r)} style={{ color: T.accent, cursor: 'pointer', fontSize: 13 }}>修改</span>
        <span onClick={() => doDelete(r)} style={{ color: '#c0392b', cursor: 'pointer', fontSize: 13 }}>删除</span>
      </div>
    ) }]),
  ];

  return (
    <>
      <PageHead
        title="岗位管理"
        sub={createLayer
          ? `本组织岗位 · 仅可新建${createLayer === 'AGENT' ? '代理商' : '服务商'}岗位（平台标准岗位只读）`
          : readOnly ? '平台级岗位配置 · 本视角只读（如需调整请联系平台管理员）' : '维护岗位字典（名称 / 编码 / 状态 / 备注）· 授权校验仍走统一规则'}
        chip={scope.chip ?? '管理总台 · 平台设置'}
        extra={canCreate ? <Button type="primary" onClick={() => openForm()}>新建岗位</Button> : undefined}
      />
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        {/* 🔴 v1.6：组织层下拉 → 三单选（管理总台/代理商/服务商），默认管理总台；下层工作台 scope 锁定则不渲染 */}
        {scope.orgType === 'ALL' && <Radio.Group value={orgType} onChange={(e) => setOrgType(e.target.value)} optionType="button" buttonStyle="solid">
          <Radio.Button value="CONSOLE">管理总台</Radio.Button>
          <Radio.Button value="AGENT">代理商</Radio.Button>
          <Radio.Button value="PROVIDER">服务商</Radio.Button>
        </Radio.Group>}
        <Select value={status} onChange={setStatus} style={{ width: 130 }}>
          <Select.Option value="ACTIVE">仅看启用</Select.Option>
          <Select.Option value="DISABLED">仅看停用</Select.Option>
          <Select.Option value="ALL">全部状态</Select.Option>
        </Select>
        <span style={{ color: T.ink3, fontSize: 12 }}>共 {rows.length} 项</span>
      </div>
      <Panel title="岗位列表">
        <DataTable<any> rowKey="id" dataSource={rows} loading={loading} scroll={{ x: 1200 }} columns={columns} />
      </Panel>
      <Drawer title={editing ? '编辑岗位' : '新建岗位'} open={formOpen} onClose={() => setFormOpen(false)} width={480} destroyOnClose>
        <Form form={form} layout="vertical" onFinish={submit}>
          {/* 🔴 v1.7：组织层下拉已移除；创建层级由页面顶部视角（下层由 createLayer）唯一决定。 */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '10px 12px', marginBottom: 12, background: T.panel2, border: `1px solid ${T.border}`, borderRadius: T.rSm }}>
            <span style={{ color: T.ink3, fontSize: 12, fontWeight: 600 }}>组织层</span>
            <span style={{ color: T.ink1, fontSize: 13, fontWeight: 650 }}>{ORG_LABEL[effectiveOrg] ?? effectiveOrg}</span>
            <span style={{ color: T.ink3, fontSize: 11.5 }}>由页面顶部视角决定</span>
          </div>
          {/* 🔴 v1.6：岗位编码（标准岗位参考）与排序组件已彻底移除。
           *  编码在后端 createPost 时按 `${层代号}::${岗位名称}` 隐式生成并写入列表「岗位编码」字段。 */}
          <Form.Item name="name" label="岗位名称" rules={[{ required: true, message: '请选择岗位名称' }]}>
            <Select showSearch allowClear optionFilterProp="label" placeholder="请选择岗位名称"
              options={postNameOptions} loading={postNamesState === 'loading'} notFoundContent={postNameEmpty}
              onDropdownVisibleChange={(open) => { if (open) void loadPostNames(); }} />
          </Form.Item>
          <Form.Item name="dataScope" label="默认数据范围" rules={[{ required: true }]}>
            <Select options={scopeOptions} placeholder="按当前组织层选择数据范围" />
          </Form.Item>
          {/* 🔴 v1.4：默认功能权限已移除——权限配置单一真源=角色管理，本表单不再暴露。 */}
          <Form.Item name="status" label="状态"><Select><Select.Option value="ACTIVE">启用</Select.Option><Select.Option value="DISABLED">停用</Select.Option></Select></Form.Item>
          <Form.Item name="remark" label="备注"><LongTextArea rows={2} maxLength={500} aiScene="note" placeholder="填写岗位备注，可使用 AI 润色" /></Form.Item>
          <Button type="primary" htmlType="submit" block>保存</Button>
        </Form>
      </Drawer>
    </>
  );
}

/* ══════════════════════ 阶段三：角色模板 ══════════════════════ */
export function RoleTemplatesPage({ scope = PLATFORM_SCOPE }: { scope?: GovernanceScope } = {}) {
  const lockedType = scope.orgType !== 'ALL' ? scope.orgType : null;
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  // v2.1：与岗位管理对齐——顶部组织层三单选，平台视角默认「管理总台」CONSOLE；下层 scope 锁定沿用其层
  const [orgType, setOrgType] = useState<GovernanceScope['orgType']>(scope.orgType === 'ALL' ? 'CONSOLE' : scope.orgType);
  // v2.1：状态检索默认仅看启用（与岗位管理一致），后端 listTemplates 已支持 status 过滤
  const [status, setStatus] = useState('ACTIVE');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [form] = Form.useForm();
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchTpl, setBatchTpl] = useState<any>(null);
  const [batchStaff, setBatchStaff] = useState<string[]>([]);
  const [staffOptions, setStaffOptions] = useState<any[]>([]);
  // 监听表单组织层：新建/编辑均可切层（决定权限树候选池；编辑切层后按新层重新校验权限）
  const formOrgType = Form.useWatch('orgType', form);
  const [flatMode, setFlatMode] = useState(false);
  const effectiveOrg = (formOrgType && formOrgType !== 'ALL' ? formOrgType : lockedType ?? 'AGENT') as OrgType;
  const formDataScope = Form.useWatch('dataScope', form);
  const isAllScope = formDataScope === 'all';
  const [scopeRow, setScopeRow] = useState<any>(null);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [scopeValue, setScopeValue] = useState('self');
  const [scopePerms, setScopePerms] = useState<string[]>([]);
  const [scopeFlat, setScopeFlat] = useState(false);
  const [scopeSaving, setScopeSaving] = useState(false);
  const scopeOrg = (scopeRow?.orgType ?? 'AGENT') as OrgType;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (orgType !== 'ALL') qs.set('orgType', orgType);
      if (status !== 'ALL') qs.set('status', status);
      if (lockedType && scope.orgId) qs.set('orgId', scope.orgId);
      const data: any = await gov(`/templates?${qs.toString()}`);
      const items = Array.isArray(data) ? data : [];
      const seen = new Set<string>();
      setRows(items.filter((x: any) => { if (seen.has(x.id)) return false; seen.add(x.id); return true; }));
    } catch (e: any) { message.error(e?.message || '模板列表加载失败'); }
    finally { setLoading(false); }
  }, [orgType, status, lockedType, scope.orgId]);
  useEffect(() => { load(); }, [load]);

  const openForm = (r?: any) => {
    setEditing(r ?? null);
    form.resetFields();
    setFlatMode(false);
    if (r) {
      const scope = legacyScopeKey(String(r.dataScope ?? 'custom'));
      const perms = Array.isArray(r.funcPerms) ? [...r.funcPerms] : [];
      const org = (r.orgType && r.orgType !== 'ALL' ? r.orgType : effectiveOrg) as OrgType;
      form.setFieldsValue({ ...r, dataScope: scope, funcPerms: scope === 'all' && !perms.length ? coreStaffPermPool(org) : perms });
    } else {
      form.setFieldsValue({
        orgType: lockedType ?? (orgType === 'ALL' ? 'CONSOLE' : orgType),
        funcPerms: [], dataScope: 'custom', isDefault: false, status: 'ACTIVE',
      });
    }
    setFormOpen(true);
  };

  const submit = async () => {
    const v = await form.validateFields();
    try {
      const orgForPool = (lockedType ?? (v.orgType && v.orgType !== 'ALL' ? v.orgType : effectiveOrg)) as OrgType;
      const funcPerms = v.dataScope === 'all' ? coreStaffPermPool(orgForPool) : v.funcPerms ?? [];
      const payload: any = lockedType
        ? { ...v, funcPerms, orgType: lockedType, orgId: scope.orgId }
        : editing ? { ...v, funcPerms, orgId: editing.orgId ?? null } : { ...v, funcPerms };
      delete payload.staffRole;
      if (editing) {
        await gov(`/templates/${editing.id}`, 'patch', payload);
        message.success('角色已更新');
      } else {
        await gov('/templates', 'post', payload);
        message.success('角色已新建');
      }
      setFormOpen(false);
      await load();
    } catch (e: any) { message.error(e?.message || '保存失败'); }
  };

  const toggleDefault = async (r: any, checked: boolean) => {
    try {
      await gov(`/templates/${r.id}`, 'patch', { isDefault: checked });
      message.success(checked ? `已将「${r.name}」设为默认角色` : `已取消「${r.name}」的默认角色`);
      await load();
    } catch (e: any) { message.error(e?.message || '设置默认角色失败'); }
  };

  const toggleStatus = async (r: any, checked: boolean) => {
    try {
      await gov(`/templates/${r.id}`, 'patch', { status: checked ? 'ACTIVE' : 'DISABLED' });
      message.success(checked ? '角色已启用' : '角色已停用');
      await load();
    } catch (e: any) { message.error(e?.message || '状态切换失败'); }
  };

  const openScope = (r: any) => {
    setScopeRow(r);
    setScopeValue(legacyScopeKey(String(r.dataScope ?? 'self')));
    setScopePerms(Array.isArray(r.funcPerms) ? [...r.funcPerms] : []);
    setScopeFlat(false);
    setScopeOpen(true);
  };

  const saveScope = async () => {
    if (!scopeRow) return;
    const org = String(scopeRow.orgType ?? 'AGENT');
    if (!dataScopeAllowed(org, scopeValue)) { message.warning('当前组织层不支持该权限范围'); return; }
    if (scopeValue === 'custom' && !scopePerms.length) { message.warning('自定义数据权限至少选择一项权限'); return; }
    const perms = scopeValue === 'all' ? coreStaffPermPool(org as OrgType) : scopePerms;
    setScopeSaving(true);
    try {
      await gov(`/templates/${scopeRow.id}`, 'patch', { dataScope: scopeValue, funcPerms: perms });
      message.success('数据权限已分配');
      setScopeOpen(false);
      await load();
    } catch (e: any) { message.error(e?.message || '分配数据权限失败'); }
    finally { setScopeSaving(false); }
  };

  const openBatch = async (r: any) => {
    setBatchTpl(r);
    setBatchStaff([]);
    setBatchOpen(true);
    try {
      const qs = new URLSearchParams({ page: '1', pageSize: '200' });
      const org = (lockedType ?? r.orgType ?? 'PROVIDER') as OrgType;
      const path = org === 'AGENT' ? 'agent/team' : org === 'CONSOLE' ? 'admin/team' : 'provider/team';
      const data: any = await dataProvider.custom!({ url: `${path}?${qs.toString()}`, method: 'get' });
      const items = data?.data?.items;
      setStaffOptions(Array.isArray(items) ? items : []);
    } catch { setStaffOptions([]); }
  };

  const doBatch = async () => {
    if (!batchStaff.length) { message.warning('请选择成员'); return; }
    try {
      const res: any = await gov('/templates/batch-grant', 'post', {
        orgType: lockedType ?? batchTpl.orgType,
        orgId: scope.orgId ?? batchTpl.orgId ?? 'console',
        staffIds: batchStaff,
        templateId: batchTpl.id,
      });
      message.success(`批量授予完成：成功 ${res.succeeded} / 失败 ${res.failed}`);
      if (res.failed) console.warn('[batch-grant] failures', res.results.filter((x: any) => !x.ok));
      setBatchOpen(false);
    } catch (e: any) { message.error(e?.message || '批量授予失败'); }
  };

  const doDelete = (r: any) => {
    Modal.confirm({
      title: `确认删除模板「${r.name}」？`,
      onOk: async () => {
        try { await gov(`/templates/${r.id}`, 'delete'); message.success('已删除'); await load(); }
        catch (e: any) { message.error(e?.message || '删除失败'); throw e; }
      },
    });
  };

  const columns: any[] = [
    { title: '序号', key: 'seq', width: 70, render: (_: any, __: any, index: number) => index + 1 },
    { title: '角色名称', dataIndex: 'name', width: 160 },
    { title: '组织层', dataIndex: 'orgType', width: 100, render: (v: string) => ORG_LABEL[v] ?? v },
    { title: '权限范围', dataIndex: 'funcPerms', width: 240, ellipsis: true, render: (v: string[]) => Array.isArray(v) && v.length ? v.map(permLabel).join('、') : '—' },
    { title: '权限域', dataIndex: 'dataScope', width: 130, render: (v: string, r: any) => (
      <span onClick={() => openScope(r)} title="点击分配数据权限" style={{ color: T.accent, cursor: 'pointer' }}>
        {DATA_SCOPE_LABEL[legacyScopeKey(String(v ?? 'self'))] ?? SCOPE_TEXT[v] ?? v}
      </span>
    ) },
    { title: '默认', dataIndex: 'isDefault', width: 70, render: (v: boolean, r: any) => (
      <Switch size="small" checked={!!v} onChange={(checked) => toggleDefault(r, checked)} aria-label={`默认角色-${r.name}`} />
    ) },
    { title: '状态', dataIndex: 'status', width: 90, render: (v: string, r: any) => (
      <Switch size="small" checked={v === 'ACTIVE'} onChange={(checked) => toggleStatus(r, checked)} aria-label={`角色状态-${r.name}`} />
    ) },
    { title: '操作', key: 'op', width: 190, render: (_: any, r: any) => (
      <div style={{ display: 'flex', gap: 10 }}>
        <span onClick={() => openForm(r)} style={{ color: T.accent, cursor: 'pointer', fontSize: 13 }}>编辑</span>
        <span onClick={() => openBatch(r)} style={{ color: '#1a7f37', cursor: 'pointer', fontSize: 13 }}>批量授予</span>
        <span onClick={() => doDelete(r)} style={{ color: '#c0392b', cursor: 'pointer', fontSize: 13 }}>删除</span>
      </div>
    ) },
  ];

  return (
    <>
      <PageHead title="角色管理" sub={lockedType ? '本组织权限子集 + 数据范围打包为角色 · 保存过统一授权规则闸门（红线不可越）' : '权限子集 + 数据范围打包为角色 · 保存过统一授权规则闸门（红线不可越）'} chip={scope.chip ?? '管理总台 · 平台设置'}
        extra={<Button type="primary" onClick={() => openForm()}>新建角色</Button>} />
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        {/* v2.1：组织层下拉 → 三单选（管理总台/代理商/服务商），默认管理总台；下层工作台 scope 锁定则不渲染 */}
        {!lockedType && <Radio.Group value={orgType} onChange={(e) => setOrgType(e.target.value)} optionType="button" buttonStyle="solid">
          <Radio.Button value="CONSOLE">管理总台</Radio.Button>
          <Radio.Button value="AGENT">代理商</Radio.Button>
          <Radio.Button value="PROVIDER">服务商</Radio.Button>
        </Radio.Group>}
        <Select value={status} onChange={setStatus} style={{ width: 140 }}>
          <Select.Option value="ACTIVE">仅看启用</Select.Option>
          <Select.Option value="DISABLED">仅看停用</Select.Option>
          <Select.Option value="ALL">全部状态</Select.Option>
        </Select>
        <span style={{ color: T.ink3, fontSize: 12 }}>共 {rows.length} 项</span>
      </div>
      <Panel title="角色列表">
        <DataTable<any> rowKey="id" dataSource={rows} loading={loading} scroll={{ x: 1100 }} columns={columns} />
      </Panel>
      <Drawer title={editing ? '编辑角色' : '新建角色'} open={formOpen} onClose={() => setFormOpen(false)} width={640} destroyOnClose>
        <Form form={form} layout="vertical" onFinish={submit}>
          <Form.Item name="name" label="角色名称" rules={[{ required: true }]}><Input /></Form.Item>
          {!lockedType && <Form.Item name="orgType" label="组织层" rules={[{ required: true }]}>
            <Select><Select.Option value="PROVIDER">服务商</Select.Option><Select.Option value="AGENT">代理商</Select.Option><Select.Option value="CONSOLE">管理总台</Select.Option></Select>
          </Form.Item>}
          {/* v2.2：权限范围 / 设为默认角色 / 状态 置顶同一行（原必填标签行已删除） */}
          <div data-testid="role-flags-row" style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'nowrap', marginBottom: 12 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <span style={{ color: T.accent, fontSize: 13, lineHeight: 1 }}>*</span>
              <span style={{ color: T.ink1, fontSize: 13, whiteSpace: 'nowrap' }}>权限范围</span>
            </span>
            <Form.Item name="dataScope" noStyle rules={[{ required: true, message: '请选择权限范围' }]}>
              <Select aria-label="权限范围" style={{ width: 210 }} options={scopeSelectOptions(effectiveOrg)} />
            </Form.Item>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
              <Form.Item name="isDefault" noStyle valuePropName="checked">
                <Switch size="small" aria-label="设为默认角色" />
              </Form.Item>
              <span style={{ color: T.ink2, fontSize: 13, whiteSpace: 'nowrap' }}>设为默认角色</span>
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
              <Form.Item name="status" noStyle
                getValueProps={(value) => ({ checked: value !== 'DISABLED' })}
                normalize={(checked: boolean) => (checked ? 'ACTIVE' : 'DISABLED')}>
                <Switch size="small" aria-label="状态" />
              </Form.Item>
              <span style={{ color: T.ink2, fontSize: 13 }}>状态</span>
            </span>
          </div>
          {/* v2.2：全部数据权限 → 隐藏树与视图切换；自定义 → 展示视图切换 + 权限树 */}
          {!isAllScope && (
            <>
              <div data-testid="role-perm-view" style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                <span style={{ color: flatMode ? T.accent : T.ink3, fontSize: 12, fontWeight: flatMode ? 600 : 400 }}>
                  {t('pages.permTree.flatView', '平铺视图')}
                </span>
                <Switch size="small" checked={!flatMode} onChange={(v) => setFlatMode(!v)} aria-label="平铺/菜单视图" />
                <span style={{ color: !flatMode ? T.accent : T.ink3, fontSize: 12, fontWeight: !flatMode ? 600 : 400 }}>
                  {t('pages.permTree.treeView', '菜单视图')}
                </span>
              </div>
              <Form.Item name="funcPerms" rules={[{ required: true, message: '至少选择一项权限' }]}>
                {flatMode
                  ? <Select mode="multiple" options={permOptions(coreStaffPermPool(effectiveOrg))} />
                  : <MenuPermTree org={effectiveOrg} />}
              </Form.Item>
            </>
          )}
          <Form.Item name="remark" label="备注"><LongTextArea rows={2} maxLength={500} aiScene="note" placeholder="填写角色备注，可使用 AI 润色" /></Form.Item>
          <Button type="primary" htmlType="submit" block>保存</Button>
        </Form>
      </Drawer>
      <Modal title="数据权限域" open={scopeOpen} onCancel={() => setScopeOpen(false)} onOk={saveScope}
        okText="确定" cancelText="取消" confirmLoading={scopeSaving} width={660} destroyOnClose>
        <div style={{ display: 'grid', gridTemplateColumns: '90px 1fr', gap: '14px 12px', alignItems: 'center' }}>
          <span style={{ fontWeight: 600 }}>角色名称</span>
          <Input value={scopeRow?.name ?? ''} disabled aria-label="角色名称" />
          <span style={{ fontWeight: 600 }}>组织层</span>
          <Input value={ORG_LABEL[scopeOrg] ?? scopeOrg} disabled aria-label="组织层" />
          <span style={{ fontWeight: 600 }}>权限范围</span>
          <Select value={scopeValue} onChange={setScopeValue} style={{ width: '100%' }}
            options={scopeSelectOptions(scopeOrg)} />
        </div>
        {scopeValue === 'custom' && (
          <div style={{ marginTop: 18 }}>
            <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 6, marginBottom: 6 }}>
              <span style={{ color: T.downInk, fontSize: 13, marginRight: 'auto' }}>* 权限范围（红线项将被拒绝）</span>
              <span style={{ color: scopeFlat ? T.accent : T.ink3, fontSize: 12, fontWeight: scopeFlat ? 600 : 400 }}>
                {t('pages.permTree.flatView', '平铺视图')}
              </span>
              <Switch size="small" checked={!scopeFlat} onChange={(v) => setScopeFlat(!v)} />
              <span style={{ color: !scopeFlat ? T.accent : T.ink3, fontSize: 12, fontWeight: !scopeFlat ? 600 : 400 }}>
                {t('pages.permTree.treeView', '菜单视图')}
              </span>
            </div>
            {scopeFlat
              ? <Select mode="multiple" value={scopePerms} onChange={setScopePerms} style={{ width: '100%' }}
                  options={permOptions(coreStaffPermPool(scopeOrg))} placeholder="选择权限" />
              : <MenuPermTree org={scopeOrg} value={scopePerms} onChange={setScopePerms} height={300} />}
          </div>
        )}
      </Modal>
      <Modal title={`批量授予 · ${batchTpl?.name ?? ''}`} open={batchOpen} onCancel={() => setBatchOpen(false)} onOk={doBatch} okText="确认授予" width={520}>
        <p style={{ color: T.ink3, fontSize: 13 }}>选择要应用该模板的成员（逐条走授权闸门，单条失败不阻断其余）：</p>
        <Select mode="multiple" value={batchStaff} onChange={setBatchStaff} style={{ width: '100%' }} placeholder="选择成员"
          options={staffOptions.map((m: any) => ({ label: `${m.name}（${m.staffRole}）`, value: m.id }))} />
      </Modal>
    </>
  );
}

/* ══════════════════════ 阶段四：组织部门树 ══════════════════════ */
/** v2.2：部门管理双选一互斥视角（默认管理总台 CONSOLE；PLATFORM=全平台只读总览）。
 *  AGENT/PROVIDER 仅用于下层工作台 scope 锁定，总台顶部不再暴露这两个按钮。 */
type DeptView = 'CONSOLE' | 'AGENT' | 'PROVIDER' | 'PLATFORM';
const DEPT_VIEW_ORG_ID: Record<DeptView, string> = {
  CONSOLE: 'console', AGENT: 'test_agent_x', PROVIDER: 'dev_provider_001', PLATFORM: '',
};

export function OrgDeptsPage({ scope = PLATFORM_SCOPE }: { scope?: GovernanceScope } = {}) {
  const lockedType = scope.orgType !== 'ALL' ? scope.orgType : null;
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  // 🔴 v2.2：顶部只剩「管理总台 / 全平台」两个互斥 Radio.Button；下层工作台 scope 锁定则不渲染。
  const [viewMode, setViewMode] = useState<DeptView>(lockedType ?? 'CONSOLE');
  const orgType = viewMode === 'PLATFORM' ? 'CONSOLE' : viewMode;
  const [orgId, setOrgId] = useState(scope.orgId ?? DEPT_VIEW_ORG_ID.CONSOLE);
  // 🔴 超管视察下层视角：选中/切换被视察对象后 scope.orgId 变化，必须同步页面 orgId，
  //    否则列表与 org-context 仍用旧的（初始=ADMIN 自身 id）→ 昵称/部门取错。下层 scope 锁定无顶部视角 Radio，安全。
  useEffect(() => {
    if (lockedType && scope.orgId) setOrgId(scope.orgId);
  }, [lockedType, scope.orgId]);
  // 全平台视角关键词检索：输入不立即过滤，点击「搜索」或回车才应用（避免逐字重算整棵树）
  const [searchInput, setSearchInput] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  // 🔴 v2.3：清空搜索框（×）时递增 reloadToken，强制平台树丢弃 in-flight 缓存并立即重新拉数
  const [reloadToken, setReloadToken] = useState(0);
  const doSearch = () => {
    setAppliedKeyword(searchInput.trim());
    onExpandAllChange(true); // 搜索结果直接展开全部层级，确保命中节点可见
  };
  /** 点击搜索框清空图标：立刻清关键词 + 重新拉全量树 + 回到全平台折叠策略态 */
  const clearPlatformSearch = () => {
    setSearchInput(''); setAppliedKeyword('');
    setReloadToken((n) => n + 1);
    onExpandAllChange(false);
  };
  const changeView = (v: DeptView) => {
    setViewMode(v);
    setManualKeys(null); // 换视角回到展开策略态，避免携带上一棵树的手动折叠态
    // 🔴 v2.3：全平台=折叠（仅一级根+二级），管理总台=全展开；可预测且与搜索清空口径一致
    setExpandAll(v !== 'PLATFORM');
    setSearchInput(''); setAppliedKeyword('');
    if (v !== 'PLATFORM') setOrgId(DEPT_VIEW_ORG_ID[v]);
  };
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [form] = Form.useForm();
  // 员工候选（负责人/联系电话组合框 + 邮箱联动共用）
  const [staffCandidates, setStaffCandidates] = useState<StaffCandidate[]>([]);
  // 🔴 v2.8 组织上下文：orgName=表单上级树二级昵称（总台固定「庆柬云」/代理商昵称/服务商自己昵称）；
  //    agentId/agentName 保留兼容（列表展示壳与历史值回显用）。
  const [orgContext, setOrgContext] = useState<{
    orgName: string | null; agentId: string | null; agentName: string | null;
  }>({ orgName: null, agentId: null, agentName: null });
  // 负责人选中态的 userId（仅前端临时持有供邮箱联动，不落库）
  const selectedLeaderRef = useRef<{ userId: string | null; email: string | null } | null>(null);
  const isProviderView = orgType === 'PROVIDER' && viewMode !== 'PLATFORM';
  // 🔴 表单上级树二级虚拟节点：三视角统一（总台 orgName 固定「庆柬云」）。
  //    下拉默认值 = 该节点（选中即直属顶层部门，提交折算 null）。
  const effectiveOrgType = lockedType ?? orgType;
  const effectiveOrgId = lockedType ? scope.orgId : orgId;
  const formOrgName = orgContext.orgName || (effectiveOrgType === 'CONSOLE' ? DEPT_ROOT.name : '本组织');
  const formOrgNodeKey = orgNodeId(effectiveOrgType, effectiveOrgId);
  const topParentValue = () => formOrgNodeKey;
  // 🔴 v2.1：展开/折叠策略（列头 Switch）——true 全展开；false 仅一级根展开显示二级。
  //    manualKeys=null 表示完全跟随策略；手点 chevron 才写入覆盖态；拨开关/切视角回到策略态。
  const [expandAll, setExpandAll] = useState(true);
  const [manualKeys, setManualKeys] = useState<string[] | null>(null);
  const onExpandAllChange = (v: boolean) => { setExpandAll(v); setManualKeys(null); };
  const onToggleKey = (key: string, currentKeys: string[]) => setManualKeys(
    currentKeys.includes(key) ? currentKeys.filter((x) => x !== key) : [...currentKeys, key],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ orgType, orgId });
      const data: any = await gov(`/depts?${qs.toString()}`);
      setRows(Array.isArray(data) ? data : []);
    } catch (e: any) { message.error(e?.message || '部门列表加载失败'); }
    finally { setLoading(false); }
  }, [orgType, orgId]);
  // 全平台部门树由独立组件自行取数，此视角不再请求单组织 depts
  useEffect(() => { if (viewMode !== 'PLATFORM') load(); }, [load, viewMode]);

  // 🔴 v2.3：表单已移除「组织层 / 组织ID」，候选范围由页面视角唯一决定：
  //    管理总台 → CONSOLE/console（仅总台入团员工）；下层工作台 → scope 锁定的本组织。
  //    新建态与编辑态共用同一份候选，杜绝把代理商/服务商人员掺进来。
  useEffect(() => {
    if (!formOpen) { setStaffCandidates([]); return; }
    let alive = true;
    const qs = new URLSearchParams();
    const effectiveType: string = lockedType ?? orgType;
    const effectiveId = lockedType ? scope.orgId : orgId;
    if (effectiveType && effectiveType !== 'ALL') qs.set('orgType', effectiveType);
    if (effectiveId) qs.set('orgId', effectiveId);
    gov(`${STAFF_CANDIDATES_PATH}?${qs.toString()}`)
      .then((data: any) => { if (alive) setStaffCandidates(Array.isArray(data) ? data : []); })
      .catch(() => { if (alive) setStaffCandidates([]); });
    return () => { alive = false; };
  }, [formOpen, lockedType, scope.orgId, orgType, orgId]);

  // 🔴 v2.8：拉组织上下文——orgName（表单上级树二级昵称）+ 所属代理商（列表展示壳兼容）。
  useEffect(() => {
    let alive = true;
    const qs = new URLSearchParams();
    if (effectiveOrgType) qs.set('orgType', effectiveOrgType);
    if (effectiveOrgId) qs.set('orgId', effectiveOrgId);
    gov(`/depts/org-context?${qs.toString()}`)
      .then((data: any) => {
        if (alive) setOrgContext({
          orgName: data?.orgName ?? null,
          agentId: data?.agentId ?? null, agentName: data?.agentName ?? null,
        });
      })
      .catch(() => { if (alive) setOrgContext({ orgName: null, agentId: null, agentName: null }); });
    return () => { alive = false; };
  }, [effectiveOrgType, effectiveOrgId]);

  // 🔴 v2.8：表单默认值=组织昵称虚拟节点 formOrgNodeKey（同步可得，无异步竞态）。
  //    兼容存量：若 parentId 仍是旧虚拟根 / 旧代理商品节点，统一同步为当前 formOrgNodeKey；
  //    用户已选的真实部门 id 与其它组织昵称节点不受影响。
  useEffect(() => {
    if (!formOpen) return;
    const cur = form.getFieldValue('parentId');
    if (cur === DEPT_ROOT.id || String(cur ?? '').startsWith(PROVIDER_AGENT_NODE_PREFIX)
      || (String(cur ?? '').startsWith(ORG_NODE_PREFIX) && cur !== formOrgNodeKey)) {
      form.setFieldValue('parentId', formOrgNodeKey);
    }
  }, [formOpen, formOrgNodeKey, form]);

  const openForm = (r?: any) => {
    setEditing(r ?? null); form.resetFields(); selectedLeaderRef.current = null;
    if (r) {
      form.setFieldsValue({
        name: r.name, status: r.status,
        // 🔴 服务商视角顶层部门（parentId=null）回显到代理商虚拟节点，与下拉层级一致
        parentId: r.parentId ?? topParentValue(),
        leader: r.leader ?? undefined, phone: r.phone ?? undefined,
        email: r.email ?? undefined, remark: r.remark ?? undefined,
      });
      // 编辑回显：若负责人命中员工候选，记住其 userId/email 供联动基线
      const hit = staffCandidates.find((c) => c.name === r.leader);
      if (hit) selectedLeaderRef.current = { userId: hit.userId, email: hit.email };
    } else {
      // 🔴 v2.3：表单已移除组织层/组织ID，归属由顶部视角（管理总台=CONSOLE/console）隐式带入，提交时注入
      form.setFieldsValue({ parentId: topParentValue(), status: 'ACTIVE' });
    }
    setFormOpen(true);
  };

  /** 负责人下拉选中：写入姓名，并按员工基础数据回填联系电话/邮箱（空值不覆盖，允许手填） */
  const onLeaderSelect = (_value: string, option: any) => {
    const c = option?.candidate as StaffCandidate | undefined;
    if (!c) return;
    selectedLeaderRef.current = { userId: c.userId, email: c.email };
    form.setFieldValue('leader', c.name);
    if (c.phone) form.setFieldValue('phone', c.phone);
    if (c.email) form.setFieldValue('email', c.email);
  };
  /** 负责人手输新值：清空 userId 基线，不触碰邮箱框 */
  const onLeaderChange = (value: string) => {
    const matched = staffCandidates.find((c) => c.name === value);
    if (!matched) selectedLeaderRef.current = null;
  };

  const submit = async () => {
    const v = await form.validateFields();
    try {
      // parentId：根节点 → null（直属虚拟根=二级部门）
      const parentId = parentValueOf(v.parentId);
      // 🔴 v2.0：表单已移除「显示排序」组件，orderNum 由后端按同级追加默认维护，不再从表单提交。
      // userId 不落库：只把 leader/phone/email/remark 提交，type 里不含 userId
      const payload = {
        name: v.name, parentId, status: v.status,
        leader: v.leader ?? null, phone: v.phone ?? null, email: v.email ?? null, remark: v.remark ?? null,
      };
      if (!editing) {
        // 🔴 v2.3：表单不再收集组织层/ID，归属取页面视角（管理总台=CONSOLE/console）或 scope 注入
        Object.assign(payload, { orgType: lockedType ?? orgType, orgId: lockedType ? scope.orgId : orgId });
      }
      if (editing) await gov(`/depts/${editing.id}`, 'patch', payload);
      else await gov('/depts', 'post', payload);
      message.success('已保存'); setFormOpen(false); await load();
    } catch (e: any) { message.error(e?.message || '保存失败'); }
  };
  const doDelete = (r: any) => Modal.confirm({
    title: `确认删除部门「${r.name}」？`,
    content: '存在子部门或成员引用时会被拒绝（防数据孤儿）。',
    onOk: async () => { try { await gov(`/depts/${r.id}`, 'delete'); message.success('已删除'); await load(); } catch (e: any) { message.error(e?.message || '删除失败'); throw e; } },
  });

  // 🔴 v2.9：可折叠树单一真源（独立模块 buildCollapsibleDeptTree）——列表与「上级部门」下拉共用同一构建逻辑。
  //  树结构：虚拟根 + children 嵌套；列表走自管控扁平化，TreeSelect 用 title/value/children。
  // 🔴 修复昵称取错：下层视角（代理商/服务商）二级节点必须用「当前组织自身昵称」formOrgName（=orgName），
  //    而不再是服务商的所属代理商 agentName（旧逻辑显示「阿依古丽…代理商」）；也与 v2.8 表单上级树完全对齐。
  //    管理总台 / 全平台保持 庆柬云 → 部门 两层（无需重复昵称层）。
  const treeRows = useMemo(() => {
    const isLowerView = effectiveOrgType === 'AGENT' || effectiveOrgType === 'PROVIDER';
    if (!isLowerView) {
      return buildCollapsibleDeptTree(rows, { rootId: DEPT_ROOT.id, rootName: DEPT_ROOT.name });
    }
    const orgRoot = buildCollapsibleDeptTree(rows, {
      rootId: formOrgNodeKey, rootName: formOrgName,
    })[0];
    // 🔴 组织昵称是虚拟节点（非库内部门）：不可编辑/启停；真实部门挂其下为三级。
    const orgDisplay = { ...orgRoot, isRoot: false, virtualOrg: true };
    return [{
      ...orgDisplay,
      key: DEPT_ROOT.id, id: DEPT_ROOT.id, name: DEPT_ROOT.name,
      title: DEPT_ROOT.name, label: DEPT_ROOT.name, value: DEPT_ROOT.id,
      isRoot: true, isLeaf: false, virtualOrg: false, ancestors: '', orderNum: 0, status: 'ACTIVE',
      children: [orgDisplay],
    }] as any[];
  }, [rows, effectiveOrgType, formOrgNodeKey, formOrgName]);
  // 🔴 v2.1：展开态优先取手动覆盖，否则套用策略（全展开 / 仅根展开显示二级）。
  //    树数据从空加载到有值时，expandKeysForTree 会自动纳入新节点，不会像旧「合并」逻辑那样遗漏。
  const orgExpandedKeys = useMemo(
    () => manualKeys ?? expandKeysForTree(treeRows, expandAll),
    [treeRows, expandAll, manualKeys],
  );
  const visibleRows = useMemo(() => flattenDeptTree(treeRows, orgExpandedKeys), [treeRows, orgExpandedKeys]);

  // 状态 Switch：部门启用/停用即时切换（根节点固定不可改）
  const doToggleStatus = async (r: any, checked: boolean) => {
    if (r.isRoot) return;
    try {
      await gov(`/depts/${r.id}`, 'patch', { status: checked ? 'ACTIVE' : 'DISABLED' });
      message.success('状态已更新'); await load();
    } catch (e: any) { message.error(e?.message || '状态更新失败'); }
  };

  const columns: any[] = [
    // 🔴 v2.1：列头开关 + chevron 均走共享工厂，组织树与全平台树口径一致
    deptNameColumn({
      expandedKeys: orgExpandedKeys, expandAll, onExpandAllChange,
      onToggle: (key) => onToggleKey(key, orgExpandedKeys),
      leafSquare: isProviderView, // 🔴 v2.6：服务商视角叶子显示小方块（参考附件截图）
    }),
    { title: '负责人', dataIndex: 'leader', width: 110, render: (v: string) => v || '—' },
    { title: '联系电话', dataIndex: 'phone', width: 130, render: (v: string) => v || '—' },
    { title: '状态', dataIndex: 'status', width: 96, render: (v: string, r: any) => (r.isRoot || r.virtualOrg)
      ? '—'
      : <Switch size="small" checked={v === 'ACTIVE'} checkedChildren="启用" unCheckedChildren="停用"
          onChange={(checked) => doToggleStatus(r, checked)} aria-label={`部门状态-${r.name}`} /> },
    { title: '创建时间', dataIndex: 'createdAt', width: 150, render: (v: any, r: any) => (r.isRoot || r.virtualOrg) ? '—' : formatDeptDate(v) },
    { title: '操作', key: 'op', width: 130, render: (_: any, r: any) => (r.isRoot || r.virtualOrg)
      ? <span style={{ color: T.ink3, fontSize: 12 }}>{r.virtualOrg ? '组织节点 · 不可编辑' : '固定根 · 不可编辑'}</span>
      : <div style={{ display: 'flex', gap: 10 }}>
          <span onClick={() => openForm(r)} style={{ color: T.accent, cursor: 'pointer', fontSize: 13 }}>编辑</span>
          <span onClick={() => doDelete(r)} style={{ color: '#c0392b', cursor: 'pointer', fontSize: 13 }}>删除</span>
        </div> },
  ];

  // 🔴 v2.8：上级部门下拉 = 三视角统一三层（需求 2026-11-26）：
  //    一级 庆柬云（固定根 / disabled 不可点选 / 默认值展示）
  //    二级 组织昵称（虚拟节点 formOrgNodeKey：总台=庆柬云、代理商=代理商昵称、服务商=服务商自己昵称；可选）
  //    三级 真实部门（用户创建，可选；编辑时剔除自身及子孙防环）
  //  真实部门仍以 formOrgNodeKey 为 rootId 构建（parentId=null 的部门挂到二级节点下）。
  const parentTreeData = useMemo(() => {
    // 二级组织昵称节点为树根构建真实部门子树（防环 excludeId 透传）
    const orgTree = buildCollapsibleDeptTree(rows, {
      rootId: formOrgNodeKey, rootName: formOrgName, excludeId: editing?.id,
    })[0];
    const orgNode: any = {
      ...orgTree,
      key: formOrgNodeKey, id: formOrgNodeKey, name: formOrgName,
      title: formOrgName, label: formOrgName, value: formOrgNodeKey,
      isRoot: false, virtualOrg: true,
    };
    // 一级平台根：disabled 不可点选，仅作固定展示 + 默认回退兜底
    return [{
      key: DEPT_ROOT.id, id: DEPT_ROOT.id, name: DEPT_ROOT.name,
      title: DEPT_ROOT.name, label: DEPT_ROOT.name, value: DEPT_ROOT.id,
      isRoot: true, isLeaf: false, disabled: true, virtualAgent: false,
      ancestors: '', orderNum: 0, status: 'ACTIVE',
      children: [orgNode],
    }] as any[];
  }, [rows, editing, formOrgNodeKey, formOrgName]);

  // 🔴 v2.3：负责人候选只覆盖管理总台入团用户（CONSOLE/console），不再混入代理商/服务商人员；
  //    新建态与编辑态共用同一份候选，label 无需再带组织标注区分同名。
  const leaderOptions = useMemo(() => staffCandidates.map((c) => ({
    value: c.name,
    label: `${c.name}${c.email ? ` · ${c.email}` : ''}`,
    candidate: c,
  })), [staffCandidates]);

  // 🔴 v2.0：联系电话组合框下拉候选 = 已加入团队员工手机号（OrgStaff.phone），去重去空。
  const phoneOptions = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ value: string; label: string }> = [];
    for (const c of staffCandidates) {
      const p = (c.phone ?? '').trim();
      if (!p || seen.has(p)) continue;
      seen.add(p);
      out.push({ value: p, label: p });
    }
    return out;
  }, [staffCandidates]);

  // 🔴 v2.3：部门邮箱组合框候选 = 负责人（用户）基础数据里的邮箱，去重去空；仍可自行填写新邮箱
  const emailOptions = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ value: string; label: string }> = [];
    for (const c of staffCandidates) {
      const e = (c.email ?? '').trim();
      if (!e || seen.has(e)) continue;
      seen.add(e);
      out.push({ value: e, label: `${e}（${c.name}）` });
    }
    return out;
  }, [staffCandidates]);

  // 负责人候选范围提示：总台固定「只覆盖管理总台员工」，下层保持本组织口径
  const scopeHint = staffScopeHint(lockedType, lockedType ? ORG_LABEL[lockedType] : undefined);

  return (
    <>
      {/* 🔴 v2.6：下层「本组织内部部门树…」说明文案去掉（总台保留原有口径） */}
      <PageHead title="部门管理" sub={lockedType ? undefined : '组织内部部门树（与行政辖区隔离）· 支撑「本部门 / 本部门及以下」数据范围'} chip={scope.chip ?? '管理总台 · 平台设置'}
        extra={viewMode === 'PLATFORM' ? undefined : <Button type="primary" onClick={() => openForm()}>新建部门</Button>} />
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        {/* 🔴 v2.2：原四单选收敛为「管理总台 / 全平台」两个互斥按钮；样式对齐角色管理顶部按钮组 */}
        {!lockedType && (
          <Radio.Group value={viewMode === 'PLATFORM' ? 'PLATFORM' : 'CONSOLE'} onChange={(e) => changeView(e.target.value)} optionType="button" buttonStyle="solid" aria-label="部门管理视角">
            <Radio.Button value="CONSOLE">管理总台</Radio.Button>
            <Radio.Button value="PLATFORM">全平台</Radio.Button>
          </Radio.Group>
        )}
        {/* 🔴 v2.6：部门计数移入「部门树」板块标题右侧，顶部仅保留全平台视角说明 */}
        {viewMode === 'PLATFORM' && (
          <span style={{ color: T.ink3, fontSize: 12 }}>
            平台级只读总览：庆柬云 → 省全名 → 州/地区（地级市为城市名·代理商名）→ 城市名·代理商名 → 辖区名·服务商名（未绑定归「其他」）
          </span>
        )}
        {/* 全平台视角右侧关键词检索：代理商 / 服务商 / 手机号 */}
        {!lockedType && viewMode === 'PLATFORM' && (
          <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 8 }}>
            <Input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onPressEnter={doSearch}
              allowClear
              onClear={clearPlatformSearch}
              placeholder="代理商 / 服务商 / 手机号 ..."
              style={{ width: 240 }}
              aria-label="全平台内容搜索"
            />
            <Button onClick={doSearch}>搜索</Button>
          </span>
        )}
      </div>
      {viewMode === 'PLATFORM' ? (
        <Panel title="全平台部门树">
          <div style={{ color: T.ink3, fontSize: 12, marginBottom: 8 }}>
            一级「庆柬云」→ 二级「省全名」→ 三级「自治州名 / 地区名」（地级市直接显示「城市名·代理商名」）→ 四级「城市名·代理商名」→ 五级「辖区名·服务商名」；同州服务商归入其代理商节点，未绑定记录归「其他」。列头开关可一键展开全部或折叠至二级；点击箭头仍可单独折叠。
          </div>
          <PlatformDeptTree
            expandAll={expandAll} manualKeys={manualKeys}
            onToggle={onToggleKey} onExpandAllChange={onExpandAllChange}
            keyword={appliedKeyword} reloadToken={reloadToken}
          />
        </Panel>
      ) : (
        // 🔴 v2.3：管理总台视角板块名由「部门树」改为「总台部门树」；下层工作台沿用原名
        // 🔴 v2.6：计数移到标题右侧；删除标题下方操作说明（参考附件截图）
        <Panel title={
          <span>
            {viewMode === 'CONSOLE' ? '总台部门树' : '部门树'}
            <span style={{ marginLeft: 12, color: T.ink3, fontWeight: 400, fontSize: 12 }}>共 {rows.length} 个部门（不含平台根）</span>
          </span>
        }>
          <DataTable<any>
            rowKey="key"
            dataSource={visibleRows}
            loading={loading}
            scroll={{ x: 900 }}
            columns={columns}
          />
        </Panel>
      )}
      <Drawer title={editing ? '编辑部门' : '新建部门'} open={formOpen} onClose={() => setFormOpen(false)} width={480} destroyOnClose>
        <Form form={form} layout="vertical" onFinish={submit}>
          {/* 🔴 v2.8：上级部门统一三层树（庆柬云→组织昵称→部门），switcherIcon 复用 chevron 模块 */}
          <Form.Item name="parentId" label={DEPT_LABELS.parentId()}
            extra={`根节点「${DEPT_ROOT.name}」为平台固定根（不可选）；新建部门默认挂在「${formOrgName}」下`}
            rules={[{ required: true, message: '请选择上级部门' }]}>
            <TreeSelect treeData={parentTreeData} switcherIcon={deptSwitcherIcon} placeholder="请选择上级部门" treeDefaultExpandAll style={{ width: '100%' }} />
          </Form.Item>
          {/* 🔴 v2.3：表单不再收集「组织层 / 组织ID」；归属由顶部视角隐式带入（管理总台=CONSOLE/console） */}
          <Form.Item name="name" label={DEPT_LABELS.name()} rules={DEPT_RULES.name}><Input placeholder="请输入部门名称" /></Form.Item>
          {/* 🔴 v2.0：负责人 / 联系电话改为「输入框 + 下拉列表」组合框，候选来自已入团员工姓名与手机号 */}
          <Form.Item name="leader" label={DEPT_LABELS.leader()}
            extra={isProviderView ? '候选人来自本服务商「员工管理」的员工，列表为空时可手工输入' : scopeHint}
            rules={DEPT_RULES.leader}>
            <AutoComplete options={leaderOptions} onSelect={onLeaderSelect} onChange={onLeaderChange}
              filterOption={(input, option) => String(option?.value ?? '').toLowerCase().includes(input.toLowerCase())}
              allowClear placeholder="输入或选择负责人姓名" />
          </Form.Item>
          <Form.Item name="phone" label={DEPT_LABELS.phone()}
            extra={isProviderView ? '选择负责人后自动回填，也可手工输入' : undefined} rules={DEPT_RULES.phone}>
            <AutoComplete options={phoneOptions}
              filterOption={(input, option) => String(option?.value ?? '').includes(input)}
              allowClear placeholder="输入或选择员工联系电话" />
          </Form.Item>
          {/* 🔴 v2.3：部门邮箱改「输入框 + 下拉列表」组合框，候选来自负责人（用户）基础数据，也可自填新邮箱 */}
          <Form.Item name="email" label={DEPT_LABELS.email()}
            extra={isProviderView ? '选择负责人后自动回填其邮箱，也可手工输入' : '候选来自负责人邮箱，也可自行填写新邮箱'}
            rules={DEPT_RULES.email}>
            <AutoComplete options={emailOptions}
              filterOption={(input, option) => String(option?.value ?? '').toLowerCase().includes(input.toLowerCase())}
              allowClear placeholder="输入或选择部门邮箱" />
          </Form.Item>
          {/* 🔴 v2.0：状态下拉改左右滑块，左侧「停用」、右侧「启用」（与列表口径一致） */}
          <Form.Item name="status" label={DEPT_LABELS.status()}
            getValueProps={(v) => ({ checked: v !== 'DISABLED' })}
            normalize={(checked: boolean) => (checked ? 'ACTIVE' : 'DISABLED')}>
            <Switch checkedChildren="启用" unCheckedChildren="停用" aria-label="部门状态" />
          </Form.Item>
          <Form.Item name="remark" label={DEPT_LABELS.remark()} rules={DEPT_RULES.remark}>
            <LongTextArea rows={2} maxLength={500} aiScene="note" placeholder="填写部门备注，可使用 AI 润色" />
          </Form.Item>
          <Button type="primary" htmlType="submit" block>保存</Button>
        </Form>
      </Drawer>
    </>
  );
}

/* ══════════════════════ 三端分层嵌入包装（v1.2）══════════════════════
 * 代理 / 服务商工作台挂载同一组页面组件，仅注入不同的 GovernanceScope。
 * orgId 从登录身份推导（legacy 拥有者=自身 id；成员=activeContext.orgId），
 * 服务端仍按 JWT 复核，前端推导仅用于查询参数与展示。
 */
type StoredIdentity = {
  id?: string;
  role?: string;
  activeContext?: { orgType?: string; orgId?: string } | null;
};

function useOrgScope(layer: 'AGENT' | 'PROVIDER'): GovernanceScope {
  const { objectScope, view } = useLayer();
  return useMemo(() => {
    const u = (getStoredUser<StoredIdentity>() ?? {}) as StoredIdentity;
    const layerKey = layer === 'AGENT' ? 'agent' : 'provider';
    // 🔴 超管视察下层视角：orgId 必须取当前视角选中的「被视察对象」，不能回退到 ADMIN 自身 id。
    //    否则部门列表 / org-context 昵称都落到总台账号（dev_admin_001 → "超级管理员"）。
    //    objectScope 与视角槽位隔离，只有当前视角确实选中了对应层对象才生效。
    const inspected = u.role === 'ADMIN' && view === layerKey && objectScope?.type === layerKey
      ? objectScope.id
      : undefined;
    // 成员优先用活动上下文的组织；拥有者（AGENT/SERVICE_PROVIDER）orgId = 自身 id
    const ctx = u.activeContext;
    const ctxMatch = ctx?.orgType === layer ? ctx.orgId : undefined;
    const orgId = inspected ?? ctxMatch ?? u.id ?? '';
    const chip = layer === 'AGENT' ? '代理商工作台 · 团队治理' : '服务商工作台 · 团队治理';
    return { orgType: layer, orgId, chip };
  }, [layer, objectScope?.type, objectScope?.id, view]);
}

/** 岗位字典 · 代理商：平台标准岗位只读，但可新建本层（AGENT）岗位（v1.4 分层新建） */
export function AgentPostsPage() {
  const scope = useOrgScope('AGENT');
  return <OrgPostsPage scope={{ ...scope, readOnly: true }} createLayer="AGENT" />;
}
/** 岗位字典 · 服务商：平台标准岗位只读，但可新建本层（PROVIDER/SP）岗位（v1.4 分层新建） */
export function ProviderPostsPage() {
  const scope = useOrgScope('PROVIDER');
  return <OrgPostsPage scope={{ ...scope, readOnly: true }} createLayer="PROVIDER" />;
}
/** 角色模板 · 代理商组织级 */
export function AgentRoleTemplatesPage() {
  const scope = useOrgScope('AGENT');
  return <RoleTemplatesPage scope={scope} />;
}
/** 角色模板 · 服务商组织级 */
export function ProviderRoleTemplatesPage() {
  const scope = useOrgScope('PROVIDER');
  return <RoleTemplatesPage scope={scope} />;
}
/** 组织部门 · 代理商组织级 */
export function AgentOrgDeptsPage() {
  const scope = useOrgScope('AGENT');
  return <OrgDeptsPage scope={scope} />;
}
/** 组织部门 · 服务商组织级 */
export function ProviderOrgDeptsPage() {
  const scope = useOrgScope('PROVIDER');
  return <OrgDeptsPage scope={scope} />;
}

/** 组织级操作日志（只读）：治理动作审计，按本组织实体归属收窄（服务端保证） */
export function OrgAuditLogPage({ scope = PLATFORM_SCOPE }: { scope?: GovernanceScope } = {}) {
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (scope.orgType !== 'ALL') qs.set('orgType', scope.orgType);
      if (scope.orgId) qs.set('orgId', scope.orgId);
      const data: any = await gov(`/audit-logs?${qs.toString()}`);
      const items = Array.isArray(data) ? data : [];
      const seen = new Set<string>();
      setRows(items.filter((x: any) => { if (seen.has(x.id)) return false; seen.add(x.id); return true; }));
    } catch (e: any) { message.error(e?.message || '操作日志加载失败'); }
    finally { setLoading(false); }
  }, [scope.orgType, scope.orgId]);
  useEffect(() => { load(); }, [load]);

  const columns: any[] = [
    { title: '操作时间', dataIndex: 'createdAt', width: 168, render: (v: string) => v ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : '—' },
    { title: '操作人', dataIndex: 'actorId', width: 150, render: (v: string) => <span style={{ fontFamily: 'monospace', fontSize: 12 }}>{v || '—'}</span> },
    { title: '动作', dataIndex: 'action', width: 180, render: (v: string) => <span style={{ color: T.ink1, fontWeight: 600 }}>{v || '—'}</span> },
    { title: '目标类型', dataIndex: 'targetType', width: 140 },
    { title: '目标ID', dataIndex: 'targetId', width: 160, ellipsis: true, render: (v: string) => <span style={{ fontFamily: 'monospace', fontSize: 12 }}>{v || '—'}</span> },
    { title: '理由', dataIndex: 'reason', ellipsis: true, render: (v: string | null) => v ? <span style={{ color: T.ink2 }}>{v}</span> : <span style={{ color: T.ink3 }}>—</span> },
  ];
  return (
    <>
      <PageHead title="操作日志" sub="本组织治理动作留痕（角色模板 / 组织部门 / 成员授权）· 只读" chip={scope.chip ?? '管理总台 · 平台设置'} />
      <Panel title="操作日志">
        <DataTable<any> rowKey="id" dataSource={rows} loading={loading} scroll={{ x: 980 }} columns={columns} />
      </Panel>
    </>
  );
}

/** 操作日志 · 代理 / 服务商组织级只读 */
export function AgentAuditLogPage() {
  const scope = useOrgScope('AGENT');
  return <OrgAuditLogPage scope={scope} />;
}
export function ProviderAuditLogPage() {
  const scope = useOrgScope('PROVIDER');
  return <OrgAuditLogPage scope={scope} />;
}

