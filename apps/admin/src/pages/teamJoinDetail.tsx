/**
 * 「申请员工消息队列 · 去处理」统一详情页（管理总台 / 服务商 / 代理商三视角同一实现）。
 *
 * 2026-11-18 改造：原列表行末「查看 / 接收 / 拒绝」三按钮 + 两个 Modal 全部下线，
 * 统一为「去处理」→ 本页。页面三板块：
 *   ① 申请内容 —— 共享 `buildApplyContentFields()` 派生业务字段 + 审批所需的申请编号 / 申请人 / 手机 / 时间 / 状态；
 *   ② 资质信息 —— 共享 `@h5design/qualification-ui::IdentityMaterialPanel` 只读视图，
 *      与账户详情「身份认证资料」同一套字段顺序 / 标签 / 证件影像，数据直取申请人 User 表（详情端点下发）；
 *   ③ 处理意见 —— 驳回原因必填、接受前必须勾选「已核对申请内容与资质信息」，岗位下拉沿用原 accept 契约。
 *
 * 🔴 本页不对身份资料做任何写操作；接收 / 拒绝仍走原有端点，状态更新与消息投递语义保持不变。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useCan } from '@refinedev/core';
import { Button, Checkbox, Select, message } from 'antd';
import {
  ApplyContentPanel,
  CertPhotoBox,
  IdentityMaterialPanel,
  useIdentityCertLinkage,
  type IdentityCertFieldSpec,
  type IdentityMaterialValues,
} from '@h5design/qualification-ui';
import {
  buildApplyContentFields,
  joinStatusMeta,
  type ApplyContentField,
} from '@h5design/qualification';
import { LongTextArea } from '../components/ui/LongTextArea';
import { PageHead } from '../components/ui/PageHead';
import { Panel } from '../components/ui/Panel';
import { T } from '../config/theme';
import { t } from '../i18n/t';
import { dataProvider } from '../providers/dataProvider';
import type { OrgType } from '../config/staffRoles';
import { roleOptionsOf } from './staffTeamPages';
import '../styles/profile.css';

const A = (k: string, zh: string) => t(`common:userCenter.apply.${k}`, zh);
const asStr = (v: unknown) => (v == null ? '' : String(v));
const fmtTime = (v?: string | Date | null) =>
  v ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : '—';
const absUrl = (u?: string | null) => {
  if (!u) return '';
  return /^https?:\/\/|^data:/i.test(u) ? u : `${window.location.origin}${u.startsWith('/') ? '' : '/'}${u}`;
};
const maskId = (id: string) => (id.length > 4 ? `${id.slice(0, 4)}********${id.slice(-4)}` : id);
const genderLabel = (g: string) => (g === 'M' ? '男' : g === 'F' ? '女' : g === 'U' ? '未知' : '');

/** 申请方资料不全时，驳回原因的「补充资料回执」模板（原样投递给申请人，附件图2口径） */
const SUPPLEMENT_RECEIPT_TEMPLATE =
  '申请本业务需要提供完整的身份认证资料，请您务必先完成身份证正反面证件材料的合法性校验。请您前往"账户详情"，点击"编辑"，在"身份认证资料"板块中上传身份证正反面照片并完成校验，方可重新提交。';

/** 由路由决定资源与回跳落点：与侧边栏团队管理入口一一对应（同一份详情页，三个落点） */
function viewOf(pathname: string): { org: OrgType; resource: string; returnTo: string; chip: string } {
  if (pathname.startsWith('/admin')) {
    return { org: 'CONSOLE', resource: 'admin/team', returnTo: '/admin/team', chip: '总台 · 治理' };
  }
  if (pathname.startsWith('/agent')) {
    return { org: 'AGENT', resource: 'agent/team', returnTo: '/agent/team', chip: '代理商 · 工作台' };
  }
  return { org: 'PROVIDER', resource: 'provider/team', returnTo: '/sp/team', chip: '服务商 · 工作台' };
}

const statusView = (s: string) => {
  const meta = joinStatusMeta(s);
  return t(meta.i18nKey, meta.label);
};

const orgTypeText = (v?: string) =>
  v === 'AGENT' ? '代理商' : v === 'CONSOLE' ? '管理总台' : '服务商';

/** 审批面板的通用字段构造器（共享 `ApplyContentField` 形状，零样式漂移） */
const field = (key: string, label: string, value: string, empty = false): ApplyContentField => ({
  key: key as ApplyContentField['key'],
  label,
  value: value || '—',
  empty: empty || !value,
});

export const TeamJoinDetailPage = () => {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const { org, resource, returnTo, chip } = useMemo(() => viewOf(pathname), [pathname]);
  const subject = params.get('subject') ?? '';
  const fromFlow = params.get('from') === 'flow';
  const ticket = params.get('ticket') ?? '';

  const [detail, setDetail] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [acting, setActing] = useState(false);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState(false);
  const [ack, setAck] = useState(false);
  const [ackError, setAckError] = useState(false);
  const [staffRole, setStaffRole] = useState<string | undefined>(undefined);

  const { data: canWrite } = useCan({ resource, action: 'create' });
  const writable = !!canWrite?.can;

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      // 显式 subject 已在 URL 上（流转中心深链按受理组织覆盖视察对象）时，
      // withSubject 会短路，不再拼接第二个 subject 造成数组解析。
      const suffix = subject ? `?subject=${encodeURIComponent(subject)}` : '';
      const r: any = await dataProvider.custom!({
        url: `${resource}/join-applications/${encodeURIComponent(id)}${suffix}`,
        method: 'get',
      });
      setDetail(r?.data ?? null);
    } catch (e: any) {
      setDetail(null);
      setLoadError(e?.message || '申请详情加载失败');
    } finally {
      setLoading(false);
    }
  }, [id, resource, subject]);

  useEffect(() => {
    load();
  }, [load]);

  const user = detail?.user ?? {};
  const identity: IdentityMaterialValues = useMemo(
    () => ({
      idCardFront: asStr(user.idCardFront),
      idCardBack: asStr(user.idCardBack),
      realName: asStr(user.realName || user.nickname),
      gender: asStr(user.gender),
      nation: asStr(user.nation),
      idCard: asStr(user.idCard),
      idCardBirthDate: asStr(user.idCardBirthDate),
      idCardAddress: asStr(user.idCardAddress),
      idCardExpire: asStr(user.idCardExpire),
      idCardLongTerm: !!user.idCardLongTerm,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [detail],
  );

  const linkage = useIdentityCertLinkage({
    state: {
      idCard: identity.idCard,
      idCardBirthDate: identity.idCardBirthDate,
      idCardExpire: identity.idCardExpire,
      idCardLongTerm: identity.idCardLongTerm,
    },
    baselineIdCard: identity.idCard,
    patch: () => {
      /* 审批详情页只读：不写回任何身份资料 */
    },
  });

  const applyFields = useMemo(() => {
    if (!detail) return [];
    const layer = detail.orgType === 'CONSOLE' ? 'CONSOLE' : detail.orgType === 'AGENT' ? 'AGENT' : 'PROVIDER';
    const base = buildApplyContentFields({
      kind: 'JOIN',
      layer,
      orgName: detail.orgName ?? null,
      regionLabel: detail.regionLabel ?? null,
      reason: detail.reason ?? null,
      tr: (k, fb) => A(k, fb),
    });
    const byKey = (k: string) => base.find((f) => f.key === k);
    const code = asStr(detail.code || detail.id);
    const applicant = asStr(user.realName || user.nickname || user.phone || '—');
    const phone = asStr(user.phone);
    const target =
      detail.orgType === 'CONSOLE'
        ? detail.orgName || '管理总台'
        : `${orgTypeText(detail.orgType)} · ${detail.orgName || detail.orgId || '—'}`;
    return [
      field('code', '申请编号', code),
      ...(byKey('mode') ? [byKey('mode')!] : []),
      ...(byKey('layer') ? [byKey('layer')!] : []),
      field('target', '目标组织', target, !detail.orgName && !detail.orgId),
      field('applicant', '申请人', applicant, !user.realName && !user.nickname),
      field('phone', '手机号', phone, !phone),
      ...(byKey('region') ? [byKey('region')!] : []),
      field('createdAt', '提交时间', fmtTime(detail.createdAt)),
      field('status', '状态', statusView(detail.status)),
      ...(byKey('reason') ? [byKey('reason')!] : []),
    ].filter(Boolean) as ApplyContentField[];
  }, [detail, user]);

  const roleOpts = useMemo(
    () => roleOptionsOf(org, undefined).map((r) => ({ value: r, label: r })),
    [org],
  );

  const pending = detail?.status === 'PENDING';

  const mutate = async (action: 'accept' | 'reject') => {
    if (!detail || acting) return;
    setActing(true);
    try {
      const suffix = subject ? `?subject=${encodeURIComponent(subject)}` : '';
      await dataProvider.custom!({
        url: `${resource}/join-applications/${encodeURIComponent(id)}/${action}${suffix}`,
        method: 'post',
        payload: action === 'accept' ? (staffRole ? { staffRole } : {}) : { reviewNote: reason.trim() },
      });
      message.success(
        action === 'accept'
          ? t('team.accepted', '已接收，成员已加入对应组织「员工角色」列表')
          : t('team.rejected', '已拒绝，拒绝详情已发送给申请人'),
      );
      navigate(returnTo, { replace: true });
    } catch (e: any) {
      message.error(e?.message || (action === 'accept' ? '接收失败' : '拒绝失败'));
    } finally {
      setActing(false);
    }
  };

  const onReject = () => {
    if (!reason.trim()) {
      setReasonError(true);
      message.warning(t('team.rejectNoteRequired', '请填写拒绝详情'));
      return;
    }
    setReasonError(false);
    void mutate('reject');
  };

  const onAccept = () => {
    if (!ack) {
      setAckError(true);
      message.warning('请先核对申请内容与资质信息，确认无误后再接受');
      return;
    }
    setAckError(false);
    void mutate('accept');
  };

  /** 与账户详情同一套查看态单元格（profile.css 网格直接子节点） */
  const renderField = (spec: IdentityCertFieldSpec) => {
    const meta = { 'data-field-key': spec.key, 'data-field-index': spec.index, 'data-testid': `identity-field-${spec.key}` };
    if (spec.key === 'idCardFront' || spec.key === 'idCardBack') {
      return (
        <div className="pfield" {...meta}>
          <span className="pf-label">{spec.label}</span>
          <div style={{ width: '100%', maxWidth: 248 }}>
            <CertPhotoBox
              label={spec.label}
              url={absUrl(spec.url)}
              side={spec.key === 'idCardFront' ? 'front' : 'back'}
              onPick={() => {}}
              onRemove={() => {}}
              readOnly
              testId={`identity-cert-${spec.key}`}
            />
          </div>
        </div>
      );
    }
    let display = spec.viewValue || '';
    if (spec.key === 'gender') display = display ? genderLabel(display) || display : '';
    if (spec.key === 'idCardExpire' && identity.idCardLongTerm) display = '长期有效';
    if (spec.key === 'idCardLongTerm') display = identity.idCardLongTerm ? '是' : '否';
    return (
      <div className="pfield" {...meta}>
        <span className="pf-label">{spec.label}</span>
        <span className="pf-val" data-testid={spec.testId}>
          {display || <span style={{ color: T.ink3 }}>待完善</span>}
        </span>
      </div>
    );
  };

  const identityPanelShell = (p: { title: string; hint: string; children?: React.ReactNode }) => (
    <Panel title={p.title} hint={p.hint} testId="join-review-identity">
      {p.children}
    </Panel>
  );

  return (
    <div data-testid="join-detail-page" style={{
      '--line': T.border, '--accent': T.accent, '--accent-soft': T.accentSoft,
      '--ink1': T.ink1, '--ink3': T.ink3,
    } as React.CSSProperties}>
      <PageHead
        title={t('team.joinDetailTitle', '申请详情')}
        sub={
          <>
            {fromFlow && ticket
              ? `流转中心工单 ${ticket} → 申请 ${asStr(detail?.code || params.get('code') || '—')}`
              : `申请 ${asStr(detail?.code || params.get('code') || id)}`}
            <br />
            {t('team.joinDetailSub', '审批前请核对申请内容与资质信息，处理结果将反馈给申请人。')}
          </>
        }
        chip={chip}
        extra={
          <Button type="link" style={{ padding: 0 }} onClick={() => navigate(returnTo)} data-testid="join-review-back">
            ← {t('team.backQueue', '返回团队管理')}
          </Button>
        }
      />

      {loading ? (
        <div style={{ padding: 24, color: T.ink3, fontSize: 13 }}>{A('loading', '加载中…')}</div>
      ) : loadError || !detail ? (
        <Panel title={t('team.joinDetailTitle', '申请详情')}>
          <div style={{ padding: 20, color: T.down, fontSize: 13 }}>{loadError || '申请不存在或无权查看'}</div>
          <div style={{ padding: '0 16px 16px' }}>
            <Button onClick={() => navigate(returnTo)}>{t('button.back', '返回')}</Button>
          </div>
        </Panel>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <section data-testid="join-review-content">
            <ApplyContentPanel title={A('contentTitle', '申请内容')} fields={applyFields} />
          </section>

          <IdentityMaterialPanel
            linkage={linkage}
            form={identity}
            view={identity}
            editing={false}
            readOnly
            onPlainEdit={() => {}}
            renderField={renderField}
            Panel={identityPanelShell}
            panelTitle={t('team.qualificationTitle', '资质信息')}
            panelHint={t('team.qualificationHint', '身份认证资料 · 与账户详情同源（只读）')}
            renderGrid={(children) => (
              <div className="profile-grid" data-testid="panel-identity-material">
                {children}
              </div>
            )}
          />

          <Panel
            title={t('team.opinionTitle', '处理意见')}
            hint={pending ? t('team.opinionPending', '待处理') : t('team.opinionClosed', '该申请已处理')}
            testId="join-review-opinion"
          >
            <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
              {pending && writable && (
                <>
                  <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                    <label htmlFor="join-review-role" style={{ fontSize: 13, color: T.ink1, fontWeight: 600 }}>
                      {t('team.defaultRole', '接收岗位')}
                    </label>
                    <Select
                      id="join-review-role"
                      data-testid="join-review-role"
                      style={{ width: 220 }}
                      placeholder={t('team.defaultRole', '默认岗位（最小权限）')}
                      options={roleOpts}
                      value={staffRole}
                      onChange={(v) => setStaffRole(v)}
                    />
                    <span style={{ fontSize: 12, color: T.ink3 }}>
                      {t('team.roleHint', '接收后可在该组织「员工角色」页调整权限')}
                    </span>
                  </div>
                  <div>
                    <Checkbox
                      checked={ack}
                      onChange={(e) => {
                        setAck(e.target.checked);
                        if (e.target.checked) setAckError(false);
                      }}
                      data-testid="join-review-ack"
                    >
                      {t('team.ackReview', '我已核对申请内容与资质信息，确认资料无误')}
                    </Checkbox>
                    {ackError && (
                      <div data-testid="join-review-ack-error" style={{ color: T.down, fontSize: 12, marginTop: 4 }}>
                        接受前必须确认已核对申请内容与资质信息
                      </div>
                    )}
                  </div>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 8 }}>
                      <span style={{ fontSize: 13, color: T.ink1, fontWeight: 600 }}>
                        {t('team.rejectNote', '驳回原因（驳回时必填）')}
                      </span>
                      <Button
                        type="link"
                        size="small"
                        style={{ padding: 0, fontSize: 12 }}
                        data-testid="join-review-supplement-template"
                        onClick={() => {
                          setReason(SUPPLEMENT_RECEIPT_TEMPLATE);
                          setReasonError(false);
                        }}
                      >
                        {t('team.fillSupplementReceipt', '填入补充资料回执')}
                      </Button>
                    </div>
                    <LongTextArea
                      value={reason}
                      onChange={(e) => {
                        setReason(e.target.value);
                        if (e.target.value.trim()) setReasonError(false);
                      }}
                      rows={4}
                      maxLength={300}
                      placeholder={t('team.rejectPlaceholder', '请写明驳回原因，将作为业务消息发送给申请人…')}
                      data-testid="join-review-reason"
                      aiScene="review_opinion"
                      style={{
                        width: '100%', borderRadius: 8, padding: 10, fontSize: 13,
                        border: `1px solid ${reasonError ? T.down : T.border}`,
                      }}
                    />
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
                      <span data-testid="join-review-reason-error" style={{ color: reasonError ? T.down : T.ink3, fontSize: 12 }}>
                        {reasonError ? t('team.rejectNoteRequired', '请填写驳回原因') : t('team.rejectHint', '驳回原因将原样投递给申请人')}
                      </span>
                      <span style={{ color: T.ink3, fontSize: 12 }}>{reason.length}/300</span>
                    </div>
                  </div>
                </>
              )}
              {(!pending || !writable) && (
                <div style={{ fontSize: 13, color: T.ink3 }}>
                  {!writable
                    ? t('team.readonlyHint', '只读（需团队管理权限）')
                    : t('team.opinionClosedHint', '当前状态无需处理，可直接返回队列。')}
                </div>
              )}
              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
                <Button onClick={() => navigate(returnTo)} data-testid="join-review-cancel">
                  {t('button.back', '返回')}
                </Button>
                {pending && writable && (
                  <>
                    <Button danger loading={acting} onClick={onReject} data-testid="join-review-reject">
                      {t('team.reject', '驳回')}
                    </Button>
                    <Button type="primary" loading={acting} onClick={onAccept} data-testid="join-review-accept">
                      {t('team.accept', '接受')}
                    </Button>
                  </>
                )}
              </div>
            </div>
          </Panel>
        </div>
      )}
    </div>
  );
};

export default TeamJoinDetailPage;
