/**
 * 用户视角 · 入驻申请（运营端镜像）
 *
 * 与 web 端 apps/web/src/user/Apply.tsx **同构**：web 是用户自助入口，
 * 本页是运营端「用户视角」下的同一页（ADMIN / AGENT 监督镜像 + USER 自助）。
 * 差异仅在数据作用域：所有端点都带 `userId=<objectScope.id>`，服务端
 * `UserConsoleController.resolveUserId` 决定归属（USER 恒取本人，ADMIN/AGENT 走辖区校验）。
 *
 * 双隧道语义（勿混淆）：
 *   ① 加入 JOIN：加入已有服务商 / 代理商团队，身份仍是普通用户 → 目标团队拥有者审批。
 *   ② 入驻 SETTLE：资格升级，User.role 变更 → 总台 ADMIN 初审 / 终审。
 *
 * ⚠️ 术语：正式文案统一「入驻」，不用「入住」。
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button, Input, Radio, Select, Checkbox, message } from 'antd';
import { useCustom } from '@refinedev/core';
import { PageHead } from '../../components/ui/PageHead';
import { Panel } from '../../components/ui/Panel';
import { Pill } from '../../components/ui/Pill';
import { EmptyState } from '../../components/common/EmptyState';
import { useLayer } from '../../providers/layerContext';
import { t } from '../../i18n/t';
import { T } from '../../config/theme';
import { cleanCode } from '../../config/labels';
import { API_URL, authHeaders, jsonHeaders } from '../../utility';
import { ApplyTable } from '../../components/user/applyTable';
import { roleLabelOf, scopeDisplayName, type ApplyRowView, type ApplyKind, type OrgLayer } from '../../components/user/applyDetail';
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

type ApplyMode = ApplyKind;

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

/** 6 种服务类型（与运营端 SERVICE_ROLE_KEYS 同一语义，键指向 common namespace） */
const SERVICE_SCOPES: { value: string; key: string; zh: string }[] = [
  { value: 'DESIGN', key: 'design', zh: '策划设计' },
  { value: 'PHOTO', key: 'photo', zh: '影像摄影' },
  { value: 'VENUE', key: 'venue', zh: '场地布置' },
  { value: 'FLORAL', key: 'floral', zh: '花艺礼赠' },
  { value: 'STEWARD', key: 'steward', zh: '仪式执事' },
  { value: 'PERFORM', key: 'perform', zh: '演艺星团' },
];

const MAX_REASON = 500;

const A = (k: string, zh: string) => t(`common:userCenter.apply.${k}`, zh);

const dt = (v: any) => (v ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : '—');
const maskPhone = (p?: string | null) => (p ? `${p.slice(0, 3)}****${p.slice(-4)}` : '—');

export const UserApply = () => {
  const { objectScope, readonly } = useLayer();
  const uid = objectScope?.id;
  const qs = uid ? `?userId=${uid}` : '';

  /* ── 表单状态 ── */
  const [mode, setMode] = useState<ApplyMode>('JOIN');
  const [layer, setLayer] = useState<OrgLayer>('PROVIDER');
  const [tree, setTree] = useState<RegionNode[]>([]);
  const [provinceId, setProvinceId] = useState('');
  const [cityId, setCityId] = useState('');
  const [districtId, setDistrictId] = useState('');
  const [keyword, setKeyword] = useState('');
  const [targetId, setTargetId] = useState('');
  const [scopes, setScopes] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  /* ── 主体资质材料：与账户详情「身份认证资料」同一份 User 表资料（单一数据源） ── */
  const [identity, setIdentity] = useState<IdentityMaterialFields>(EMPTY_IDENTITY_MATERIAL);
  const [attachments, setAttachments] = useState<string[]>([]);
  const [certBusy, setCertBusy] = useState<'front' | 'back' | ''>('');
  const [submitting, setSubmitting] = useState(false);

  const isJoin = mode === 'JOIN';
  const provinces = useMemo(() => tree.filter((r) => r.level === 1), [tree]);
  const cities = useMemo(() => provinces.find((p) => p.id === provinceId)?.children ?? [], [provinces, provinceId]);
  const districts = useMemo(() => cities.find((c) => c.id === cityId)?.children ?? [], [cities, cityId]);

  /** 当前已选区域（取最末一级） */
  const selectedRegion = useMemo(() => {
    const p = provinces.find((x) => x.id === provinceId);
    if (!p) return null;
    const c = cities.find((x) => x.id === cityId);
    const d = districts.find((x) => x.id === districtId);
    const last = d ?? c ?? p;
    const names = [p.name, c?.name, d?.name].filter(Boolean) as string[];
    return { id: last.id, label: names.join(' / '), regionPath: last.regionPath ?? null };
  }, [provinces, cities, districts, provinceId, cityId, districtId]);

  /* ── 列表数据 ── */
  const { data: joinData, isLoading: loadingJoins, refetch: refetchJoins } = useCustom<any[]>({
    url: `user/join-applications${qs}`,
    method: 'get',
    queryOptions: { retry: false },
  });
  const { data: qualData, isLoading: loadingQuals, refetch: refetchQuals } = useCustom<any[]>({
    url: `user/qualifications${qs}`,
    method: 'get',
    queryOptions: { retry: false },
  });
  const { data: dashData } = useCustom<any>({
    url: `user/dashboard${qs}`,
    method: 'get',
    queryOptions: { retry: false },
  });
  const targets = useCustom<JoinTarget[]>({
    url: `user/join-targets?orgType=${layer}&regionId=${selectedRegion?.id ?? ''}&keyword=${encodeURIComponent(keyword)}`,
    method: 'get',
    queryOptions: { retry: false, enabled: isJoin },
  }).data?.data;

  const rows: ApplyRowView[] = useMemo(() => {
    const joins = (Array.isArray(joinData?.data) ? joinData!.data : []) as any[];
    const quals = (Array.isArray(qualData?.data) ? qualData!.data : []) as any[];
    return [
      ...joins.map((j) => ({
        id: j.id,
        code: j.code ?? cleanCode(j.id),
        kind: 'JOIN' as const,
        orgName: j.orgName ?? '—',
        layer: (j.orgType === 'AGENT' ? 'AGENT' : 'PROVIDER') as OrgLayer,
        status: j.status,
        createdAt: j.createdAt,
        reviewNote: j.reviewNote,
        // 主体名称第 3 段（区域短名）来源：申请单提交时记录的区域链
        regionLabel: j.regionLabel ?? null,
      })),
      ...quals.map((q) => ({
        id: q.id,
        code: q.code ?? cleanCode(q.id),
        kind: 'SETTLE' as const,
        orgName: q.kind === 'agent' ? A('layer.agent', '代理商') : A('layer.provider', '服务商'),
        layer: (q.kind === 'agent' ? 'AGENT' : 'PROVIDER') as OrgLayer,
        status: q.status,
        createdAt: q.createdAt,
        reviewNote: q.reviewNote,
        regionLabel: q.regionLabel ?? null,
      })),
    ].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }, [joinData, qualData]);

  /** 身份卡展示名：优先监督对象名（去掉「（角色·手机号）」后缀）→ 档案昵称 / 实名 */
  const profile = dashData?.data?.profile;
  /** 身份资料快照键：稳定触发自动回填，避免 useCustom 每次 render 的新对象引用导致重复 setState */
  const profileKey = profile ? JSON.stringify(readIdentityMaterial(profile)) : '';
  const displayName =
    scopeDisplayName(objectScope) || profile?.nickname || profile?.realName || '未命名用户';
  /** 已加入团队：由「加入」通道中已通过的申请推出（无需额外端点） */
  const joinedTeams = rows.filter((r) => r.kind === 'JOIN' && r.status === 'APPROVED').map((r) => r.orgName);

  /* ── 主体资质材料：从「身份认证资料」(user/dashboard profile) 自动回填 ──
   * 逐字段合并而非整体覆盖：dashboard.profile 恒为完整 User 表投影，可补齐登录态缺的 8 个字段；
   * 同时不覆盖用户已输入 / 修改的值（运营端代管他人时 profile 会异步刷新）。 */
  useEffect(() => {
    if (profile) setIdentity((prev) => mergeIdentityMaterial(prev, readIdentityMaterial(profile)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileKey]);

  /* ── 区域树 ── */
  useEffect(() => {
    fetch(`${API_URL}/regions/tree`, { headers: authHeaders() })
      .then((r) => r.json())
      .then((b) => setTree(Array.isArray(b) ? b : []))
      .catch(() => setTree([]));
  }, []);

  /* ── 目标切换：旧选择不再在候选列表里则清空 ── */
  useEffect(() => {
    if (targets && !targets.some((x) => x.id === targetId)) setTargetId('');
  }, [targets, targetId]);

  const reload = useCallback(() => {
    refetchJoins();
    refetchQuals();
  }, [refetchJoins, refetchQuals]);

  /** 写入单个身份资料字段（User 表字段，与 web 业务申请表单同契约） */
  const setId = <K extends keyof IdentityMaterialFields>(key: K, value: IdentityMaterialFields[K]) =>
    setIdentity((prev) => ({ ...prev, [key]: value }));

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
      message.error(e?.message || '上传失败，请重试');
    } finally {
      setCertBusy('');
    }
  }

  async function uploadAttachments(files: FileList | null) {
    try {
      const urls = await uploadFiles(Array.from(files ?? []).slice(0, Math.max(0, 6 - attachments.length)));
      if (urls.length) setAttachments((p) => [...p, ...urls]);
    } catch (e: any) {
      message.error(e?.message || '上传失败，请重试');
    }
  }

  async function submit() {
    const reasonText = reason.trim();
    if (!reasonText) return void message.warning(A('reasonRequired', '请填写申请说明'));
    if (isJoin && !targetId) return void message.warning(A('needTarget', '请选择要加入的团队'));
    if (!isJoin && layer === 'AGENT' && !selectedRegion) return void message.warning(A('needRegion', '代理商入驻须选择完整辖区（省 / 市 / 区县）'));
    if (!isJoin && layer === 'PROVIDER' && scopes.length === 0) return void message.warning(A('needScope', '请至少选择一项服务类型'));
    // 主体资质材料（入驻隧道）：与 web 表单同口径的带 * 字段校验
    if (!isJoin) {
      const miss: string[] = [];
      if (!identity.realName.trim()) miss.push('申请人姓名');
      if (!identity.gender.trim()) miss.push('性别');
      if (!identity.nation.trim()) miss.push('民族');
      if (!identity.idCard.trim()) miss.push('证件号码');
      if (!identity.idCardAddress.trim()) miss.push('住址');
      if (!identity.idCardLongTerm && !identity.idCardExpire.trim()) miss.push('证件有效期');
      if (!attachments.length) miss.push('其他资质附件');
      if (miss.length) return void message.warning(`请补充主体资质材料：${miss.join('、')}`);
    }

    setSubmitting(true);
    try {
      const path = isJoin ? 'user/join-applications' : 'user/qualifications';
      const body = isJoin
        ? {
            userId: uid,
            orgType: layer,
            orgId: targetId,
            regionPath: selectedRegion?.regionPath ?? null,
            regionLabel: selectedRegion?.label ?? null,
            reason: reasonText,
          }
        : {
            userId: uid,
            kind: layer === 'AGENT' ? 'agent' : 'provider',
            reason: reasonText,
            serviceScopes: layer === 'PROVIDER' ? scopes : [],
            regionPath: selectedRegion?.regionPath ?? null,
            regionLabel: selectedRegion?.label ?? null,
            // 单一数据源：只提交身份资料对象，服务端同事务写 User 表（不再传材料副本）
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
      if (b?.duplicated) message.info(A('duplicated', '你已提交过同类申请，请勿重复提交'));
      else message.success(A('submitted', '申请已提交，请等待审批'));
      setReason('');
      setScopes([]);
      setTargetId('');
      reload();
    } catch (e: any) {
      message.error(e?.message || A('submitFailed', '提交失败，请稍后重试'));
    } finally {
      setSubmitting(false);
    }
  }

  async function withdraw(row: ApplyRowView) {
    try {
      const path = row.kind === 'JOIN' ? `user/join-applications/${row.id}` : `user/qualifications/${row.id}`;
      const res = await fetch(`${API_URL}/${path}${qs}`, { method: 'DELETE', headers: authHeaders() });
      if (!res.ok) {
        const b = await res.json().catch(() => ({}));
        throw new Error(b?.message || '撤回失败');
      }
      message.success(A('withdrawn', '已撤回'));
      reload();
    } catch (e: any) {
      message.error(e?.message || A('withdrawFailed', '撤回失败'));
    }
  }

  const canWrite = !readonly;
  const loading = loadingJoins || loadingQuals;

  /** 可编辑重提的状态集合（与 web 端双隧道同口径：仅「已驳回 / 已撤回」） */
  const EDITABLE_STATUSES = ['REJECTED', 'WITHDRAWN'];
  /** 行内展开详情：当前展开的申请 id + 已加载详情缓存 + 加载态 */
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detailMap, setDetailMap] = useState<Record<string, any>>({});
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);

  async function toggleDetail(row: ApplyRowView) {
    if (expandedId === row.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(row.id);
    if (detailMap[row.id]) return;
    setDetailLoadingId(row.id);
    try {
      const url = row.kind === 'JOIN' ? `user/join-applications/${row.id}` : `user/qualifications/${row.id}`;
      const res = await fetch(`${API_URL}/${url}${qs}`, { headers: authHeaders() });
      const b = await res.json().catch(() => ({}));
      setDetailMap((m) => ({ ...m, [row.id]: res.ok ? b?.data ?? b : null }));
    } catch {
      setDetailMap((m) => ({ ...m, [row.id]: null }));
    } finally {
      setDetailLoadingId(null);
    }
  }

  function editResubmitAdmin(row: ApplyRowView) {
    message.info(A('editResubmitHint', '编辑并重新提交请在 web 端「资格申请」页操作'));
  }

  const radioCard = (checked: boolean, label: string, desc: string, onClick: () => void) => (
    <button
      type="button"
      onClick={onClick}
      style={{
        display: 'block',
        width: '100%',
        textAlign: 'left',
        padding: '9px 12px',
        borderRadius: 10,
        border: `1px solid ${checked ? T.accent : T.border}`,
        background: checked ? T.accentSoft ?? T.panel2 : T.bg,
        cursor: 'pointer',
        marginBottom: 8,
      }}
    >
      <div style={{ fontSize: 13.5, fontWeight: checked ? 650 : 500, color: checked ? T.accent : T.ink1 }}>{label}</div>
      <div style={{ fontSize: 12, color: T.ink3, marginTop: 2, lineHeight: 1.4 }}>{desc}</div>
    </button>
  );

  const fieldLabel = (text: string) => (
    <div style={{ marginBottom: 6, fontSize: 12.5, fontWeight: 600, color: T.ink3 }}>{text}</div>
  );

  /** 主体资质材料：行内标签（标签在左、控件在右），与 web 业务申请表单同一布局 */
  const inlineMaterial = (label: string, required: boolean, control: ReactNode, labelWidth = 76) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
      <span style={{ width: labelWidth, flex: 'none', whiteSpace: 'nowrap', fontSize: 12, color: T.ink3 }}>
        {label}
        {required && <span style={{ color: T.accent, marginLeft: 2 }}>*</span>}
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>{control}</div>
    </div>
  );

  /** 证件框统一走共享组件（16:10 + hover 预览 / 替换 / 删除），与 web 端、账户详情同口径 */
  const certImageBox = (
    label: string,
    _inputId: string,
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

  return (
    <>
      <PageHead
        title={t('common:userCenter.menu.apply', '入驻申请')}
        sub={A('sub', '加入已有代理商 / 服务商团队，或申请升级为服务商 / 代理商')}
        chip={readonly ? A('readonlyChip', '只读') : undefined}
      />

      {/* ── 身份卡 ── */}
      <Panel title={A('identityTitle', '我的身份')}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '14px 16px', flexWrap: 'wrap' }}>
          <span
            style={{
              width: 56,
              height: 56,
              borderRadius: '50%',
              background: T.avatarGrad,
              color: T.onAccent,
              display: 'grid',
              placeItems: 'center',
              fontSize: 20,
              fontWeight: 700,
              flex: 'none',
            }}
          >
            {String(displayName).slice(0, 1)}
          </span>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <b style={{ fontSize: 15, color: T.ink1 }}>{displayName}</b>
              <Pill tone="mut">{cleanCode(profile?.id ?? uid ?? '')}</Pill>
              <Pill tone={profile?.role && profile.role !== 'USER' ? 'ok' : 'mut'}>{roleLabelOf(profile?.role)}</Pill>
            </div>
            <div style={{ marginTop: 3, fontSize: 12.5, color: T.ink3 }}>{maskPhone(profile?.phone)}</div>
            {joinedTeams.length > 0 && (
              <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12, color: T.ink3 }}>
                <span>{A('joinedTeams', '已加入团队')}</span>
                {joinedTeams.map((n) => (
                  <Pill key={n} tone="ok">
                    {n}
                  </Pill>
                ))}
              </div>
            )}
          </div>
        </div>
      </Panel>

      {/* ── 我的申请（与 web 端、服务商视角同一张表：字段 / 格式 / 排序 / 操作一致） ── */}
      <Panel title={A('myTitle', '我的申请')} hint={A('myHint', '可在审批完成前撤回')}>
        <div style={{ padding: '12px 16px' }}>
          {loading && !rows.length ? (
            <EmptyState description="加载中…" />
          ) : rows.length === 0 ? (
            <EmptyState description={A('emptyMine', '暂无申请记录')} />
          ) : (
            <ApplyTable
              rows={rows}
              applicantName={displayName}
              applicantRole={roleLabelOf(profile?.role)}
              canWrite={canWrite}
              expandedId={expandedId}
              detail={expandedId ? detailMap[expandedId] : null}
              detailLoading={detailLoadingId === expandedId}
              onWithdraw={withdraw}
              onEditResubmit={editResubmitAdmin}
              onToggleDetail={toggleDetail}
            />
          )}
        </div>
      </Panel>

      {/* 只读观测模式下提示：用户视角默认只读（观测镜头口径），写入口随「权限模式」解除 */}
      {readonly && (
        <Panel>
          <div style={{ padding: '12px 16px', fontSize: 12.5, color: T.ink3, lineHeight: 1.7 }}>
            当前为<b>只读观测模式</b>，仅展示该用户的入驻 / 加入申请档案。
            如需代为提交申请或撤回，请在顶栏「权限模式」切换到超级管理员后操作。
          </div>
        </Panel>
      )}

      {/* ── 申请方式（只读视角隐藏写入口）── */}
      {canWrite && (
        <>
          <Panel title={A('wayTitle', '申请方式')}>
            <div style={{ padding: '14px 16px', display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))' }}>
              <div>
                {fieldLabel(A('mode.label', '申请类型'))}
                {radioCard(isJoin, A('mode.join', '加入'), A('mode.joinDesc', '加入已有的服务商 / 代理商团队，身份仍为普通用户'), () => setMode('JOIN'))}
                {radioCard(!isJoin, A('mode.settle', '入驻'), A('mode.settleDesc', '资格升级成为服务商 / 代理商主体，由总台审批'), () => setMode('SETTLE'))}
              </div>
              <div>
                {fieldLabel(A('layer.label', '申请层次'))}
                {radioCard(layer === 'PROVIDER', A('layer.provider', '服务商'), A('layer.providerDesc', '提供婚礼服务，管理作品与模板'), () => setLayer('PROVIDER'))}
                {radioCard(layer === 'AGENT', A('layer.agent', '代理商'), A('layer.agentDesc', '管辖指定辖区（省 / 市 / 区县）'), () => setLayer('AGENT'))}
              </div>
            </div>

            <div style={{ padding: '0 16px 14px' }}>
              {fieldLabel(
                `${A('region.label', '所属区域')}${!isJoin && layer === 'PROVIDER' ? `（${A('region.optional', '选填')}）` : ''}`,
              )}
              <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))' }}>
                <Select
                  value={provinceId || undefined}
                  placeholder={A('region.province', '请选择省份')}
                  allowClear
                  options={provinces.map((p) => ({ value: p.id, label: p.name }))}
                  onChange={(v) => {
                    setProvinceId(v ?? '');
                    setCityId('');
                    setDistrictId('');
                  }}
                />
                <Select
                  value={cityId || undefined}
                  placeholder={A('region.city', '请选择城市')}
                  disabled={!provinceId}
                  allowClear
                  options={cities.map((c) => ({ value: c.id, label: c.name }))}
                  onChange={(v) => {
                    setCityId(v ?? '');
                    setDistrictId('');
                  }}
                />
                <Select
                  value={districtId || undefined}
                  placeholder={A('region.district', '请选择区县')}
                  disabled={!cityId}
                  allowClear
                  options={districts.map((d) => ({ value: d.id, label: d.name }))}
                  onChange={(v) => setDistrictId(v ?? '')}
                />
              </div>
            </div>

            {/* 归属团队：仅「加入」隧道可见（「入驻」为资格升级，无需选择目标团队） */}
            {isJoin && (
              <div style={{ padding: '0 16px 14px' }}>
                {fieldLabel(A('target.label', '归属团队'))}
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
                  <Input
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                    placeholder={A('target.search', '搜索团队名称 / 手机号…')}
                    style={{ maxWidth: 320 }}
                    allowClear
                  />
                  <span style={{ fontSize: 12, color: T.ink3 }}>
                    {A('target.count', '匹配团队')}：{targets?.length ?? 0}
                  </span>
                </div>
                <Select
                  value={targetId || undefined}
                  placeholder={A('target.placeholder', '请选择要加入的团队')}
                  style={{ width: '100%', maxWidth: 460 }}
                  options={(targets ?? []).map((o) => ({
                    value: o.id,
                    label: `${o.name}${o.regionLabel ? ` · ${o.regionLabel}` : ''}`,
                  }))}
                  onChange={(v) => setTargetId(v ?? '')}
                />
              </div>
            )}

            {/* 服务类型：仅「入驻服务商」需要（资质必填项） */}
            {!isJoin && layer === 'PROVIDER' && (
              <div style={{ padding: '0 16px 14px' }}>
                {fieldLabel(A('scope.label', '服务类型'))}
                <Checkbox.Group
                  value={scopes}
                  onChange={(v) => setScopes(v as string[])}
                  options={SERVICE_SCOPES.map((s) => ({ value: s.value, label: t(`common:userCenter.svc.${s.key}`, s.zh) }))}
                />
              </div>
            )}
          </Panel>

          {/* ── 主体资质材料（仅入驻隧道）：字段 = 账户详情「身份认证资料」User 表字段 ── */}
          {!isJoin && (
            <Panel title={A('material.title', '主体资质材料')}>
              <div style={{ padding: '14px 16px', background: '#faf7f1' }} data-testid="panel-identity-material">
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
                      data-testid="material-realName"
                    />,
                    76,
                  )}
                  {inlineMaterial(
                    A('material.genderLabel', '性别'),
                    true,
                    <Select
                      style={{ width: '100%' }}
                      value={identity.gender || undefined}
                      onChange={(v) => setId('gender', v ?? '')}
                      placeholder={A('material.selectPh', '请选择')}
                      options={GENDER_OPTIONS.map((g) => ({ value: g.value, label: g.label }))}
                      data-testid="material-gender"
                    />,
                    30,
                  )}
                  {inlineMaterial(
                    A('material.nationLabel', '民族'),
                    true,
                    <Select
                      style={{ width: '100%' }}
                      value={identity.nation || undefined}
                      onChange={(v) => setId('nation', v ?? '')}
                      placeholder={A('material.selectPh', '请选择')}
                      showSearch
                      options={NATIONS_56.map((n) => ({ value: n, label: n }))}
                      data-testid="material-nation"
                    />,
                    30,
                  )}
                  {inlineMaterial(
                    A('material.certNoLabel', '证件号码'),
                    true,
                    <Input
                      value={identity.idCard}
                      onChange={(e) => setId('idCard', e.target.value)}
                      placeholder={A('material.certNoPh', '身份证号 / 统一社会信用代码')}
                      data-testid="material-idCard"
                    />,
                    76,
                  )}
                  <div style={{ gridColumn: 'span 2' }}>
                    {inlineMaterial(
                      A('material.addressLabel', '住址'),
                      true,
                      <Input
                        value={identity.idCardAddress}
                        onChange={(e) => setId('idCardAddress', e.target.value)}
                        placeholder={A('material.addressPh', '请填写家庭住址')}
                        data-testid="material-idCardAddress"
                      />,
                      40,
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
                      data-testid="material-idCardExpire"
                    />,
                    86,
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

                {/* 身份证正反面：共享 16:10 证件框（两列内居中），与账户详情同口径 */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 12 }}>
                  <div style={{ width: '100%', maxWidth: 248, margin: '0 auto' }}>
                    {certImageBox(
                      A('material.idCardFront', '身份证 · 人像面'),
                      'admin-apply-cert-front',
                      identity.idCardFront,
                      'front',
                      'idCardFront',
                    )}
                  </div>
                  <div style={{ width: '100%', maxWidth: 248, margin: '0 auto' }}>
                    {certImageBox(
                      A('material.idCardBack', '身份证 · 国徽面'),
                      'admin-apply-cert-back',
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
                    htmlFor="admin-apply-attachments"
                    style={{
                      display: 'block',
                      borderRadius: 10,
                      border: '1px dashed rgba(74,60,42,0.28)',
                      background: '#f4f1ec',
                      padding: '18px 12px',
                      textAlign: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      id="admin-apply-attachments"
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
                </div>
              </div>
            </Panel>
          )}

          <Panel title={A('reasonTitle', '申请说明')}>
            <div style={{ padding: '14px 16px' }}>
              <Input.TextArea
                value={reason}
                maxLength={MAX_REASON}
                rows={5}
                onChange={(e) => setReason(e.target.value)}
                placeholder={A('reasonPlaceholder', '请填写你的特长或申请理由，便于团队负责人了解…')}
              />
              <div style={{ marginTop: 6, display: 'flex', justifyContent: 'space-between', fontSize: 12, color: T.ink3 }}>
                <span>{A('reasonHint', '岗位由团队负责人在接收时确定，细粒度权限随后配置')}</span>
                <span>
                  {reason.length} / {MAX_REASON}
                </span>
              </div>
              <div style={{ marginTop: 12, display: 'flex', justifyContent: 'flex-end' }}>
                <Button type="primary" loading={submitting} onClick={submit}>
                  {A('submit', '提交申请')}
                </Button>
              </div>
            </div>
          </Panel>
        </>
      )}
    </>
  );
};

export default UserApply;
