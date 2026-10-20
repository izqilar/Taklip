/**
 * NewSocialActivity — 发起请柬活动（规范 §7.1）
 *
 * 入口：社交圈详情页「发起活动」按钮（`/user/social-circles/:circleId/activities/new`），
 * 因此默认带上 circleId，可改选其它圈或留空（不挂圈的独立活动）。
 *
 * 名称字段三层约定（2026-10-19 定稿）：
 *  - `guest_name`：非婚礼请柬的嘉宾姓名，随名单行；
 *  - `husband_name` / `wife_name`：婚礼场景嘉宾层夫妻/伴侣标准键，随名单行；
 *  - `groom_name` / `bride_name`：新人（结婚当事人）名义常量，**活动级**，仅婚礼活动出现且必填。
 * 本表单只负责活动级常量（新郎/新娘），校验由服务端按 type 执行：
 *  - 婚礼缺新郎或新娘 → 400 GROOM_BRIDE_REQUIRED；
 *  - 非婚礼填写新郎/新娘 → 400 GROOM_BRIDE_NOT_ALLOWED。
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { authFetch, ApiError } from '@/api/client';
import { PersonPickerDialog, type PickedMember } from './PersonPickerDialog';
import {
  FeedbackBar,
  PageHeader,
  PrimaryButton,
  GhostButton,
  errText,
  fmtDateTime,
} from './socialCircleParts';

const INPUT = 'w-full rounded border border-gray-300 px-2.5 py-1.5 text-sm focus:border-[#0089e6] focus:outline-none';

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-gray-500">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-gray-400">{hint}</span>}
    </label>
  );
}

/** 活动类型（与服务端 ActivityType 同口径；婚礼是唯一启用新人常量的类型） */
const ACTIVITY_TYPES = ['WEDDING', 'BIRTHDAY', 'FULLMOON', 'PARTY', 'OTHER'] as const;

/** datetime-local 的 value 形如 2027-06-01T10:00 */
function toLocalInput(v: string | null | undefined): string {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

interface SimpleCircle {
  id: string;
  name: string;
  /** 一票一活动：该圈已绑定的活动（有则禁止再发起，入口应走「活动详情」） */
  activity?: { id: string; title: string; status: string } | null;
}

export default function NewSocialActivity() {
  const { circleId = '' } = useParams();
  const { t } = useTranslation(['common']);
  const navigate = useNavigate();

  const [title, setTitle] = useState('');
  const [type, setType] = useState<string>('WEDDING');
  const [groomName, setGroomName] = useState('');
  const [brideName, setBrideName] = useState('');
  const [activityDate, setActivityDate] = useState('');
  const [ceremonyAt, setCeremonyAt] = useState('');
  const [banquetAt, setBanquetAt] = useState('');
  const [venueName, setVenueName] = useState('');
  const [venueAddress, setVenueAddress] = useState('');
  const [hostName, setHostName] = useState('');
  const [circle, setCircle] = useState(circleId);
  const [circles, setCircles] = useState<SimpleCircle[]>([]);

  const [pickedMembers, setPickedMembers] = useState<PickedMember[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);

  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);

  const isWedding = type === 'WEDDING';

  /** 一票一活动：当前选中的社交圈若已绑定活动，则禁止重复发起（服务端同口径 409） */
  const selectedCircle = circles.find((c) => c.id === circle) ?? null;
  const blockedByExistingActivity = !!selectedCircle?.activity;

  useEffect(() => {
    void (async () => {
      try {
        const res = await authFetch('/api/social-circles');
        if (res.ok) {
          const d = await res.json();
          const joined: SimpleCircle[] = Array.isArray(d?.joined) ? d.joined : [];
          setCircles(joined);
          if (circleId && !joined.some((c) => c.id === circleId)) {
            // 传入的圈可能不在「已加入」里（例如我是圈主但成员行缺失），仍允许提交
            setCircles((prev) => (prev.some((c) => c.id === circleId) ? prev : [...prev, { id: circleId, name: t('common:userCenter.circle.currentCircle', { defaultValue: '当前社交圈' }) }]));
          }
        }
      } catch {
        /* ignore */
      }
    })();
  }, [circleId, t]);

  const submit = useCallback(async () => {
    setError('');
    setNotice('');
    // 一票一活动：重复发起前置拦截（与服务端 409 CIRCLE_ACTIVITY_EXISTS 同口径）
    if (blockedByExistingActivity) {
      setError(
        t('common:userCenter.activity.circleActivityExists', {
          defaultValue: '该社交圈已有活动，不能重复发起；请进入「活动详情」继续管理。',
        }),
      );
      return;
    }
    const nm = title.trim();
    if (!nm) {
      setError(t('common:userCenter.activity.titleRequired', { defaultValue: '请填写活动标题' }));
      return;
    }
    if (!activityDate) {
      setError(t('common:userCenter.activity.dateRequired', { defaultValue: '请选择活动日期' }));
      return;
    }
    // 前端预检（与服务端同口径，减少无效提交；服务端仍是最终闸门）
    if (isWedding && (!groomName.trim() || !brideName.trim())) {
      setError(t('common:userCenter.activity.groomBrideRequired', { defaultValue: '婚礼活动必须同时填写新郎与新娘姓名' }));
      return;
    }
    if (!isWedding && (groomName.trim() || brideName.trim())) {
      setError(t('common:userCenter.activity.groomBrideNotAllowed', { defaultValue: '非婚礼活动不需要新郎 / 新娘姓名' }));
      return;
    }
    setSaving(true);
    try {
      const res = await authFetch('/api/social-activities', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: nm,
          type,
          circleId: circle || null,
          groomName: isWedding ? groomName.trim() : null,
          brideName: isWedding ? brideName.trim() : null,
          activityDate: new Date(activityDate).toISOString(),
          ceremonyAt: ceremonyAt ? new Date(ceremonyAt).toISOString() : null,
          banquetAt: banquetAt ? new Date(banquetAt).toISOString() : null,
          venueName: venueName.trim() || null,
          venueAddress: venueAddress.trim() || null,
          hostName: hostName.trim() || null,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`, undefined, payload);

      // 多源选择器选中的具体人选 → 导入为活动宾客（§7.5）
      if (pickedMembers.length) {
        const imp = await authFetch(`/api/social-activities/${payload.id}/guests/import`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            guests: pickedMembers.map((m) => ({
              name: m.name,
              userId: m.userId ?? null,
              raw: m.raw ?? null,
              memberTitle: m.memberTitle ?? null,
              gender: m.gender ?? null,
              unit: m.unit ?? null,
              phone: m.phone ?? null,
              wechat: m.wechat ?? null,
              qq: m.qq ?? null,
              address: m.address ?? null,
            })),
          }),
        });
        const impRes = await imp.json().catch(() => ({}));
        if (imp.ok) {
          const skipped = impRes.skipped ?? 0;
          const errCount = (impRes.errors ?? []).length;
          if (skipped > 0 || errCount > 0) {
            setNotice(
              t('common:userCenter.activity.importPartial', {
                added: impRes.added ?? 0,
                skipped: skipped ? `，${skipped} 位重复跳过` : '',
                errors: errCount ? `，${errCount} 位因名称不完整未导入` : '',
                defaultValue: '已导入 {{added}} 位宾客{{skipped}}{{errors}}',
              }),
            );
          }
        }
      }

      navigate(`/user/social-activities/${payload.id}`);
    } catch (e) {
      setError(errText(e, t('common:userCenter.activity.createFailed', { defaultValue: '创建活动失败' })));
    } finally {
      setSaving(false);
    }
  }, [title, type, isWedding, groomName, brideName, activityDate, ceremonyAt, banquetAt, venueName, venueAddress, hostName, circle, pickedMembers, blockedByExistingActivity, navigate, t]);

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title={t('common:userCenter.activity.title', { defaultValue: '发起请柬活动' })}
        subtitle={t('common:userCenter.activity.subtitle', { defaultValue: '填写活动公共常量；嘉宾姓名随名单行，婚礼活动请填写新郎与新娘名义。' })}
        actions={<GhostButton onClick={() => navigate(-1)}>{t('common:button.cancel', { defaultValue: '取消' })}</GhostButton>}
      />

      {error && <FeedbackBar tone="error">{error}</FeedbackBar>}
      {notice && <FeedbackBar tone="ok">{notice}</FeedbackBar>}

      <div className="grid grid-cols-1 gap-3 rounded border border-gray-200 bg-white p-4 sm:grid-cols-2">
        <Field label={t('common:userCenter.activity.col.title', { defaultValue: '活动标题' })}>
          <input className={INPUT} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('common:userCenter.activity.titlePlaceholder', { defaultValue: '如：张先生 & 李女士 新婚盛典' })} />
        </Field>
        <Field label={t('common:userCenter.activity.col.type', { defaultValue: '活动类型' })} hint={t('common:userCenter.activity.typeHint', { defaultValue: '婚礼活动需填写新郎 / 新娘名义；其它类型不需要。' })}>
          <select className={INPUT} value={type} onChange={(e) => setType(e.target.value)}>
            {ACTIVITY_TYPES.map((a) => (
              <option key={a} value={a}>
                {t(`common:userCenter.activity.type.${a}`)}
              </option>
            ))}
          </select>
        </Field>

        {isWedding && (
          <>
            <Field label={t('common:userCenter.activity.col.groomName', { defaultValue: '新郎姓名' })} hint={t('common:userCenter.activity.groomHint')}>
              <input className={INPUT} value={groomName} onChange={(e) => setGroomName(e.target.value)} />
            </Field>
            <Field label={t('common:userCenter.activity.col.brideName', { defaultValue: '新娘姓名' })} hint={t('common:userCenter.activity.brideHint')}>
              <input className={INPUT} value={brideName} onChange={(e) => setBrideName(e.target.value)} />
            </Field>
          </>
        )}

        <Field label={t('common:userCenter.activity.col.activityDate', { defaultValue: '活动日期' })}>
          <input className={INPUT} type="datetime-local" value={toLocalInput(activityDate)} onChange={(e) => setActivityDate(e.target.value)} />
        </Field>
        <Field label={t('common:userCenter.activity.col.circle', { defaultValue: '所属社交圈' })}>
          <select className={INPUT} value={circle} onChange={(e) => setCircle(e.target.value)}>
            <option value="">{t('common:userCenter.activity.noCircle', { defaultValue: '不挂社交圈' })}</option>
            {circles.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.activity ? `（${t('common:userCenter.circle.action.activityDetail', { defaultValue: '活动详情' })}）` : ''}
              </option>
            ))}
          </select>
        </Field>
        {blockedByExistingActivity && selectedCircle?.activity && (
          <FeedbackBar tone="warn">
            <span>
              {t('common:userCenter.activity.circleActivityExists', {
                defaultValue: '该社交圈已有活动，不能重复发起；请进入「活动详情」继续管理。',
              })}
            </span>
            <Link to={`/user/social-activities/${selectedCircle.activity.id}`} className="ml-2 text-[#0089e6] hover:underline">
              {t('common:userCenter.circle.action.activityDetail', { defaultValue: '活动详情' })} →
            </Link>
          </FeedbackBar>
        )}
        <Field label={t('common:userCenter.activity.col.ceremonyAt', { defaultValue: '仪式时间' })}>
          <input className={INPUT} type="datetime-local" value={toLocalInput(ceremonyAt)} onChange={(e) => setCeremonyAt(e.target.value)} />
        </Field>
        <Field label={t('common:userCenter.activity.col.banquetAt', { defaultValue: '宴席时间' })}>
          <input className={INPUT} type="datetime-local" value={toLocalInput(banquetAt)} onChange={(e) => setBanquetAt(e.target.value)} />
        </Field>
        <Field label={t('common:userCenter.activity.col.venueName', { defaultValue: '场地名称' })}>
          <input className={INPUT} value={venueName} onChange={(e) => setVenueName(e.target.value)} />
        </Field>
        <Field label={t('common:userCenter.activity.col.venueAddress', { defaultValue: '场地地址' })}>
          <input className={INPUT} value={venueAddress} onChange={(e) => setVenueAddress(e.target.value)} />
        </Field>
        <Field label={t('common:userCenter.activity.col.hostName', { defaultValue: '主办方署名' })} >
          <input className={INPUT} value={hostName} onChange={(e) => setHostName(e.target.value)} placeholder={t('common:userCenter.activity.hostPlaceholder', { defaultValue: '如：双方父母敬邀' })} />
        </Field>
      </div>

      <div className="mt-3">
        <div className="mb-1 block text-xs text-gray-500">{t('common:userCenter.activity.guests', { defaultValue: '活动宾客' })}</div>
        <button
          type="button"
          onClick={() => setPickerOpen(true)}
          className="rounded border border-[#0089e6] px-3 py-1.5 text-sm text-[#0089e6] hover:bg-sky-50"
        >
          {t('common:userCenter.circle.picker.open', { defaultValue: '从社交圈 / 名单一键选取' })}
        </button>
        {pickedMembers.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {pickedMembers.map((m, i) => (
              <span key={`${m.userId ?? m.name}-${i}`} className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2.5 py-1 text-xs text-gray-700">
                {m.name}
                <button
                  type="button"
                  onClick={() => setPickedMembers((prev) => prev.filter((_, idx) => idx !== i))}
                  className="text-gray-400 hover:text-red-500"
                  aria-label={t('common:userCenter.activity.removeGuest', { defaultValue: '移除' })}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {isWedding && (
        <div className="mt-3 rounded border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-700">
          {t('common:userCenter.activity.weddingNotice', { defaultValue: '新郎 / 新娘为活动级名义常量（仅此活动生效）；宾客的夫妻 / 伴侣姓名在名单行填写。' })}
        </div>
      )}

      <div className="mt-4 flex justify-end gap-2">
        <GhostButton onClick={() => navigate(-1)}>{t('common:button.cancel', { defaultValue: '取消' })}</GhostButton>
        <PrimaryButton onClick={() => void submit()} disabled={saving || blockedByExistingActivity}>
          {saving ? t('common:status.saving', { defaultValue: '保存中...' }) : t('common:userCenter.activity.action.create', { defaultValue: '创建活动' })}
        </PrimaryButton>
      </div>

      <p className="mt-4 text-xs text-gray-400">
        {t('common:userCenter.activity.nextStepHint', { time: fmtDateTime(new Date()) })}
      </p>

      <PersonPickerDialog
        open={pickerOpen}
        mode="multi"
        onClose={() => setPickerOpen(false)}
        onConfirmMulti={(members) => {
          setPickedMembers((prev) => {
            const seen = new Set(prev.map((p) => (p.userId ? `u:${p.userId}` : `n:${p.name}`)));
            const merged = [...prev];
            for (const m of members) {
              const dk = m.userId ? `u:${m.userId}` : `n:${m.name}`;
              if (seen.has(dk)) continue;
              seen.add(dk);
              merged.push(m);
            }
            return merged;
          });
          setPickerOpen(false);
        }}
      />
    </div>
  );
}
