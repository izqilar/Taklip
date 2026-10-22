/**
 * GuestInvitePage — 公开 H5 邀请「共建社交名单」填写页（浏览器 / 微信内可访问，无登录）。
 *
 * 路由：`/i/:activityId/:inviteCode`（见 App.tsx，置于 ProtectedRoute 之外）。
 *
 * 两种邀请码（服务端 `mode` 判定）：
 *  - `SHARE`：活动级分享码 —— 一次生成、全场通用（当前主链路，2026-10-22）；
 *  - `GUEST`：某位宾客的专属码（历史逐人链接，仍兼容）。
 *
 * 数据流：
 *   GET  /api/i/:activityId/:inviteCode/preview → 活动信息 + 采集字段定义
 *   POST /api/i/:activityId/:inviteCode/submit  → 宾客确认填写后写入后台
 *
 * 身份识别（服务端唯一真值，前端只负责「尽量带上」）：
 *  - 已登录 web 用户：自动携带 `Authorization: Bearer <token>` → 服务端验签取 userId；
 *  - 微信侧：小程序 / 公众号透传的 `wxOpenid` / `unionid`（可经 URL 查询串带入）；
 *  - 两者皆无：服务端按手机号 → 姓名兜底归并，避免同一人重复入列。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CollectFieldPreview } from './collectFieldPreview';
import { getToken } from '@/api/session';

interface CollectFieldDefLite {
  key: string;
  label: string;
  kind: string;
  required?: boolean;
  values?: string[];
  hint?: string;
  maxLen?: number;
}

interface PreviewData {
  mode: 'SHARE' | 'GUEST';
  guestName: string | null;
  alreadySubmitted: boolean;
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
    status: string;
  };
  collectFieldDefs: CollectFieldDefLite[] | null;
}

function fmt(v: string | null | undefined): string {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const TYPE_LABELS: Record<string, string> = {
  WEDDING: '婚礼', BIRTHDAY: '生日', FULLMOON: '满月', PARTY: '聚会', OTHER: '活动',
};

export default function GuestInvitePage() {
  const { activityId = '', inviteCode = '' } = useParams();
  const [search] = useSearchParams();
  const { t } = useTranslation(['common']);

  const [data, setData] = useState<PreviewData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [values, setValues] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState('');

  /** 微信侧身份码（小程序 / 公众号透传；缺失时由服务端回落手机号 / 姓名归并） */
  const wxOpenid = useMemo(() => search.get('wxOpenid') ?? search.get('openid') ?? '', [search]);
  const unionid = useMemo(() => search.get('unionid') ?? '', [search]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/i/${activityId}/${inviteCode}/preview`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload: PreviewData = await res.json();
      setData(payload);
      setSubmitted(!!payload.alreadySubmitted);
    } catch {
      setError('inviteInvalid');
    } finally {
      setLoading(false);
    }
  }, [activityId, inviteCode]);

  useEffect(() => {
    void load();
  }, [load]);

  const setValue = (key: string, value: string) => setValues((prev) => ({ ...prev, [key]: value }));

  const submit = async () => {
    setSubmitting(true);
    setSubmitError('');
    try {
      const token = getToken();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(`/api/i/${activityId}/${inviteCode}/submit`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          values,
          wxOpenid: wxOpenid || null,
          unionid: unionid || null,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(payload?.message || payload?.error?.message || `HTTP ${res.status}`);
      }
      setSubmitted(true);
    } catch (e) {
      setSubmitError(e instanceof Error ? e.message : '提交失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return <div className="flex min-h-screen items-center justify-center text-sm text-gray-400">加载中...</div>;
  }

  if (error || !data) {
    return (
      <div className="flex min-h-screen items-center justify-center px-6 text-center">
        <div>
          <p className="text-lg font-semibold text-gray-700">邀请链接无效或已失效</p>
          <p className="mt-2 text-sm text-gray-400">请确认链接是否完整，或在微信小程序中重新打开。</p>
        </div>
      </div>
    );
  }

  const a = data.activity;
  const isWedding = a.type === 'WEDDING';
  const fields: CollectFieldDefLite[] = Array.isArray(data.collectFieldDefs) ? data.collectFieldDefs : [];
  const closed = a.status !== 'COLLECTING';

  return (
    <div className="min-h-screen bg-gray-50 px-4 py-10">
      <div className="mx-auto max-w-md rounded-xl bg-white p-6 shadow-sm">
        <p className="text-xs text-gray-400">{TYPE_LABELS[a.type] ?? '活动'}邀请</p>
        <h1 className="mt-1 text-xl font-semibold text-gray-900">{a.title}</h1>
        {data.guestName && (
          <p className="mt-2 text-sm text-gray-600">
            尊敬 的 <span className="font-semibold text-[#0089e6]">{data.guestName}</span>，诚邀您共建社交名单
          </p>
        )}
        {!data.guestName && (
          <p className="mt-2 text-sm text-gray-600">诚邀您填写如下内容，共建社交名单</p>
        )}

        <dl className="mt-5 grid gap-y-2 border-t border-gray-100 pt-4 text-sm">
          <Row label="活动日期" value={fmt(a.activityDate)} />
          <Row label="仪式时间" value={fmt(a.ceremonyAt)} />
          <Row label="宴席时间" value={fmt(a.banquetAt)} />
          <Row label="场地名称" value={a.venueName || '—'} />
          <Row label="场地地址" value={a.venueAddress || '—'} />
          <Row label="主办方" value={a.hostName || '—'} />
          {isWedding && <Row label="新郎" value={a.groomName || '—'} />}
          {isWedding && <Row label="新娘" value={a.brideName || '—'} />}
        </dl>

        {submitted ? (
          <div className="mt-6 rounded-lg bg-green-50 px-4 py-5 text-center">
            <p className="text-sm font-semibold text-green-700">信息已提交，感谢您参与共建</p>
            <p className="mt-1 text-xs text-green-600">如需修改，可在活动征集期内重新打开本链接填写。</p>
          </div>
        ) : (
          <>
            <div className="mt-5 border-t border-gray-100 pt-4">
              <p className="mb-3 text-sm font-medium text-gray-700">请填写以下信息</p>
              <div className="grid grid-cols-1 gap-3">
                <CollectFieldPreview defs={fields} t={t} editable values={values} onChange={setValue} />
              </div>
            </div>

            {submitError && (
              <p className="mt-3 rounded bg-red-50 px-3 py-2 text-xs text-red-600">{submitError}</p>
            )}
            {closed && (
              <p className="mt-3 rounded bg-amber-50 px-3 py-2 text-xs text-amber-700">
                该活动当前不在征集阶段，暂不能提交。
              </p>
            )}

            <button
              type="button"
              className="mt-4 w-full rounded bg-[#0089e6] py-2.5 text-sm font-medium text-white transition hover:bg-[#0074c2] disabled:opacity-60"
              disabled={submitting || closed || fields.length === 0}
              onClick={() => void submit()}
            >
              {submitting ? '提交中...' : '确认并提交'}
            </button>
            <p className="mt-3 text-center text-[11px] leading-snug text-gray-400">
              提交后将按其微信身份或已注册账号自动归档，供发起人安排席位与接待。
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <dt className="w-20 shrink-0 text-gray-400">{label}</dt>
      <dd className="text-gray-800">{value}</dd>
    </div>
  );
}
