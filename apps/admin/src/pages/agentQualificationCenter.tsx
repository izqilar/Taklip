/**
 * 代理商「资质中心」（自身域 SELF）—— 与「辖区治理」（REGION，审别人）严格分离的四个页面。
 *
 * 来源：docs/代理商视角资质中心模块规划-开发文档.md（Q1=方案A / Q2=4项全做 / Q5=定稿name）
 *   - agent/qualification-profile  主体资质：复用共享「身份认证资料」标准模块，读写均 SELF。
 *   - agent/business-apply         业务申请：SETTLE 类资质/辖区变更申请跟踪（user/qualifications，SELF）。
 *   - agent/role-apply             资格申请：复用 SpQualificationApply(variant=agent)，JOIN/SETTLE 双隧道。
 *   - agent/agency-contract        代理协议：新端点 agent/agency-contracts（providerId=本人, type=AGENCY），只读。
 *
 * 🔴 自身域铁律：所有数据恒取 req.user.id（ADMIN 视察走 ?subject=/?userId=），绝不按 regionPath 收敛；
 *    请求路径不带 /api/ 前缀（admin dataProvider 的 API_URL 已含）。
 * 🔴 readonly=true（运维管理员/视察只读）时所有写入口禁用且不发请求。
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Checkbox, DatePicker, Input, AutoComplete, Select, Tooltip, message } from 'antd';
import dayjs from 'dayjs';
import {
  EditOutlined,
  SaveOutlined,
  CloseOutlined,
  IdcardOutlined,
} from '@ant-design/icons';
import {
  CertPhotoBox,
  IdentityMaterialPanel,
  useIdentityCertLinkage,
  type IdentityCertFieldSpec,
  type IdentityMaterialValues,
} from '@h5design/qualification-ui';
import {
  isValidIdCard as isValidIdCardCore,
  normalizeIdCardInput,
  IDENTITY_CERT_TEXT,
  type IdentityCertState,
  type IdentityCertFieldKey,
} from '@h5design/qualification';
import { PageHead } from '../components/ui/PageHead';
import { Panel } from '../components/ui/Panel';
import { Pill, type PillTone } from '../components/ui/Pill';
import { StatusTag } from '../components/common/StatusTag';
import { EmptyState } from '../components/common/EmptyState';
import { GenericListPage, type ColumnDef, type ChipFilter, type DetailFieldDef } from '../components/GenericListPage';
import { SpQualificationApply } from './provider/SpQualificationApply';
import { useLayer } from '../providers/layerContext';
import { t } from '../i18n/t';
import { T } from '../config/theme';
import { cleanCode } from '../config/labels';
import { API_URL, authHeaders } from '../utility';
import { NATIONS_56 } from './account/ProfilePage';

const CHIP_AGENT = t('pages.chip.agentSelf', '代理商 · 自身作用域');
const dt = (v: any) => (v ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : '—');
const absUrl = (u?: string | null) =>
  !u ? '' : u.startsWith('http') ? u : API_URL.replace(/\/api$/, '') + u;
const maskId = (id: string) => (id.length > 4 ? `${id.slice(0, 4)}********${id.slice(-4)}` : id);
const maskPhone = (p?: string | null) => (p && p.length >= 7 ? `${p.slice(0, 3)}****${p.slice(-4)}` : '—');
const GENDER_OPTS = [
  { value: 'M', label: '男' },
  { value: 'F', label: '女' },
  { value: 'U', label: '未知' },
];

/* ═══════════════════════════════════ 1. 主体资质 ═══════════════════════════════════ */

type IdentityFieldKey =
  | 'idCardFront' | 'idCardBack' | 'realName' | 'gender' | 'nation'
  | 'idCard' | 'idCardBirthDate' | 'idCardAddress' | 'idCardExpire' | 'idCardLongTerm';

const IDENTITY_PAYLOAD_KEYS: IdentityFieldKey[] = [
  'idCardFront', 'idCardBack', 'realName', 'gender', 'nation',
  'idCard', 'idCardBirthDate', 'idCardAddress', 'idCardExpire', 'idCardLongTerm',
];

const asStr = (v: unknown) => (v == null ? '' : String(v));

/** 面板外壳：共享模块要求 Panel 签名为 title/hint/children */
const IdentityPanelShell = (p: { title: string; hint: string; children?: ReactNode }) => (
  <Panel title={p.title} hint={p.hint}>{p.children}</Panel>
);

/** 证件影像单元格（复用共享 CertPhotoBox，走 POST /assets/upload） */
const CertImageField = ({
  label, side, url, editing, readOnly, onChange, fieldKey, fieldIndex,
}: {
  label: string; side: 'front' | 'back'; url?: string | null; editing: boolean;
  readOnly?: boolean; onChange: (url: string) => void; fieldKey?: string; fieldIndex?: number;
}) => {
  const [uploading, setUploading] = useState(false);
  const upload = (file: File) => {
    setUploading(true);
    const fd = new FormData();
    fd.append('file', file);
    fetch(`${API_URL}/assets/upload`, { method: 'POST', headers: authHeaders(), body: fd })
      .then((r) => r.json().catch(() => null))
      .then((b) => {
        if (b?.url) { onChange(b.url); message.success(t('pages.toast.certUploaded', '证件影像已选择，保存后生效')); }
        else message.error(b?.message || t('pages.toast.certUploadFail', '证件影像上传失败'));
      })
      .catch(() => message.error(t('pages.toast.certUploadFail', '证件影像上传失败')))
      .finally(() => setUploading(false));
  };
  return (
    <div className="pfield" data-field-key={fieldKey} data-field-index={fieldIndex}>
      <span className="pf-label">{label}</span>
      <div style={{ width: '100%', maxWidth: 248 }}>
        <CertPhotoBox
          label={label} url={absUrl(url)} side={side} onPick={upload}
          onRemove={() => onChange('')} busy={uploading} readOnly={!editing || !!readOnly}
        />
      </div>
    </div>
  );
};

export const AgentQualificationProfile = () => {
  const { readonly, role } = useLayer();
  const [params] = useSearchParams();
  // ADMIN 视察 AGENT 自身域：以 ?userId= 固化被视察对象；真实 AGENT 自助时为空 → 服务端取本人。
  const uid = params.get('userId') || '';
  const qs = uid ? `?userId=${encodeURIComponent(uid)}` : '';
  const [profile, setProfile] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<Partial<Record<IdentityFieldKey, string | null>>>({});
  const [longTerm, setLongTerm] = useState(false);
  const [revealPii, setRevealPii] = useState(false);
  // 超级管理员可解除脱敏；真实 AGENT 自身域保持脱敏展示（自身可编辑但仍脱敏，保存后服务端验真）。
  const isSuperAdmin = role === 'ADMIN';
  const canEdit = !readonly;

  const load = useCallback(async () => {
    setLoading(true);
    setEditing(false);
    try {
      const res = await fetch(`${API_URL}/user/dashboard${qs}`, { headers: authHeaders() });
      const b = await res.json().catch(() => ({}));
      setProfile(res.ok ? (b?.data?.profile ?? b?.profile ?? null) : null);
    } catch {
      setProfile(null);
    } finally {
      setLoading(false);
    }
  }, [qs]);
  useEffect(() => { load(); }, [load]);

  const startEdit = () => {
    if (!profile || !canEdit) return;
    setForm({
      idCardFront: asStr(profile.idCardFront), idCardBack: asStr(profile.idCardBack),
      realName: asStr(profile.realName), gender: asStr(profile.gender), nation: asStr(profile.nation),
      idCard: asStr(profile.idCard), idCardBirthDate: asStr(profile.idCardBirthDate),
      idCardAddress: asStr(profile.idCardAddress), idCardExpire: asStr(profile.idCardExpire),
    });
    setLongTerm(!!profile.idCardLongTerm);
    setEditing(true);
  };
  const cancel = () => { setEditing(false); setForm({}); };

  const identityForm: IdentityMaterialValues = {
    idCardFront: asStr(editing ? form.idCardFront : profile?.idCardFront),
    idCardBack: asStr(editing ? form.idCardBack : profile?.idCardBack),
    realName: asStr(editing ? form.realName : profile?.realName),
    gender: asStr(editing ? form.gender : profile?.gender),
    nation: asStr(editing ? form.nation : profile?.nation),
    idCard: asStr(editing ? form.idCard : profile?.idCard),
    idCardBirthDate: asStr(editing ? form.idCardBirthDate : profile?.idCardBirthDate),
    idCardAddress: asStr(editing ? form.idCardAddress : profile?.idCardAddress),
    idCardExpire: asStr(editing ? form.idCardExpire : profile?.idCardExpire),
    idCardLongTerm: editing ? longTerm : !!profile?.idCardLongTerm,
  };
  // 查看态唯一真源：user/dashboard.profile
  const identityView: IdentityMaterialValues = {
    idCardFront: asStr(profile?.idCardFront), idCardBack: asStr(profile?.idCardBack),
    realName: asStr(profile?.realName), gender: asStr(profile?.gender), nation: asStr(profile?.nation),
    idCard: asStr(profile?.idCard), idCardBirthDate: asStr(profile?.idCardBirthDate),
    idCardAddress: asStr(profile?.idCardAddress), idCardExpire: asStr(profile?.idCardExpire),
    idCardLongTerm: !!profile?.idCardLongTerm,
  };

  const patchIdentity = (next: IdentityCertState) => {
    setForm((f) => ({
      ...f,
      idCard: next.idCard,
      idCardBirthDate: next.idCardBirthDate,
      idCardExpire: next.idCardExpire,
    }));
    setLongTerm(next.idCardLongTerm);
  };
  const linkage = useIdentityCertLinkage({
    state: {
      idCard: identityForm.idCard, idCardBirthDate: identityForm.idCardBirthDate,
      idCardExpire: identityForm.idCardExpire, idCardLongTerm: identityForm.idCardLongTerm,
    },
    baselineIdCard: asStr(profile?.idCard),
    patch: patchIdentity,
  });

  const onPlainEdit = (key: IdentityCertFieldKey, v: string) => {
    if (!['idCardFront', 'idCardBack', 'realName', 'gender', 'nation', 'idCardAddress'].includes(key)) return;
    setForm((f) => ({ ...f, [key as IdentityFieldKey]: v }));
  };

  const renderField = (spec: IdentityCertFieldSpec): ReactNode => {
    const pending = <StatusTag type="warn">{t('common.pendingFill', '待完善')}</StatusTag>;
    const wrap = (children: ReactNode) => (
      <div className="pfield" data-field-key={spec.key} data-field-index={spec.index} data-testid={`identity-field-${spec.key}`}>
        <span className="pf-label">{spec.label}</span>
        <div data-testid={spec.testId}>{children}</div>
      </div>
    );
    const viewField = (value: ReactNode) => (
      <div className="pfield" data-field-key={spec.key} data-field-index={spec.index}>
        <span className="pf-label">{spec.label}</span>
        <div>{value}</div>
      </div>
    );
    if (spec.key === 'idCardFront' || spec.key === 'idCardBack') {
      return (
        <CertImageField
          label={spec.label} side={spec.key === 'idCardFront' ? 'front' : 'back'}
          url={spec.url} editing={spec.editing} readOnly={spec.readOnly}
          onChange={(u) => spec.onEdit(u)} fieldKey={spec.key} fieldIndex={spec.index}
        />
      );
    }
    if (spec.editing) {
      switch (spec.key) {
        case 'realName':
          return wrap(<Input size="small" value={spec.value} placeholder="真实姓名" onChange={(e) => spec.onEdit(e.target.value)} />);
        case 'gender':
          return wrap(<Select size="small" style={{ width: '100%' }} value={spec.value || undefined} onChange={(v) => spec.onEdit(v)} options={GENDER_OPTS} placeholder="请选择性别" />);
        case 'nation':
          return wrap(<AutoComplete size="small" style={{ width: '100%' }} value={spec.value || undefined} onChange={(v) => spec.onEdit(v)} options={NATIONS_56.map((n) => ({ value: n, label: n }))} filterOption={(input, opt) => (opt?.value ?? '').includes(input)} placeholder="可输入或选择民族" />);
        case 'idCard':
          return wrap(<div><Input size="small" value={spec.value} maxLength={18} placeholder="18 位身份证号" status={spec.error ? 'error' : undefined} onChange={(e) => spec.onEdit(normalizeIdCardInput(e.target.value))} />{spec.error && <div style={{ marginTop: 4, fontSize: 12, color: T.down }}>{spec.error}</div>}</div>);
        case 'idCardBirthDate':
          return wrap(<DatePicker size="small" style={{ width: '100%' }} value={spec.value ? dayjs(spec.value) : null} format="YYYY-MM-DD" onChange={(d) => spec.onEdit(d ? d.format('YYYY-MM-DD') : '')} placeholder="选择出生日期" />);
        case 'idCardAddress':
          return wrap(<Input size="small" value={spec.value} placeholder="身份证登记住址" onChange={(e) => spec.onEdit(e.target.value)} />);
        case 'idCardExpire':
          return wrap(<DatePicker size="small" style={{ width: '100%' }} value={spec.value ? dayjs(spec.value) : null} format="YYYY-MM-DD" disabled={spec.disabled} onChange={(d) => spec.onEdit(d ? d.format('YYYY-MM-DD') : '')} placeholder="年 /月/日" />);
        case 'idCardLongTerm':
          return wrap(<Checkbox checked={spec.checked} onChange={(e) => spec.onEdit(e.target.checked)}>{spec.label}</Checkbox>);
        default:
          return null;
      }
    }
    switch (spec.key) {
      case 'realName': return viewField(spec.viewValue || pending);
      case 'gender': return viewField(spec.viewValue ? (GENDER_OPTS.find((g) => g.value === spec.viewValue)?.label ?? spec.viewValue) : pending);
      case 'nation': return viewField(spec.viewValue || pending);
      case 'idCard':
        return viewField(profile?.idCard ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            {revealPii ? profile.idCard : maskId(profile.idCard)}
            {!spec.readOnly && (
              <Tooltip title={t('pages.tip.idCardAudit', '提交后需人工审核，审核期间不可再次修改')}>
                <IdcardOutlined style={{ color: T.ink3 }} />
              </Tooltip>
            )}
          </span>
        ) : pending);
      case 'idCardBirthDate': return viewField(spec.viewValue || pending);
      case 'idCardAddress': return viewField(spec.viewValue || pending);
      case 'idCardExpire': return viewField(profile?.idCardLongTerm ? t('common.longTerm', '长期有效') : (spec.viewValue || pending));
      case 'idCardLongTerm': return viewField(profile?.idCardLongTerm ? t('common.yes', '是') : t('common.no', '否'));
      default: return null;
    }
  };

  const save = async () => {
    if (!canEdit) return;
    const idCardInput = typeof form.idCard === 'string' ? form.idCard : '';
    if (idCardInput && !isValidIdCardCore(idCardInput)) {
      message.error(IDENTITY_CERT_TEXT.invalidIdCard);
      return;
    }
    const payload: Record<string, string | boolean> = {};
    IDENTITY_PAYLOAD_KEYS.forEach((k) => {
      const v = k === 'idCardLongTerm' ? longTerm : form[k];
      if (v === undefined) return;
      const prev = (profile as any)?.[k];
      const same = k === 'idCardLongTerm' ? (v === !!prev) : (asStr(v) === asStr(prev));
      if (same) return;
      payload[k] = v as string | boolean;
    });
    if (Object.keys(payload).length === 0) { cancel(); return; }
    setSaving(true);
    try {
      const res = await fetch(`${API_URL}/auth/me`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify(payload),
      });
      const updated = await res.json().catch(() => null);
      if (!res.ok || !updated) { message.error(updated?.message || t('pages.toast.saveFail', '保存失败，请重试')); return; }
      message.success(t('pages.toast.saveOk', '已保存'));
      setProfile(updated);
      cancel();
    } catch {
      message.error(t('pages.toast.saveFail', '保存失败，请重试'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <PageHead
        title={t('pages.sec.agentQualificationProfile', '主体资质')}
        sub={t('pages.sec.agentQualificationProfileSub', '代理商主体身份材料与证照 · 脱敏展示 · 审计留痕')}
        chip={CHIP_AGENT}
        extra={
          editing ? (
            <div style={{ display: 'flex', gap: 8 }}>
              <Button icon={<CloseOutlined />} onClick={cancel} disabled={saving}>{t('common.cancel', '取消')}</Button>
              <Button type="primary" icon={<SaveOutlined />} onClick={save} loading={saving}>{t('common.save', '保存')}</Button>
            </div>
          ) : (
            <Button
              icon={<EditOutlined />}
              onClick={startEdit}
              disabled={!canEdit || loading || !profile}
              title={!canEdit ? t('pages.tip.readonlyNoWrite', '只读观测模式下不可编辑') : undefined}
            >
              {t('common.edit', '编辑')}
            </Button>
          )
        }
      />

      {!loading && !profile && <EmptyState description={t('pages.empty.noProfile', '暂无主体资质资料')} />}

      {profile && (
        <>
          <Panel testId="agent-identity-card">
            <div style={{ padding: '4px 16px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <b style={{ fontSize: 15, color: T.ink1 }}>{profile.nickname || profile.realName || '—'}</b>
              <Pill tone="mut">{cleanCode(profile.id ?? uid)}</Pill>
              <Pill tone="ok">{t('common.role.agent', '代理商')}</Pill>
              <span style={{ fontSize: 12.5, color: T.ink3 }}>{maskPhone(profile.phone)}</span>
              {isSuperAdmin && (
                <Button type="link" size="small" onClick={() => setRevealPii((v) => !v)}>
                  {revealPii ? t('common.hideFull', '隐藏完整信息') : t('common.showFull', '显示完整信息')}
                </Button>
              )}
            </div>
          </Panel>
          <IdentityMaterialPanel
            linkage={linkage}
            form={identityForm}
            view={identityView}
            editing={editing}
            readOnly={!canEdit}
            onPlainEdit={onPlainEdit}
            renderField={renderField}
            Panel={IdentityPanelShell}
            panelTitle={t('pages.sec.identityMaterial', '身份认证资料')}
            panelHint={t('pages.hint.identityMaterial', '脱敏展示 · 提交即触发人工审核')}
            renderGrid={(children) => <div className="profile-grid" data-testid="panel-identity-material">{children}</div>}
          />
        </>
      )}

      {!canEdit && (
        <Panel>
          <div style={{ padding: '12px 16px', fontSize: 12.5, color: T.ink3, lineHeight: 1.7 }}>
            {t('pages.tip.readonlyObserve', '当前为只读观测模式，编辑与保存已禁用；如需修改请在顶栏「权限模式」切换为超级管理员。')}
          </div>
        </Panel>
      )}
    </>
  );
};

/* ═══════════════════════════════════ 2. 业务申请 ═══════════════════════════════════ */

const APPLY_STATUS_TEXT: Record<string, string> = {
  PENDING: '待审核', FIRST_PENDING: '待初审', FIRST_PASSED: '初审通过', FIRST_REJECTED: '初审驳回',
  FINAL_PENDING: '待终审', FINAL_PASSED: '终审通过', APPROVED: '已通过', REJECTED: '已驳回',
  WITHDRAWN: '已撤回', DRAFT: '草稿',
};
const applyPill = (s: string) => {
  const tone = ['APPROVED', 'FIRST_PASSED', 'FINAL_PASSED'].includes(s) ? 'ok'
    : ['REJECTED', 'FIRST_REJECTED', 'WITHDRAWN'].includes(s) ? 'bad' : 'warn';
  return <Pill tone={tone as PillTone}>{APPLY_STATUS_TEXT[s] ?? s ?? '—'}</Pill>;
};

export const AgentBusinessApply = () => {
  const navigate = useNavigate();
  const { readonly, objectScope } = useLayer();
  const [params] = useSearchParams();
  const uid = objectScope?.id || params.get('userId') || '';
  const qs = uid ? `?userId=${encodeURIComponent(uid)}` : '';

  const columns: ColumnDef[] = [
    { title: t('pages.col.code', '编号'), dataIndex: 'id', width: 150, render: (v: string) => cleanCode(v) },
    { title: t('pages.col.type', '类型'), dataIndex: 'kind', width: 110, render: (v: string) => (v === 'agent' ? t('common.role.agent', '代理商') : t('common.role.provider', '服务商')) },
    { title: t('pages.col.region', '辖区'), dataIndex: 'regionLabel', render: (v: string) => v || '—' },
    { title: t('pages.col.status', '状态'), dataIndex: 'status', width: 120, render: (v: string) => applyPill(v) },
    { title: t('pages.col.createdAt', '申请时间'), dataIndex: 'createdAt', width: 170, render: (v: string) => dt(v) },
  ];
  const chipFilters: ChipFilter[] = [
    { label: t('pages.enum.all', '全部'), value: 'all' },
    { label: t('pages.enum.pending', '待审核'), value: 'PENDING', test: (r) => String(r.status).includes('PENDING') },
    { label: t('pages.enum.approved', '已通过'), value: 'APPROVED', test: (r) => r.status === 'APPROVED' },
    { label: t('pages.enum.rejected', '已驳回'), value: 'REJECTED', test: (r) => ['REJECTED', 'FIRST_REJECTED', 'WITHDRAWN'].includes(r.status) },
  ];
  const detailFields: DetailFieldDef[] = [
    { label: t('pages.col.code', '编号'), dataIndex: 'id', format: 'code' },
    { label: t('pages.col.type', '类型'), dataIndex: 'kind' },
    { label: t('pages.col.region', '辖区'), dataIndex: 'regionLabel' },
    { label: t('pages.col.status', '状态'), dataIndex: 'status' },
    { label: t('pages.col.createdAt', '申请时间'), dataIndex: 'createdAt', format: 'date' },
  ];

  return (
    <GenericListPage
      title={t('pages.sec.agentBusinessApply', '业务申请')}
      sub={t('pages.sec.agentBusinessApplySub', '代理主体资质变更 / 辖区调整申请跟踪 · 自身作用域')}
      chip={CHIP_AGENT}
      resource="user/qualifications"
      staticFilters={uid ? [{ field: 'userId', operator: 'eq', value: uid }] : undefined}
      columns={columns}
      chipFilters={chipFilters}
      detailFields={detailFields}
      detailTag={t('pages.tag.apply', '申请')}
      pageSize={10}
      createLabel={t('pages.btn.newApply', '＋ 新建申请')}
      onCreate={readonly ? undefined : () => navigate(`/user/apply-form?from=agent${qs ? `&userId=${encodeURIComponent(uid)}` : ''}`)}
    />
  );
};

/* ═══════════════════════════════════ 3. 资格申请 ═══════════════════════════════════ */

/** 复用服务商视角同构实现（身份卡 + JOIN/SETTLE 双隧道 + 撤回 / 详情 / 重提），仅切换视角文案与回跳。 */
export const AgentRoleApply = () => <SpQualificationApply variant="agent" />;

/* ═══════════════════════════════════ 4. 代理协议 ═══════════════════════════════════ */

const CONTRACT_STAGE_TEXT: Record<string, string> = {
  NEGOTIATING: '协商中', AWAIT_PROVIDER_SIGN: '待代理商签署', AWAIT_PLATFORM_SIGN: '待平台签署',
  EFFECTIVE: '已生效', EXPIRED: '已到期', TERMINATED: '已终止', VOIDED: '已作废', APPROVING: '审批中',
};
const stagePill = (s: string) => {
  const tone = s === 'EFFECTIVE' ? 'ok' : ['EXPIRED', 'TERMINATED', 'VOIDED'].includes(s) ? 'mut' : 'warn';
  return <Pill tone={tone as PillTone}>{CONTRACT_STAGE_TEXT[s] ?? s ?? '—'}</Pill>;
};

export const AgentAgencyContract = () => {
  const [params] = useSearchParams();
  const { objectScope } = useLayer();
  const uid = objectScope?.id || params.get('subject') || params.get('userId') || '';

  const columns: ColumnDef[] = [
    { title: t('pages.col.contractNo', '合同编号'), dataIndex: 'contractNo', width: 170, render: (v: string) => v || '—' },
    { title: t('pages.col.contractName', '协议名称'), dataIndex: 'name', render: (v: string) => v || '—' },
    { title: t('pages.col.partyA', '签订主体'), dataIndex: 'partyA', render: (v: string) => v || '—' },
    { title: t('pages.col.region', '签约区域'), dataIndex: 'region', render: (v: string) => v || '—' },
    { title: t('pages.col.platformRate', '平台抽成'), dataIndex: 'platformRate', width: 100, render: (v: number) => (v == null ? '—' : `${v}%`) },
    { title: t('pages.col.exclusive', '独家保护'), dataIndex: 'exclusive', width: 100, render: (v: boolean) => (v ? t('common.yes', '是') : t('common.no', '否')) },
    { title: t('pages.col.signStage', '签署阶段'), dataIndex: 'signStage', width: 140, render: (v: string) => stagePill(v) },
    { title: t('pages.col.createdAt', '创建时间'), dataIndex: 'createdAt', width: 170, render: (v: string) => dt(v) },
  ];
  const chipFilters: ChipFilter[] = [
    { label: t('pages.enum.all', '全部'), value: 'all' },
    { label: t('pages.enum.effective', '已生效'), value: 'EFFECTIVE', field: 'signStage' },
    { label: t('pages.enum.signing', '签署中'), value: 'SIGNING', test: (r) => ['NEGOTIATING', 'AWAIT_PROVIDER_SIGN', 'AWAIT_PLATFORM_SIGN', 'APPROVING'].includes(r.signStage) },
    { label: t('pages.enum.invalid', '已失效'), value: 'INVALID', test: (r) => ['EXPIRED', 'TERMINATED', 'VOIDED'].includes(r.signStage) },
  ];
  const detailFields: DetailFieldDef[] = [
    { label: t('pages.col.contractNo', '合同编号'), dataIndex: 'contractNo' },
    { label: t('pages.col.contractName', '协议名称'), dataIndex: 'name' },
    { label: t('pages.col.partyA', '签订主体'), dataIndex: 'partyA' },
    { label: t('pages.col.region', '签约区域'), dataIndex: 'region' },
    { label: t('pages.col.businessMode', '经营模式'), dataIndex: 'businessMode' },
    { label: t('pages.col.platformRate', '平台抽成'), dataIndex: 'platformRate' },
    { label: t('pages.col.exclusive', '独家保护'), dataIndex: 'exclusive' },
    { label: t('pages.col.signStage', '签署阶段'), dataIndex: 'signStage' },
    { label: t('pages.col.signDate', '签订日期'), dataIndex: 'signDate', format: 'date' },
    { label: t('pages.col.expireDate', '到期日期'), dataIndex: 'expireDate', format: 'date' },
    { label: t('pages.col.createdAt', '创建时间'), dataIndex: 'createdAt', format: 'date' },
  ];

  return (
    <GenericListPage
      title={t('pages.sec.agentAgencyContract', '代理协议')}
      sub={t('pages.sec.agentAgencyContractSub', '与平台签署的区域代理协议 · 协商 / 签署 / 生效全流程 · 自身作用域')}
      chip={CHIP_AGENT}
      resource="agent/agency-contracts"
      staticFilters={uid ? [{ field: 'subject', operator: 'eq', value: uid }] : undefined}
      columns={columns}
      chipFilters={chipFilters}
      detailFields={detailFields}
      detailTag={t('pages.tag.contract', '协议')}
      pageSize={10}
    />
  );
};
