/**
 * 服务商视角 · 资格申请（运营端镜像，挂在「资质中心」分组）
 *
 * 与 web 端 apps/web/src/user/Apply.tsx 及运营端「用户视角」UserApply.tsx **同构**：
 * 字段结构、记录展示、折叠 / 展开交互、状态操作规则三端完全一致。
 *
 * 业务规则（产品裁定，补充于本轮）：
 *  - 服务商「新建申请」只暴露两个选项，且都落在 AGENT 层：
 *      ① 加入代理商团队（JOIN，orgType=AGENT）→ 提交给该代理商受理；
 *      ② 成为代理商（SETTLE，kind='agent'）→ 提交给管理总台审核。
 *  - 无「服务商」选项（既不能加入服务商团队，也不能成为服务商）。
 *
 * 数据作用域：所有端点都带 `userId=<objectScope.id>`；服务商自助时 objectScope 为空，
 * 服务端 `UserConsoleController.resolveUserId` 恒取本人（见同文件 resolveUserId 注释），
 * ADMIN 视察服务商时挂 subject 取该服务商名下全部申请（含升级前以 USER 提交的）。
 *
 * ⚠️ 术语：正式文案统一「入驻 / 资格」，不用「入住」。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Input, Radio, Select, message } from 'antd';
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


const MAX_REASON = 500;

const A = (k: string, zh: string) => t(`common:userCenter.apply.${k}`, zh);

const dt = (v: any) => (v ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : '—');
const maskPhone = (p?: string | null) => (p ? `${p.slice(0, 3)}****${p.slice(-4)}` : '—');

export const SpQualificationApply = () => {
  const { objectScope, readonly } = useLayer();
  const uid = objectScope?.id;
  const qs = uid ? `?userId=${uid}` : '';

  /* ── 表单状态 ── */
  const [mode, setMode] = useState<ApplyMode>('JOIN');
  // 服务商视角仅允许落到 AGENT 层：① JOIN 加入代理商团队 ② SETTLE 成为代理商
  const layer: OrgLayer = 'AGENT';
  const [tree, setTree] = useState<RegionNode[]>([]);
  const [provinceId, setProvinceId] = useState('');
  const [cityId, setCityId] = useState('');
  const [districtId, setDistrictId] = useState('');
  const [keyword, setKeyword] = useState('');
  const [targetId, setTargetId] = useState('');
  const [reason, setReason] = useState('');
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
  // 加入代理商团队：候选团队恒为 AGENT 层（与业务规则一致）
  const targets = useCustom<JoinTarget[]>({
    url: `user/join-targets?orgType=AGENT&regionId=${selectedRegion?.id ?? ''}&keyword=${encodeURIComponent(keyword)}`,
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
  const displayName =
    scopeDisplayName(objectScope) || profile?.nickname || profile?.realName || '未命名用户';
  /** 已加入团队：由「加入」通道中已通过的申请推出（无需额外端点） */
  const joinedTeams = rows.filter((r) => r.kind === 'JOIN' && r.status === 'APPROVED').map((r) => r.orgName);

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

  async function submit() {
    const reasonText = reason.trim();
    if (!reasonText) return void message.warning(A('reasonRequired', '请填写申请说明'));
    if (isJoin && !targetId) return void message.warning(A('needTarget', '请选择要加入的团队'));
    if (!isJoin && layer === 'AGENT' && !selectedRegion) return void message.warning(A('spNeedRegion', '请选择完整的代理辖区（省 / 市 / 区县）'));

    setSubmitting(true);
    try {
      const path = isJoin ? 'user/join-applications' : 'user/qualifications';
      const body = isJoin
        ? {
            userId: uid,
            orgType: 'AGENT',
            orgId: targetId,
            regionPath: selectedRegion?.regionPath ?? null,
            regionLabel: selectedRegion?.label ?? null,
            reason: reasonText,
          }
        : {
            userId: uid,
            kind: 'agent',
            reason: reasonText,
            serviceScopes: [] as string[],
            regionPath: selectedRegion?.regionPath ?? null,
            regionLabel: selectedRegion?.label ?? null,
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
        background: checked ? (T.accentSoft ?? T.panel2) : T.bg,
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

  return (
    <>
      <PageHead
        title={A('spTitle', '资格申请')}
        sub={A('spSub', '加入已有代理商团队（由代理商受理），或申请升级为代理商（由管理总台审核）')}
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

      {/* ── 我的申请（与 web 端、用户视角同一张表：字段 / 格式 / 排序 / 操作一致） ── */}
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

      {/* 只读观测模式下提示：视察服务商时默认只读，写入口随「权限模式」解除 */}
      {readonly && (
        <Panel>
          <div style={{ padding: '12px 16px', fontSize: 12.5, color: T.ink3, lineHeight: 1.7 }}>
            当前为<b>只读观测模式</b>，仅展示该服务商的资格申请档案。
            如需代为提交申请或撤回，请在顶栏「权限模式」切换到超级管理员后操作。
          </div>
        </Panel>
      )}

      {/* ── 新建申请（只读视角隐藏写入口）── */}
      {canWrite && (
        <>
          <Panel title={A('spWayTitle', '新建申请')}>
            <div style={{ padding: '14px 16px', display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))' }}>
              <div>
                {fieldLabel(A('mode.label', '申请类型'))}
                {radioCard(
                  isJoin,
                  A('mode.joinAgent', '加入代理商团队'),
                  A('mode.joinAgentDesc', '加入已有代理商团队，身份仍为服务商，由该代理商受理'),
                  () => setMode('JOIN'),
                )}
                {radioCard(
                  !isJoin,
                  A('mode.settleAgent', '成为代理商'),
                  A('mode.settleAgentDesc', '资格升级为代理商主体，由管理总台审核'),
                  () => setMode('SETTLE'),
                )}
              </div>
            </div>

            {/* 成为代理商：必须选择完整辖区（省 / 市 / 区县） */}
            {!isJoin && (
              <div style={{ padding: '0 16px 14px' }}>
                {fieldLabel(A('region.agentLabel', '代理辖区'))}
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
            )}

            {/* 加入代理商团队：选择目标代理商 */}
            {isJoin && (
              <div style={{ padding: '0 16px 14px' }}>
                {fieldLabel(A('target.agentLabel', '目标代理商'))}
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
                  <Input
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                    placeholder={A('target.search', '搜索代理商名称 / 手机号…')}
                    style={{ maxWidth: 320 }}
                    allowClear
                  />
                  <span style={{ fontSize: 12, color: T.ink3 }}>
                    {A('target.count', '匹配团队')}：{targets?.length ?? 0}
                  </span>
                </div>
                <Select
                  value={targetId || undefined}
                  placeholder={A('target.placeholder', '请选择要加入的代理商团队')}
                  style={{ width: '100%', maxWidth: 460 }}
                  options={(targets ?? []).map((o) => ({
                    value: o.id,
                    label: `${o.name}${o.regionLabel ? ` · ${o.regionLabel}` : ''}`,
                  }))}
                  onChange={(v) => setTargetId(v ?? '')}
                />
              </div>
            )}
          </Panel>

          <Panel title={A('reasonTitle', '申请说明')}>
            <div style={{ padding: '14px 16px' }}>
              <Input.TextArea
                value={reason}
                maxLength={MAX_REASON}
                rows={5}
                onChange={(e) => setReason(e.target.value)}
                placeholder={A('spReasonPlaceholder', '请填写你的特长或申请理由，便于受理方了解…')}
              />
              <div style={{ marginTop: 6, display: 'flex', justifyContent: 'space-between', fontSize: 12, color: T.ink3 }}>
                <span>{A('spReasonHint', '岗位 / 资质由受理方在接收时确定')}</span>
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

export default SpQualificationApply;
