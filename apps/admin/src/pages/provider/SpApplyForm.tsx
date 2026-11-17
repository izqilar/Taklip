/**
 * 服务商 · 业务申请表单（独立页，路由 /sp/apply-form）
 *
 * 2026-11-13 第十一轮：把 /sp/qualification-apply 的页内「新建申请」表单整体拆出，
 * 与 web /user/apply → /user/apply-form、运营端 /user/apply → /user/apply-form 的
 * 「页头按钮 → 独立表单页 → 提交回列表出回执」管线完全同构。
 *
 * 服务商业务只两种（都落在 AGENT 层，无「申请层次」卡）：
 *   ① 加入代理商团队 JOIN  → 目标代理商（检索关键词 + 匹配团队数 + 团队下拉）
 *   ② 成为代理商   SETTLE → 代理辖区（省 / 市 / 区县三级联动，必须选到区县）
 * 两个场景共用同一张「主体资质材料」+「申请说明」，按所选类型切换第一板块下半区，
 * 布局严格对齐效果图「我的申请（服务商加入代理商）.png /（服务商成为代理商）.png」。
 *
 * 数据契约（与 web 端 / 用户视角同口径，未改后端）：
 *   · JOIN   POST user/join-applications —— 只带 orgType=AGENT / orgId / 区域 / 申请说明，
 *            **不传 identity / attachments**（加入隧道提交契约不变，材料板块仅展示与核对）；
 *   · SETTLE POST user/qualifications  —— kind=agent / regionPath / reason +
 *            identity（User 表 9 字段，单一数据源）+ attachments。
 *   · 身份资料回填唯一来源 = GET user/dashboard 的 profile（账户详情「身份认证资料」），
 *     与 UserApplyForm / web ApplyForm 完全一致，不读登录态快照。
 *
 * 数据作用域：objectScope.id 优先，?userId= 作 URL 兜底（ADMIN 视察服务商时跨路由 /
 * 刷新不丢对象）；from=sp 决定提交 / 取消回到 /sp/qualification-apply。
 *
 * 🔴 「编辑并重新提交」仍由第十轮定稿的 /user/apply-form?edit=... 承载。若本页被误带
 *    ?edit=，会原样转回该页面（保留 from=sp / userId），不产生第二个重提入口。
 *
 * ⚠️ 术语：正式文案统一「入驻 / 资格」，不用「入住」。
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Input, Select, Checkbox, message } from 'antd';
import { LongTextArea } from '../../components/ui/LongTextArea';
import { useCustom } from '@refinedev/core';
import { PageHead } from '../../components/ui/PageHead';
import { Panel } from '../../components/ui/Panel';
import { useLayer } from '../../providers/layerContext';
import { t } from '../../i18n/t';
import { T } from '../../config/theme';
import { API_URL, authHeaders, jsonHeaders } from '../../utility';
import {
  EMPTY_IDENTITY_MATERIAL,
  GENDER_OPTIONS,
  NATIONS_56,
  readIdentityMaterial,
  mergeIdentityMaterial,
  toIdentityMaterialInput,
  type IdentityMaterialFields,
} from '@h5design/qualification';
import { CertPhotoBox } from '@h5design/qualification-ui';

/** JOIN_AGENT=加入代理商团队 / JOIN_CONSOLE=加入管理总台团队（虚拟团队 orgId='console'）/ SETTLE=成为代理商 */
type ApplyMode = 'JOIN' | 'JOIN_CONSOLE' | 'SETTLE';

interface RegionNode {
  id: string;
  name: string;
  level: number;
  regionPath: string | null;
  children?: RegionNode[];
}

interface JoinTarget {
  id: string;
  name: string;
  phone: string | null;
  regionLabel: string | null;
  regionPath: string | null;
}

const A = (k: string, zh: string) => t(`common:userCenter.apply.${k}`, zh);

/** 与 web ApplyForm / 运营端 UserApplyForm 单选卡选中态底色一致 */
const RADIO_CHECKED_BG = 'rgba(210,72,48,0.06)';
const TIP_TITLE = '#1d4ed8';
const TIP_TEXT = '#2563eb';
const MAX_REASON = 500;
/** 两个板块的浅米底（效果图：目标代理商 / 代理辖区 区 + 材料字段区） */
const FIELD_BG = '#faf7f1';

/** 服务商版「操作提示」三行（效果图附件 1 / 2 逐字）。
 *  必须是函数：模块顶层调用 t() 会早于 i18n 初始化，且语言切换后不会刷新。 */
const spTips = () => [
  A('spTip1', '想加入已有的代理商团队，请选择「加入代理商团队」，由辖区代理商审核，审批通过后获得团队员工身份。'),
  A(
    'spTipConsole',
    '想加入管理总台团队，请选择「加入管理总台团队」，由管理总台审核，审批通过后获得团队员工身份',
  ),
  A('spTip2', '想成为独立的代理商主体，请选择「成为代理商」，由管理总台审核。'),
  A(
    'spTip3',
    '申请层次决定资质要求：加入代理商团队需要提交用户的完整身份认证资料；成为代理商除了提交身份认证资料外，还需要营业执照等主体资质。',
  ),
];

export const SpApplyForm = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const { objectScope, readonly } = useLayer();
  /** 视察对象优先 objectScope；URL 兜底保证刷新后仍提交给正确的服务商 */
  const uid = objectScope?.id || params.get('userId') || '';
  const qs = uid ? `?userId=${uid}` : '';
  /** 详情页：服务商视角资格申请（用户视角表单页用 from 分流，本页恒定） */
  const returnTo = '/sp/qualification-apply';

  /* ── 表单状态 ── */
  const [mode, setMode] = useState<ApplyMode>('JOIN');
  const [tree, setTree] = useState<RegionNode[]>([]);
  const [provinceId, setProvinceId] = useState('');
  const [cityId, setCityId] = useState('');
  const [districtId, setDistrictId] = useState('');
  const [keyword, setKeyword] = useState('');
  const [targetId, setTargetId] = useState('');
  const [reason, setReason] = useState('');
  /* 主体资质材料 = 账户详情「身份认证资料」同一份 User 表资料（单一数据源） */
  const [identity, setIdentity] = useState<IdentityMaterialFields>(EMPTY_IDENTITY_MATERIAL);
  const [attachments, setAttachments] = useState<string[]>([]);
  const [certBusy, setCertBusy] = useState<'front' | 'back' | ''>('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  /** 逐字段校验错误（与 web ApplyForm 同款，带 * 字段标红 + 汇总提示） */
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const isConsoleJoin = mode === 'JOIN_CONSOLE';
  /** 加入隧道（代理商 / 管理总台）：都走 user/join-applications，仅 orgType 不同 */
  const isJoin = mode === 'JOIN' || isConsoleJoin;
  const provinces = useMemo(() => tree.filter((r) => r.level === 1), [tree]);
  const cities = useMemo(() => provinces.find((p) => p.id === provinceId)?.children ?? [], [provinces, provinceId]);
  const districts = useMemo(() => cities.find((c) => c.id === cityId)?.children ?? [], [cities, cityId]);

  /** 代理辖区当前选择（取最末一级）；后端 agent 入驻要求 regionPath 深度 ≥ 3 */
  const selectedRegion = useMemo(() => {
    const p = provinces.find((x) => x.id === provinceId);
    if (!p) return null;
    const c = cities.find((x) => x.id === cityId);
    const d = districts.find((x) => x.id === districtId);
    const last = d ?? c ?? p;
    const names = [p.name, c?.name, d?.name].filter(Boolean) as string[];
    return { id: last.id, label: names.join(' / '), regionPath: last.regionPath ?? null };
  }, [provinces, cities, districts, provinceId, cityId, districtId]);
  const regionDepth = String(selectedRegion?.regionPath ?? '').split('/').filter(Boolean).length;

  /* ── 权威资料回填（GET user/dashboard.profile） ── */
  const { data: dashData } = useCustom<any>({
    url: `user/dashboard${qs}`,
    method: 'get',
    queryOptions: { retry: false },
  });
  const profile = dashData?.data?.profile;
  /** 稳定快照键：避免 useCustom 每次 render 的新对象引用重复 setState / 覆盖手填 */
  const profileKey = profile ? JSON.stringify(readIdentityMaterial(profile)) : '';
  useEffect(() => {
    // mergeIdentityMaterial 只补空字段，不覆盖用户已输入 / 已清空的值
    if (profile) setIdentity((prev) => mergeIdentityMaterial(prev, readIdentityMaterial(profile)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileKey]);

  /* ── 加入代理商团队：候选团队恒为 AGENT 层（与业务规则一致）；加入管理总台为虚拟团队无需检索 ── */
  const targets = useCustom<JoinTarget[]>({
    url: `user/join-targets?orgType=AGENT&regionId=&keyword=${encodeURIComponent(keyword)}`,
    method: 'get',
    queryOptions: { retry: false, enabled: isJoin && !isConsoleJoin },
  }).data?.data;

  /* ── 区域树 ── */
  useEffect(() => {
    fetch(`${API_URL}/regions/tree`, { headers: authHeaders() })
      .then((r) => r.json())
      .then((b) => setTree(Array.isArray(b) ? b : []))
      .catch(() => setTree([]));
  }, []);

  /* ── 候选变化后：已选团队不在列表里则清空（候选为空时不判定，避免异步竞态） ── */
  useEffect(() => {
    if (!isJoin || !targets?.length) return;
    if (!targets.some((x) => x.id === targetId)) setTargetId('');
  }, [targets, targetId, isJoin]);

  /* ── 编辑重提入口守卫：?edit= 原样转回第十轮定稿的 /user/apply-form ── */
  useEffect(() => {
    if (params.get('edit')) navigate(`/user/apply-form${location.search}`, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const clearErr = (key: string) =>
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });

  /** 写入单个身份资料字段（User 表字段，与 web / 运营端表单同契约） */
  const setId = <K extends keyof IdentityMaterialFields>(key: K, value: IdentityMaterialFields[K]) => {
    setIdentity((prev) => ({ ...prev, [key]: value }));
    clearErr(key);
  };

  /** 证件影像 / 资质附件上传：复用 POST /assets/upload（运营端带鉴权头） */
  async function uploadFiles(files: File[]): Promise<string[]> {
    const urls: string[] = [];
    for (const f of files) {
      const fd = new FormData();
      fd.append('file', f);
      const res = await fetch(`${API_URL}/assets/upload`, { method: 'POST', headers: authHeaders(), body: fd });
      const b = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(b?.message || '上传失败');
      const url = b?.url ?? b?.data?.url;
      if (url) urls.push(url);
    }
    return urls;
  }

  async function uploadCertImage(file: File, key: 'idCardFront' | 'idCardBack', side: 'front' | 'back') {
    setCertBusy(side);
    try {
      const urls = await uploadFiles([file]);
      if (urls[0]) setId(key, urls[0]);
    } catch (e: any) {
      message.error(e?.message || A('uploadFailed', '上传失败，请重试'));
    } finally {
      setCertBusy('');
    }
  }

  async function uploadAttachments(files: FileList | null) {
    try {
      const urls = await uploadFiles(Array.from(files ?? []).slice(0, Math.max(0, 6 - attachments.length)));
      if (urls.length) {
        setAttachments((p) => [...p, ...urls]);
        clearErr('attachments');
      }
    } catch (e: any) {
      message.error(e?.message || A('uploadFailed', '上传失败，请重试'));
    }
  }

  /** 逐字段校验：JOIN 与 web 同口径（只拦团队 + 申请说明，材料板块仅展示核对）；
   *  SETTLE 与 web / 运营端用户视角同口径（区域到区县 + 材料 7 项 + 附件 + 说明）。 */
  function validate(): Record<string, string> {
    const errs: Record<string, string> = {};
    if (isJoin) {
      // 加入管理总台为虚拟团队，无需选择归属团队
      if (!isConsoleJoin && !targetId) errs.target = A('needTarget', '请选择要加入的团队');
      if (!reason.trim()) errs.reason = A('reasonRequired', '请填写申请说明');
      return errs;
    }
    if (regionDepth < 3) errs.region = A('spNeedRegion', '请选择完整的代理辖区（省 / 市 / 区县）');
    if (!identity.realName.trim()) errs.realName = A('material.err.applicantName', '请填写申请人姓名');
    if (!identity.gender.trim()) errs.gender = A('material.err.gender', '请选择性别');
    if (!identity.nation.trim()) errs.nation = A('material.err.nation', '请选择民族');
    if (!identity.idCard.trim()) errs.idCard = A('material.err.certNo', '请填写证件号码');
    if (!identity.idCardAddress.trim()) errs.idCardAddress = A('material.err.address', '请填写住址');
    if (!identity.idCardLongTerm && !identity.idCardExpire.trim())
      errs.idCardExpire = A('material.err.certExpire', '请选择证件有效期或勾选长期有效');
    if (attachments.length === 0) errs.attachments = A('material.err.attachments', '请上传其他资质附件');
    if (!reason.trim()) errs.reason = A('reasonRequired', '请填写申请说明');
    return errs;
  }

  async function submit() {
    setError('');
    const errs = validate();
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) {
      setError(
        A('missingFields', `还有 ${Object.keys(errs).length} 项必填内容未填写，请补齐后提交`),
      );
      return;
    }
    setSubmitting(true);
    try {
      const path = isJoin ? 'user/join-applications' : 'user/qualifications';
      // 加入管理总台：orgType=CONSOLE，后端固定 orgId='console'，无需归属团队
      const body = isJoin
        ? {
            userId: uid,
            orgType: isConsoleJoin ? 'CONSOLE' : 'AGENT',
            orgId: isConsoleJoin ? undefined : targetId,
            regionPath: null,
            regionLabel: null,
            reason: reason.trim(),
          }
        : {
            userId: uid,
            kind: 'agent',
            reason: reason.trim(),
            serviceScopes: [] as string[],
            regionPath: selectedRegion?.regionPath ?? null,
            regionLabel: selectedRegion?.label ?? null,
            // 单一数据源：只提交身份资料对象，服务端同事务写 User 表
            identity: toIdentityMaterialInput(identity),
            attachments,
          };
      const res = await fetch(`${API_URL}/${path}`, {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify(body),
      });
      const b = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(Array.isArray(b?.message) ? b.message.join('; ') : b?.message || '提交失败');
      if (b?.duplicated) {
        setError(A('duplicated', '你已提交过同类申请，请勿重复提交'));
        return;
      }
      // 与 web / 运营端用户视角同款：提交完成回「资格申请」流水页展示内联回执
      navigate(returnTo, { replace: true, state: { toast: A('submitted', '申请已提交，请等待审批') } });
    } catch (e: any) {
      setError(e?.message || A('submitFailed', '提交失败，请稍后重试'));
    } finally {
      setSubmitting(false);
    }
  }

  /** 取消返回：优先路由后退；直达进入（无历史）时回详情页（与 web / 运营端同款） */
  function cancelBack() {
    if (location.key && location.key !== 'default') navigate(-1);
    else navigate(returnTo, { replace: true });
  }

  /* ── 小组件（与运营端 UserApplyForm / web ApplyForm 同款视觉） ── */
  const radioCard = (
    checked: boolean,
    label: string,
    desc: string,
    onClick: () => void,
    testId: string,
  ) => (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      data-testid={testId}
      onClick={onClick}
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 10,
        width: '100%',
        textAlign: 'left',
        padding: '10px 12px',
        borderRadius: 10,
        border: `1px solid ${checked ? T.accent : T.border}`,
        background: checked ? RADIO_CHECKED_BG : T.bg,
        cursor: 'pointer',
        marginBottom: 8,
      }}
    >
      <span
        aria-hidden
        data-testid={`${testId}-dot`}
        style={{
          marginTop: 3,
          flex: 'none',
          width: 16,
          height: 16,
          borderRadius: '50%',
          border: `1px solid ${checked ? T.accent : 'rgba(74,60,42,0.30)'}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {checked && <span style={{ width: 8, height: 8, borderRadius: '50%', background: T.accent }} />}
      </span>
      <span style={{ minWidth: 0 }}>
        <div style={{ fontSize: 13.5, fontWeight: checked ? 650 : 500, color: checked ? T.accent : T.ink1 }}>{label}</div>
        <div style={{ fontSize: 12, color: T.ink3, marginTop: 2, lineHeight: 1.4 }}>{desc}</div>
      </span>
    </button>
  );

  const fieldLabel = (text: string, opts?: { required?: boolean; optional?: boolean }) => (
    <div style={{ marginBottom: 6, fontSize: 12.5, fontWeight: 600, color: T.ink3 }}>
      {text}
      {opts?.required && <span style={{ color: T.accent, marginLeft: 2 }}>*</span>}
      {opts?.optional && (
        <span style={{ marginLeft: 6, fontWeight: 400 }}>（{A('region.optional', '选填')}）</span>
      )}
    </div>
  );

  /** 主体资质材料：行内标签（标签在左、控件在右）+ 字段级错误，与两端表单同一布局 */
  const inlineMaterial = (
    label: string,
    required: boolean,
    control: ReactNode,
    labelWidth = 76,
    errKey?: string,
  ) => (
    <div style={{ minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        <span style={{ width: labelWidth, flex: 'none', whiteSpace: 'nowrap', fontSize: 12, color: T.ink3 }}>
          {label}
          {required && <span style={{ color: T.accent, marginLeft: 2 }}>*</span>}
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>{control}</div>
      </div>
      {errKey && fieldErrors[errKey] && (
        <div style={{ marginTop: 3, paddingLeft: labelWidth + 8, fontSize: 11.5, color: '#8f1d24' }}>
          {fieldErrors[errKey]}
        </div>
      )}
    </div>
  );

  /** 证件框统一走共享组件（16:10 + hover 预览 / 替换 / 删除），与 web 端、账户详情同口径 */
  const certImageBox = (
    label: string,
    url: string,
    side: 'front' | 'back',
    key: 'idCardFront' | 'idCardBack',
  ) => (
    <CertPhotoBox
      label={label}
      side={side}
      url={url}
      busy={certBusy === side}
      testId={`material-cert-${side}`}
      onPick={(f) => uploadCertImage(f, key, side)}
      onRemove={() => setId(key, '')}
    />
  );

  /** 字段级错误描边：仅在校验失败时附加，避免覆盖 antd 控件默认边框 */
  const errBorder = (key: string): Record<string, string> =>
    fieldErrors[key] ? { border: '1px solid #c02b33', borderRadius: '6px' } : {};

  return (
    <>
      <PageHead
        title={A('newApply', '新建业务申请')}
        sub={A('spFormSub', '加入已有代理商团队，或申请升级为代理商主体')}
        chip={readonly ? A('readonlyChip', '只读') : undefined}
        onBack={cancelBack}
      />

      {/* ── 业务申请表单：申请类型 + 操作提示（白色区）/ 类型专属字段（浅米底区） ── */}
      <Panel title={A('formTitle', '业务申请表单')} testId="panel-apply-type">
        <div
          data-testid="sp-apply-type-head"
          style={{ padding: '14px 16px', display: 'grid', gap: 16, gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}
        >
          <div style={{ minWidth: 0 }}>
            {fieldLabel(A('mode.label', '申请类型'))}
            {radioCard(
              mode === 'JOIN',
              A('mode.joinAgent', '加入代理商团队'),
              A('mode.joinAgentDesc', '加入已有代理商团队，身份仍为服务商，由该代理商受理'),
              () => setMode('JOIN'),
              'apply-radio-JOIN',
            )}
            {radioCard(
              isConsoleJoin,
              A('mode.joinConsole', '加入管理总台团队'),
              A('mode.joinConsoleDesc', '加入平台管理总台员工团队，身份仍为服务商，由平台管理员审核'),
              () => setMode('JOIN_CONSOLE'),
              'apply-radio-JOIN_CONSOLE',
            )}
            {radioCard(
              mode === 'SETTLE',
              A('mode.settleAgent', '成为代理商'),
              A('mode.settleAgentDesc', '资格升级为代理商主体，由管理总台审核'),
              () => setMode('SETTLE'),
              'apply-radio-SETTLE',
            )}
          </div>
          {/* 操作提示：效果图同款蓝色说明卡，位于申请类型右侧 */}
          <div
            data-testid="apply-operation-tip"
            style={{
              minWidth: 0,
              borderRadius: 10,
              border: `1px solid ${T.border}`,
              background: T.bg,
              padding: '10px 12px',
              alignSelf: 'start',
            }}
          >
            <div style={{ marginBottom: 4, fontSize: 13, fontWeight: 600, color: TIP_TITLE }}>
              {A('operationTipTitle', '操作提示')}
            </div>
            <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 4, fontSize: 12, lineHeight: 1.45, color: TIP_TEXT }}>
              {spTips().map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </div>
        </div>

        {/* 按业务类型区分布局：JOIN → 目标代理商；JOIN_CONSOLE → 管理总台说明；SETTLE → 代理辖区 */}
        <div
          data-testid="sp-apply-type-fields"
          style={{ background: FIELD_BG, borderTop: `1px solid ${T.border}`, padding: '14px 16px' }}
        >
          {isConsoleJoin ? (
            <div
              data-testid="sp-apply-console-block"
              style={{ fontSize: 12.5, color: T.ink3, lineHeight: 1.7 }}
            >
              {A(
                'spConsoleHint',
                '管理总台为平台虚拟团队，无需选择具体团队。提交后由平台管理员审核，通过后即获得管理总台团队员工身份。',
              )}
            </div>
          ) : isJoin ? (
            <div data-testid="sp-apply-target-block">
              {fieldLabel(A('target.agentLabel', '目标代理商'))}
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
                <Input
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder={A('spTargetSearch', '搜索团队名称 / 手机号…')}
                  style={{ maxWidth: 320 }}
                  allowClear
                  data-testid="sp-apply-target-keyword"
                />
                <span style={{ fontSize: 12, color: T.ink3 }} data-testid="sp-apply-target-count">
                  {A('target.count', '匹配团队')}：{targets?.length ?? 0}
                </span>
              </div>
              <Select
                value={targetId || undefined}
                placeholder={A('spTargetPlaceholder', '请选择要加入的团队')}
                style={{ width: '100%', maxWidth: 460, ...errBorder('target') }}
                data-testid="sp-apply-target-select"
                options={(targets ?? []).map((o) => ({
                  value: o.id,
                  label: `${o.name}${o.regionLabel ? ` · ${o.regionLabel}` : ''}`,
                }))}
                onChange={(v) => {
                  setTargetId(v ?? '');
                  clearErr('target');
                }}
              />
              {fieldErrors.target && <div style={{ marginTop: 4, fontSize: 11.5, color: '#8f1d24' }}>{fieldErrors.target}</div>}
            </div>
          ) : (
            <div data-testid="sp-apply-region-block">
              {fieldLabel(A('region.agentLabel', '代理辖区'), { required: true })}
              <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))' }}>
                <Select
                  value={provinceId || undefined}
                  placeholder={A('region.province', '请选择省份')}
                  allowClear
                  data-testid="sp-apply-region-province"
                  options={provinces.map((p) => ({ value: p.id, label: p.name }))}
                  onChange={(v) => {
                    setProvinceId(v ?? '');
                    setCityId('');
                    setDistrictId('');
                    clearErr('region');
                  }}
                />
                <Select
                  value={cityId || undefined}
                  placeholder={A('region.city', '请选择城市')}
                  disabled={!provinceId}
                  allowClear
                  data-testid="sp-apply-region-city"
                  options={cities.map((c) => ({ value: c.id, label: c.name }))}
                  onChange={(v) => {
                    setCityId(v ?? '');
                    setDistrictId('');
                    clearErr('region');
                  }}
                />
                <Select
                  value={districtId || undefined}
                  placeholder={A('region.district', '请选择区县')}
                  disabled={!cityId}
                  allowClear
                  data-testid="sp-apply-region-district"
                  options={districts.map((d) => ({ value: d.id, label: d.name }))}
                  onChange={(v) => {
                    setDistrictId(v ?? '');
                    clearErr('region');
                  }}
                />
              </div>
              {fieldErrors.region && <div style={{ marginTop: 4, fontSize: 11.5, color: '#8f1d24' }}>{fieldErrors.region}</div>}
            </div>
          )}
        </div>
      </Panel>

      {/* ── 主体资质材料：两种业务类型共用同一段 JSX（字段 = 账户详情「身份认证资料」User 表 9 字段） ──
          与运营端 UserApplyForm / web ApplyForm 同一套字段、文案、testid 与资料来源。 */}
      <div data-testid="panel-identity-material">
        <Panel title={A('material.title', '主体资质材料')} testId="apply-material-panel">
          <div style={{ padding: '14px 16px', background: FIELD_BG }}>
            <div style={{ fontSize: 12, color: T.ink3, lineHeight: 1.6, marginBottom: 4 }}>
              {A('material.hint', '材料随申请一并提交，代理商据此做资质一审；请填写与证件一致的信息。')}
            </div>
            <div style={{ fontSize: 12, color: '#14676b', lineHeight: 1.6, marginBottom: 12 }}>
              {A(
                'material.autofillHint',
                '已根据账户资料自动回填已有信息，请核对；资料中缺失的字段请手动填写（带 * 为必填）。',
              )}
            </div>

            {/* 行内标签布局：5 / 2 / 5 三列；住址与长期有效各跨右两列 */}
            <div style={{ display: 'grid', gridTemplateColumns: '5fr 2fr 5fr', gap: 10 }}>
              {inlineMaterial(
                A('material.applicantNameLabel', '申请人姓名'),
                true,
                <Input
                  value={identity.realName}
                  onChange={(e) => setId('realName', e.target.value)}
                  placeholder={A('material.applicantNamePh', '请填写真实姓名')}
                  style={{ ...errBorder('realName') }}
                  data-testid="material-realName"
                />,
                76,
                'realName',
              )}
              {inlineMaterial(
                A('material.genderLabel', '性别'),
                true,
                <Select
                  style={{ width: '100%', ...errBorder('gender') }}
                  value={identity.gender || undefined}
                  onChange={(v) => setId('gender', v ?? '')}
                  placeholder={A('material.selectPh', '请选择')}
                  options={GENDER_OPTIONS.map((g) => ({ value: g.value, label: g.label }))}
                  data-testid="material-gender"
                />,
                30,
                'gender',
              )}
              {inlineMaterial(
                A('material.nationLabel', '民族'),
                true,
                <Select
                  style={{ width: '100%', ...errBorder('nation') }}
                  value={identity.nation || undefined}
                  onChange={(v) => setId('nation', v ?? '')}
                  placeholder={A('material.selectPh', '请选择')}
                  showSearch
                  options={NATIONS_56.map((n) => ({ value: n, label: n }))}
                  data-testid="material-nation"
                />,
                30,
                'nation',
              )}
              {inlineMaterial(
                A('material.certNoLabel', '证件号码'),
                true,
                <Input
                  value={identity.idCard}
                  onChange={(e) => setId('idCard', e.target.value)}
                  placeholder={A('material.certNoPh', '身份证号 / 统一社会信用代码')}
                  style={{ ...errBorder('idCard') }}
                  data-testid="material-idCard"
                />,
                76,
                'idCard',
              )}
              <div style={{ gridColumn: 'span 2' }}>
                {inlineMaterial(
                  A('material.addressLabel', '住址'),
                  true,
                  <Input
                    value={identity.idCardAddress}
                    onChange={(e) => setId('idCardAddress', e.target.value)}
                    placeholder={A('material.addressPh', '请填写家庭住址')}
                    style={{ ...errBorder('idCardAddress') }}
                    data-testid="material-idCardAddress"
                  />,
                  40,
                  'idCardAddress',
                )}
              </div>
              {inlineMaterial(
                A('material.certExpireLabel', '证件有效期'),
                !identity.idCardLongTerm,
                <Input
                  type="date"
                  value={identity.idCardExpire}
                  disabled={identity.idCardLongTerm}
                  onChange={(e) => setId('idCardExpire', e.target.value)}
                  style={{ ...errBorder('idCardExpire') }}
                  data-testid="material-idCardExpire"
                />,
                86,
                'idCardExpire',
              )}
              <div style={{ gridColumn: 'span 2', display: 'flex', alignItems: 'center' }}>
                <Checkbox
                  checked={identity.idCardLongTerm}
                  onChange={(e) => setId('idCardLongTerm', e.target.checked)}
                  data-testid="material-idCardLongTerm"
                >
                  {A('material.certLongTerm', '证件长期有效')}
                </Checkbox>
              </div>
            </div>

            {/* 身份证正反面：共享 16:10 证件框，URL 直接写入 User.idCardFront / idCardBack */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 12 }}>
              <div style={{ width: '100%', maxWidth: 248, margin: '0 auto' }}>
                {certImageBox(
                  A('material.idCardFront', '身份证 · 人像面'),
                  identity.idCardFront,
                  'front',
                  'idCardFront',
                )}
              </div>
              <div style={{ width: '100%', maxWidth: 248, margin: '0 auto' }}>
                {certImageBox(
                  A('material.idCardBack', '身份证 · 国徽面'),
                  identity.idCardBack,
                  'back',
                  'idCardBack',
                )}
              </div>
            </div>

            {/* 其他资质附件：申请单业务附件，非身份资料副本 */}
            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: 12, color: T.ink3, marginBottom: 4 }}>
                {A('material.attachmentsLabel', '其他资质附件')}
                <span style={{ color: T.accent, marginLeft: 2 }}>*</span>
              </div>
              <label
                htmlFor="sp-apply-attachments"
                style={{
                  display: 'block',
                  borderRadius: 10,
                  border: fieldErrors.attachments ? '1px dashed #c02b33' : '1px dashed rgba(74,60,42,0.28)',
                  background: '#f4f1ec',
                  padding: '18px 12px',
                  textAlign: 'center',
                  cursor: 'pointer',
                }}
              >
                <input
                  id="sp-apply-attachments"
                  type="file"
                  multiple
                  accept="image/*,.pdf"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    uploadAttachments(e.target.files);
                    e.target.value = '';
                  }}
                />
                <div style={{ fontSize: 13, color: T.ink1 }}>
                  {A('material.uploadPick', '点击或拖拽身份证 / 证件照片到此处上传')}
                </div>
                <div style={{ fontSize: 11.5, color: T.ink3, marginTop: 4 }}>
                  {A('material.uploadTip', '支持 JPG / PNG / PDF · 单个文件 ≤ 10MB · 最多 6 个')}
                </div>
              </label>
              {attachments.length > 0 && (
                <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {attachments.map((u) => (
                    <span
                      key={u}
                      style={{ fontSize: 11.5, color: T.ink3, border: `1px solid ${T.border}`, borderRadius: 6, padding: '2px 8px' }}
                    >
                      {decodeURIComponent(u.split('/').pop() ?? u)}
                      <button
                        type="button"
                        onClick={() => setAttachments((p) => p.filter((x) => x !== u))}
                        style={{ border: 'none', background: 'transparent', color: '#8f1d24', cursor: 'pointer', marginLeft: 6 }}
                      >
                        ✕
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div style={{ fontSize: 11.5, color: T.ink3, marginTop: 4 }}>
                {A('material.attachmentsPh', '每行一个附件链接（营业执照 / 身份证正反面等）')}
              </div>
              {fieldErrors.attachments && (
                <div style={{ marginTop: 4, fontSize: 11.5, color: '#8f1d24' }}>{fieldErrors.attachments}</div>
              )}
            </div>
          </div>
        </Panel>
      </div>

      {/* ── 申请说明（与 web / 运营端表单同款：textarea + 字数 + 取消 / 提交） ── */}
      <Panel title={A('reasonTitle', '申请说明')}>
        <div style={{ padding: '14px 16px' }}>
          <LongTextArea
            value={reason}
            maxLength={MAX_REASON}
            rows={5}
            onChange={(e) => {
              setReason(e.target.value);
              clearErr('reason');
            }}
            placeholder={A('spReasonPlaceholder', '请填写你的特长或申请理由，便于受理方了解…')}
            status={fieldErrors.reason ? 'error' : undefined}
            aiScene="apply_reason"
          />
          <div style={{ marginTop: 6, fontSize: 12, color: T.ink3 }}>
            {A('spReasonHint', '岗位 / 资质由受理方在接收时确定')}
          </div>
          {fieldErrors.reason && <p style={{ margin: '4px 0 0', fontSize: 12, color: '#8f1d24' }}>{fieldErrors.reason}</p>}
          {error && (
            <p data-testid="sp-apply-error" style={{ margin: '8px 0 0', fontSize: 12.5, color: '#8f1d24' }}>
              {error}
            </p>
          )}
          <div style={{ marginTop: 12, display: 'flex', justifyContent: 'flex-end', gap: 12, alignItems: 'center' }}>
            {readonly && (
              <span style={{ fontSize: 12, color: T.ink3 }}>
                {A('readonlyFormHint', '当前为只读观测模式，如需提交请在顶栏「权限模式」切换为超级管理员')}
              </span>
            )}
            <Button disabled={submitting} onClick={cancelBack}>
              {A('cancelBack', '取消返回')}
            </Button>
            <Button
              type="primary"
              loading={submitting}
              disabled={readonly}
              data-testid="apply-submit-btn"
              onClick={submit}
            >
              {A('submit', '提交申请')}
            </Button>
          </div>
        </div>
      </Panel>
    </>
  );
};

export default SpApplyForm;
