import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

/**
 * 统一权限策略拒绝提示（App 根挂载一次，全站唯一出口）。
 *
 * 后端 FeaturePolicyGuard 对有偿 / 高风险功能返回 403 + code + message + guide，
 * client.ts 的响应拦截层派发 `app:policy-denied` 事件，本组件统一展示服务端原文，
 * 保证「提示语与跳转路径」在所有业务页面完全一致；业务页不再各自 alert()。
 *
 * 被拦下时 client.ts 已把当前路径写入 sessionStorage['policy:next']，
 * 账户详情「编辑」态转正 / 材料校验成功后可据此返回原目标功能。
 * 2026-11-10：独立「完善个人资料」页已下线，唯一引导落点 = /user/account。
 */
interface DeniedDetail {
  code: string;
  message: string;
  guide: string;
  feature?: string;
}

const TITLE_FALLBACK: Record<string, string> = {
  PRE_ACTIVE_RESTRICTED: '预备会员 · 功能暂不可用',
  IDENTITY_MATERIAL_REQUIRED: '高风险功能 · 需要证件材料校验',
  FEATURE_ROLE_FORBIDDEN: '当前角色暂无此权限',
};

export default function PolicyDeniedNotice() {
  const { t } = useTranslation(['common']);
  const navigate = useNavigate();
  const [detail, setDetail] = useState<DeniedDetail | null>(null);

  useEffect(() => {
    const onDenied = (e: Event) => {
      const d = (e as CustomEvent<DeniedDetail>).detail;
      if (d && d.message) setDetail(d);
    };
    window.addEventListener('app:policy-denied', onDenied);
    return () => window.removeEventListener('app:policy-denied', onDenied);
  }, []);

  if (!detail) return null;

  const title = t(`common:member.policy.${detail.code}`, {
    defaultValue: TITLE_FALLBACK[detail.code] ?? '功能暂不可用',
  });
  const guide = detail.guide || '/user/account';

  return (
    <div
      role="alertdialog"
      data-testid="policy-denied-notice"
      aria-modal="true"
      style={{
        position: 'fixed', inset: 0, zIndex: 9999,
        background: 'rgba(24,18,12,0.55)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20,
      }}
    >
      <div
        style={{
          width: '100%', maxWidth: 460,
          background: '#fffdf9', borderRadius: 16, padding: 24,
          boxShadow: '0 24px 64px rgba(0,0,0,0.28)',
          color: '#2a2118', fontFamily: 'inherit',
        }}
      >
        <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 12 }}>{title}</div>
        <div style={{ fontSize: 14, lineHeight: 1.8, color: '#4c4236', whiteSpace: 'pre-wrap' }}>
          {detail.message}
        </div>
        {detail.feature && (
          <div style={{ marginTop: 10, fontSize: 12, color: '#8a7a64' }}>
            {t('common:member.policy.feature', { defaultValue: '功能标识' })}：{detail.feature}
          </div>
        )}
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 22 }}>
          <button
            type="button"
            onClick={() => setDetail(null)}
            style={{
              padding: '8px 16px', borderRadius: 8, fontSize: 14,
              border: '1px solid rgba(74,60,42,0.2)', background: 'transparent', color: '#4c4236',
              cursor: 'pointer',
            }}
          >
            {t('common:button.close', { defaultValue: '关闭' })}
          </button>
          <button
            type="button"
            onClick={() => {
              setDetail(null);
              navigate(guide);
            }}
            style={{
              padding: '8px 16px', borderRadius: 8, fontSize: 14, fontWeight: 600,
              border: 'none', background: '#D24830', color: '#fff', cursor: 'pointer',
            }}
          >
            {t('common:member.goAccount', { defaultValue: '前往账户详情' })}
          </button>
        </div>
      </div>
    </div>
  );
}
