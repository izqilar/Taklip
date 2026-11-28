/**
 * 等待授权面板（文档 v2.1.0 §3.2 / M-17）。
 *
 * 覆盖三种「可认证但不得进入工作台」的态：
 *  - PENDING：加入申请待接收（尚未成为有效成员）；
 *  - UNSET  ：已入团但岗位授权未分配（D-02，接收后默认态）；
 *  - REVOKED：曾授权后被撤销（R-08 即时失效）。
 *
 * 🔴 本面板**零团队业务数据**：不发起任何团队域请求，只展示账号自身状态与下一步动作，
 * 避免未授权成员通过前端读到他无权看的业务指标（验收维度「授权门禁」）。
 */
import type { TranslateFn } from './types';

export interface WaitingGrantPanelProps {
  /** 成员关系态：ACTIVE / PENDING（DISABLED / EXITED 不进入本页） */
  accountStatus: string;
  grantState: 'UNSET' | 'GRANTED' | 'REVOKED';
  orgTypeLabel?: string;
  orgName?: string;
  staffRole?: string;
  t: TranslateFn;
  /** 重新拉取权限摘要（授权变更后无需重新登录即可刷新） */
  onRefresh?: () => void;
  /** 退出登录（回到运营端登录页） */
  onSignOut?: () => void;
  /** 用户中心地址（纯链接，不带票据 —— 文档 D-10） */
  webBase?: string;
  refreshing?: boolean;
}

const tone = (grantState: string, accountStatus: string) => {
  if (accountStatus !== 'ACTIVE') return { color: '#ad6800', bg: '#fffbe6', border: '#ffe58f' };
  if (grantState === 'REVOKED') return { color: '#a8071a', bg: '#fff1f0', border: '#ffa39e' };
  return { color: '#0958d9', bg: '#f0f5ff', border: '#adc6ff' };
};

export function WaitingGrantPanel(props: WaitingGrantPanelProps) {
  const { accountStatus, grantState, orgName, staffRole, t, onRefresh, onSignOut, webBase, refreshing } = props;
  const c = tone(grantState, accountStatus);

  const title =
    accountStatus !== 'ACTIVE'
      ? t('member.waiting.titlePending', { defaultValue: '加入申请待接收' })
      : grantState === 'REVOKED'
        ? t('member.waiting.titleRevoked', { defaultValue: '岗位授权已撤销' })
        : t('member.waiting.titleUnset', { defaultValue: '等待岗位授权' });

  const desc =
    accountStatus !== 'ACTIVE'
      ? t('member.waiting.descPending', {
          defaultValue: '你的加入申请已提交，等待团队管理员接收。接收后还需分配岗位授权才能进入工作台。',
        })
      : grantState === 'REVOKED'
        ? t('member.waiting.descRevoked', {
            defaultValue: '团队管理员已撤销你的岗位授权，你暂时无法进入团队工作台。如仍需协作，请联系管理员重新授权。',
          })
        : t('member.waiting.descUnset', {
            defaultValue: '你已是团队成员，但尚未分配岗位授权。请联系团队管理员在「团队成员 · 岗位授权」中为你分配岗位与功能权限。',
          });

  return (
    <div style={{ maxWidth: 720, margin: '48px auto', padding: '0 16px' }} data-testid="member-waiting">
      <div
        style={{
          background: c.bg,
          border: `1px solid ${c.border}`,
          borderRadius: 12,
          padding: 28,
        }}
      >
        <div style={{ fontSize: 20, fontWeight: 600, color: c.color, marginBottom: 10 }}>{title}</div>
        <div style={{ fontSize: 14, lineHeight: 1.8, color: '#1f2329' }}>{desc}</div>

        <div style={{ marginTop: 18, fontSize: 13, color: '#646a73', lineHeight: 1.9 }}>
          <div>
            <span style={{ color: '#8f959e' }}>
              {t('member.waiting.accountStatus', { defaultValue: '成员状态' })}：
            </span>
            {accountStatus}
          </div>
          <div>
            <span style={{ color: '#8f959e' }}>
              {t('member.waiting.grantState', { defaultValue: '授权状态' })}：
            </span>
            {grantState}
          </div>
          {orgName ? (
            <div>
              <span style={{ color: '#8f959e' }}>{t('member.waiting.org', { defaultValue: '所属团队' })}：</span>
              {orgName}
            </div>
          ) : null}
          {staffRole ? (
            <div>
              <span style={{ color: '#8f959e' }}>{t('member.waiting.role', { defaultValue: '当前岗位' })}：</span>
              {staffRole}
            </div>
          ) : null}
        </div>

        <div style={{ display: 'flex', gap: 12, marginTop: 24, flexWrap: 'wrap' }}>
          {onRefresh ? (
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              data-testid="member-waiting-refresh"
              style={{
                padding: '7px 16px',
                borderRadius: 8,
                border: '1px solid #d0d3d6',
                background: '#fff',
                color: '#1f2329',
                fontSize: 13,
                cursor: refreshing ? 'not-allowed' : 'pointer',
              }}
            >
              {refreshing
                ? t('member.waiting.refreshing', { defaultValue: '刷新中…' })
                : t('member.waiting.refresh', { defaultValue: '刷新授权状态' })}
            </button>
          ) : null}
          {webBase ? (
            <a
              href={`${webBase.replace(/\/$/, '')}/user/works`}
              style={{
                padding: '7px 16px',
                borderRadius: 8,
                border: '1px solid #d0d3d6',
                background: '#fff',
                color: '#1f2329',
                fontSize: 13,
                textDecoration: 'none',
              }}
            >
              {t('member.waiting.toUserCenter', { defaultValue: '返回用户中心' })}
            </a>
          ) : null}
          {onSignOut ? (
            <button
              type="button"
              onClick={onSignOut}
              style={{
                padding: '7px 16px',
                borderRadius: 8,
                border: 'none',
                background: 'transparent',
                color: '#8f959e',
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              {t('member.waiting.signOut', { defaultValue: '退出登录' })}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
