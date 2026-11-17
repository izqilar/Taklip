import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { API_URL, authHeaders, resolveReachableWebBase } from '../../utility';
import { MEMBER_FIELD_BY_COLLECT_KEY, deriveMemberTitle } from '@h5design/core';
import { LongTextArea } from '../../components/ui/LongTextArea';
import { useLayer } from '../../providers/layerContext';
import {
  C,
  EmptyRow,
  FeedbackBar,
  MemberStatusBadge,
  Modal,
  PageHeader,
  SectionCard,
  TableShell,
  Td,
  Th,
  btnGhost,
  btnPrimary,
  errText,
  fmtDateTime,
  inputStyle,
  useWcT,
  STATUS_FLOW,
} from './socialCircleParts';

const PUSH_TONE: Record<string, { bg: string; fg: string }> = {
  PENDING: { bg: '#fffbeb', fg: '#b45309' },
  SENT: { bg: '#f0fdf4', fg: '#15803d' },
  FAILED: { bg: '#fef2f2', fg: '#dc2626' },
  SKIPPED: { bg: '#f3f4f6', fg: '#6b7280' },
};
const PUSH_FALLBACK: Record<string, string> = {
  PENDING: '待发送', SENT: '已发送', FAILED: '发送失败', SKIPPED: '已跳过',
};

interface CollectFieldDefLite {
  key: string;
  label: string;
  kind: string;
  required?: boolean;
  values?: string[];
  hint?: string;
  maxLen?: number;
}

const GENDER_LABELS: Record<string, string> = { M: '男', F: '女', U: '保密' };

/** 关系下拉选项（与 web 端「添加成员」弹窗一致） */
const RELATION_OPTIONS: Array<{ v: string; label: string }> = [
  { v: 'KIN', label: '亲戚' },
  { v: 'COLLEAGUE', label: '同事' },
  { v: 'CLASSMATE', label: '同学' },
  { v: 'FRIEND', label: '朋友' },
  { v: 'OTHER', label: '其他' },
];

/** 与 web「添加成员」弹窗同口径的主要必填键：姓名 + 夫妻姓名 */
const PRIMARY_REQUIRED_KEYS = ['guest_name', 'husband_name', 'wife_name'];

/**
 * 分享邀请码对话框左栏：宾客采集字段（控件口径与 web「添加成员」弹窗严格一致，2026-10-22）。
 *  - gender    → 下拉（男 / 女 / 保密）；
 *  - relation  → 下拉（亲戚 / 同事 / 同学 / 朋友 / 其他）；
 *  - auto(称谓)→ 只读输入框（根据性别自动填充）；
 *  - textarea  → 多行文本框；
 *  - 其余（单行文本 / 自定义占位符 / 桌号 / 夫妻姓名等）→ 单行文本框；
 *  - 必填态：def.required ∪ {guest_name, husband_name, wife_name}（标签带 *）；
 *  - 占位符：手机号 13800138000；主要必填「必填（留空请填一个空格）」；夫妻姓名附加称谓提示；
 *  - 传 value/onChange 时为**可填写**控件（分享弹窗代填 / 与 web 同源），缺省为只读预览。
 */
function renderCollectPreviewField(
  f: CollectFieldDefLite,
  value?: string,
  onChange?: (v: string) => void,
) {
  const required = !!f.required || PRIMARY_REQUIRED_KEYS.includes(f.key);
  const label = `${f.label}${required ? ' *' : ''}`;
  const memberField = MEMBER_FIELD_BY_COLLECT_KEY[f.key];
  const isSpouse = f.key === 'husband_name' || f.key === 'wife_name';
  const reqPlaceholder = '必填（留空请填一个空格）';
  // 传 value+onChange → 可填写控件；否则只读预览（disabled）
  const editableMode = value !== undefined && typeof onChange === 'function';
  const ctrlProps = editableMode
    ? { value: value ?? '', onChange: (e: any) => onChange?.(e.target.value) }
    : { disabled: true as const };

  if (memberField === 'gender') {
    return (
      <label key={f.key} style={{ display: 'block', minWidth: 0 }}>
        <span style={{ display: 'block', marginBottom: 4, fontSize: 12, color: C.ink3 }}>{label}</span>
        <select style={inputStyle} {...ctrlProps}>
          <option value="">—</option>
          {['M', 'F', 'U'].map((g) => (
            <option key={g} value={g}>{GENDER_LABELS[g] ?? g}</option>
          ))}
        </select>
      </label>
    );
  }

  if (memberField === 'relation') {
    return (
      <label key={f.key} style={{ display: 'block', minWidth: 0 }}>
        <span style={{ display: 'block', marginBottom: 4, fontSize: 12, color: C.ink3 }}>{label}</span>
        <select style={inputStyle} {...ctrlProps}>
          <option value="">—</option>
          {RELATION_OPTIONS.map((o) => (
            <option key={o.v} value={o.v}>{o.label}</option>
          ))}
        </select>
      </label>
    );
  }

  if (f.kind === 'auto') {
    return (
      <label key={f.key} style={{ display: 'block', minWidth: 0 }}>
        <span style={{ display: 'block', marginBottom: 4, fontSize: 12, color: C.ink3 }}>{label}</span>
        <input style={{ ...inputStyle, background: C.lineSoft, color: C.ink4 }} disabled placeholder="根据性别自动填充，无需宾客填写" />
      </label>
    );
  }

  const spouseTitle = isSpouse ? deriveMemberTitle(null, { [f.key]: value ?? '' }) : '';

  if (f.kind === 'textarea') {
    // 对齐 web 基准：collectFieldPreview 的多行文本为 `sm:col-span-2`（整行占位），
    // 运营端此前缺 gridColumn，导致家庭住址/备注只占半列、后续字段整体错位。
    return (
      <label key={f.key} style={{ display: 'block', gridColumn: '1 / -1', minWidth: 0 }}>
        <span style={{ display: 'block', marginBottom: 4, fontSize: 12, color: C.ink3 }}>{label}</span>
        <LongTextArea style={inputStyle} rows={2} maxLength={2000} aiScene="note" {...ctrlProps} />
      </label>
    );
  }

  const placeholder = f.key === 'phone' ? '13800138000' : required ? reqPlaceholder : undefined;
  return (
    <label key={f.key} style={{ display: 'block' }}>
      <span style={{ display: 'block', marginBottom: 4, fontSize: 12, color: C.ink3 }}>{label}</span>
      <input style={inputStyle} maxLength={f.maxLen ?? 200} placeholder={placeholder} {...ctrlProps} />
      {isSpouse && (
        <span style={{ display: 'block', marginTop: 4, fontSize: 11, color: C.ink4 }}>
          {`称谓自动对接：${spouseTitle || '先生 / 女士'}`}
        </span>
      )}
    </label>
  );
}

interface GuestRow {
  id: string;
  guestName: string;
  status: string;
  pushStatus: string;
  tableNo: string | null;
  hasRecord: boolean;
  fromCircle: boolean;
  userId: string | null;
  firstViewedAt: string | null;
  rsvpSubmitted: boolean;
  inviteCode: string;
  /** 经分享链接自助提交采集字段的时间（null = 待处理） */
  shareSubmittedAt: string | null;
  /** 处理状态唯一真值（服务端派生） */
  handled: boolean;
}

interface ActivityDetail {
  activity: {
    id: string; title: string; type: string;
    groomName: string | null; brideName: string | null;
    activityDate: string; ceremonyAt: string | null; banquetAt: string | null;
    venueName: string | null; venueAddress: string | null; hostName: string | null;
    circleId: string | null; listId: string | null; status: string;
    collectFieldDefs: CollectFieldDefLite[] | null;
    shareCode: string | null;
    guestCount: number; createdAt: string;
  };
  guests: GuestRow[];
}

/**
 * 运营端（用户 / 服务商视角）· 请柬活动详情
 * 基准 = web 端 `apps/web/src/user/SocialActivityDetail.tsx`。
 *
 * 2026-10-22 与 web 端同步：移除「导入宾客 / 发布并生成邀请码 / 邀请分享 / 移除 / 复选框」，
 * 改为页头「分享邀请码」（活动级一次生成，幂等）+ 宾客表「操作状态（待处理 / 已处理）」。
 */
export default function UserSocialActivityDetail() {
  const { activityId = '' } = useParams();
  const navigate = useNavigate();
  const tt = useWcT();
  const { objectScope, isOwnView, readonly } = useLayer();
  const subject = isOwnView ? undefined : objectScope?.id;
  const canWrite = isOwnView || !readonly;
  const q = subject ? `?subject=${encodeURIComponent(subject)}` : '';

  const [data, setData] = useState<ActivityDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareCode, setShareCode] = useState('');

  const loadedRef = useRef(false);

  const load = useCallback(async () => {
    // 仅首次加载显示整页 loading：刷新（如弹窗代填提交后）不卸载页面，避免分享弹窗丢失态
    if (!loadedRef.current) setLoading(true);
    setError('');
    try {
      const res = await fetch(`${API_URL}/social-activities/${activityId}${q}`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload: ActivityDetail = await res.json();
      setData(payload);
      if (payload?.activity?.shareCode) setShareCode(payload.activity.shareCode);
      loadedRef.current = true;
    } catch (e) {
      setError(errText(e, tt('activity.loadFailed', '加载活动失败')));
    } finally {
      setLoading(false);
    }
  }, [activityId, q, tt]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 分享邀请码：生成（或复用）活动级邀请码 → 先拉全量详情（含读时回落后的采集字段）再开弹窗 */
  const openSharePanel = useCallback(async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await fetch(`${API_URL}/social-activities/${activityId}/share-code${q}`, { method: 'POST', headers: authHeaders() });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { body: payload });
      setShareCode(payload?.shareCode ?? '');
      await load();
      setShareOpen(true);
    } catch (e) {
      setError(errText(e, tt('activity.actionFailed', '操作失败，请稍后重试')));
    } finally {
      setBusy(false);
    }
  }, [activityId, q, load, tt]);

  if (loading) return <div style={{ padding: '64px 0', textAlign: 'center', color: C.ink4, fontSize: 13 }}>{tt('common.loading', '加载中...')}</div>;
  if (error && !data) return <FeedbackBar tone="error">{error}</FeedbackBar>;
  if (!data) return null;

  const a = data.activity;
  const isWedding = a.type === 'WEDDING';
  const statusIdx = STATUS_FLOW.indexOf(a.status as (typeof STATUS_FLOW)[number]);
  const canShare = a.status === 'DRAFT' || a.status === 'COLLECTING';
  const handledCount = data.guests.filter((g) => g.handled).length;

  const Row = ({ label, value }: { label: string; value: string }) => (
    <div style={{ display: 'flex', gap: 8 }}>
      <dt style={{ width: 96, flexShrink: 0, color: C.ink3 }}>{label}</dt>
      <dd style={{ margin: 0, color: C.ink1 }}>{value}</dd>
    </div>
  );

  return (
    <div>
      <PageHeader
        title={a.title}
        subtitle={`${tt(`activity.type.${a.type}`, a.type)} · ${fmtDateTime(a.activityDate)}`}
        actions={
          <>
            <button type="button" style={btnGhost} onClick={() => navigate(a.circleId ? `/user/social-circles/${a.circleId}` : '/user/social-circles')}>
              {tt('common.back', '返回')}
            </button>
            {canShare && canWrite && (
              <button type="button" style={btnPrimary} disabled={busy} onClick={() => void openSharePanel()}>
                {tt('activity.action.shareInviteCode', '分享邀请码')}
              </button>
            )}
          </>
        }
      />

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', fontSize: 12, marginBottom: 12 }}>
        {STATUS_FLOW.map((s, i) => (
          <span key={s} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {i > 0 && <span style={{ color: '#d1d5db' }}>›</span>}
            <span
              style={{
                borderRadius: 4, padding: '1px 8px',
                background: i <= statusIdx ? '#e8f3fd' : '#f3f4f6',
                color: i <= statusIdx ? '#0074c2' : C.ink4,
                fontWeight: s === a.status ? 600 : 400,
              }}
            >
              {tt(`activity.status.${s}`, s)}
            </span>
          </span>
        ))}
      </div>

      {error && <FeedbackBar tone="error">{error}</FeedbackBar>}
      {notice && <FeedbackBar tone="ok">{notice}</FeedbackBar>}

      <SectionCard title={tt('activity.infoTitle', '活动信息')}>
        {/* 两栏布局（产品定稿）：左栏婚礼双方 + 场地；右栏时间线 + 主办方 */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 32px', fontSize: 13 }}>
          <dl style={{ margin: 0, display: 'grid', gap: 8 }}>
            {isWedding && <Row label={tt('activity.col.groomName', '新郎姓名')} value={a.groomName || '—'} />}
            {isWedding && <Row label={tt('activity.col.brideName', '新娘姓名')} value={a.brideName || '—'} />}
            <Row label={tt('activity.col.venueName', '场地名称')} value={a.venueName || '—'} />
            <Row label={tt('activity.col.venueAddress', '场地地址')} value={a.venueAddress || '—'} />
          </dl>
          <dl style={{ margin: 0, display: 'grid', gap: 8 }}>
            <Row label={tt('activity.col.activityDate', '活动日期')} value={fmtDateTime(a.activityDate)} />
            <Row label={tt('activity.col.ceremonyAt', '仪式时间')} value={fmtDateTime(a.ceremonyAt)} />
            <Row label={tt('activity.col.banquetAt', '宴席时间')} value={fmtDateTime(a.banquetAt)} />
            <Row label={tt('activity.col.hostName', '主办方署名')} value={a.hostName || '—'} />
          </dl>
        </div>
        {isWedding && (
          <p style={{ marginTop: 12, background: C.infoBg, color: C.info, borderRadius: 4, padding: '8px 12px', fontSize: 12 }}>
            {tt('activity.weddingNotice', '新郎 / 新娘为活动级名义常量；宾客的夫妻 / 伴侣姓名在名单行填写。')}
          </p>
        )}
      </SectionCard>

      <SectionCard
        title={`${tt('activity.guestsTitle', '宾客')}（${data.guests.length}）`}
        desc={tt(
          'activity.guestsDescShare',
          '仅展示宾客对邀请信息的查看与处理状态（已处理 {{handled}} / 共 {{total}}）；宾客填写的具体内容在「圈内名单」查看。',
        )
          .replace('{{handled}}', String(handledCount))
          .replace('{{total}}', String(data.guests.length))}
      >
        <TableShell
          head={
            <tr>
              <Th style={{ width: 56, whiteSpace: 'nowrap' }}>{tt('activity.col.seqNo', '序号')}</Th>
              <Th>{tt('activity.col.guestName', '宾客姓名')}</Th>
              <Th>{tt('activity.col.pushStatus', '推送状态')}</Th>
              <Th>{tt('activity.col.rsvp', '回执')}</Th>
              <Th>{tt('activity.col.firstViewedAt', '首次查看')}</Th>
              <Th>{tt('activity.col.actionStatus', '操作状态')}</Th>
            </tr>
          }
        >
          {data.guests.length === 0 ? (
            <EmptyRow colSpan={6} text={tt('activity.emptyGuestsShare', '还没有宾客提交信息，点击右上角「分享邀请码」把邀请发给宾客')} />
          ) : (
            data.guests.map((g, i) => (
              <tr key={g.id}>
                <Td style={{ color: C.ink4 }}>{i + 1}</Td>
                <Td style={{ color: C.ink1, fontWeight: 500 }}>
                  {g.guestName}
                  {g.fromCircle && <span style={{ marginLeft: 4, fontSize: 12, color: C.ink4 }}>{tt('activity.fromCircle', '来自社交圈')}</span>}
                </Td>
                <Td>
                  <span style={{ background: (PUSH_TONE[g.pushStatus] ?? PUSH_TONE.PENDING).bg, color: (PUSH_TONE[g.pushStatus] ?? PUSH_TONE.PENDING).fg, borderRadius: 4, padding: '1px 8px', fontSize: 12 }}>
                    {tt(`activity.push.${g.pushStatus}`, PUSH_FALLBACK[g.pushStatus] ?? g.pushStatus)}
                  </span>
                </Td>
                <Td>
                  {g.rsvpSubmitted ? <MemberStatusBadge status="JOINED" /> : <span style={{ fontSize: 12, color: C.ink4 }}>{tt('activity.rsvpPending', '未回执')}</span>}
                </Td>
                <Td style={{ color: C.ink4 }}>{fmtDateTime(g.firstViewedAt)}</Td>
                <Td>
                  {/* 操作状态：仅表达「待处理 / 已处理」，本页不再提供任何行内操作按钮 */}
                  <span
                    style={
                      g.handled
                        ? { background: '#f0fdf4', color: '#15803d', borderRadius: 4, padding: '1px 8px', fontSize: 12 }
                        : { background: '#fffbeb', color: '#b45309', borderRadius: 4, padding: '1px 8px', fontSize: 12 }
                    }
                  >
                    {g.handled ? tt('activity.actionState.handled', '已处理') : tt('activity.actionState.pending', '待处理')}
                  </span>
                </Td>
              </tr>
            ))
          )}
        </TableShell>
      </SectionCard>

      {shareOpen && shareCode && (
        <InviteShareDialog
          activity={a}
          shareCode={shareCode}
          tt={tt}
          onClose={() => setShareOpen(false)}
          onSubmitted={load}
        />
      )}
    </div>
  );
}

/**
 * 分享邀请码对话框（运营端版，与 web 端同源，2026-10-22 定稿，布局对齐产品设计稿）：
 *  - 头部：标题「共建社交名单」+ 副文案「请填写以下信息，便于我们为您安排席位与接待」；
 *  - 左栏：由「活动设计」collectFieldDefs 动态渲染的**可填写表单**（字段类型 / 校验 / 必填 /
 *    排列顺序与 web「添加成员」弹窗一致），绿色「确认并提交」直连公开提交接口
 *    （代填语义：**不带登录态**，宾客信息按手机号 / 姓名归并）；
 *  - 右栏：顶部「新郎 ❤️ 新娘」婚礼盛宴标题行 + 活动详情 + 二维码；二维码下方依次为
 *    红底「复制链接」/ 蓝底「下载二维码」/ 白底红框「在浏览器打开 H5」，最下方红底「关闭」；
 *  - 每次打开弹窗都重新探测可达基址并重生成二维码 / 分享链接（VITE_WEB_BASE 可能是过期
 *    局域网 IP，复用会让宾客打开死链报「无法访问此网站」）。
 */
function InviteShareDialog({
  activity,
  shareCode,
  tt,
  onClose,
  onSubmitted,
}: {
  activity: ActivityDetail['activity'];
  shareCode: string;
  tt: (key: string, fallback: string, opts?: Record<string, unknown>) => string;
  onClose: () => void;
  onSubmitted: () => void | Promise<void>;
}) {
  const [base, setBase] = useState('');
  const [qr, setQr] = useState('');
  const [notice, setNotice] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [lastSubmitted, setLastSubmitted] = useState('');
  const fields: CollectFieldDefLite[] = Array.isArray(activity.collectFieldDefs) ? activity.collectFieldDefs : [];
  const isWedding = activity.type === 'WEDDING';

  // 每次打开弹窗：重新解析「当前设备可达」的基址（探测 VITE_WEB_BASE → lan_info → localhost）
  useEffect(() => {
    let alive = true;
    setBase('');
    setQr('');
    void resolveReachableWebBase().then((b) => {
      if (alive) setBase(b);
    });
    return () => {
      alive = false;
    };
  }, []);

  const h5Url = `${base || 'http://localhost:5173'}/i/${activity.id}/${shareCode}`;
  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(h5Url, { width: 220, margin: 2, errorCorrectionLevel: 'M' })
      .then((url) => alive && setQr(url))
      .catch(() => alive && setQr(''));
    return () => {
      alive = false;
    };
  }, [h5Url]);

  /** 右栏标题行：婚礼活动为「新郎 ❤️ 新娘」婚礼盛宴；其他类型用活动标题 */
  const feastTitle = isWedding
    ? `「${activity.groomName || '—'} ❤️ ${activity.brideName || '—'}」婚礼盛宴`
    : `「${activity.title}」`;

  const Row = ({ label, value }: { label: string; value: string }) => (
    <div style={{ display: 'flex', gap: 8 }}>
      <dt style={{ width: 96, flexShrink: 0, color: C.ink3 }}>{label}</dt>
      <dd style={{ margin: 0, color: C.ink1 }}>{value}</dd>
    </div>
  );

  const downloadQr = () => {
    if (!qr) return;
    const link = document.createElement('a');
    link.href = qr;
    link.download = `invite-qr-${shareCode}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  /** 与 web「添加成员」弹窗同口径的主要必填校验：姓名 / 丈夫姓名 / 夫人姓名（留空请填一个空格） */
  const submitGuest = async () => {
    const requiredFields = fields.filter((f) => f.required || PRIMARY_REQUIRED_KEYS.includes(f.key));
    for (const f of requiredFields) {
      if ((values[f.key] ?? '') === '') {
        window.alert(
          `「${f.label}」是主要必填项，不能为空。若确实不需要填写，请在该输入框内输入一个空格，提交时会自动以单空格占位。`,
        );
        return;
      }
    }
    setSubmitting(true);
    setSubmitError('');
    try {
      // 代填语义：**故意不带登录态** —— 宾客信息按手机号 / 姓名归并，不把操作者账号贴到宾客行上
      const res = await fetch(`${API_URL}/i/${activity.id}/${shareCode}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ values }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload?.message || `HTTP ${res.status}`);
      setLastSubmitted(payload?.guestName || '');
      setValues({});
      await onSubmitted();
    } catch (e) {
      setSubmitError(e instanceof Error ? e.message : '提交失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,.4)', padding: 16 }} onClick={onClose}>
      <div style={{ background: '#fff', borderRadius: 8, width: '100%', maxWidth: 896, maxHeight: '88vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', boxShadow: '0 20px 25px -5px rgba(0,0,0,.2)' }} onClick={(e) => e.stopPropagation()}>
        {/* 头部：标题 + 副文案 */}
        <div style={{ borderBottom: `1px solid ${C.line}`, padding: '16px 24px' }}>
          <h3 style={{ margin: 0, fontSize: 19, fontWeight: 600, color: C.ink1 }}>{tt('activity.inviteShareTitle', '共建社交名单')}</h3>
          <p style={{ margin: '4px 0 0', fontSize: 12, color: C.ink3 }}>{tt('activity.h5FillPrompt', '请填写以下信息，便于我们为您安排席位与接待')}</p>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 0, overflowY: 'auto', flex: 1 }}>
          {/* 左栏：宾客将被邀请填写的字段（来自活动设计，可填写并提交）
              内边距 24 与 web 端 p-6 对齐（此前 20 使字段宽度多 8px） */}
          <div style={{ borderRight: `1px solid ${C.line}`, padding: 24 }}>
            {/* 🔴 栅格以 web 为唯一基准：minmax(0,1fr) 防止长内容把列撑破（web 的 grid-cols-2
                等价于 repeat(2, minmax(0,1fr))）；gap 12 = web gap-3 */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
              {fields.length === 0 ? (
                <p style={{ gridColumn: '1 / -1', fontSize: 12, color: C.ink4 }}>{tt('activity.emptyCollectFields', '本次活动未设置采集字段，请先在「活动设计」中勾选需要收集的信息。')}</p>
              ) : (
                fields.map((f) =>
                  renderCollectPreviewField(f, values[f.key] ?? '', (v) => setValues((prev) => ({ ...prev, [f.key]: v }))),
                )
              )}
            </div>

            {submitError && <p style={{ marginTop: 12, background: C.errBg, color: C.err, borderRadius: 4, padding: '8px 12px', fontSize: 12 }}>{submitError}</p>}
            {lastSubmitted && (
              <p style={{ marginTop: 12, background: C.okBg, color: C.ok, borderRadius: 4, padding: '8px 12px', fontSize: 12 }}>
                {tt('activity.shareSubmitOk', '已提交「{{name}}」，可继续填写下一位宾客。').replace('{{name}}', lastSubmitted)}
              </p>
            )}

            <button
              type="button"
              style={{ marginTop: 16, borderRadius: 4, border: 'none', background: '#16a34a', color: '#fff', padding: '8px 24px', fontSize: 14, cursor: 'pointer', opacity: submitting || fields.length === 0 ? 0.6 : 1 }}
              disabled={submitting || fields.length === 0}
              onClick={() => void submitGuest()}
            >
              {submitting ? '提交中...' : tt('activity.shareSubmit', '确认并提交')}
            </button>

            <p style={{ marginTop: 12, background: C.infoBg, color: C.info, borderRadius: 4, padding: '8px 12px', fontSize: 12 }}>
              {tt('activity.shareCodeHint', '该邀请码全场通用，一次生成即可通过微信 / H5 分享；宾客确认填写后，系统按其微信身份或已注册账号自动归档。')}
            </p>
          </div>

          {/* 右栏：盛宴标题 + 活动详情 + 二维码 + 分享操作（内边距 24 与 web p-6 对齐） */}
          <div style={{ padding: 24 }}>
            <h4 style={{ margin: '0 0 16px', textAlign: 'center', fontSize: 15, fontWeight: 600, color: C.ink1 }}>{feastTitle}</h4>
            <dl style={{ margin: '0 0 16px', display: 'grid', gap: 8, fontSize: 13 }}>
              <Row label={tt('activity.col.venueName', '场地名称')} value={activity.venueName || '—'} />
              <Row label={tt('activity.col.venueAddress', '场地地址')} value={activity.venueAddress || '—'} />
              <Row label={tt('activity.col.activityDate', '活动日期')} value={fmtDateTime(activity.activityDate)} />
              <Row label={tt('activity.col.ceremonyAt', '仪式时间')} value={fmtDateTime(activity.ceremonyAt)} />
              <Row label={tt('activity.col.banquetAt', '宴席时间')} value={fmtDateTime(activity.banquetAt)} />
              <Row label={tt('activity.col.hostName', '主办方署名')} value={activity.hostName || '—'} />
            </dl>

            <div style={{ display: 'flex', justifyContent: 'center', border: `1px solid ${C.line}`, borderRadius: 6, padding: 12 }}>
              {qr ? <img src={qr} alt={tt('activity.qrAlt', '专属链接二维码')} style={{ width: 160, height: 160 }} /> : <div style={{ width: 160, height: 160, background: C.lineSoft }} />}
            </div>

            {/* 分享操作（二维码下方）：复制链接 / 下载二维码 / 在浏览器打开 H5 */}
            <div style={{ marginTop: 12, display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
              <button
                type="button"
                style={{ borderRadius: 4, border: 'none', background: '#c81e42', color: '#fff', padding: '6px 12px', fontSize: 12, cursor: 'pointer' }}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(h5Url);
                    setNotice(tt('activity.linkCopied', '专属链接已复制'));
                  } catch {
                    setNotice(h5Url);
                  }
                }}
              >
                {tt('activity.action.copyLinkShort', '复制链接')}
              </button>
              <button
                type="button"
                style={{ borderRadius: 4, border: 'none', background: '#0089e6', color: '#fff', padding: '6px 12px', fontSize: 12, cursor: 'pointer', opacity: qr ? 1 : 0.6 }}
                onClick={downloadQr}
              >
                {tt('activity.action.downloadQr', '下载二维码')}
              </button>
              <button
                type="button"
                style={{ borderRadius: 4, border: '1px solid #c81e42', background: '#fff', color: '#c81e42', padding: '6px 12px', fontSize: 12, cursor: 'pointer' }}
                onClick={() => window.open(h5Url, '_blank')}
              >
                {tt('activity.openH5', '在浏览器打开 H5')}
              </button>
            </div>

            {notice && <p style={{ marginTop: 12, wordBreak: 'break-all', background: C.box, color: C.ink2, borderRadius: 4, padding: '8px 12px', fontSize: 12 }}>{notice}</p>}

            <div style={{ marginTop: 20, display: 'flex', justifyContent: 'center' }}>
              <button
                type="button"
                style={{ borderRadius: 4, border: 'none', background: '#c81e42', color: '#fff', padding: '8px 32px', fontSize: 14, cursor: 'pointer' }}
                onClick={onClose}
              >
                {tt('common.close', '关闭')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
