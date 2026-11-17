/**
 * 代理商主体资质 · 新增/编辑证照（独立页）。
 * 与服务商 ProviderLicense 完全隔离：走 agent/qualification-licenses 端点（ownerId=本人，SELF）。
 * 类 SP 资质管理：多类具法律效力资质 + 状态管理 + 附件 + 脱敏编号。
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Form, Input, Select, Switch, Button, message, Upload } from 'antd';
import { LongTextArea } from '../../components/ui/LongTextArea';
import { T } from '../../config/theme';
import { dataProvider } from '../../providers/dataProvider';
import { API_URL, authHeaders } from '../../utility';
import { SettingPage, PreviewCard } from '../../components/provider/SettingPage';
import { Pill } from '../../components/ui/Pill';
import { t } from '../../i18n/t';
import { useLayer } from '../../providers/layerContext';

const LICENSE_TYPES = ['营业执照', '经营许可证', '居民身份证', '演出许可', '资质证书', '其他'].map((v) => ({ value: v, label: v }));
const LICENSE_STATUS = ['待审核', '有效', '已过期', '已驳回'].map((v) => ({ value: v, label: v }));
const REMIND_OPTS = [
  { value: '提前30天', label: '提前30天' }, { value: '提前90天', label: '提前90天' }, { value: '不提醒', label: '不提醒' },
];
const maskCert = (no: string) => (!no ? '—' : no.length <= 8 ? no : no.slice(0, 4) + '****' + no.slice(-4));
const licenseStatusTone = (s: string): any => s === '有效' ? 'ok' : s === '待审核' ? 'ac' : s === '已过期' ? 'warn' : 'bad';
const dateInput = (v: any) => (v ? String(v).slice(0, 10) : '');

const Field = ({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) => (
  <div style={{ marginBottom: 14 }}>
    <div style={{ fontSize: 12.5, color: T.ink2, fontWeight: 600, marginBottom: 6 }}>{label}</div>
    {children}
    {hint && <div style={{ fontSize: 11, color: T.ink3, marginTop: 2 }}>{hint}</div>}
  </div>
);

export const AgentQualificationDetail = () => {
  const { id } = useParams();
  const nav = useNavigate();
  const { readonly } = useLayer();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [att, setAtt] = useState<any[]>([]);
  const [pv, setPv] = useState<any>({});
  const isEdit = !!id;
  // 新增态初值用 Form.initialValues 一次性给定，避免 useEffect setFieldsValue 触发
  // 「uncontrolled → controlled」React 警告。
  const DEFAULT_VALUES = { name: '', type: undefined, certNo: '', issuer: '', validFrom: '', validTo: '', longTerm: false, expireRemind: undefined, status: '待审核', description: '' };

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      if (!isEdit) {
        if (alive) { setPv(DEFAULT_VALUES); setAtt([]); setLoading(false); }
        return;
      }
      try {
        const r: any = await dataProvider.custom!({ url: `agent/qualification-licenses?pageSize=200`, method: 'get' });
        const items: any[] = r?.data?.items ?? r?.data?.data ?? r?.data ?? [];
        const rec = items.find((x) => x.id === id);
        if (!rec) throw new Error('资质项不存在');
        const init = {
          name: rec.name || '', type: rec.type || undefined, certNo: rec.certNo || '', issuer: rec.issuer || '',
          validFrom: dateInput(rec.validFrom), validTo: dateInput(rec.validTo), longTerm: !!rec.longTerm,
          expireRemind: rec.expireRemind || undefined, status: rec.status || '待审核', description: rec.description || '',
        };
        if (alive) { form.setFieldsValue(init); setPv({ ...init, licNo: rec.licNo }); setAtt(Array.isArray(rec.attachments) ? rec.attachments : []); }
      } catch (e: any) { if (alive) message.error(e?.message || '加载资质失败'); }
      finally { if (alive) setLoading(false); }
    })();
    return () => { alive = false; };
  }, [id, form]);

  const uploadAttach = async ({ file, onSuccess, onError }: any) => {
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch(API_URL + '/assets/upload', { method: 'POST', headers: authHeaders(), body: fd });
      const j = await res.json();
      if (!res.ok) throw new Error(j?.message || '上传失败');
      setAtt((prev) => [...prev, { name: file.name, url: j.url }]);
      onSuccess(j);
    } catch (e: any) { onError(e); message.error('附件上传失败：' + (e?.message || '未知错误')); }
  };

  const save = async () => {
    if (readonly) return;
    let v: any;
    try { v = await form.validateFields(); } catch { message.warning('请先修正表单中的校验项'); return; }
    if (!v.longTerm && !v.validTo) { message.warning('请填写有效期至，或勾选长期有效'); return; }
    const payload = {
      name: v.name.trim(), type: v.type, certNo: v.certNo.trim(), issuer: v.issuer || '',
      validFrom: v.validFrom ? new Date(v.validFrom).toISOString() : null,
      validTo: v.longTerm ? null : (v.validTo ? new Date(v.validTo).toISOString() : null),
      longTerm: !!v.longTerm, expireRemind: v.expireRemind || null, status: v.status || '待审核',
      description: v.description || '', attachments: att,
    };
    setSaving(true);
    try {
      const url = isEdit ? `agent/qualification-licenses/${id}` : 'agent/qualification-licenses';
      await dataProvider.custom!({ url, method: isEdit ? 'patch' : 'post', payload });
      message.success(isEdit ? '资质项已更新' : '资质项已添加');
      nav('/agent/qualification-profile');
    } catch (e: any) { message.error(e?.message || '保存失败'); }
    finally { setSaving(false); }
  };

  const aside = (
    <PreviewCard title="证照预览" hint={pv.licNo ? `编号 ${pv.licNo}` : '（保存后生成）'}>
      <div style={{ fontSize: 15, fontWeight: 700, color: T.ink1 }}>{pv.name || '资质名称'}</div>
      <div style={{ fontSize: 12, color: T.ink2, marginTop: 2 }}>{pv.type || '—'}</div>
      <div style={{ marginTop: 10 }}><Pill tone={licenseStatusTone(pv.status)}>{pv.status || '待审核'}</Pill></div>
      <div style={{ margin: '12px 0 0', fontSize: 12.5, color: T.ink2, lineHeight: 1.9 }}>
        <div><span style={{ color: T.ink3 }}>证件编号：</span>{maskCert(pv.certNo)}</div>
        <div><span style={{ color: T.ink3 }}>发证机关：</span>{pv.issuer || '—'}</div>
        <div><span style={{ color: T.ink3 }}>有效期：</span>{pv.longTerm ? '长期有效' : (pv.validTo || '—')}</div>
      </div>
      {att.length > 0 && <div style={{ marginTop: 8 }}><div style={{ fontSize: 11, color: T.ink3, marginBottom: 4 }}>附件</div>{att.map((a, i) => <div key={i} style={{ fontSize: 12, color: T.ink2 }}>· {a.name}</div>)}</div>}
    </PreviewCard>
  );

  return (
    <SettingPage
      title={isEdit ? t('pages.sec.agentQualEdit', '主体资质详情') : t('pages.sec.agentQualNew', '新增主体资质')}
      sub={t('pages.sec.agentQualSub', '多类具法律效力资质维护 · 脱敏展示 · 状态管理')}
      chip={t('pages.chip.agentSelf', '代理商 · 自身作用域')}
      backTo="/agent/qualification-profile"
      aside={aside}
      loading={loading}
      footer={<>
        <Button onClick={() => nav('/agent/qualification-profile')}>{t('common.cancel', '取消')}</Button>
        <Button type="primary" loading={saving} disabled={readonly} onClick={save}>{isEdit ? t('common.save', '保存') : t('common.create', '创建')}</Button>
      </>}
    >
      <Form form={form} layout="vertical" initialValues={isEdit ? undefined : DEFAULT_VALUES} style={{ marginTop: 8 }}>
        <div className="grid grid-cols-1 lg:grid-cols-2" style={{ gap: 14 }}>
          <Field label={t('pages.field.certName', '资质名称')}><Form.Item name="name" noStyle rules={[{ required: true, message: '请填写资质名称' }]}><Input placeholder="如：营业执照" disabled={readonly} /></Form.Item></Field>
          <Field label={t('pages.field.certType', '资质类型')}><Form.Item name="type" noStyle rules={[{ required: true, message: '请选择资质类型' }]}><Select options={LICENSE_TYPES} placeholder="选择类型" disabled={readonly} /></Form.Item></Field>
          <Field label={t('pages.field.certNo', '证件编号')}><Form.Item name="certNo" noStyle rules={[{ required: true, message: '请填写证件编号' }]}><Input placeholder="如：91650100********2210" maxLength={32} disabled={readonly} /></Form.Item></Field>
          <Field label={t('pages.field.issuer', '发证机关')}><Form.Item name="issuer" noStyle><Input placeholder="如：乌鲁木齐市市场监督管理局" disabled={readonly} /></Form.Item></Field>
          <Field label={t('pages.field.validFrom', '有效期自')}><Form.Item name="validFrom" noStyle><input type="date" style={{ width: '100%', height: 32, border: `1px solid ${T.border}`, borderRadius: 6, padding: '0 8px', fontSize: 13 }} disabled={readonly} /></Form.Item></Field>
          <Field label={t('pages.field.validTo', '有效期至')}><Form.Item name="validTo" noStyle><input type="date" style={{ width: '100%', height: 32, border: `1px solid ${T.border}`, borderRadius: 6, padding: '0 8px', fontSize: 13 }} disabled={readonly} /></Form.Item></Field>
          <Field label={t('pages.field.longTerm', '长期有效')}><Form.Item name="longTerm" noStyle valuePropName="checked"><Switch disabled={readonly} /></Form.Item></Field>
          <Field label={t('pages.field.expireRemind', '到期提醒')}><Form.Item name="expireRemind" noStyle><Select options={REMIND_OPTS} placeholder="选择提醒方式" disabled={readonly} /></Form.Item></Field>
          <Field label={t('pages.field.auditStatus', '审核状态')}><Form.Item name="status" noStyle><Select options={LICENSE_STATUS} disabled={readonly} /></Form.Item></Field>
        </div>
        <Field label={t('pages.field.description', '资质说明')}><Form.Item name="description" noStyle><LongTextArea rows={3} maxLength={500} placeholder={`${t('pages.field.description', '资质说明')}（不超过 500 字）`} aiScene="note" disabled={readonly} /></Form.Item></Field>
        <Field label={t('pages.field.attachments', '资质附件')} hint="上传后可在下方删除">
          <Upload customRequest={uploadAttach} fileList={[]} showUploadList={false} accept=".jpg,.jpeg,.png,.pdf" multiple disabled={readonly}>
            <Button disabled={readonly}>＋ 上传附件（JPG/PNG/PDF ≤10MB）</Button>
          </Upload>
        </Field>
        {att.length > 0 && <div style={{ marginTop: -6 }}>{att.map((a, i) => (
          <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5, color: T.ink2, border: `1px solid ${T.border}`, borderRadius: 6, padding: '6px 10px', marginBottom: 6 }}>
            <span>{a.name}</span>{!readonly && <span style={{ color: T.down, cursor: 'pointer' }} onClick={() => setAtt(att.filter((_, j) => j !== i))}>{t('common.delete', '删除')}</span>}
          </div>
        ))}</div>}
      </Form>
    </SettingPage>
  );
};
