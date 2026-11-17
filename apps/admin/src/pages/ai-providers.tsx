import { useEffect, useMemo, useState } from 'react';
import {
  App,
  AutoComplete,
  Button,
  Drawer,
  Form,
  Input,
  InputNumber,
  Popconfirm,
  Select,
  Slider,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PageHead } from '../components/ui/PageHead';
import { Panel } from '../components/ui/Panel';
import { T } from '../config/theme';
import { t } from '../i18n/t';
import { API_URL, authHeaders, clearSession, jsonHeaders } from '../utility';
import { useAiPolishContext, broadcastAiConfigChange } from '@h5design/long-text';
import { LongTextArea } from '../components/ui/LongTextArea';

type VendorKey = 'openai' | 'google' | 'claude' | 'ollama' | 'ccswitch' | 'custom';
type AiTone = 'formal' | 'concise' | 'warm' | 'polite';

interface ProviderVO {
  id: string;
  name: string;
  vendor: VendorKey;
  vendorLabel: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  isDefault: boolean;
  extra?: { temperature?: number } | null;
  createdAt: string;
  updatedAt: string;
}

interface RoleVO {
  id: string;
  key: string;
  name: string;
  scene: string;
  persona: string;
  defaultTone: AiTone;
  constraints?: string | null;
  enabled: boolean;
  priority: number;
}

const VENDOR_OPTIONS: { value: VendorKey; label: string; defaultBaseUrl: string; color: string }[] = [
  { value: 'openai', label: 'OpenAI', defaultBaseUrl: 'https://api.openai.com/v1', color: '#10a37f' },
  { value: 'google', label: 'Google (Gemini)', defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', color: '#4285f4' },
  { value: 'claude', label: 'Claude (Anthropic)', defaultBaseUrl: 'https://api.anthropic.com/v1', color: '#d97757' },
  { value: 'ollama', label: 'Ollama (本地)', defaultBaseUrl: 'http://localhost:11434/v1', color: '#606c38' },
  { value: 'ccswitch', label: 'cc-switch (中转)', defaultBaseUrl: '', color: '#7c3aed' },
  { value: 'custom', label: '自定义 (OpenAI 兼容)', defaultBaseUrl: '', color: '#0891b2' },
];

const TONE_OPTIONS: { value: AiTone; label: string }[] = [
  { value: 'formal', label: t('admin:aiProvider.toneFormal', '正式书面') },
  { value: 'concise', label: t('admin:aiProvider.toneConcise', '精炼扼要') },
  { value: 'warm', label: t('admin:aiProvider.toneWarm', '温和有礼') },
  { value: 'polite', label: t('admin:aiProvider.tonePolite', '谦恭得体') },
];

// ───────────────────────── API 封装（绝对 API_URL + Bearer，admin Vite 不代理 /api） ─────────────────────────
async function apiGet<T>(path: string): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, { headers: authHeaders() });
  if (res.status === 401) {
    clearSession();
    throw new Error(t('admin:aiProvider.unauthorized', '登录状态已失效，请重新登录'));
  }
  if (!res.ok) throw new Error(t('admin:aiProvider.reqFailed', { status: res.status }));
  return res.json() as Promise<T>;
}

async function apiSend<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: jsonHeaders(),
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    clearSession();
    throw new Error(t('admin:aiProvider.unauthorized', '登录状态已失效，请重新登录'));
  }
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(j?.message || t('admin:aiProvider.reqFailed', { status: res.status }));
  }
  const txt = await res.text();
  return (txt ? JSON.parse(txt) : null) as T;
}

const vendorColor = (v: string) => VENDOR_OPTIONS.find((o) => o.value === v)?.color ?? T.ink3;
const vendorLabel = (v: string) => VENDOR_OPTIONS.find((o) => o.value === v)?.label ?? v;

export const AiProvidersPage = () => {
  const { message } = App.useApp();
  // 保存后同步全局 Context（globalEnabled / 渲染角色），使各处长文本框的 AI 按钮即时生效（规范 §5.4）
  const aiCtx = useAiPolishContext();
  const [providers, setProviders] = useState<ProviderVO[]>([]);
  const [roles, setRoles] = useState<RoleVO[]>([]);
  const [loading, setLoading] = useState(false);
  const [testStatus, setTestStatus] = useState<Record<string, 'ok' | 'fail' | 'untested'>>({});
  const [provTestState, setProvTestState] = useState<'ok' | 'fail' | null>(null);
  // 🔴 启用滑块：正在切换的记录 id（用于 Switch loading，避免重复点击）
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // provider drawer
  const [provDrawer, setProvDrawer] = useState<{ open: boolean; editing?: ProviderVO }>({ open: false });
  const [provForm] = Form.useForm();
  const [provTesting, setProvTesting] = useState(false);
  const [provTestMsg, setProvTestMsg] = useState<string>('');
  // 「获取模型」：动态拉取当前接入的可用模型，填充「模型名」下拉（人工输入仍可用）
  const [modelOptions, setModelOptions] = useState<{ value: string; label: string }[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsTip, setModelsTip] = useState<string>('');

  // role drawer
  const [roleDrawer, setRoleDrawer] = useState<{ open: boolean; editing?: RoleVO }>({ open: false });
  const [roleForm] = Form.useForm();

  const loadAll = async () => {
    setLoading(true);
    try {
      const [ps, rs] = await Promise.all([
        apiGet<ProviderVO[]>('/admin/ai-providers'),
        apiGet<RoleVO[]>('/admin/ai-roles'),
      ]);
      setProviders(ps);
      setRoles(rs);
      // 广播变更：重新拉取 /api/ai/config 与 /api/ai/roles，令全局 AI 按钮/角色解析即时更新（规范 §5.4）
      void aiCtx.refresh();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  // ───────────── 模型接入 ─────────────
  const openProvCreate = () => {
    setProvTestMsg('');
    setModelOptions([]);
    setModelsTip('');
    provForm.resetFields();
    provForm.setFieldsValue({ vendor: 'openai', isDefault: false, temperature: 0.3 });
    setProvDrawer({ open: true });
  };
  const openProvEdit = (row: ProviderVO) => {
    setProvTestMsg('');
    // 编辑态把当前模型名作为初始选项，避免「已有值却不在下拉里」的观感
    setModelOptions(row.model ? [{ value: row.model, label: row.model }] : []);
    setModelsTip('');
    provForm.setFieldsValue({
      name: row.name,
      vendor: row.vendor,
      baseUrl: row.baseUrl,
      apiKey: '',
      model: row.model,
      isDefault: row.isDefault,
      temperature: row.extra?.temperature ?? 0.3,
    });
    setProvDrawer({ open: true, editing: row });
  };

  /** 「获取模型」：按当前填写的接入信息拉取可用模型（编辑态且未重填 Key 时走已落库配置） */
  const handleFetchModels = async () => {
    const v = provForm.getFieldsValue();
    if (!v.baseUrl) {
      message.warning(t('admin:aiProvider.needBaseUrl', '请先填写接口地址'));
      return;
    }
    setModelsLoading(true);
    setModelsTip('');
    try {
      let list: string[] = [];
      if (provDrawer.editing && !v.apiKey) {
        const r = await apiGet<{ models: string[] }>(`/admin/ai-providers/${provDrawer.editing.id}/models`);
        list = r?.models ?? [];
      } else {
        const r = await apiSend<{ models: string[] }>('POST', '/admin/ai-providers/models', {
          vendor: v.vendor,
          baseUrl: v.baseUrl,
          apiKey: v.apiKey || undefined,
        });
        list = r?.models ?? [];
      }
      setModelOptions(list.map((m) => ({ value: m, label: m })));
      if (list.length === 0) {
        setModelsTip(t('admin:aiProvider.modelsEmpty', '该接入未返回任何模型，请确认服务是否已拉取模型（如 ollama pull）'));
        message.warning(t('admin:aiProvider.modelsEmptyShort', '未获取到模型列表'));
        return;
      }
      // 手填值不在列表里 → 不覆盖；为空则自动选中第一个，减少一次点击
      if (!provForm.getFieldValue('model')) provForm.setFieldValue('model', list[0]);
      setModelsTip(t('admin:aiProvider.modelsOk', { count: list.length, defaultValue: '已获取 {{count}} 个模型' }));
      message.success(t('admin:aiProvider.modelsOk', { count: list.length, defaultValue: '已获取 {{count}} 个模型' }));
    } catch (e) {
      const msg = (e as Error).message;
      setModelsTip(msg);
      message.error(msg);
    } finally {
      setModelsLoading(false);
    }
  };

  const onVendorChange = (v: VendorKey) => {
    const def = VENDOR_OPTIONS.find((o) => o.value === v)?.defaultBaseUrl;
    if (def && !provForm.getFieldValue('baseUrl')) provForm.setFieldValue('baseUrl', def);
  };

  const handleProvTest = async (payload: object) => {
    setProvTesting(true);
    setProvTestMsg('');
    setProvTestState(null);
    try {
      const r = await apiSend<{
        ok: boolean;
        latencyMs?: number;
        model?: string;
        sample?: string;
        note?: string;
        error?: string;
      }>('POST', '/admin/ai-providers/test', payload);
      if (r.ok) {
        setProvTestState('ok');
        // 思考型模型可能只有思考内容、无正文：把 note 一并展示，避免「连上了却看不到证据」
        const base = t('admin:aiProvider.testOk', { latencyMs: r.latencyMs ?? 0, model: r.model ?? '' });
        setProvTestMsg(r.note ? `${base} · ${r.note}` : base);
      } else {
        setProvTestState('fail');
        setProvTestMsg(t('admin:aiProvider.testFail', { error: r.error ?? '' }));
      }
    } catch (e) {
      setProvTestState('fail');
      setProvTestMsg((e as Error).message);
    } finally {
      setProvTesting(false);
    }
  };

  const handleProvSave = async () => {
    const v = await provForm.validateFields();
    const dto = {
      name: v.name,
      vendor: v.vendor,
      baseUrl: v.baseUrl,
      model: v.model,
      isDefault: !!v.isDefault,
      extra: { temperature: Number(v.temperature ?? 0.3) },
    };
    // 仅当填写了密钥才传递（编辑时留空=不覆盖）
    if (v.apiKey) (dto as Record<string, unknown>).apiKey = v.apiKey;
    try {
      if (provDrawer.editing) {
        await apiSend('PATCH', `/admin/ai-providers/${provDrawer.editing.id}`, dto);
        message.success(t('admin:aiProvider.updated', '已更新'));
      } else {
        await apiSend('POST', '/admin/ai-providers', dto);
        message.success(t('admin:aiProvider.created', '已创建'));
      }
      setProvDrawer({ open: false });
      broadcastAiConfigChange(); // 通知其他已打开页面刷新润色按钮可见性
      await loadAll();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const handleProvDelete = async (id: string) => {
    try {
      await apiSend('DELETE', `/admin/ai-providers/${id}`);
      message.success(t('admin:aiProvider.deleted', '已删除'));
      broadcastAiConfigChange(); // 删除默认项后 globalEnabled 可能变化
      await loadAll();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  /**
   * 🔴 启用滑块双向切换：
   *  - 打开（isDefault=true）：后端事务先把其余记录全部置 false ⇒ 同一时间仅一条启用（互斥）；
   *  - 关闭（isDefault=false）：仅置自身 false，允许全部关闭；
   *  - loadAll() 内含 aiCtx.refresh() ⇒ 全平台长文本框润色按钮随 globalEnabled 即时显示/隐藏。
   */
  const handleToggleEnable = async (row: ProviderVO, checked: boolean) => {
    if (togglingId) return;
    setTogglingId(row.id);
    try {
      await apiSend('PATCH', `/admin/ai-providers/${row.id}`, { isDefault: checked });
      message.success(
        checked
          ? t('admin:aiProvider.enableOn', '已启用该接入')
          : t('admin:aiProvider.enableOff', '已停用该接入'),
      );
      broadcastAiConfigChange(); // 通知其他已打开页面：润色按钮可见性随启用状态同步
      await loadAll();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setTogglingId(null);
    }
  };

  const handleTestSaved = async (row: ProviderVO) => {
    try {
      const r = await apiSend<{ ok: boolean; latencyMs?: number; error?: string }>(
        'POST',
        `/admin/ai-providers/${row.id}/test`,
      );
      setTestStatus((s) => ({ ...s, [row.id]: r.ok ? 'ok' : 'fail' }));
      message[r.ok ? 'success' : 'error'](
        r.ok ? t('admin:aiProvider.testOk', { latencyMs: r.latencyMs ?? 0, model: '' }) : t('admin:aiProvider.testFail', { error: r.error ?? '' }),
      );
    } catch (e) {
      setTestStatus((s) => ({ ...s, [row.id]: 'fail' }));
      message.error((e as Error).message);
    }
  };

  // ───────────── 渲染角色设置 ─────────────
  const openRoleCreate = () => {
    roleForm.resetFields();
    roleForm.setFieldsValue({ enabled: true, defaultTone: 'formal', priority: 0 });
    setRoleDrawer({ open: true });
  };
  const openRoleEdit = (row: RoleVO) => {
    roleForm.setFieldsValue({
      key: row.key,
      name: row.name,
      scene: row.scene,
      persona: row.persona,
      defaultTone: row.defaultTone,
      constraints: row.constraints ?? '',
      enabled: row.enabled,
      priority: row.priority,
    });
    setRoleDrawer({ open: true, editing: row });
  };

  const handleRoleSave = async () => {
    const v = await roleForm.validateFields();
    const dto = {
      key: v.key,
      name: v.name,
      scene: v.scene,
      persona: v.persona,
      defaultTone: v.defaultTone,
      constraints: v.constraints || null,
      enabled: !!v.enabled,
      priority: Number(v.priority ?? 0),
    };
    try {
      if (roleDrawer.editing) {
        await apiSend('PATCH', `/admin/ai-roles/${roleDrawer.editing.id}`, dto);
        message.success(t('admin:aiRole.updated', '已更新'));
      } else {
        await apiSend('POST', '/admin/ai-roles', dto);
        message.success(t('admin:aiRole.created', '已创建'));
      }
      setRoleDrawer({ open: false });
      await loadAll();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const handleRoleDelete = async (id: string) => {
    try {
      await apiSend('DELETE', `/admin/ai-roles/${id}`);
      message.success(t('admin:aiRole.deleted', '已删除'));
      await loadAll();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const providerColumns: ColumnsType<ProviderVO> = [
    { title: t('admin:aiProvider.colName', '名称'), dataIndex: 'name', width: 160, render: (v: string) => <b>{v}</b> },
    {
      title: t('admin:aiProvider.colVendor', '厂商'),
      dataIndex: 'vendor',
      width: 150,
      render: (v: string) => <Tag color={vendorColor(v)}>{vendorLabel(v)}</Tag>,
    },
    { title: t('admin:aiProvider.colModel', '模型'), dataIndex: 'model', width: 160 },
    {
      title: t('admin:aiProvider.colEnabled', '启用'),
      dataIndex: 'isDefault',
      width: 80,
      render: (b: boolean) => (b ? <Tag color="success">{t('common.on', '开')}</Tag> : <Tag>{t('common.off', '关')}</Tag>),
    },
    {
      title: t('admin:aiProvider.colStatus', '状态'),
      key: 'status',
      width: 110,
      render: (_: unknown, row: ProviderVO) => {
        const s = testStatus[row.id] ?? 'untested';
        if (s === 'ok') return <Tag color="success">{t('admin:aiProvider.stOk', '已连通')}</Tag>;
        if (s === 'fail') return <Tag color="error">{t('admin:aiProvider.stFail', '异常')}</Tag>;
        return <Tag>{t('admin:aiProvider.stUntested', '未测试')}</Tag>;
      },
    },
    {
      title: t('admin:aiProvider.colActions', '操作'),
      key: 'actions',
      render: (_: unknown, row: ProviderVO) => (
        <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <a onClick={() => handleTestSaved(row)}>{t('admin:aiProvider.test', '测试')}</a>
          <a onClick={() => openProvEdit(row)}>{t('common.edit', '编辑')}</a>
          <Popconfirm title={t('admin:aiProvider.confirmDelete', '确认删除该接入？')} onConfirm={() => handleProvDelete(row.id)}>
            <a style={{ color: T.down }}>{t('common.delete', '删除')}</a>
          </Popconfirm>
          {/* 🔴 末端启用滑块：同一时间仅一条可开，可全部关闭；关闭全部⇒全平台润色按钮隐藏 */}
          <Switch
            size="small"
            checked={!!row.isDefault}
            loading={togglingId === row.id}
            onChange={(checked) => handleToggleEnable(row, checked)}
            checkedChildren={t('common.on', '开')}
            unCheckedChildren={t('common.off', '关')}
            aria-label={t('admin:aiProvider.switchAria', '启用或停用该模型接入')}
            data-testid={`provider-enable-${row.id}`}
          />
        </span>
      ),
    },
  ];

  const roleColumns: ColumnsType<RoleVO> = [
    { title: t('admin:aiRole.colKey', '场景键'), dataIndex: 'key', width: 150, render: (v: string) => <code>{v}</code> },
    { title: t('admin:aiRole.colName', '角色名'), dataIndex: 'name', width: 160, render: (v: string) => <b>{v}</b> },
    {
      title: t('admin:aiRole.colTone', '默认语气'),
      dataIndex: 'defaultTone',
      width: 110,
      render: (v: AiTone) => TONE_OPTIONS.find((o) => o.value === v)?.label ?? v,
    },
    {
      title: t('admin:aiRole.colConstraints', '约束'),
      dataIndex: 'constraints',
      render: (v?: string) => <span style={{ color: T.ink3 }}>{v || '-'}</span>,
    },
    {
      title: t('admin:aiRole.colEnabled', '启用'),
      dataIndex: 'enabled',
      width: 80,
      render: (b: boolean) => (b ? <Tag color="success">{t('common.on', '开')}</Tag> : <Tag>{t('common.off', '关')}</Tag>),
    },
    { title: t('admin:aiRole.colPriority', '优先级'), dataIndex: 'priority', width: 80 },
    {
      title: t('admin:aiRole.colActions', '操作'),
      key: 'actions',
      render: (_: unknown, row: RoleVO) => (
        <span style={{ display: 'flex', gap: 8 }}>
          <a onClick={() => openRoleEdit(row)}>{t('common.edit', '编辑')}</a>
          <Popconfirm title={t('admin:aiRole.confirmDelete', '确认删除该角色？')} onConfirm={() => handleRoleDelete(row.id)}>
            <a style={{ color: T.down }}>{t('common.delete', '删除')}</a>
          </Popconfirm>
        </span>
      ),
    },
  ];

  const providerTab = useMemo(
    () => (
      <Panel
        title={t('admin:aiProvider.list', '模型接入')}
        hint={
          <Button type="primary" size="small" onClick={openProvCreate}>
            {t('admin:aiProvider.add', '新增接入')}
          </Button>
        }
      >
        <Table<ProviderVO>
          rowKey="id"
          loading={loading}
          dataSource={providers}
          columns={providerColumns}
          pagination={false}
          locale={{ emptyText: t('admin:aiProvider.empty', '尚未配置任何模型接入，点击「新增接入」开始。') }}
        />
      </Panel>
    ),
    [providers, loading, testStatus, togglingId],
  );

  const roleTab = useMemo(
    () => (
      <Panel
        title={t('admin:aiRole.list', '渲染角色设置')}
        hint={
          <Button type="primary" size="small" onClick={openRoleCreate}>
            {t('admin:aiRole.add', '新增角色')}
          </Button>
        }
      >
        <Table<RoleVO>
          rowKey="id"
          loading={loading}
          dataSource={roles}
          columns={roleColumns}
          pagination={false}
          locale={{ emptyText: t('admin:aiRole.empty', '尚未配置任何渲染角色，点击「新增角色」开始。') }}
        />
      </Panel>
    ),
    [roles, loading],
  );

  return (
    <>
      <PageHead
        title={t('admin:aiProvider.title', 'AI接入')}
        sub={t('admin:aiProvider.sub', '配置大模型接入与渲染角色，供全平台长文本框 AI 润色使用')}
        chip="总台 · 平台设置"
      />
      <Tabs
        defaultActiveKey="providers"
        items={[
          { key: 'providers', label: t('admin:aiProvider.tabProviders', '模型接入'), children: providerTab },
          { key: 'roles', label: t('admin:aiRole.tabRoles', '渲染角色设置'), children: roleTab },
        ]}
      />

      {/* 模型接入抽屉 */}
      <Drawer
        title={provDrawer.editing ? t('admin:aiProvider.editTitle', '编辑接入') : t('admin:aiProvider.createTitle', '新增接入')}
        open={provDrawer.open}
        width={520}
        onClose={() => setProvDrawer({ open: false })}
        extra={
          <Space>
            <Button onClick={() => {
              const v = provForm.getFieldsValue();
              void handleProvTest({
                vendor: v.vendor,
                baseUrl: v.baseUrl,
                apiKey: v.apiKey || undefined,
                model: v.model,
                extra: { temperature: Number(v.temperature ?? 0.3) },
              });
            }} loading={provTesting}>
              {t('admin:aiProvider.test', '测试连接')}
            </Button>
            <Button type="primary" onClick={handleProvSave}>
              {t('common.save', '保存')}
            </Button>
          </Space>
        }
      >
        <Form form={provForm} layout="vertical">
          <Form.Item name="name" label={t('admin:aiProvider.fName', '名称')} rules={[{ required: true }]}>
            <Input placeholder={t('admin:aiProvider.fNamePh', '如：生产-OpenAI')} />
          </Form.Item>
          <Form.Item name="vendor" label={t('admin:aiProvider.fVendor', '厂商')} rules={[{ required: true }]}>
            <Select options={VENDOR_OPTIONS.map((o) => ({ value: o.value, label: o.label }))} onChange={onVendorChange} />
          </Form.Item>
          <Form.Item name="baseUrl" label={t('admin:aiProvider.fBaseUrl', '接口地址')} rules={[{ required: true }]}>
            <Input placeholder="https://.../v1" />
          </Form.Item>
          <Form.Item
            name="apiKey"
            label={t('admin:aiProvider.fApiKey', 'API Key')}
            extra={provDrawer.editing ? t('admin:aiProvider.fApiKeyHint', '留空表示不修改') : ''}
          >
            <Input.Password placeholder={t('admin:aiProvider.fApiKeyPh', '留空表示不填（本地/中转可空）')} />
          </Form.Item>
          {/* 模型名：可人工输入 + 下拉选择，「获取模型」从当前接入动态拉取列表 */}
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <Form.Item
              name="model"
              label={t('admin:aiProvider.fModel', '模型名')}
              rules={[{ required: true, message: t('admin:aiProvider.fModelRequired', '请选择或输入模型名') }]}
              style={{ flex: 1, marginBottom: 12 }}
            >
              <AutoComplete
                options={modelOptions}
                placeholder="gpt-4o-mini / qwen2.5:7b"
                allowClear
                filterOption={(input, option) => {
                  const label = String(option?.value ?? '');
                  // 输入框里的文本 == 当前已选值 时视为「未在搜索」→ 展示全量候选
                  // （否则选了 Qwen 后再点开只剩它自己，看不到其它可选模型）
                  if (!input || input === String(provForm.getFieldValue('model') ?? '')) return true;
                  return label.toLowerCase().includes(String(input).toLowerCase());
                }}
                // AutoComplete 默认只在「选中选项」时写值，手打文本不落表单（必填校验会把保存拦死）
                // → 用 onSearch 同步人工输入；选中时再以选项值覆盖
                onSearch={(v) => provForm.setFieldValue('model', v)}
                onSelect={(v: string) => provForm.setFieldValue('model', v)}
              />
            </Form.Item>
            <Form.Item label=" " colon={false} style={{ marginBottom: 12 }}>
              <Button onClick={() => void handleFetchModels()} loading={modelsLoading}>
                {t('admin:aiProvider.fetchModels', '获取模型')}
              </Button>
            </Form.Item>
          </div>
          {modelsTip && (
            <div style={{ fontSize: 12, color: T.ink3, marginTop: -6, marginBottom: 12, wordBreak: 'break-all' }}>
              {modelsTip}
            </div>
          )}
          <Form.Item name="isDefault" label={t('admin:aiProvider.fDefault', '设为默认')} valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item name="temperature" label={t('admin:aiProvider.fTemp', '温度')}>
            <Slider min={0} max={1} step={0.1} />
          </Form.Item>
          {provTestMsg && (
            <div style={{ color: provTestState === 'ok' ? T.up : T.down, marginBottom: 12 }}>
              {provTestMsg}
            </div>
          )}
        </Form>
      </Drawer>

      {/* 渲染角色抽屉 */}
      <Drawer
        title={roleDrawer.editing ? t('admin:aiRole.editTitle', '编辑角色') : t('admin:aiRole.createTitle', '新增角色')}
        open={roleDrawer.open}
        width={560}
        onClose={() => setRoleDrawer({ open: false })}
        extra={
          <Button type="primary" onClick={handleRoleSave}>
            {t('common.save', '保存')}
          </Button>
        }
      >
        <Form form={roleForm} layout="vertical">
          <Form.Item name="key" label={t('admin:aiRole.fKey', '场景键')} rules={[{ required: true }]} extra={t('admin:aiRole.fKeyHint', '需与调用场景键一致（如 apply_reason），唯一')}>
            <Input disabled={!!roleDrawer.editing} placeholder="apply_reason" />
          </Form.Item>
          <Form.Item name="name" label={t('admin:aiRole.fName', '角色名')} rules={[{ required: true }]}>
            <Input placeholder={t('admin:aiRole.fNamePh', '如：申请文书润色师')} />
          </Form.Item>
          <Form.Item name="scene" label={t('admin:aiRole.fScene', '适用场景')} rules={[{ required: true }]}>
            <Input placeholder="apply_reason" />
          </Form.Item>
          <Form.Item name="persona" label={t('admin:aiRole.fPersona', '人设提示词')} rules={[{ required: true }]}>
            <LongTextArea rows={4} maxLength={2000} aiScene="note" placeholder={t('admin:aiRole.fPersonaPh', '你是一名严谨的申请文书润色师，仅优化表达与条理，不增删事实。')} />
          </Form.Item>
          <Form.Item name="defaultTone" label={t('admin:aiRole.fTone', '默认语气')}>
            <Select options={TONE_OPTIONS} />
          </Form.Item>
          <Form.Item name="constraints" label={t('admin:aiRole.fConstraints', '配置约束')}>
            <LongTextArea rows={3} maxLength={2000} aiScene="note" placeholder={t('admin:aiRole.fConstraintsPh', '不得杜撰资质、联系方式等未提及信息；保持原文语种。')} />
          </Form.Item>
          <Form.Item name="enabled" label={t('admin:aiRole.fEnabled', '启用')} valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item name="priority" label={t('admin:aiRole.fPriority', '优先级')}>
            <InputNumber min={0} max={999} style={{ width: '100%' }} />
          </Form.Item>
        </Form>
      </Drawer>
    </>
  );
};

export default AiProvidersPage;
