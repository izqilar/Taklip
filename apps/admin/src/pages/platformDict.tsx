/**
 * 平台标准字典（总台 ADMIN · 平台设置组）—— 同一入口集中维护四类字典。
 * 分类：部门名称 / 角色名称 / 岗位名称 / 键值对；每类独立查询 + 新增 + 编辑 + 删除。
 * 后端：GET/POST /api/console/platform-dicts，PATCH/DELETE /api/console/platform-dicts/:id
 * 🔴 四类稳定标识统一取名称本身：岗位名称只是规范化命名源，不再带 `{层代号}::` 前缀，
 *    角色/部门/键值对同样以名称为标识；code/category 创建后不可改。
 * 🔴 岗位在哪个角色层设立、编码规则，统一在「岗位管理」按角色层生成，字典不承载分层。
 * 🔴 四类字典均不设适用层：字典只维护标准名称/键值对，分层归属由各业务模块负责。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button, Modal, Form, Input, Select, Switch, Popconfirm, message, Space, Typography, Table, Tabs,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PageHead } from '../components/ui/PageHead';
import { Panel } from '../components/ui/Panel';
import { LongTextArea } from '../components/ui/LongTextArea';
import { T } from '../config/theme';
import { t } from '../i18n/t';
import { dataProvider } from '../providers/dataProvider';

const { Text } = Typography;

type Category = 'DEPT_NAME' | 'ROLE_NAME' | 'POST_NAME' | 'KEY_VALUE';
type Status = 'ACTIVE' | 'DISABLED';

interface DictRow {
  id: string;
  category: Category;
  code: string;
  name: string;
  value: string | null;
  status: Status;
  remark: string | null;
  createdAt: string;
  updatedAt: string;
}

const CATEGORIES: { key: Category; label: string; hint: string }[] = [
  { key: 'DEPT_NAME', label: '部门名称', hint: '标准部门名称库；稳定标识默认取名称，供组织部门创建时参照。' },
  { key: 'ROLE_NAME', label: '角色名称', hint: '标准角色名称库；稳定标识默认取名称，对齐角色模板命名口径。' },
  { key: 'POST_NAME', label: '岗位名称', hint: '标准岗位名称库；稳定标识取名称本身。岗位设在哪个角色层、岗位编码由「岗位管理」创建岗位时按层生成。' },
  { key: 'KEY_VALUE', label: '键值对', hint: '通用键值对；键留空时以名称作稳定标识，「值」仍必填。' },
];

const STATUS_TEXT: Record<Status, string> = { ACTIVE: '启用', DISABLED: '停用' };
const STATUS_COLOR: Record<Status, string> = { ACTIVE: T.up, DISABLED: T.down };

/** 与后端 resolveCode 同口径的本地预览（仅提示，最终以服务端落库为准）：四类均取名称本身 */
function previewCode(category: Category, name: string): string {
  const n = (name ?? '').trim();
  if (!n) return category === 'KEY_VALUE' ? '输入名称后将以其作为键' : '输入名称后自动生成标识';
  return n;
}

export const PlatformDictAdmin = () => {
  const [category, setCategory] = useState<Category>('DEPT_NAME');
  const [keyword, setKeyword] = useState('');
  const [status, setStatus] = useState<'ALL' | Status>('ALL');
  const [applied, setApplied] = useState<{ keyword: string; status: 'ALL' | Status }>({ keyword: '', status: 'ALL' });
  const [rows, setRows] = useState<DictRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DictRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();

  const watchedName = Form.useWatch('name', form) as string | undefined;
  // 🔴 提示只留在文本框内：随名称实时变化，绝不写回 form 值
  const codePlaceholder = useMemo(
    () => (editing ? '创建后不可修改' : previewCode(category, watchedName ?? '')),
    [editing, category, watchedName],
  );

  const load = useCallback(async (cat: Category, kw: string, st: 'ALL' | Status) => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ category: cat });
      if (kw.trim()) qs.set('keyword', kw.trim());
      if (st !== 'ALL') qs.set('status', st);
      const { data } = await dataProvider.custom!({ url: `console/platform-dicts?${qs.toString()}`, method: 'get' });
      setRows(Array.isArray(data) ? data : []);
    } catch (e: any) {
      message.error(e?.message || t('pages.platformDict.loadFail', '字典加载失败'));
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(category, applied.keyword, applied.status); }, [category, applied, load]);

  const current = useMemo(() => CATEGORIES.find((c) => c.key === category)!, [category]);

  const onTab = (key: string) => {
    const cat = key as Category;
    setCategory(cat);
    setKeyword('');
    setStatus('ALL');
    setApplied({ keyword: '', status: 'ALL' });
    setModalOpen(false);
  };

  const openAdd = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ status: 'ACTIVE' });
    setModalOpen(true);
  };

  const openEdit = (row: DictRow) => {
    setEditing(row);
    form.resetFields();
    form.setFieldsValue({
      name: row.name,
      code: row.code,
      value: row.value || '',
      status: row.status,
      remark: row.remark || '',
    });
    setModalOpen(true);
  };

  const save = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      const payload: any = {
        name: v.name,
        value: v.value || undefined,
        // 🔴 四类字典均不设适用层，请空历史值避免旧分层回写
        orgType: null,
        status: v.status,
        remark: v.remark || undefined,
      };
      if (editing) {
        // 🔴 code / category 稳定标识不回写
        await dataProvider.custom!({ url: `console/platform-dicts/${editing.id}`, method: 'patch', payload });
        message.success(t('pages.platformDict.updated', '字典项已更新'));
      } else {
        // 🔴 留空则由服务端按规范生成；用户录入则原样采用
        await dataProvider.custom!({
          url: 'console/platform-dicts', method: 'post',
          payload: { ...payload, category, code: (v.code || '').trim() || undefined },
        });
        message.success(t('pages.platformDict.created', '字典项已新增'));
      }
      setModalOpen(false);
      await load(category, applied.keyword, applied.status);
    } catch (e: any) {
      message.error(e?.message || t('pages.platformDict.saveFail', '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (row: DictRow) => {
    try {
      await dataProvider.custom!({ url: `console/platform-dicts/${row.id}`, method: 'delete' });
      message.success(`${row.name} → 已删除`);
      await load(category, applied.keyword, applied.status);
    } catch (e: any) {
      message.error(e?.message || t('pages.platformDict.deleteFail', '删除失败'));
    }
  };

  const columns: ColumnsType<DictRow> = [
    {
      title: t('pages.platformDict.name', '名称'), dataIndex: 'name', width: 180,
      render: (v: string) => <span style={{ fontWeight: 600, color: T.ink1 }}>{v}</span>,
    },
    {
      title: t('pages.platformDict.code', '稳定标识'), dataIndex: 'code', width: 240,
      render: (v: string) => <Text code style={{ fontSize: 12 }}>{v}</Text>,
    },
    ...(category === 'KEY_VALUE' ? [{
      title: t('pages.platformDict.value', '值'), dataIndex: 'value', width: 180,
      render: (v: string | null) => <Text style={{ fontSize: 12 }}>{v || '—'}</Text>,
    }] : []),
    {
      title: t('pages.platformDict.status', '状态'), dataIndex: 'status', width: 96,
      render: (v: Status, r: DictRow) => (
        <Switch size="small" checked={v === 'ACTIVE'} checkedChildren="启用" unCheckedChildren="停用"
          onChange={(checked) => toggleStatus(r, checked)} style={{ minWidth: 58 }} aria-label={`状态-${r.name}`} />
      ),
    },
    {
      title: t('pages.platformDict.actions', '操作'), key: 'actions', width: 120,
      render: (_: any, r: DictRow) => (
        <Space size={4}>
          <a onClick={() => openEdit(r)}>{t('pages.platformDict.edit', '编辑')}</a>
          <Popconfirm title={t('pages.platformDict.delConfirm', '确认删除？')} onConfirm={() => remove(r)}>
            <a style={{ color: T.downInk }}>{t('pages.platformDict.delete', '删除')}</a>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  /** 状态滑块即时切换：开启=启用、关闭=停用，写库后重新加载 */
  const toggleStatus = async (r: DictRow, checked: boolean) => {
    try {
      await dataProvider.custom!({
        url: `console/platform-dicts/${r.id}`, method: 'patch',
        payload: { status: checked ? 'ACTIVE' : 'DISABLED' },
      });
      message.success(checked ? t('pages.platformDict.enabled', '已启用') : t('pages.platformDict.disabled', '已停用'));
      await load(category, applied.keyword, applied.status);
    } catch (e: any) {
      message.error(e?.message || t('pages.platformDict.statusFail', '状态更新失败'));
    }
  };

  const renderTabs = (activeStyle: React.CSSProperties) => (
    <Tabs
      activeKey={category} onChange={onTab} destroyInactiveTabPane indicator={{ size: 3 }}
      tabBarStyle={{ margin: 0, padding: '0 12px', borderBottom: `1px solid ${T.border}` }}
      tabBarExtraContent={<Button type="primary" onClick={openAdd}>+ {t('pages.platformDict.add', '新增')}</Button>}
      items={CATEGORIES.map((c) => ({
        key: c.key,
        label: (
          <span style={{
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            minWidth: 112, padding: '8px 16px', borderRadius: T.rSm,
            fontSize: 13, lineHeight: '18px', whiteSpace: 'nowrap',
            fontWeight: category === c.key ? 700 : 500,
            ...(category === c.key ? activeStyle : { color: T.ink2, background: 'transparent', border: `1px solid ${T.border}` }),
            transition: 'background .16s ease, color .16s ease',
          }}>
            {c.label}
          </span>
        ),
        children: (
          <div style={{ padding: '12px 16px 16px' }}>
            <Table<DictRow>
              rowKey="id" columns={columns} dataSource={rows} loading={loading}
              size="small" pagination={{ pageSize: 20, showSizeChanger: false, className: 'dict-page-warmstone' }}
              scroll={{ x: 1040 }}
            />
          </div>
        ),
      }))}
    />
  );

  return (
    <div style={{ width: '100%', minWidth: 0 }}>
      <PageHead
        title={t('pages.platformDict.title', '字典管理')}
        sub={t('pages.platformDict.desc', '平台设置 · 标准名称与键值对的统一维护入口。稳定标识创建后不可修改，所有变更留痕。')}
        chip={t('pages.platformDict.chip', '管理总台 · 平台设置')}
      />
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <Input
          allowClear value={keyword} onChange={(e) => setKeyword(e.target.value)}
          placeholder={t('pages.platformDict.searchPh', '名称 / 标识 / 值')}
          style={{ width: 200 }} onPressEnter={() => setApplied({ keyword, status })}
          data-testid="dict-keyword"
        />
        <Select
          value={status} onChange={(v) => { setStatus(v); setApplied({ keyword, status: v }); }} style={{ width: 120 }}
          options={[
            { value: 'ALL', label: t('pages.platformDict.allStatus', '全部状态') },
            { value: 'ACTIVE', label: STATUS_TEXT.ACTIVE },
            { value: 'DISABLED', label: STATUS_TEXT.DISABLED },
          ]}
        />
        <Button onClick={() => setApplied({ keyword, status })}>{t('pages.platformDict.search', '查询')}</Button>
        <Text type="secondary" style={{ fontSize: 13, order: 1, display: 'inline-flex', alignItems: 'center', padding: '2px 10px', borderRadius: 999, background: '#f3eee7', color: '#4c4236' }}>
          {t('pages.platformDict.total', '共')} {rows.length} {t('pages.platformDict.items', '条')}
        </Text>
      </div>
      <Panel title={t('pages.platformDict.listTitle', '字典列表')} hint={current.hint}>
        {renderTabs({ background: T.accent, color: T.bg, border: `1px solid ${T.accent}` })}
      </Panel>

      <Modal
        open={modalOpen} title={editing ? t('pages.platformDict.editTitle', '编辑字典项') : t('pages.platformDict.addTitle', '新增字典项')}
        onCancel={() => setModalOpen(false)} onOk={save} confirmLoading={saving}
        okText={t('common.ok', '确定')} cancelText={t('common.cancel', '取消')} width="min(640px, calc(100vw - 32px))"
      >
        <Form form={form} layout="vertical" preserve={false} style={{ paddingTop: 4 }}>
          <Form.Item name="name" label={t('pages.platformDict.name', '名称')} rules={[{ required: true, message: '请输入名称' }]}>
            <Input placeholder="如：财务部 / 客户经理 / 合同状态" data-testid="dict-name" />
          </Form.Item>
          <Form.Item name="code" label={t('pages.platformDict.code', '稳定标识')}>
            <Input disabled={!!editing} placeholder={codePlaceholder} data-testid="dict-code" />
          </Form.Item>
          {category === 'KEY_VALUE' && (
            <Form.Item name="value" label={t('pages.platformDict.value', '值')} rules={[{ required: true, message: '请输入值' }]}>
              <Input placeholder="如：生效 / 待签署" data-testid="dict-value" />
            </Form.Item>
          )}
          <Form.Item name="status" label={t('pages.platformDict.status', '状态')}
            valuePropName="checked"
            getValueProps={(v: Status | undefined) => ({ checked: v !== 'DISABLED' })}
            normalize={(checked: boolean) => (checked ? 'ACTIVE' : 'DISABLED')}>
            <Switch checkedChildren={STATUS_TEXT.ACTIVE} unCheckedChildren={STATUS_TEXT.DISABLED} data-testid="dict-status" />
          </Form.Item>
          <Form.Item name="remark" label={t('pages.platformDict.remark', '备注')}>
            <LongTextArea rows={2} maxLength={300} aiScene="note" placeholder="可选：补充说明" data-testid="dict-remark" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};
