/**
 * 成员工作台宿主页（入团用户身份改造 v2.1.0 · M-14 / M-17）。
 *
 * 三层共用同一宿主组件，差异只有 `layer` 入参（决定路由与配置）：
 *  - `/admin/member`（CONSOLE）、`/agent/member`（AGENT）、`/sp/member`（PROVIDER）；
 *  - 骨架与等待授权面板来自共享包 `@h5design/member-workspace`；
 *  - 数据来源：`GET /api/auth/access`（权限摘要唯一真源，含 grantState / activeContext）。
 *
 * 🔴 跨层防护：以 `/admin/member` 打开但成员实际在 AGENT 层时，直接跳到其自身层，
 * 绝不把 A 层工作台渲染成 B 层（防止视角/菜单错位与越权错觉）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { MemberWorkspace, WaitingGrantPanel, type ActiveContextLite } from '@h5design/member-workspace';
import { MEMBER_HOME_PATH, type GrantState, type MemberOrgType } from '@h5design/core';
import { getAccessInfo, invalidateAccessCache } from '../../providers/accessControlProvider';
import { authProvider } from '../../providers/authProvider';
import { WEB_BASE, USER_KEY, IDENTITY_REFRESH_EVENT, getStoredUser, type AccessInfo, type MemberRelation } from '../../utility';

/** 成员摘要：权限摘要 + 唯一成员关系 + 活动上下文（三者在同一响应内，避免拼装漂移） */
interface MemberSummary {
  info: AccessInfo | null;
  membership: MemberRelation | null;
  activeContext: ActiveContextLite | null;
  grantState: GrantState;
  permissions: string[];
}

const EMPTY: MemberSummary = { info: null, membership: null, activeContext: null, grantState: 'UNSET', permissions: [] };

/** 授权刷新后把摘要写回会话并广播，LayerProvider/侧栏/顶栏同步切换（P3） */
function syncIdentityFromAccess(info: AccessInfo) {
  const prev = getStoredUser<Record<string, unknown>>() ?? {};
  const next = {
    ...prev,
    role: info.role ?? prev.role,
    membership: info.membership ?? null,
    activeContext: info.activeContext ?? null,
    grantState: info.grantState ?? null,
  };
  localStorage.setItem(USER_KEY, JSON.stringify(next));
  window.dispatchEvent(new CustomEvent(IDENTITY_REFRESH_EVENT, { detail: next }));
}

/** 拉取成员摘要（复用 accessControlProvider 的进程内缓存，授权变更时先失效再拉） */
function useMemberSummary() {
  const [summary, setSummary] = useState<MemberSummary>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  // 仅「刷新动作导致 UNSET/REVOKED → GRANTED」时自动切页；直接打开等待页不应被重定向。
  const [justGranted, setJustGranted] = useState(false);
  const prevGrantRef = useRef<GrantState>('UNSET');

  const load = useCallback(async (force = false) => {
    if (force) invalidateAccessCache();
    const info = await getAccessInfo();
    if (!info) {
      setSummary(EMPTY);
      setLoading(false);
      setRefreshing(false);
      return;
    }
    const nextGrant = (info.grantState ?? info.membership?.grantState ?? 'UNSET') as GrantState;
    if (force && prevGrantRef.current !== 'GRANTED' && nextGrant === 'GRANTED') setJustGranted(true);
    prevGrantRef.current = nextGrant;
    setSummary({
      info,
      membership: info.membership ?? null,
      activeContext: info.activeContext ?? null,
      grantState: nextGrant,
      permissions: info.permissions ?? [],
    });
    if (info.role === 'USER') syncIdentityFromAccess(info);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  const refresh = useCallback(() => {
    setRefreshing(true);
    void load(true);
  }, [load]);

  return { ...summary, loading, refreshing, refresh, justGranted };
}

export const MemberWorkbenchPage = ({ layer }: { layer: MemberOrgType }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { membership, activeContext, grantState, permissions, loading, refreshing, refresh } = useMemberSummary();

  // 跨层防护：成员实际层级与本页不一致 → 跳其自身层（未知层级阻断，不兜底总台）
  useEffect(() => {
    const actual = activeContext?.orgType ?? membership?.orgType;
    if (!actual || actual === layer) return;
    const target = MEMBER_HOME_PATH[actual];
    if (target) navigate(target, { replace: true });
  }, [activeContext?.orgType, membership?.orgType, layer, navigate]);

  // 授权撤销 / 失效：立即离开成员工作台回到等待页，避免停留在无权限的业务壳里。
  useEffect(() => {
    if (loading || grantState === 'GRANTED') return;
    navigate('/member/waiting', { replace: true });
  }, [grantState, loading, navigate]);

  const onSignOut = useCallback(async () => {
    await authProvider.logout({});
    window.location.href = `${window.location.origin}/login`;
  }, []);

  const onNavigate = useCallback((path: string) => navigate(path), [navigate]);

  const orgName = useMemo(() => {
    // 团队展示名暂由上下文信息拼装（orgId 可读性差，不直接展示长 id）
    return activeContext?.orgId === 'console' ? t('member.org.consoleTeam', { defaultValue: '管理总台' }) : undefined;
  }, [activeContext?.orgId, t]);

  if (loading) {
    return (
      <div style={{ padding: 40, color: '#8f959e', fontSize: 13 }}>
        {t('member.loading', { defaultValue: '正在读取团队身份…' })}
      </div>
    );
  }

  return (
    <MemberWorkspace
      context={activeContext}
      permissions={permissions}
      orgName={orgName}
      t={t}
      onNavigate={onNavigate}
      onRefresh={refresh}
      onSignOut={onSignOut}
      refreshing={refreshing}
      webBase={WEB_BASE}
    />
  );
};

/**
 * 等待授权页（独立路由 `/member/waiting`）。
 *
 * PENDING / UNSET / REVOKED 三种态共用；页面**不发任何团队业务请求**，
 * 只读账号自身的成员状态（R-04 零团队数据）。
 */
export const MemberWaitingPage = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { membership, activeContext, grantState, loading, refreshing, refresh, justGranted } = useMemberSummary();

  // 仅刷新导致授权生效时自动切页；直接深链访问等待页保持可渲染（供验收/说明场景）。
  useEffect(() => {
    const org = activeContext?.orgType ?? membership?.orgType;
    if (loading || !justGranted || !org) return;
    const target = MEMBER_HOME_PATH[org];
    if (target) navigate(target, { replace: true });
  }, [activeContext?.orgType, membership?.orgType, justGranted, loading, navigate]);

  const onSignOut = useCallback(async () => {
    await authProvider.logout({});
    window.location.href = `${window.location.origin}/login`;
  }, []);

  if (loading) {
    return (
      <div style={{ padding: 40, color: '#8f959e', fontSize: 13 }}>
        {t('member.loading', { defaultValue: '正在读取团队身份…' })}
      </div>
    );
  }

  return (
    <WaitingGrantPanel
      accountStatus={membership?.accountStatus ?? activeContext?.accountStatus ?? 'UNKNOWN'}
      grantState={grantState}
      staffRole={membership?.staffRole ?? activeContext?.staffRole}
      t={t}
      onRefresh={refresh}
      onSignOut={onSignOut}
      refreshing={refreshing}
      webBase={WEB_BASE}
    />
  );
};
