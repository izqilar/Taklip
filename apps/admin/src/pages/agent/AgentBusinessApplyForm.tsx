/**
 * 代理商业务申请 · 新建/编辑/详情（独立页）。
 * 🔴 与资格申请（user/apply-form，JOIN/SETTLE）完全独立：走 agent/business-applications 端点。
 * 表单：业务名称 / 八大服务域多选 / 作用域（只读带出+收缩）/ 期限 / 能力证明 / 经营承诺书。
 */
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Cascader, DatePicker, Input, Select, Checkbox, Button, message, Upload, Tag } from 'antd';
import dayjs from 'dayjs';
import { LongTextArea } from '../../components/ui/LongTextArea';
import { T } from '../../config/theme';
import { Pill } from '../../components/ui/Pill';
import { SettingPage, FlowSteps } from '../../components/provider/SettingPage';
import { dataProvider } from '../../providers/dataProvider';
import { API_URL, authHeaders } from '../../utility';
import { t } from '../../i18n/t';
import { useLayer } from '../../providers/layerContext';
import { BUSINESS_TYPE_OPTIONS, BUSINESS_STATUS, businessTypeLabels } from '../../config/businessCatalog';

const SCOPE_TARGET_OPTS = [
  { label: '仅自身开展', value: 'SELF' },
  { label: '下级服务商', value: 'SUB_PROVIDER' },
  { label: '辖区用户', value: 'REGION_USER' },
];

export const AgentBusinessApplyForm = () => {
  const { id } = useParams();
  const nav = useNavigate();
  const { readonly } = useLayer();
  const isEdit = !!id;
  const [loading, setLoading] = useState(isEdit);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<any>({
    businessName: '', businessTypes: [], scopeRegionPath: '', scopeTargets: ['SELF'],
    validFrom: dayjs().format('YYYY-MM-DD'), validUntil: '', longTerm: false,
    capabilityProof: [], description: '', agreementAccepted: false, reason: '',
  });
  const [detail, setDetail] = useState<any>(null);
  const [myRegion, setMyRegion] = useState('');
  const isDetailMode = isEdit && readonly;

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        // 登录代理商自身辖区（作用域只读带出的依据）
        const dash: any = await dataProvider.custom!({ url: 'user/dashboard', method: 'get' });
        const d = dash?.data?.profile ?? dash?.data ?? dash?.profile ?? {};
        if (alive && d.regionPath) { setMyRegion(d.regionPath); setForm((f: any) => ({ ...f, scopeRegionPath: f.scopeRegionPath || d.regionPath })); }
      } catch { /* 展示层不影响编辑 */ }
      if (isEdit) {
        try {
          const r: any = await dataProvider.custom!({ url: `agent/business-applications/${id}`, method: 'get' });
          const rec = r?.data ?? r;
          if (alive && rec?.id) {
            setDetail(rec);
            setForm({
              businessName: rec.businessName || '',
              businessTypes: (rec.businessTypes || []).map((t: any) => `${t.domain}:${t.code}`),
              scopeRegionPath: rec.scopeRegionPath || '', scopeTargets: rec.scopeTargets || ['SELF'],
              validFrom: rec.validFrom ? dayjs(rec.validFrom).format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD'),
              validUntil: rec.validUntil ? dayjs(rec.validUntil).format('YYYY-MM-DD') : '',
              longTerm: !rec.validUntil, capabilityProof: rec.capabilityProof || [],
              description: rec.description || '', agreementAccepted: rec.agreementAccepted, reason: rec.reason || '',
            });
          }
        } catch (e: any) { if (alive) message.error(e?.message || '加载申请失败'); }
      }
      if (alive) setLoading(false);
    })();
    return () => { alive = false; };
  }, [id, isEdit]);

  const set = (k: string, v: any) => setForm((f: any) => ({ ...f, [k]: v }));

  const buildPayload = () => ({
    businessName: form.businessName,
    businessTypes: (form.businessTypes as string[]).map((v) => {
      const [domain, code] = String(v).split(':');
      return { domain, code };
    }),
    scopeRegionPath: form.scopeRegionPath,
    scopeTargets: form.scopeTargets,
    validFrom: form.validFrom ? new Date(form.validFrom).toISOString() : undefined,
    validUntil: form.longTerm ? null : (form.validUntil ? new Date(form.validUntil).toISOString() : null),
    capabilityProof: form.capabilityProof,
    description: form.description,
    agreementAccepted: form.agreementAccepted,
    reason: form.reason,
  });

  const doSave = async (submit: boolean) => {
    if (readonly) return;
    if (!form.businessName?.trim()) { message.warning('请填写业务名称'); return; }
    if (!form.businessTypes?.length) { message.warning('请至少选择一项业务类型'); return; }
    if (!form.agreementAccepted) { message.warning('请阅读并确认经营承诺书'); return; }
    if (!form.longTerm && !form.validUntil) { message.warning('请选择有效期至或勾选长期有效'); return; }
    const payload = buildPayload();
    setSaving(true);
    try {
      let recId = id;
      if (isEdit) {
        await dataProvider.custom!({ url: `agent/business-applications/${id}`, method: 'patch', payload });
      } else {
        const created: any = await dataProvider.custom!({ url: 'agent/business-applications', method: 'post', payload });
        recId = created?.data?.id ?? created?.id;
      }
      if (submit && recId) {
        await dataProvider.custom!({ url: `agent/business-applications/${recId}/submit`, method: 'post', payload: { reason: form.reason } });
      }
      message.success(submit ? '已提交总台终审' : '已保存');
      nav('/agent/business-apply');
    } catch (e: any) { message.error(e?.message || '保存失败'); }
    finally { setSaving(false); }
  };

  const uploadProof = async ({ file, onSuccess, onError }: any) => {
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch(API_URL + '/assets/upload', { method: 'POST', headers: authHeaders(), body: fd });
      const j = await res.json();
      if (!res.ok) throw new Error(j?.message || '上传失败');
      set('capabilityProof', [...(form.capabilityProof || []), { name: file.name, url: j.url }]);
      onSuccess(j);
    } catch (e: any) { onError(e); message.error('能力证明上传失败'); }
  };

  const labelOf = (v: string) => {
    const [domain, code] = v.split(':');
    const d = BUSINESS_TYPE_OPTIONS.find((x) => x.value === domain);
    const item = d?.children?.find((x: any) => x.value === v);
    return `${d?.label ?? domain} · ${item?.label ?? code}`;
  };

  const readOnly = readonly || isDetailMode || (detail && !['DRAFT', 'REJECTED', 'WITHDRAWN'].includes(detail.status));

  return (
    <SettingPage
      title={isDetailMode ? t('pages.sec.bizApplyDetail', '业务申请详情') : isEdit ? t('pages.sec.bizApplyEdit', '编辑业务申请') : t('pages.sec.bizApplyNew', '新建业务申请')}
      sub={t('pages.sec.bizApplyFormSub', '申请开展服务业务的经营许可 · 总台单级终审 · 授权到期可续期')}
      chip={t('pages.chip.agentSelf', '代理商 · 自身作用域')}
      backTo="/agent/business-apply"
      loading={loading}
      footer={readOnly ? undefined : <>
        <Button onClick={() => nav('/agent/business-apply')}>{t('common.cancel', '取消')}</Button>
        <Button loading={saving} onClick={() => doSave(false)}>{t('common.save', '保存草稿')}</Button>
        <Button type="primary" loading={saving} onClick={() => doSave(true)}>{t('pages.btn.submitReview', '提交终审')}</Button>
      </>}
    >
      {detail && (
        <div style={{ marginBottom: 16, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <b style={{ color: T.ink1 }}>{detail.code}</b>
          <Pill tone={(BUSINESS_STATUS[detail.status]?.tone ?? 'mut') as any}>{BUSINESS_STATUS[detail.status]?.label ?? detail.status}</Pill>
          {detail.grants?.length > 0 && <Tag color="green">已授权：{detail.grants.map((g: any) => g.featureKey).join('、')}</Tag>}
        </div>
      )}

      <div style={{ display: 'grid', gap: 16 }}>
        <section>
          <div style={{ fontWeight: 600, color: T.ink1, marginBottom: 10 }}>A · 业务信息</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
            <label style={{ display: 'block' }}><span style={{ fontSize: 12.5, color: T.ink2 }}>业务名称 *</span>
              <Input style={{ marginTop: 6 }} value={form.businessName} disabled={!!readOnly} maxLength={60} placeholder="如：喀什婚庆光影记录" onChange={(e) => set('businessName', e.target.value)} /></label>
            <label style={{ display: 'block' }}><span style={{ fontSize: 12.5, color: T.ink2 }}>业务类型 *（服务域 / 服务项，可多选）</span>
              <Cascader style={{ marginTop: 6, width: '100%' }} options={BUSINESS_TYPE_OPTIONS as any} multiple value={form.businessTypes} disabled={!!readOnly} onChange={(v) => set('businessTypes', v)} placeholder="选择八大服务域下的服务项" /></label>
          </div>
          <label style={{ display: 'block', marginTop: 14 }}><span style={{ fontSize: 12.5, color: T.ink2 }}>业务说明</span>
            <div style={{ marginTop: 6 }}><LongTextArea rows={3} value={form.description} disabled={!!readOnly} maxLength={500} placeholder="经营计划、团队与资源说明…" aiScene="note" onChange={(e) => set('description', e.target.value)} /></div></label>
        </section>

        <section>
          <div style={{ fontWeight: 600, color: T.ink1, marginBottom: 10 }}>B · 作用域（不可扩大）</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
            <label style={{ display: 'block' }}><span style={{ fontSize: 12.5, color: T.ink2 }}>辖区范围（只读带出，仅可收缩到子辖区）</span>
              <Input style={{ marginTop: 6 }} value={form.scopeRegionPath || myRegion || '—'} readOnly placeholder="登录代理商自身辖区" /></label>
            <label style={{ display: 'block' }}><span style={{ fontSize: 12.5, color: T.ink2 }}>适用对象</span>
              <Select style={{ marginTop: 6, width: '100%' }} mode="multiple" value={form.scopeTargets} disabled={!!readOnly} options={SCOPE_TARGET_OPTS} onChange={(v) => set('scopeTargets', v)} /></label>
          </div>
        </section>

        <section>
          <div style={{ fontWeight: 600, color: T.ink1, marginBottom: 10 }}>C · 业务期限（到期自动失效 · 提前续期提醒）</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 14, alignItems: 'end' }}>
            <label style={{ display: 'block' }}><span style={{ fontSize: 12.5, color: T.ink2 }}>生效日期</span>
              <div style={{ marginTop: 6 }}><DatePicker style={{ width: '100%' }} value={form.validFrom ? dayjs(form.validFrom) : null} disabled={!!readOnly} format="YYYY-MM-DD" onChange={(d) => set('validFrom', d ? d.format('YYYY-MM-DD') : '')} /></div></label>
            <label style={{ display: 'block' }}><span style={{ fontSize: 12.5, color: T.ink2 }}>有效期至</span>
              <div style={{ marginTop: 6 }}><DatePicker style={{ width: '100%' }} value={form.validUntil ? dayjs(form.validUntil) : null} disabled={!!readOnly || form.longTerm} format="YYYY-MM-DD" onChange={(d) => set('validUntil', d ? d.format('YYYY-MM-DD') : '')} /></div></label>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', paddingBottom: 6 }}><Checkbox checked={!!form.longTerm} disabled={!!readOnly} onChange={(e) => set('longTerm', e.target.checked)}>长期有效</Checkbox></label>
          </div>
        </section>

        <section>
          <div style={{ fontWeight: 600, color: T.ink1, marginBottom: 10 }}>D · 能力证明</div>
          <Upload customRequest={uploadProof} fileList={[]} showUploadList={false} accept=".jpg,.jpeg,.png,.pdf" multiple disabled={!!readOnly}>
            <Button disabled={!!readOnly}>＋ 上传资质/案例/设备证明（JPG/PNG/PDF）</Button>
          </Upload>
          {(form.capabilityProof || []).length > 0 && <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {form.capabilityProof.map((a: any, i: number) => <Tag key={i} closable={!readOnly} onClose={() => set('capabilityProof', form.capabilityProof.filter((_: any, j: number) => j !== i))}>{a.name}</Tag>)}
          </div>}
        </section>

        <section>
          <div style={{ fontWeight: 600, color: T.ink1, marginBottom: 10 }}>E · 协议确认</div>
          <Checkbox checked={!!form.agreementAccepted} disabled={!!readOnly} onChange={(e) => set('agreementAccepted', e.target.checked)}>
            我已阅读并同意《代理商经营承诺书》及所选业务域的经营规范，承诺在授权辖区与期限内合规开展业务。
          </Checkbox>
        </section>

        {isEdit && !readOnly && <section>
          <div style={{ fontWeight: 600, color: T.ink1, marginBottom: 10 }}>F · 提交说明</div>
          <LongTextArea rows={2} value={form.reason} maxLength={200} placeholder="提交/重提说明（选填）" aiScene="apply_reason" onChange={(e) => set('reason', e.target.value)} />
        </section>}

        {detail?.transitions?.length > 0 && <section>
          <div style={{ fontWeight: 600, color: T.ink1, marginBottom: 10 }}>审批轨迹</div>
          <FlowSteps steps={(detail.transitions || []).map((tr: any) => ({ title: tr.action, desc: `${tr.fromStatus} → ${tr.toStatus}${tr.reason ? ' · ' + tr.reason : ''}`, state: 'done' as const }))} />
        </section>}
      </div>
    </SettingPage>
  );
};
