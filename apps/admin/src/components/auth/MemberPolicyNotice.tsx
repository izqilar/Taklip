/**
 * 会员状态 / 功能策略统一提示（运营端，App 根挂载一次）。
 *
 * 与 web 端 `PolicyDeniedNotice` 是同一条注册链路的两端呈现：
 *  - `dataProvider.parse()` 收到 403 策略拒绝时派发 `app:policy-denied`，
 *    此处用服务端原文弹窗（提示语不另写一份），保证两端文案一致；
 *  - 登录者自身为预备会员时展示引导条。
 *
 * 🔴 运营端没有独立的资料完善页（USER 不进运营端），
 * 因此引导一律经一次性票据桥接到 web 端 `/user/account`（保留 #identity-material 锚点），
 * 由「账户详情」点击「编辑」完成资料完善；URL 中不放明文 JWT。
 * 跨端 sessionStorage 不同源，故不承诺「返回原目标功能」。
 */
import { useEffect, useState } from 'react';
import { Modal, Button } from 'antd';
import { useTranslation } from 'react-i18next';
import { API_URL, WEB_BASE, getToken, issueBridgeTicket } from '../../utility';

interface DeniedDetail {
  code: string;
  message: string;
  guide: string;
  feature?: string;
  /** 申请方资料缺失项（APPLICANT_IDENTITY_INCOMPLETE 时由服务端回带） */
  missing?: string[];
}

const TITLE_FALLBACK: Record<string, string> = {
  PRE_ACTIVE_RESTRICTED: '预备会员 · 功能暂不可用',
  IDENTITY_MATERIAL_REQUIRED: '高风险功能 · 需要证件材料校验',
  FEATURE_ROLE_FORBIDDEN: '当前角色暂无此权限',
  // 入团审批：风险对象是申请方，简单弹窗标题（附件「高风险操作」）
  APPLICANT_IDENTITY_INCOMPLETE: '高风险操作',
};

/** 是否为「申请方资料不全」场景：补充资料是申请方的事，不引导审批方去完善 */
const isApplicantIncomplete = (detail: DeniedDetail | null) =>
  detail?.code === 'APPLICANT_IDENTITY_INCOMPLETE';

/** 把服务端 guide（web 路径，可带 #锚点）转成带一次性票据的 web 端 URL */
async function buildBridgeUrl(guide: string): Promise<string> {
  const [rawPath, hash] = String(guide || '/user/account').split('#');
  const path = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  const url = new URL(`${WEB_BASE}${path}`);
  const ticket = await issueBridgeTicket(getToken() ?? '');
  if (ticket) url.searchParams.set('ticket', ticket);
  if (hash) url.hash = hash;
  return url.toString();
}

export const MemberPolicyNotice = () => {
  const { t } = useTranslation(['common']);
  const [detail, setDetail] = useState<DeniedDetail | null>(null);
  const [preActive, setPreActive] = useState(false);
  const [busy, setBusy] = useState(false);

  // 禁止提示：与 web 端同名事件，detail 由 dataProvider.parse 直接透传服务端错误体
  useEffect(() => {
    const onDenied = (e: Event) => {
      const d = (e as CustomEvent<DeniedDetail>).detail;
      if (d && d.message) setDetail(d);
    };
    window.addEventListener('app:policy-denied', onDenied);
    return () => window.removeEventListener('app:policy-denied', onDenied);
  }, []);

  // 预备会员展示条：只按登录者自身的服务端状态判定（不对视察对象 subject 做判定）
  useEffect(() => {
    const token = getToken();
    if (!token) {
      setPreActive(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${API_URL}/user/member-state`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled) setPreActive(Number(data?.memberState) === 0);
      } catch {
        /* 网络抖动时保持隐藏，不阻断业务页面 */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const goAccount = async (guide: string) => {
    setBusy(true);
    try {
      const url = await buildBridgeUrl(guide);
      window.open(url, '_blank', 'noopener');
      setDetail(null);
    } finally {
      setBusy(false);
    }
  };

  const title = detail
    ? t(`common:member.policy.${detail.code}`, {
        defaultValue: TITLE_FALLBACK[detail.code] ?? '功能暂不可用',
      })
    : '';

  return (
    <>
      {preActive && (
        <div
          data-testid="admin-member-status-bar"
          style={{
            position: 'fixed', bottom: 16, left: '50%', transform: 'translateX(-50%)',
            zIndex: 900, width: 'calc(100% - 32px)', maxWidth: 760,
            display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap',
            padding: '10px 14px', borderRadius: 12,
            background: '#fff4e8', border: '1px solid #f0c9a4',
            boxShadow: '0 10px 32px rgba(60,40,20,0.16)',
            color: '#6b451f', fontSize: 12.5, lineHeight: 1.6,
          }}
        >
          <span style={{ flex: '1 1 320px' }}>
            {t('common:member.bannerBody', {
              defaultValue:
                '你当前处于预备会员状态，无权使用此服务，请前往「账户详情」点击「编辑」完善资料，成为正式会员并申请相关权限后再试。',
            })}
          </span>
          <Button type="primary" danger size="small" loading={busy} onClick={() => void goAccount('/user/account')}>
            {t('common:member.goAccount', { defaultValue: '前往账户详情' })}
          </Button>
        </div>
      )}

      <Modal
        open={!!detail}
        centered
        width={460}
        onCancel={() => setDetail(null)}
        title={title}
        footer={
          isApplicantIncomplete(detail) ? (
            // 简单弹窗：只有「关闭」，关闭即回到申请详情页；不引导审批方去完善自己资料
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <Button
                data-testid="admin-applicant-identity-close"
                onClick={() => setDetail(null)}
              >
                {t('common:button.close', { defaultValue: '关闭' })}
              </Button>
            </div>
          ) : (
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <Button onClick={() => setDetail(null)}>
                {t('common:button.close', { defaultValue: '关闭' })}
              </Button>
              <Button type="primary" danger loading={busy} onClick={() => void goAccount(detail?.guide ?? '/user/account')}>
                {t('common:member.goAccount', { defaultValue: '前往账户详情' })}
              </Button>
            </div>
          )
        }
      >
        <div
          data-testid="admin-policy-denied-notice"
          style={{
            fontSize: 14, lineHeight: 1.8, whiteSpace: 'pre-wrap',
            // 申请方资料不全：红字突出（附件样式）
            color: isApplicantIncomplete(detail) ? '#cf1322' : undefined,
          }}
        >
          {detail?.message}
        </div>
        {/* 申请方资料不全：不显示功能标识 / 不引导审批方去新标签页完善（资料补全 responsibility 在申请方） */}
        {!isApplicantIncomplete(detail) && detail?.feature && (
          <div style={{ marginTop: 10, fontSize: 12, color: '#8a7a64' }}>
            {t('common:member.policy.feature', { defaultValue: '功能标识' })}：{detail.feature}
          </div>
        )}
        {!isApplicantIncomplete(detail) && (
          <div style={{ marginTop: 10, fontSize: 12, color: '#8a7a64' }}>
            {t('common:member.adminBridgeHint', {
              defaultValue: '请在用户端「账户详情」点击「编辑」完善资料，将在新标签页打开；完成后请回到本页重试。',
            })}
          </div>
        )}
      </Modal>
    </>
  );
};
