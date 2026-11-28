/**
 * 成员工作台骨架（文档 v2.1.0 §3.3 / §4.2 · M-14 / M-17）。
 *
 * 统一承载三层成员工作台的呈现：标题、成员身份卡（团队 / 岗位 / 数据范围 / 授权态）、
 * 可用模块投影、非授权态等待面板。三层差异全部来自 `WORKSPACE_PROFILES`。
 *
 * 契约约束：
 *  - 输入 = 活动上下文（ActiveContext）+ 权限摘要（/auth/access），不自行推导身份；
 *  - 不发起任何数据请求（模块卡片只导航），数据边界由各业务页 service 层按 dataScope 消费；
 *  - 导航通过 `onNavigate` 注入，模块不依赖任何路由库（web/admin 路由版本不同）。
 */
import { canEnterMemberWorkspace, MEMBER_HOME_PATH, type GrantState, type MemberOrgType } from '@h5design/core';
import { workspaceProfileOf, visibleModules } from './profiles';
import { WaitingGrantPanel } from './WaitingGrantPanel';
import type { ActiveContextLite, TranslateFn } from './types';

export interface MemberWorkspaceProps {
  /** 活动上下文（服务端 /auth/access 下发；缺失时用 membership + grantState 兜底） */
  context: ActiveContextLite | null;
  /** 权限摘要（/auth/access.permissions，已含成员 funcPerms 并集） */
  permissions?: string[];
  /** 团队展示名（可选，来自成员档案或组织信息） */
  orgName?: string;
  t: TranslateFn;
  /** 导航（宿主注入 useNavigate） */
  onNavigate: (path: string) => void;
  onRefresh?: () => void;
  onSignOut?: () => void;
  refreshing?: boolean;
  /** 用户中心基址（纯链接，不带票据） */
  webBase?: string;
}

const ORG_LABEL_KEY: Record<MemberOrgType, string> = {
  CONSOLE: 'member.org.console',
  AGENT: 'member.org.agent',
  PROVIDER: 'member.org.provider',
};

const SCOPE_LABEL_KEY: Record<string, string> = {
  self: 'member.scope.self',
  service: 'member.scope.service',
  provider: 'member.scope.provider',
  region: 'member.scope.region',
  agent: 'member.scope.agent',
  all: 'member.scope.all',
};

const GRANT_LABEL_KEY: Record<GrantState, string> = {
  GRANTED: 'member.grant.granted',
  UNSET: 'member.grant.unset',
  REVOKED: 'member.grant.revoked',
};

export function MemberWorkspace(props: MemberWorkspaceProps) {
  const { context, permissions, orgName, t, onNavigate, onRefresh, onSignOut, refreshing, webBase } = props;

  // 兜底：上下文缺失（旧会话 / 摘要未拉取）时按「不可进入」处理，绝不放行到模块区。
  if (!context) {
    return (
      <WaitingGrantPanel
        accountStatus="UNKNOWN"
        grantState="UNSET"
        t={t}
        onRefresh={onRefresh}
        onSignOut={onSignOut}
        refreshing={refreshing}
        webBase={webBase}
      />
    );
  }

  const profile = workspaceProfileOf(context.orgType);
  const allowed = canEnterMemberWorkspace(
    { orgType: context.orgType, accountStatus: context.accountStatus, grantState: context.grantState },
    context.grantState,
  );

  if (!profile || !allowed) {
    return (
      <WaitingGrantPanel
        accountStatus={context.accountStatus}
        grantState={context.grantState}
        orgName={orgName}
        staffRole={context.staffRole}
        t={t}
        onRefresh={onRefresh}
        onSignOut={onSignOut}
        refreshing={refreshing}
        webBase={webBase}
      />
    );
  }

  const modules = visibleModules(profile.modules, permissions ?? context.funcPerms);

  const chip = (text: string, color: string, bg: string) => (
    <span
      style={{
        display: 'inline-block',
        padding: '2px 10px',
        borderRadius: 999,
        fontSize: 12,
        color,
        background: bg,
        lineHeight: '20px',
      }}
    >
      {text}
    </span>
  );

  return (
    <div style={{ padding: '24px 28px 56px', maxWidth: 1180 }} data-testid="member-workspace">
      {/* ── 头部：工作台标题 + 成员身份 ── */}
      <div style={{ marginBottom: 18 }}>
        <div style={{ fontSize: 22, fontWeight: 600, color: '#1f2329' }}>
          {t(profile.titleKey, { defaultValue: profile.titleFallback })}
        </div>
        <div style={{ fontSize: 13, color: '#8f959e', marginTop: 6, lineHeight: 1.7 }}>
          {t(profile.descKey, { defaultValue: profile.descFallback })}
        </div>
      </div>

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 10,
          alignItems: 'center',
          background: '#fff',
          border: '1px solid #eff0f1',
          borderRadius: 12,
          padding: '14px 18px',
          marginBottom: 22,
        }}
        data-testid="member-identity"
      >
        <span style={{ fontSize: 14, fontWeight: 600, color: '#1f2329' }}>
          {t('member.identity.member', { defaultValue: '团队成员' })}
        </span>
        <span style={{ color: '#d0d3d6' }}>|</span>
        <span style={{ fontSize: 13, color: '#646a73' }}>
          {orgName || t('member.identity.team', { defaultValue: '所属团队' })}
        </span>
        {chip(context.staffRole, '#0958d9', '#f0f5ff')}
        {chip(
          `${t('member.identity.orgType', { defaultValue: '层级' })}：${t(ORG_LABEL_KEY[context.orgType], {
            defaultValue: context.orgType,
          })}`,
          '#1f2329',
          '#f5f6f7',
        )}
        {chip(
          `${t('member.identity.dataScope', { defaultValue: '数据范围' })}：${t(
            SCOPE_LABEL_KEY[context.dataScope] ?? 'member.scope.self',
            { defaultValue: context.dataScope },
          )}`,
          '#1f2329',
          '#f5f6f7',
        )}
        {chip(t(GRANT_LABEL_KEY[context.grantState], { defaultValue: context.grantState }), '#237804', '#f6ffed')}
      </div>

      {/* ── M-21 档 A：self/service 范围空态说明（数据尚未逐域接真，列表为空属预期） ── */}
      {(context.dataScope === 'self' || context.dataScope === 'service') && (
        <div
          style={{
            background: '#fffbe6',
            border: '1px solid #ffe58f',
            borderRadius: 10,
            padding: '10px 16px',
            marginBottom: 18,
            color: '#ad6800',
            fontSize: 13,
            lineHeight: 1.7,
          }}
          data-testid="member-self-scope-notice"
        >
          {t('member.grant.emptySelf', {
            defaultValue: '当前岗位数据范围为自身，暂未产生关联数据；如需查看团队全部数据，请联系管理员调整数据范围。',
          })}
        </div>
      )}

      {/* ── 模块投影：按 funcPerms 门控 ── */}
      <div style={{ fontSize: 15, fontWeight: 600, color: '#1f2329', marginBottom: 12 }}>
        {t('member.modules.title', { defaultValue: '可用模块' })}
      </div>

      {modules.length === 0 ? (
        <div
          style={{
            background: '#fff',
            border: '1px dashed #d0d3d6',
            borderRadius: 12,
            padding: '32px 20px',
            textAlign: 'center',
            color: '#8f959e',
            fontSize: 13,
          }}
          data-testid="member-modules-empty"
        >
          {t('member.modules.empty', {
            defaultValue: '当前岗位未分配任何功能权限，请联系团队管理员调整岗位授权。',
          })}
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
            gap: 14,
          }}
          data-testid="member-modules"
        >
          {modules.map((m) => (
            <button
              key={m.key}
              type="button"
              data-testid={`member-module-${m.key}`}
              onClick={() => onNavigate(m.path)}
              style={{
                textAlign: 'left',
                background: '#fff',
                border: '1px solid #eff0f1',
                borderRadius: 12,
                padding: '16px 18px',
                cursor: 'pointer',
              }}
            >
              <div style={{ fontSize: 15, fontWeight: 600, color: '#1f2329', marginBottom: 6 }}>
                {t(m.labelKey, { defaultValue: m.labelFallback })}
              </div>
              <div style={{ fontSize: 12.5, color: '#8f959e', lineHeight: 1.6 }}>
                {t(m.descKey ?? `${m.labelKey}Desc`, { defaultValue: m.descFallback ?? '' })}
              </div>
            </button>
          ))}
        </div>
      )}

      {/* ── 边界说明：成员工作台 ≠ 拥有者经营总览（R-06） ── */}
      <div style={{ marginTop: 26, fontSize: 12, color: '#b8bcc2', lineHeight: 1.8 }}>
        {t('member.boundaryNote', {
          defaultValue: '成员工作台仅展示本人岗位授权范围内的团队业务数据，不包含全平台经营指标。',
        })}
        {` · ${MEMBER_HOME_PATH[context.orgType]}`}
      </div>
    </div>
  );
}
