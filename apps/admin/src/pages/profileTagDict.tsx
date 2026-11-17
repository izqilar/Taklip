/**
 * 用户画像标签字典（总台 ADMIN · 平台设置组）—— 口径唯一真源维护界面。
 * 后端：GET /api/console/profile-tags（全量，ADMIN）
 *       GET /api/console/profile-tags/active（只读下发，登录角色）
 *       GET /api/console/profile-tags/:id/versions（版本历史，ADMIN）
 *       POST /api/console/profile-tags（ADMIN）
 *       PATCH /api/console/profile-tags/:id（口径更新→升版，ADMIN）
 *       PATCH /api/console/profile-tags/:id/status（启停，不升版，ADMIN）
 * P0 阶段不提供用户勾选值入口（板块后置），本页仅维护字典本身。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button, Modal, Form, Input, Select, Switch, Tag, Popconfirm, message, Space, Typography, Table, Collapse, Descriptions,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PageHead } from '../components/ui/PageHead';
import { Panel } from '../components/ui/Panel';
import { LongTextArea } from '../components/ui/LongTextArea';
import { T } from '../config/theme';
import { t } from '../i18n/t';
import { dataProvider } from '../providers/dataProvider';

const { Text, Paragraph } = Typography;

type Level = 'L1' | 'L2' | 'L3';
type Status = 'DRAFT' | 'ACTIVE' | 'DISABLED';

interface ProfileTagRow {
  id: string;
  code: string;
  dimension: string;
  level: Level;
  parentCode: string | null;
  labels: Record<string, string>;
  definition: string | null;
  positives: string[];
  negatives: string[];
  sourceType: 'SELF' | 'INFERRED' | 'REVIEW' | 'FACT';
  sensitivity: 'NORMAL' | 'BUSINESS' | 'SENSITIVE';
  viewScope: string[];
  status: Status;
  version: number;
  sortOrder: number;
  remark: string | null;
  createdAt: string;
  updatedAt: string;
}

interface VersionRow {
  id: string;
  version: number;
  reason: string | null;
  operatorId: string | null;
  createdAt: string;
  snapshot: any;
}

const LOCALES = ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN'];
const STATUS_COLOR: Record<Status, string> = { ACTIVE: 'green', DRAFT: 'default', DISABLED: 'red' };
const SENS_COLOR: Record<string, string> = { SENSITIVE: 'red', BUSINESS: 'blue', NORMAL: 'default' };
const STATUS_TEXT: Record<Status, string> = { ACTIVE: '启用', DRAFT: '草稿', DISABLED: '停用' };
const LEVEL_TEXT: Record<Level, string> = { L1: '维度', L2: '标签', L3: '候选值' };

export const ProfileTagDictAdmin = () => {
  const [rows, setRows] = useState<ProfileTagRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [dimFilter, setDimFilter] = useState<string>('all');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ProfileTagRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [versionOpen, setVersionOpen] = useState(false);
  const [versions, setVersions] = useState<VersionRow[]>([]);
  const [versionTarget, setVersionTarget] = useState<ProfileTagRow | null>(null);
  const [form] = Form.useForm();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await dataProvider.custom!({ url: 'console/profile-tags', method: 'get' });
      setRows(Array.isArray(data) ? data : []);
    } catch (e: any) {
      message.error(e?.message || t('pages.profileTagDict.loadFail', '字典加载失败'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const dims = useMemo(() => {
    const seen = new Map<string, string>();
    rows.filter((r) => r.level === 'L1').forEach((r) => seen.set(r.code, r.labels?.['zh-CN'] || r.code));
    return Array.from(seen.entries());
  }, [rows]);

  const filtered = useMemo(
    () => (dimFilter === 'all' ? rows : rows.filter((r) => r.dimension === dimFilter)),
    [rows, dimFilter],
  );

  const labelOf = (r: ProfileTagRow) => r.labels?.['zh-CN'] || r.code;

  const openAdd = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({
      level: 'L2', sourceType: 'SELF', sensitivity: 'BUSINESS',
      viewScope: ['U', 'S', 'A', 'M'], status: 'DRAFT', sortOrder: 0,
    });
    setModalOpen(true);
  };

  const openEdit = (row: ProfileTagRow) => {
    setEditing(row);
    form.resetFields();
    const labels: Record<string, string> = {};
    LOCALES.forEach((l) => { labels[l] = row.labels?.[l] || ''; });
    form.setFieldsValue({
      code: row.code, dimension: row.dimension, level: row.level, parentCode: row.parentCode || undefined,
      ...labels, definition: row.definition || '', positives: (row.positives || []).join('\n'),
      negatives: (row.negatives || []).join('\n'), sourceType: row.sourceType,
      sensitivity: row.sensitivity, viewScope: row.viewScope, sortOrder: row.sortOrder,
    });
    setModalOpen(true);
  };

  const save = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      const labels: Record<string, string> = {};
      LOCALES.forEach((l) => { labels[l] = v[l] || ''; });
      const payload: any = {
        dimension: v.dimension, level: v.level, parentCode: v.parentCode || null,
        labels, definition: v.definition || undefined,
        positives: (v.positives || '').split('\n').map((s: string) => s.trim()).filter(Boolean),
        negatives: (v.negatives || '').split('\n').map((s: string) => s.trim()).filter(Boolean),
        sourceType: v.sourceType, sensitivity: v.sensitivity,
        viewScope: v.viewScope, sortOrder: Number(v.sortOrder || 0),
        reason: v.reason,
      };
      if (editing) {
        await dataProvider.custom!({ url: `console/profile-tags/${editing.id}`, method: 'patch', payload });
        message.success(t('pages.profileTagDict.updated', '口径已更新并升版'));
      } else {
        payload.code = v.code;
        payload.status = v.status;
        await dataProvider.custom!({ url: 'console/profile-tags', method: 'post', payload });
        message.success(t('pages.profileTagDict.created', '已新增标签'));
      }
      setModalOpen(false);
      await load();
    } catch (e: any) {
      message.error(e?.message || t('pages.profileTagDict.saveFail', '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const setStatus = async (row: ProfileTagRow, status: Status) => {
    try {
      await dataProvider.custom!({
        url: `console/profile-tags/${row.id}/status`,
        method: 'patch',
        payload: { status, reason: t('pages.profileTagDict.statusReason', '总台启停画像标签') },
      });
      message.success(`${labelOf(row)} → ${STATUS_TEXT[status]}`);
      await load();
    } catch (e: any) {
      message.error(e?.message || t('pages.profileTagDict.toggleFail', '状态切换失败'));
    }
  };

  const openVersions = async (row: ProfileTagRow) => {
    setVersionTarget(row);
    setVersionOpen(true);
    try {
      const { data } = await dataProvider.custom!({ url: `console/profile-tags/${row.id}/versions`, method: 'get' });
      setVersions(Array.isArray(data) ? data : []);
    } catch (e: any) {
      message.error(e?.message || t('pages.profileTagDict.versionFail', '版本历史加载失败'));
      setVersions([]);
    }
  };

  const columns: ColumnsType<ProfileTagRow> = [
    {
      title: t('pages.profileTagDict.level', '层级'), dataIndex: 'level', width: 80,
      render: (v: Level) => <Tag>{LEVEL_TEXT[v] || v}</Tag>,
    },
    {
      title: t('pages.profileTagDict.label', '显示名（中文）'), dataIndex: 'labels', width: 160,
      render: (_: any, r) => <span style={{ fontWeight: 600, color: T.ink1 }}>{labelOf(r)}</span>,
    },
    {
      title: t('pages.profileTagDict.code', '稳定标识'), dataIndex: 'code', width: 200,
      render: (v: string) => <Text code style={{ fontSize: 12 }}>{v}</Text>,
    },
    {
      title: t('pages.profileTagDict.source', '来源'), dataIndex: 'sourceType', width: 100,
      render: (v: string) => <Tag color={v === 'FACT' ? 'purple' : 'cyan'}>{v}</Tag>,
    },
    {
      title: t('pages.profileTagDict.sensitivity', '敏感度'), dataIndex: 'sensitivity', width: 90,
      render: (v: string) => <Tag color={SENS_COLOR[v] || 'default'}>{v}</Tag>,
    },
    {
      title: t('pages.profileTagDict.version', '版本'), dataIndex: 'version', width: 70,
      render: (v: number) => <Text>v{v}</Text>,
    },
    {
      title: t('pages.profileTagDict.status', '状态'), dataIndex: 'status', width: 90,
      render: (v: Status) => <Tag color={STATUS_COLOR[v]}>{STATUS_TEXT[v] || v}</Tag>,
    },
    {
      title: t('pages.profileTagDict.actions', '操作'), key: 'actions', width: 200,
      render: (_: any, r) => (
        <Space size={8}>
          <span onClick={() => openEdit(r)} style={{ color: T.accent, cursor: 'pointer' }}>
            {t('pages.profileTagDict.edit', '编辑口径')}
          </span>
          <span onClick={() => openVersions(r)} style={{ color: T.accent, cursor: 'pointer' }}>
            {t('pages.profileTagDict.history', '版本')}
          </span>
          {r.status === 'ACTIVE' ? (
            <Popconfirm
              title={t('pages.profileTagDict.disableConfirm', '确认停用？历史勾选仍按原版本解释')}
              onConfirm={() => setStatus(r, 'DISABLED')}
              okText={t('common.ok', '确定')} cancelText={t('common.cancel', '取消')}
            >
              <span style={{ color: '#c02b33', cursor: 'pointer' }}>{t('pages.profileTagDict.disable', '停用')}</span>
            </Popconfirm>
          ) : (
            <span onClick={() => setStatus(r, 'ACTIVE')} style={{ color: 'green', cursor: 'pointer' }}>
              {t('pages.profileTagDict.enable', '启用')}
            </span>
          )}
        </Space>
      ),
    },
  ];

  return (
    <div style={{ padding: '20px 24px', maxWidth: 1280, margin: '0 auto' }}>
      <PageHead
        title={t('pages.profileTagDict.title', '用户画像标签字典')}
        sub={t('pages.profileTagDict.desc', '四视角画像口径的唯一真源。停用不删除，口径变更自动升版并留痕；本页仅维护字典，不采集用户勾选值。')}
      />
      <Panel>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
          <Space wrap>
            <Text type="secondary" style={{ fontSize: 13 }}>
              {t('pages.profileTagDict.total', '共')} {rows.length} {t('pages.profileTagDict.items', '条')}
            </Text>
            <Select
              value={dimFilter} onChange={setDimFilter} style={{ width: 180 }}
              options={[
                { value: 'all', label: t('pages.profileTagDict.allDims', '全部维度') },
                ...dims.map(([code, name]) => ({ value: code, label: name })),
              ]}
            />
          </Space>
          <Button type="primary" onClick={openAdd}>+ {t('pages.profileTagDict.add', '新增标签')}</Button>
        </div>

        <Table<ProfileTagRow>
          rowKey="id" columns={columns} dataSource={filtered} loading={loading}
          size="small" pagination={{ pageSize: 20, showSizeChanger: false }}
          expandable={{
            expandedRowRender: (r) => (
              <div style={{ padding: '4px 0' }}>
                <Paragraph style={{ marginBottom: 6, fontSize: 12, color: T.ink3 }}>
                  {r.definition || t('pages.profileTagDict.noDefinition', '（无口径定义）')}
                </Paragraph>
                <Space wrap size={6}>
                  {(r.positives || []).map((p, i) => <Tag key={`p${i}`} color="green">正例：{p}</Tag>)}
                  {(r.negatives || []).map((n, i) => <Tag key={`n${i}`} color="volcano">反例：{n}</Tag>)}
                </Space>
                <div style={{ marginTop: 6, fontSize: 12, color: T.ink3 }}>
                  {t('pages.profileTagDict.views', '适用视角')}: {(r.viewScope || []).join(' / ')}
                  {r.remark ? ` · ${t('pages.profileTagDict.remark', '备注')}: ${r.remark}` : ''}
                </div>
              </div>
            ),
          }}
        />
      </Panel>

      <Modal
        open={modalOpen}
        title={editing
          ? `${t('pages.profileTagDict.editTitle', '编辑口径')} · ${editing.code}`
          : t('pages.profileTagDict.addTitle', '新增画像标签')}
        onCancel={() => setModalOpen(false)} onOk={save} confirmLoading={saving}
        okText={t('common.ok', '确定')} cancelText={t('common.cancel', '取消')}
        destroyOnHidden width={720}
      >
        <Form form={form} layout="vertical" style={{ marginTop: 12 }}>
          {!editing && (
            <Form.Item name="code" label={t('pages.profileTagDict.code', '稳定标识（生成后不可改）')}
              rules={[{ required: true, message: t('pages.profileTagDict.codeRequired', '请输入稳定标识') }]}>
              <Input placeholder="如 personalStrength.copywriting" maxLength={120} />
            </Form.Item>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
            <Form.Item name="dimension" label={t('pages.profileTagDict.dimension', '所属维度')}
              rules={[{ required: true }]}>
              <Select options={dims.map(([code, name]) => ({ value: code, label: name }))} />
            </Form.Item>
            <Form.Item name="level" label={t('pages.profileTagDict.level', '层级')} rules={[{ required: true }]}>
              <Select options={[{ value: 'L1', label: 'L1 维度' }, { value: 'L2', label: 'L2 标签' }, { value: 'L3', label: 'L3 候选值' }]} />
            </Form.Item>
            <Form.Item name="parentCode" label={t('pages.profileTagDict.parentCode', '父标签（L3 必填）')}>
              <Input placeholder="父级 L2 code" maxLength={120} />
            </Form.Item>
          </div>
          <Collapse ghost items={[{
            key: 'i18n', label: t('pages.profileTagDict.i18nLabels', '6 语显示名（全部必填）'),
            children: (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                {LOCALES.map((l) => (
                  <Form.Item key={l} name={l} label={l} rules={[{ required: true }]}>
                    <Input maxLength={80} />
                  </Form.Item>
                ))}
              </div>
            ),
          }]} />
          <Form.Item name="definition" label={t('pages.profileTagDict.definition', '口径定义（适用对象｜判定条件｜排除条件）')}>
            <LongTextArea rows={2} maxLength={500} aiScene="note" />
          </Form.Item>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Form.Item name="positives" label={t('pages.profileTagDict.positives', '正例（每行一条）')}>
              <LongTextArea rows={3} aiScene="note" />
            </Form.Item>
            <Form.Item name="negatives" label={t('pages.profileTagDict.negatives', '反例（每行一条）')}>
              <LongTextArea rows={3} aiScene="note" />
            </Form.Item>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
            <Form.Item name="sourceType" label={t('pages.profileTagDict.source', '来源类型')} rules={[{ required: true }]}>
              <Select options={[
                { value: 'SELF', label: '自述' }, { value: 'INFERRED', label: '平台推断' },
                { value: 'REVIEW', label: '审核确认' }, { value: 'FACT', label: '平台事实' },
              ]} />
            </Form.Item>
            <Form.Item name="sensitivity" label={t('pages.profileTagDict.sensitivity', '敏感度')} rules={[{ required: true }]}>
              <Select options={[
                { value: 'NORMAL', label: '普通' }, { value: 'BUSINESS', label: '业务级' }, { value: 'SENSITIVE', label: '敏感级' },
              ]} />
            </Form.Item>
            <Form.Item name="viewScope" label={t('pages.profileTagDict.views', '适用视角')} rules={[{ required: true }]}>
              <Select mode="multiple" options={[
                { value: 'U', label: 'USER' }, { value: 'S', label: 'SP' },
                { value: 'A', label: 'AGENT' }, { value: 'M', label: '总台' },
              ]} />
            </Form.Item>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Form.Item name="sortOrder" label={t('pages.profileTagDict.sortOrder', '排序权重')}>
              <Input type="number" />
            </Form.Item>
            {!editing && (
              <Form.Item name="status" label={t('pages.profileTagDict.status', '初始状态')}>
                <Select options={[
                  { value: 'DRAFT', label: '草稿' }, { value: 'ACTIVE', label: '启用' },
                ]} />
              </Form.Item>
            )}
          </div>
          <Form.Item name="reason" label={t('pages.profileTagDict.reason', '变更原因（必填，写入留痕）')}
            rules={[{ required: true, message: t('pages.profileTagDict.reasonRequired', '请填写变更原因') }]}>
            <Input maxLength={300} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        open={versionOpen} title={`${t('pages.profileTagDict.history', '版本历史')} · ${versionTarget?.code || ''}`}
        onCancel={() => setVersionOpen(false)} footer={null} width={760} destroyOnHidden
      >
        <Table<VersionRow>
          rowKey="id" size="small" dataSource={versions} pagination={false}
          columns={[
            { title: t('pages.profileTagDict.version', '版本'), dataIndex: 'version', width: 70, render: (v) => `v${v}` },
            { title: t('pages.profileTagDict.reasonCol', '变更原因'), dataIndex: 'reason', render: (v) => v || '—' },
            { title: t('pages.profileTagDict.operator', '操作人'), dataIndex: 'operatorId', width: 120, render: (v) => v || 'system' },
            { title: t('pages.profileTagDict.time', '时间'), dataIndex: 'createdAt', width: 170,
              render: (v) => v ? new Date(v).toLocaleString('zh-CN') : '—' },
          ]}
        />
        {versions.length > 0 && (
          <Descriptions size="small" bordered column={1} style={{ marginTop: 12 }}
            title={t('pages.profileTagDict.latestSnapshot', '最新版本快照')}>
            <Descriptions.Item label={t('pages.profileTagDict.snapshot', '快照')}>
              <pre style={{ maxHeight: 180, overflow: 'auto', fontSize: 11, margin: 0 }}>
                {JSON.stringify(versions[0]?.snapshot, null, 2)}
              </pre>
            </Descriptions.Item>
          </Descriptions>
        )}
      </Modal>
    </div>
  );
};

export default ProfileTagDictAdmin;
