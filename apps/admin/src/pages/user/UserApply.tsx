/**
 * 用户视角 · 资格申请（运营端镜像，路由 /user/apply）
 *
 * 🔴 2026-11-13：以 **web 端 apps/web/src/user/Apply.tsx 为唯一基准** 对齐详情页。
 * 本页只保留两个板块，顺序与 web 完全一致：
 *   我的身份 → 我的申请（业务申请流水：在途可撤回、编辑重提、进度详情）
 * 页头统一「新建业务申请」按钮，点击后进入独立页 /user/apply-form
 * （见 UserApplyForm.tsx）完成表单填写，表单进入方式与 web 一致。
 *
 * 原运营端额外的「申请方式」板块，及其关联的写入口 / 按钮 / 表单项 /
 * 「只读观测模式」提示文案 / 跳转逻辑，已整体移出详情页，不再渲染；
 * 板块顺序、按钮名称、文案表达、交互入口、操作反馈均与 web 端同口径。
 *
 * 与 web 端的差异仅在数据作用域：所有端点都带 `userId=<objectScope.id>`，
 * 服务端 `UserConsoleController.resolveUserId` 决定归属
 * （USER 恒取本人，ADMIN/AGENT 走辖区校验）。
 *
 * ⚠️ 术语：正式文案统一「入驻」，不用「入住」。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from 'antd';
import { useCustom } from '@refinedev/core';
import { PageHead } from '../../components/ui/PageHead';
import { Panel } from '../../components/ui/Panel';
import { Pill } from '../../components/ui/Pill';
import { EmptyState } from '../../components/common/EmptyState';
import { useLayer } from '../../providers/layerContext';
import { t } from '../../i18n/t';
import { T } from '../../config/theme';
import { cleanCode } from '../../config/labels';
import { API_URL, authHeaders } from '../../utility';
import { ApplyTable } from '../../components/user/applyTable';
import { roleLabelOf, scopeDisplayName, type ApplyRowView, type OrgLayer } from '../../components/user/applyDetail';

const A = (k: string, zh: string) => t(`common:userCenter.apply.${k}`, zh);

const maskPhone = (p?: string | null) => (p ? `${p.slice(0, 3)}****${p.slice(-4)}` : '—');

export const UserApply = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { objectScope, readonly } = useLayer();
  const uid = objectScope?.id;
  const qs = uid ? `?userId=${uid}` : '';

  /* ── 流转中心深链（2026-11-13 第八轮）──
   * 申请人视角的 TEAM_JOIN 镜像单没有「审核」权限，落点改为本页并带上
   * 工单号 / 业务编号 / 领域对象 id；此处按参数精确展开那一条申请，
   * 避免「点哪张单都落到同一个与工单无关的页面」。 */
  const [params] = useSearchParams();
  const fromFlow = params.get('from') === 'flow';
  const focusCode = params.get('code') ?? '';
  const focusTicket = params.get('ticket') ?? '';
  const focusBizId = params.get('bizId') ?? '';
  const focusApplied = useRef(false);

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

  /** 提交 / 撤回后的内联回执（与 web 端同款：表单页提交完成带回 state.toast） */
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  useEffect(() => {
    const back = (location.state as any)?.toast;
    if (back) setNotice({ tone: 'ok', text: back });
    // 依赖 location.key：表单页提交完成带 state.toast 返回时（含同路由 state 变更）确定性展示回执
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);

  const rows: ApplyRowView[] = useMemo(() => {
    const joins = (Array.isArray(joinData?.data) ? joinData!.data : []) as any[];
    const quals = (Array.isArray(qualData?.data) ? qualData!.data : []) as any[];
    return [
      ...joins.map((j) => ({
        id: j.id,
        code: j.code ?? cleanCode(j.id),
        kind: 'JOIN' as const,
        orgName: j.orgName ?? '—',
        layer: (j.orgType === 'CONSOLE' ? 'CONSOLE' : j.orgType === 'AGENT' ? 'AGENT' : 'PROVIDER') as OrgLayer,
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

  /** 深链命中行：优先业务编号 JA-*，退化到领域对象 id */
  const focusHit = useMemo(
    () =>
      fromFlow
        ? rows.find((r) => r.code === focusCode || (!!focusBizId && r.id === focusBizId)) ?? null
        : null,
    [fromFlow, rows, focusCode, focusBizId],
  );

  /** 身份卡展示名：优先监督对象名（去掉「（角色·手机号）」后缀）→ 档案昵称 / 实名 */
  const profile = dashData?.data?.profile;
  const displayName =
    scopeDisplayName(objectScope) || profile?.nickname || profile?.realName || '未命名用户';
  /** 已加入团队：由「加入」通道中已通过的申请推出（无需额外端点） */
  const joinedTeams = rows.filter((r) => r.kind === 'JOIN' && r.status === 'APPROVED').map((r) => r.orgName);

  const reload = useCallback(() => {
    refetchJoins();
    refetchQuals();
  }, [refetchJoins, refetchQuals]);

  const canWrite = !readonly;
  const loading = loadingJoins || loadingQuals;

  /** 撤回（与 web 同款：终止性操作，服务端两级守卫同口径） */
  async function withdraw(row: ApplyRowView) {
    try {
      const path = row.kind === 'JOIN' ? `user/join-applications/${row.id}` : `user/qualifications/${row.id}`;
      const res = await fetch(`${API_URL}/${path}${qs}`, { method: 'DELETE', headers: authHeaders() });
      if (!res.ok) {
        const b = await res.json().catch(() => ({}));
        throw new Error(b?.message || '撤回失败');
      }
      setNotice({
        tone: 'ok',
        text: A('withdrawnHint', '已撤回：该申请不再进入上层审批，可点击「编辑并重新提交」修改后再次提交（沿用原单号）'),
      });
      reload();
    } catch (e: any) {
      setNotice({ tone: 'err', text: e?.message || A('withdrawFailed', '撤回失败') });
    }
  }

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

  /** 流转中心深链：列表返回后自动展开所选工单对应的申请行（仅一次，避免 reload 反复触发） */
  useEffect(() => {
    if (!fromFlow || loading || focusApplied.current || !focusHit) return;
    focusApplied.current = true;
    void toggleDetail(focusHit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromFlow, loading, focusHit]);

  /** 编辑并重新提交：运营端用户视角（含 SERVICE_PROVIDER / AGENT 自助）直接在本端表单页改写原单。
   *  🔴 2026-11-13 第九轮：运营端侧账号登录后直接进运营端，无法登录 web 端，
   *     旧实现只弹跨端引导提示，等于把功能堵死。改为与 web `Apply.tsx.editResubmit`
   *     同构的 ?edit=<id>&kind=JOIN|SETTLE 深链，由本端 `UserApplyForm` 载入原单并走 /resubmit。
   *     数据作用域仍由表单页 `objectScope.id` 统一决定（不在此拼接 userId，避免双真源）。 */
  function editResubmitAdmin(row: ApplyRowView) {
    navigate(
      `/user/apply-form?edit=${encodeURIComponent(row.id)}&kind=${row.kind === 'JOIN' ? 'JOIN' : 'SETTLE'}`,
    );
  }

  return (
    <>
      {/* 🔴 2026-11-13 第七轮：页头不展示昵称标签（与 web 端同口径）。
          姓名 / 编号 / 角色 / 手机号统一由下方「我的身份」身份卡承载，避免同一信息在页头重复。 */}
      <PageHead
        title={t('common:userCenter.menu.apply', '资格申请')}
        sub={A('sub', '加入已有代理商 / 服务商团队，或申请升级为服务商 / 代理商')}
        extra={
          <Button
            type="primary"
            data-testid="apply-new-btn"
            onClick={() => navigate('/user/apply-form')}
          >
            {A('newApply', '新建业务申请')}
          </Button>
        }
      />

      {/* 流转中心深链定位回执：明确显示本次跳转绑定的工单与申请编号 */}
      {fromFlow && (
        <div
          data-testid="flow-focus-notice"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
            borderRadius: 10,
            border: `1px solid ${focusHit ? 'rgba(20,103,107,.30)' : 'rgba(183,122,22,.30)'}`,
            background: focusHit ? 'rgba(20,103,107,.06)' : 'rgba(183,122,22,.10)',
            padding: '10px 12px',
            fontSize: 12.5,
            color: T.ink1,
          }}
        >
          <span data-testid="flow-focus-text">
            {focusHit
              ? `已定位：流转中心工单 ${focusTicket} → 申请 ${focusCode || focusHit.code}（下方已展开该申请进度）`
              : loading
                ? `正在定位流转中心工单 ${focusTicket}…`
                : `流转中心工单 ${focusTicket} 对应的申请 ${focusCode || '—'} 未在当前申请列表中找到。`}
          </span>
          <button
            type="button"
            onClick={() => navigate('/admin/flow-tickets?view=initiated')}
            style={{
              border: 'none',
              background: 'transparent',
              color: T.accent,
              cursor: 'pointer',
              fontSize: 12.5,
              fontWeight: 600,
              padding: 0,
              whiteSpace: 'nowrap',
            }}
          >
            返回流转中心 →
          </button>
        </div>
      )}

      {/* 提交 / 撤回回执：与 web 端同款内联提示（成功绿 / 失败红） */}
      {notice && (
        <div
          data-testid="apply-notice"
          style={{
            borderRadius: 10,
            border: `1px solid ${notice.tone === 'ok' ? 'rgba(20,103,107,.30)' : 'rgba(192,43,51,.30)'}`,
            background: notice.tone === 'ok' ? 'rgba(20,103,107,.06)' : 'rgba(192,43,51,.06)',
            padding: '10px 12px',
            fontSize: 12.5,
            color: notice.tone === 'ok' ? '#0f5a4e' : '#8f1d24',
          }}
        >
          {notice.text}
        </div>
      )}

      {/* ── 我的身份 ── */}
      <div data-testid="panel-identity">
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
      </div>

      {/* ── 我的申请（与 web 端、服务商视角同一张表：字段 / 格式 / 排序 / 操作一致） ── */}
      <div data-testid="panel-my-apply">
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
      </div>
    </>
  );
};

export default UserApply;
