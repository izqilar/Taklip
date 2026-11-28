/**
 * 服务商视角 · 资格申请（运营端镜像，挂在「资质中心」分组）
 *
 * 与 web 端 apps/web/src/user/Apply.tsx 及运营端「用户视角」UserApply.tsx **同构**：
 * 页头「新建业务申请」+「我的身份」+「我的申请」，字段结构 / 记录展示 /
 * 折叠展开交互 / 状态操作规则三端完全一致。
 *
 * 🔴 2026-11-13 第十一轮：原页内表单（「新建申请」+「申请说明」两个 Panel）整体移除，
 *    新建业务统一经页头「新建业务申请」按钮进入**独立表单页 /sp/apply-form**
 *    （SpApplyForm.tsx），与 web /user/apply → /user/apply-form 管线同构：
 *      · 表单页按业务类型区分布局：加入代理商团队 → 目标代理商；成为代理商 → 代理辖区；
 *      · 主体资质材料 / 申请说明 / 操作提示 / 提交回执全部迁移到表单页；
 *      · 深链带 from=sp（表单提交 / 取消回本页）与 userId（固化被视察服务商，
 *        防止跨路由 / 刷新丢失 objectScope 后回落演示用户）。
 *    服务商自助工作台与「超级管理员 → 服务商视角」共用本组件 / 路由，两个入口天然同时生效。
 *
 * 🔴 「编辑并重新提交」链路（第十轮定稿）**保持零改动**：仍走
 *    /user/apply-form?edit=&kind=&from=sp&userId= 就地重提原单，避免破坏既有验收契约。
 *    表单页 SpApplyForm 若被误带 ?edit= 会自动转回该页面，不会出现两个重提入口。
 *
 * 业务规则（不变）：服务商「新建申请」只暴露两个选项，且都落在 AGENT 层：
 *      ① 加入代理商团队（JOIN，orgType=AGENT）→ 提交给该代理商受理；
 *      ② 成为代理商（SETTLE，kind='agent'）→ 提交给管理总台审核。
 *  无「服务商」选项（既不能加入服务商团队，也不能成为服务商）。
 *
 * 数据作用域：所有端点都带 `userId=<objectScope.id>`；服务商自助时 objectScope 为空，
 * 服务端 `UserConsoleController.resolveUserId` 恒取本人（见同文件 resolveUserId 注释），
 * ADMIN 视察服务商时挂 subject 取该服务商名下全部申请（含升级前以 USER 提交的）。
 *
 * ⚠️ 术语：正式文案统一「入驻 / 资格」，不用「入住」。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, message } from 'antd';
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

const dt = (v: any) => (v ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : '—');
const maskPhone = (p?: string | null) => (p ? `${p.slice(0, 3)}****${p.slice(-4)}` : '—');

/**
 * variant='agent'：代理商「资质中心 · 资格申请」复用本组件（同一套身份卡 + 申请隧道），
 * 仅切换视角文案与表单回跳，数据作用域仍恒取登录者本人（SELF）。缺省 'sp' 行为零回归。
 */
export const SpQualificationApply = ({ variant = 'sp' }: { variant?: 'sp' | 'agent' } = {}) => {
  const isAgent = variant === 'agent';
  const navigate = useNavigate();
  const location = useLocation();
  const { objectScope, readonly } = useLayer();
  /** 视察对象优先取 objectScope；表单页 /sp/apply-form 刷新后带回的 ?userId= 作 URL 兜底，
   *  与 UserApplyForm 第十轮同口径，避免跨路由 / 刷新后回落演示用户造成串档。 */
  const [params] = useSearchParams();
  const uid = objectScope?.id || params.get('userId') || '';
  const qs = uid ? `?userId=${uid}` : '';

  /** 提交 / 撤回回执：与用户视角 UserApply / web 端同款（表单页带 state.toast 返回） */
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  useEffect(() => {
    const back = (location.state as any)?.toast;
    if (back) setNotice({ tone: 'ok', text: back });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);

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

  /** 编辑并重新提交：第十轮链路零改动 —— 进入 /user/apply-form 就地重提原单，
   *  from=sp 保证提交 / 取消后回本页；userId 固化被视察服务商。 */
  function editResubmitAdmin(row: ApplyRowView) {
    const from = isAgent ? 'agent' : 'sp';
    navigate(
      `/user/apply-form?edit=${encodeURIComponent(row.id)}&kind=${row.kind === 'JOIN' ? 'JOIN' : 'SETTLE'}&from=${from}${uid ? `&userId=${encodeURIComponent(uid)}` : ''}`,
    );
  }

  /** 新建业务申请：与 web /user/apply → /user/apply-form 同构的独立表单页跳转。
   *  userId 固化 objectScope（ADMIN 视察时跨路由 / 刷新不丢对象），from=sp 决定回跳。 */
  function newApply() {
    const path = isAgent ? '/user/apply-form' : '/sp/apply-form';
    const from = isAgent ? 'agent' : 'sp';
    navigate(`${path}?from=${from}${uid ? `&userId=${encodeURIComponent(uid)}` : ''}`);
  }

  return (
    <>
      {/* 🔴 第七轮：页头不传昵称标签（姓名 / 编号 / 角色 / 手机号只由「我的身份」身份卡承载） */}
      <PageHead
        title={isAgent ? t('pages.sec.agentRoleApply', '资格申请') : A('spTitle', '资格申请')}
        sub={
          isAgent
            ? t('pages.sec.agentRoleApplySub', '代理商主体身份关系与层级变更申请 · 加入上级团队或辖区调整 · 自身作用域')
            : A('spSub', '加入已有代理商团队（由代理商受理），或申请升级为代理商（由管理总台审核）')
        }
        chip={readonly ? A('readonlyChip', '只读') : undefined}
        extra={
          <Button type="primary" data-testid="apply-new-btn" onClick={newApply}>
            {A('newApply', '新建业务申请')}
          </Button>
        }
      />

      {/* 提交 / 重新提交回执：与用户视角 UserApply / web 端同款内联提示（成功绿） */}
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
    </>
  );
};

export default SpQualificationApply;
