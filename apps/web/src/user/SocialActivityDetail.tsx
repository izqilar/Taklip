/**
 * SocialActivityDetail — 请柬活动详情页（规范 §7.1 / §8）
 *
 * 内容区：
 *  ① 活动信息卡：标题 / 类型 / 日期 / 场地 / 署名；婚礼活动额外展示新郎/新娘名义常量；
 *  ② 状态机步进条：DRAFT → COLLECTING → RENDERING → READY → PUSHING → DONE；
 *  ③ 宾客表：序号 / 宾客姓名 / 推送状态 / 回执 / 首次查看 / 操作状态
 *     —— 仅呈现「发起人对分享采集字段的查看与处理状态」（待处理 / 已处理），
 *     **不展示宾客填写的具体内容**（隐私边界；采集内容在「圈内名单」查看）。
 *
 * 2026-10-22 改造（产品定稿）：
 *  - 「导入宾客」按钮整体移出本页（迁到「社交圈详情 · 圈内名单 · 添加成员右侧」，绿色），
 *    因此本页不再有导入弹窗、批量移除、行内移除与复选框；
 *  - 行内「邀请分享」移除 —— 邀请码改为**活动级**：一次生成、全场通用，
 *    由页头「分享邀请码」按钮打开「共建社交名单」弹窗（左可填写 / 右活动详情 + 二维码）；
 *  - 旧「发布并生成邀请码」（DRAFT→COLLECTING，重复点击报
 *    「活动状态不允许从 COLLECTING 变更为 COLLECTING」）已彻底移除，
 *    改由 `POST /:id/share-code` 幂等生成（首次生成顺带推进到 COLLECTING）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import { authFetch, ApiError } from '@/api/client';
import { downloadDataUrl, generateQrDataUrl, copyToClipboard, resolveWebBase, resolveReachableWebBase } from '@/utils/share';
import { CollectFieldPreview } from './collectFieldPreview';
import {
  EmptyRow,
  FeedbackBar,
  GhostButton,
  MemberStatusBadge,
  PageHeader,
  PrimaryButton,
  SectionCard,
  TableShell,
  Td,
  Th,
  errText,
  fmtDateTime,
} from './socialCircleParts';

/** 活动状态机（与服务端 ActivityStatus 同序） */
const STATUS_FLOW = ['DRAFT', 'COLLECTING', 'RENDERING', 'READY', 'PUSHING', 'DONE'] as const;

const PUSH_TONE: Record<string, string> = {
  PENDING: 'bg-amber-50 text-amber-700',
  SENT: 'bg-green-50 text-green-700',
  FAILED: 'bg-red-50 text-red-700',
  SKIPPED: 'bg-gray-100 text-gray-500',
};

/** collectFieldDefs 简化本地类型（仅取渲染所需字段，避免强依赖 core 运行时结构） */
interface CollectFieldDefLite {
  key: string;
  label: string;
  kind: string;
  required?: boolean;
  values?: string[];
  hint?: string;
  maxLen?: number;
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
  /** 处理状态唯一真值（服务端派生）：已处理 / 待处理 */
  handled: boolean;
}

interface ActivityDetail {
  activity: {
    id: string;
    title: string;
    type: string;
    groomName: string | null;
    brideName: string | null;
    activityDate: string;
    ceremonyAt: string | null;
    banquetAt: string | null;
    venueName: string | null;
    venueAddress: string | null;
    hostName: string | null;
    circleId: string | null;
    listId: string | null;
    status: string;
    collectFieldDefs: CollectFieldDefLite[] | null;
    /** 活动级分享邀请码（null = 尚未生成） */
    shareCode: string | null;
    guestCount: number;
    createdAt: string;
  };
  guests: GuestRow[];
}

export default function SocialActivityDetail() {
  const { activityId = '' } = useParams();
  const { t } = useTranslation(['common']);
  const navigate = useNavigate();

  const [data, setData] = useState<ActivityDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareCode, setShareCode] = useState('');

  const loadedRef = useRef(false);

  const load = useCallback(async () => {
    // 仅首次加载显示整页 loading：刷新（如弹窗代填提交后）不卸载页面，
    // 避免打开中的分享弹窗被「加载中」整页替换而丢失填写态 / 成功提示。
    if (!loadedRef.current) setLoading(true);
    setError('');
    try {
      const res = await authFetch(`/api/social-activities/${activityId}`);
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`);
      const payload: ActivityDetail = await res.json();
      setData(payload);
      if (payload?.activity?.shareCode) setShareCode(payload.activity.shareCode);
      loadedRef.current = true;
    } catch (e) {
      setError(errText(e, t('common:userCenter.activity.loadFailed', { defaultValue: '加载活动失败' })));
    } finally {
      setLoading(false);
    }
  }, [activityId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * 分享邀请码：生成（或复用）活动级邀请码后打开共建社交名单弹窗。
   * 幂等 —— 重复点击不会再报「COLLECTING → COLLECTING」非法跃迁。
   * 先 `load()` 拿全量详情（含读时回落后的采集字段）再开弹窗，避免左栏闪一下空态。
   */
  const openSharePanel = useCallback(async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await authFetch(`/api/social-activities/${activityId}/share-code`, { method: 'POST' });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`, undefined, payload);
      setShareCode(payload?.shareCode ?? '');
      await load();
      setShareOpen(true);
    } catch (e) {
      setError(errText(e, t('common:userCenter.activity.actionFailed', { defaultValue: '操作失败，请稍后重试' })));
    } finally {
      setBusy(false);
    }
  }, [activityId, load, t]);

  if (loading) return <div className="py-16 text-center text-sm text-gray-400">{t('common:status.loading', { defaultValue: '加载中...' })}</div>;
  if (error && !data) return <FeedbackBar tone="error">{error}</FeedbackBar>;
  if (!data) return null;

  const a = data.activity;
  const isWedding = a.type === 'WEDDING';
  const statusIdx = STATUS_FLOW.indexOf(a.status as (typeof STATUS_FLOW)[number]);
  /** 征集期（草稿 / 征集）才可分享邀请；进入渲染后邀请入口关闭 */
  const canShare = a.status === 'DRAFT' || a.status === 'COLLECTING';
  const handledCount = data.guests.filter((g) => g.handled).length;

  return (
    <div>
      <PageHeader
        title={a.title}
        subtitle={`${t(`common:userCenter.activity.type.${a.type}`)} · ${fmtDateTime(a.activityDate)}`}
        actions={
          <>
            <GhostButton onClick={() => navigate(a.circleId ? `/user/social-circles/${a.circleId}` : '/user/social-circles')}>
              {t('common:button.back', { defaultValue: '返回' })}
            </GhostButton>
            {canShare && (
              <PrimaryButton onClick={() => void openSharePanel()} disabled={busy}>
                {t('common:userCenter.activity.action.shareInviteCode', { defaultValue: '分享邀请码' })}
              </PrimaryButton>
            )}
          </>
        }
      />

      {/* 状态机步进条 */}
      <div className="mb-4 flex flex-wrap items-center gap-1.5 text-xs">
        {STATUS_FLOW.map((s, i) => (
          <span key={s} className="flex items-center gap-1.5">
            {i > 0 && <span className="text-gray-300">›</span>}
            <span
              className={`rounded px-2 py-0.5 ${
                i <= statusIdx ? 'bg-[#e8f3fd] text-[#0074c2]' : 'bg-gray-100 text-gray-400'
              } ${s === a.status ? 'font-semibold' : ''}`}
            >
              {t(`common:userCenter.activity.status.${s}`)}
            </span>
          </span>
        ))}
      </div>

      {error && <FeedbackBar tone="error">{error}</FeedbackBar>}
      {notice && <FeedbackBar tone="ok">{notice}</FeedbackBar>}

      <SectionCard title={t('common:userCenter.activity.infoTitle', { defaultValue: '活动信息' })}>
        {/* 两栏布局（产品定稿）：左栏婚礼双方 + 场地；右栏时间线 + 主办方 */}
        <div className="grid grid-cols-1 gap-x-8 text-sm sm:grid-cols-2">
          <dl className="grid gap-y-2">
            {isWedding && (
              <Row label={t('common:userCenter.activity.col.groomName', { defaultValue: '新郎姓名' })} value={a.groomName || '—'} />
            )}
            {isWedding && (
              <Row label={t('common:userCenter.activity.col.brideName', { defaultValue: '新娘姓名' })} value={a.brideName || '—'} />
            )}
            <Row label={t('common:userCenter.activity.col.venueName', { defaultValue: '场地名称' })} value={a.venueName || '—'} />
            <Row label={t('common:userCenter.activity.col.venueAddress', { defaultValue: '场地地址' })} value={a.venueAddress || '—'} />
          </dl>
          <dl className="grid gap-y-2">
            <Row label={t('common:userCenter.activity.col.activityDate', { defaultValue: '活动日期' })} value={fmtDateTime(a.activityDate)} />
            <Row label={t('common:userCenter.activity.col.ceremonyAt', { defaultValue: '仪式时间' })} value={fmtDateTime(a.ceremonyAt)} />
            <Row label={t('common:userCenter.activity.col.banquetAt', { defaultValue: '宴席时间' })} value={fmtDateTime(a.banquetAt)} />
            <Row label={t('common:userCenter.activity.col.hostName', { defaultValue: '主办方署名' })} value={a.hostName || '—'} />
          </dl>
        </div>
        {isWedding && (
          <p className="mt-3 rounded bg-blue-50 px-3 py-2 text-xs text-blue-700">{t('common:userCenter.activity.weddingNotice', { defaultValue: '新郎 / 新娘为活动级名义常量（仅此活动生效）；宾客的夫妻 / 伴侣姓名在名单行填写。' })}</p>
        )}
      </SectionCard>

      <SectionCard
        title={`${t('common:userCenter.activity.guestsTitle', { defaultValue: '宾客' })}（${data.guests.length}）`}
        desc={t('common:userCenter.activity.guestsDescShare', {
          defaultValue: '仅展示宾客对邀请信息的查看与处理状态（已处理 {{handled}} / 共 {{total}}）；宾客填写的具体内容在「圈内名单」查看。',
          handled: handledCount,
          total: data.guests.length,
        })}
      >
        <TableShell
          head={
            <tr>
              <Th className="w-14 whitespace-nowrap">{t('common:userCenter.activity.col.seqNo', { defaultValue: '序号' })}</Th>
              <Th>{t('common:userCenter.activity.col.guestName', { defaultValue: '宾客姓名' })}</Th>
              <Th>{t('common:userCenter.activity.col.pushStatus', { defaultValue: '推送状态' })}</Th>
              <Th>{t('common:userCenter.activity.col.rsvp', { defaultValue: '回执' })}</Th>
              <Th>{t('common:userCenter.activity.col.firstViewedAt', { defaultValue: '首次查看' })}</Th>
              <Th>{t('common:userCenter.activity.col.actionStatus', { defaultValue: '操作状态' })}</Th>
            </tr>
          }
        >
          {data.guests.length === 0 ? (
            <EmptyRow
              colSpan={6}
              text={t('common:userCenter.activity.emptyGuestsShare', {
                defaultValue: '还没有宾客提交信息，点击右上角「分享邀请码」把邀请发给宾客',
              })}
            />
          ) : (
            data.guests.map((g, i) => (
              <tr key={g.id} className="hover:bg-gray-50">
                <Td className="text-gray-400">{i + 1}</Td>
                <Td className="font-medium text-gray-800">
                  {g.guestName}
                  {g.fromCircle && <span className="ml-1 text-xs text-gray-400">{t('common:userCenter.activity.fromCircle', { defaultValue: '来自社交圈' })}</span>}
                </Td>
                <Td>
                  <span className={`inline-block rounded px-2 py-0.5 text-xs ${PUSH_TONE[g.pushStatus] ?? 'bg-gray-100 text-gray-600'}`}>
                    {t(`common:userCenter.activity.push.${g.pushStatus}`)}
                  </span>
                </Td>
                <Td>
                  {g.rsvpSubmitted ? (
                    <MemberStatusBadge status="JOINED" />
                  ) : (
                    <span className="text-xs text-gray-400">{t('common:userCenter.activity.rsvpPending', { defaultValue: '未回执' })}</span>
                  )}
                </Td>
                <Td className="text-gray-500">{fmtDateTime(g.firstViewedAt)}</Td>
                <Td>
                  {/* 操作状态：仅表达「待处理 / 已处理」，本页不再提供任何行内操作按钮 */}
                  <span
                    className={`inline-block rounded px-2 py-0.5 text-xs ${
                      g.handled ? 'bg-green-50 text-green-700' : 'bg-amber-50 text-amber-700'
                    }`}
                  >
                    {g.handled
                      ? t('common:userCenter.activity.actionState.handled', { defaultValue: '已处理' })
                      : t('common:userCenter.activity.actionState.pending', { defaultValue: '待处理' })}
                  </span>
                </Td>
              </tr>
            ))
          )}
        </TableShell>
      </SectionCard>

      {/* ─── 分享邀请码对话框（共建社交名单 + 活动详情 + 二维码），活动级一次生成 ─── */}
      {shareOpen && shareCode && (
        <InviteShareDialog
          activity={a}
          shareCode={shareCode}
          t={t}
          onClose={() => setShareOpen(false)}
          onSubmitted={load}
        />
      )}
    </div>
  );
}

/**
 * 分享邀请码对话框（2026-10-22 定稿，布局对齐产品设计稿）：
 *  - 头部：标题「共建社交名单」+ 副文案「请填写以下信息，便于我们为您安排席位与接待」；
 *  - 左栏：由「活动设计」collectFieldDefs 动态渲染的**可填写表单**（字段类型 / 校验 / 必填 /
 *    排列顺序与「圈内名单 · 添加成员」弹窗完全一致），绿色「确认并提交」直连公开提交接口
 *    （代填语义：**不带登录态**，宾客信息按手机号 / 姓名归并，不把发起人账号贴到宾客行）；
 *  - 右栏：顶部「新郎 ❤️ 新娘」婚礼盛宴标题行 + 活动详情 + 二维码；
 *    二维码下方依次为 红底「复制链接」/ 蓝底「下载二维码」/ 白底红框「在浏览器打开 H5」，
 *    最下方红底「关闭」；
 *  - 每次打开弹窗都重新探测可达基址并重生成二维码 / 分享链接（VITE_WEB_BASE 可能是过期
 *    局域网 IP，直接复用会让宾客打开死链报「无法访问此网站」）。
 *
 * 邀请码是**活动级**的（一次生成、全场通用，重复点击返回原码——已分享出去的链接不失效），
 * 宾客打开链接确认填写后，服务端按 微信身份码 / 已注册用户 ID / 手机号 / 姓名 区分人并写入后台。
 */
function InviteShareDialog({
  activity,
  shareCode,
  t,
  onClose,
  onSubmitted,
}: {
  activity: ActivityDetail['activity'];
  shareCode: string;
  t: (k: string, opts?: any) => string;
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

  // 每次打开弹窗：重新解析「当前设备可达」的基址（探测 VITE_WEB_BASE → origin）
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

  // 基址就绪（或先用同步兜底值）后生成二维码；基址变化 → 二维码重生成
  const fallbackBase = resolveWebBase();
  const h5Url = `${base || fallbackBase}/i/${activity.id}/${shareCode}`;
  useEffect(() => {
    let alive = true;
    generateQrDataUrl(h5Url, 220)
      .then((url) => alive && setQr(url))
      .catch(() => alive && setQr(''));
    return () => {
      alive = false;
    };
  }, [h5Url]);

  const isWedding = activity.type === 'WEDDING';
  /** 右栏标题行：婚礼活动为「新郎 ❤️ 新娘」婚礼盛宴；其他类型用活动标题 */
  const feastTitle = isWedding
    ? t('common:userCenter.activity.inviteWeddingTitle', {
        defaultValue: '「{{groom}} ❤️ {{bride}}」婚礼盛宴',
        groom: activity.groomName || '—',
        bride: activity.brideName || '—',
      })
    : t('common:userCenter.activity.inviteActivityTitle', {
        defaultValue: '「{{title}}」',
        title: activity.title,
      });

  /** 与「添加成员」弹窗同口径的主要必填校验：姓名 / 丈夫姓名 / 夫人姓名（留空请填一个空格） */
  const submitGuest = async () => {
    const requiredFields = fields.filter(
      (f) => f.required || f.key === 'guest_name' || f.key === 'husband_name' || f.key === 'wife_name',
    );
    for (const f of requiredFields) {
      if ((values[f.key] ?? '') === '') {
        window.alert(
          t('common:userCenter.circle.design.requiredAlert', {
            defaultValue:
              '「{{field}}」是主要必填项，不能为空。若确实不需要填写，请在该输入框内输入一个空格，提交时会自动以单空格占位。',
            field: f.label,
          }),
        );
        return;
      }
    }
    setSubmitting(true);
    setSubmitError('');
    try {
      // 代填语义：**故意不带 Authorization** —— 提交人是发起人，宾客信息应按「手机号 / 姓名」
      // 归并入库，不能把发起人自己的 userId 贴到宾客行上（与公开 H5 页同一接口、同一归并规则）。
      const res = await fetch(`/api/i/${activity.id}/${shareCode}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ values }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`, undefined, payload);
      setLastSubmitted(payload?.guestName || '');
      setValues({});
      await onSubmitted();
    } catch (e) {
      setSubmitError(errText(e, t('common:userCenter.activity.actionFailed', { defaultValue: '操作失败，请稍后重试' })));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="flex max-h-[86vh] w-full max-w-4xl flex-col overflow-hidden rounded-lg bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
        {/* 头部：标题 + 副文案 */}
        <div className="border-b border-gray-100 px-6 py-4">
          <h3 className="text-xl font-semibold text-gray-800">
            {t('common:userCenter.activity.inviteShareTitle', { defaultValue: '共建社交名单' })}
          </h3>
          <p className="mt-1 text-xs text-gray-500">
            {t('common:userCenter.activity.h5FillPrompt', { defaultValue: '请填写以下信息，便于我们为您安排席位与接待' })}
          </p>
        </div>

        <div className="grid flex-1 grid-cols-1 gap-0 overflow-y-auto md:grid-cols-2">
          {/* 左栏：宾客将被邀请填写的字段（来自活动设计，与添加成员弹窗同口径，可直接填写提交） */}
          <div className="border-b border-gray-100 p-6 md:border-b-0 md:border-r">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <CollectFieldPreview
                defs={fields}
                t={t}
                editable
                values={values}
                onChange={(k, v) => setValues((prev) => ({ ...prev, [k]: v }))}
              />
            </div>

            {submitError && <p className="mt-3 rounded bg-red-50 px-3 py-2 text-xs text-red-600">{submitError}</p>}
            {lastSubmitted && (
              <p className="mt-3 rounded bg-green-50 px-3 py-2 text-xs text-green-700">
                {t('common:userCenter.activity.shareSubmitOk', {
                  defaultValue: '已提交「{{name}}」，可继续填写下一位宾客。',
                  name: lastSubmitted,
                })}
              </p>
            )}

            <button
              type="button"
              className="mt-4 rounded bg-[#16a34a] px-6 py-2 text-sm font-medium text-white transition hover:bg-[#15803d] disabled:cursor-not-allowed disabled:opacity-60"
              disabled={submitting || fields.length === 0}
              onClick={() => void submitGuest()}
            >
              {submitting
                ? t('common:status.submitting', { defaultValue: '提交中...' })
                : t('common:userCenter.activity.shareSubmit', { defaultValue: '确认并提交' })}
            </button>

            <p className="mt-3 rounded bg-blue-50 px-3 py-2 text-xs text-blue-700">
              {t('common:userCenter.activity.shareCodeHint', {
                defaultValue: '该邀请码全场通用，一次生成即可通过微信 / H5 分享；宾客确认填写后，系统按其微信身份或已注册账号自动归档。',
              })}
            </p>
          </div>

          {/* 右栏：盛宴标题 + 活动详情 + 二维码 + 分享操作 */}
          <div className="p-6">
            <h4 className="mb-4 text-center text-base font-semibold text-gray-800">{feastTitle}</h4>
            <dl className="mb-4 grid gap-y-2 text-sm">
              <Row label={t('common:userCenter.activity.col.venueName', { defaultValue: '场地名称' })} value={activity.venueName || '—'} />
              <Row label={t('common:userCenter.activity.col.venueAddress', { defaultValue: '场地地址' })} value={activity.venueAddress || '—'} />
              <Row label={t('common:userCenter.activity.col.activityDate', { defaultValue: '活动日期' })} value={fmtDateTime(activity.activityDate)} />
              <Row label={t('common:userCenter.activity.col.ceremonyAt', { defaultValue: '仪式时间' })} value={fmtDateTime(activity.ceremonyAt)} />
              <Row label={t('common:userCenter.activity.col.banquetAt', { defaultValue: '宴席时间' })} value={fmtDateTime(activity.banquetAt)} />
              <Row label={t('common:userCenter.activity.col.hostName', { defaultValue: '主办方署名' })} value={activity.hostName || '—'} />
            </dl>

            <div className="flex flex-col items-center rounded border border-gray-100 p-3">
              {qr ? (
                <img src={qr} alt={t('common:userCenter.activity.qrAlt', { defaultValue: '专属链接二维码' })} className="h-40 w-40" />
              ) : (
                <div className="h-40 w-40 animate-pulse bg-gray-100" />
              )}
            </div>

            {/* 分享操作（二维码下方）：复制链接 / 下载二维码 / 在浏览器打开 H5 */}
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                className="rounded bg-[#c81e42] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[#a81635]"
                onClick={async () => {
                  const okCopy = await copyToClipboard(h5Url);
                  setNotice(okCopy ? t('common:userCenter.activity.linkCopied', { defaultValue: '专属链接已复制' }) : h5Url);
                }}
              >
                {t('common:userCenter.activity.action.copyLinkShort', { defaultValue: '复制链接' })}
              </button>
              <button
                type="button"
                className="rounded bg-[#0089e6] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[#0074c2] disabled:opacity-60"
                disabled={!qr}
                onClick={() => qr && downloadDataUrl(qr, `invite-qr-${shareCode}.png`)}
              >
                {t('common:userCenter.activity.action.downloadQr', { defaultValue: '下载二维码' })}
              </button>
              <button
                type="button"
                className="rounded border border-[#c81e42] bg-white px-3 py-1.5 text-xs font-medium text-[#c81e42] transition hover:bg-red-50"
                onClick={() => window.open(h5Url, '_blank')}
              >
                {t('common:userCenter.activity.openH5', { defaultValue: '在浏览器打开 H5' })}
              </button>
            </div>

            {notice && <p className="mt-3 break-all rounded bg-gray-50 px-3 py-2 text-xs text-gray-600">{notice}</p>}

            <div className="mt-5 flex justify-center">
              <button
                type="button"
                className="rounded bg-[#c81e42] px-8 py-2 text-sm font-medium text-white transition hover:bg-[#a81635]"
                onClick={onClose}
              >
                {t('common:button.close', { defaultValue: '关闭' })}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <dt className="w-28 shrink-0 text-gray-500">{label}</dt>
      <dd className="text-gray-800">{value}</dd>
    </div>
  );
}
