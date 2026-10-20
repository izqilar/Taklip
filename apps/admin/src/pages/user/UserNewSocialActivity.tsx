import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { API_URL, authHeaders } from '../../utility';
import { useLayer } from '../../providers/layerContext';
import { UserPersonPickerDialog, type PickedMember } from './UserPersonPickerDialog';
import {
  C,
  FeedbackBar,
  Field,
  PageHeader,
  btnGhost,
  btnPrimary,
  errText,
  inputStyle,
  useWcT,
  ACTIVITY_TYPES,
} from './socialCircleParts';

/**
 * 运营端（用户 / 服务商视角）· 发起请柬活动
 * 基准 = web 端 `apps/web/src/user/NewSocialActivity.tsx`。
 * 名称字段三层约定：新郎/新娘为活动级常量（仅婚礼必填），嘉宾姓名随名单行。
 */
export default function UserNewSocialActivity() {
  const { circleId = '' } = useParams();
  const navigate = useNavigate();
  const tt = useWcT();
  const { objectScope, isOwnView, readonly } = useLayer();
  const subject = isOwnView ? undefined : objectScope?.id;
  const canWrite = isOwnView || !readonly;

  const [title, setTitle] = useState('');
  const [type, setType] = useState('WEDDING');
  const [groomName, setGroomName] = useState('');
  const [brideName, setBrideName] = useState('');
  const [activityDate, setActivityDate] = useState('');
  const [ceremonyAt, setCeremonyAt] = useState('');
  const [banquetAt, setBanquetAt] = useState('');
  const [venueName, setVenueName] = useState('');
  const [venueAddress, setVenueAddress] = useState('');
  const [hostName, setHostName] = useState('');
  const [circle, setCircle] = useState(circleId);
  const [circles, setCircles] = useState<Array<{ id: string; name: string; activity?: { id: string; title: string; status: string } | null }>>([]);
  const [pickedMembers, setPickedMembers] = useState<PickedMember[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const isWedding = type === 'WEDDING';

  /** 一票一活动：当前选中的社交圈若已绑定活动，则禁止重复发起（服务端同口径 409） */
  const selectedCircle = circles.find((c) => c.id === circle) ?? null;
  const blockedByExistingActivity = !!selectedCircle?.activity;

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch(`${API_URL}/social-circles`, { headers: authHeaders() });
        if (res.ok) {
          const d = await res.json();
          const joined: Array<{ id: string; name: string; activity?: { id: string; title: string; status: string } | null }> = Array.isArray(d?.joined) ? d.joined : [];
          setCircles(joined);
        }
      } catch {
        /* ignore */
      }
    })();
  }, []);

  const submit = useCallback(async () => {
    setError('');
    // 一票一活动：重复发起前置拦截（与服务端 409 CIRCLE_ACTIVITY_EXISTS 同口径）
    if (blockedByExistingActivity) {
      setError(tt('activity.circleActivityExists', '该社交圈已有活动，不能重复发起；请进入「活动详情」继续管理。'));
      return;
    }
    const nm = title.trim();
    if (!nm) return setError(tt('activity.titleRequired', '请填写活动标题'));
    if (!activityDate) return setError(tt('activity.dateRequired', '请选择活动日期'));
    if (isWedding && (!groomName.trim() || !brideName.trim())) return setError(tt('activity.groomBrideRequired', '婚礼活动必须同时填写新郎与新娘姓名'));
    if (!isWedding && (groomName.trim() || brideName.trim())) return setError(tt('activity.groomBrideNotAllowed', '非婚礼活动不需要新郎 / 新娘姓名'));
    setSaving(true);
    try {
      const res = await fetch(`${API_URL}/social-activities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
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
          ...(subject ? { subject } : {}),
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { body: payload });

      // 多源选择器选中的具体人选 → 导入为活动宾客（§7.5）
      if (pickedMembers.length) {
        const imp = await fetch(`${API_URL}/social-activities/${payload.id}/guests/import`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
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
            ...(subject ? { subject } : {}),
          }),
        });
        const impRes = await imp.json().catch(() => ({}));
        if (imp.ok) {
          const skipped = impRes.skipped ?? 0;
          const errCount = (impRes.errors ?? []).length;
          if (skipped > 0 || errCount > 0) {
            setNotice(
              tt('activity.importPartial', '已导入 {{added}} 位宾客{{skipped}}{{errors}}', {
                added: impRes.added ?? 0,
                skipped: skipped ? `，${skipped} 位重复跳过` : '',
                errors: errCount ? `，${errCount} 位因名称不完整未导入` : '',
              }),
            );
          }
        }
      }

      navigate(`/user/social-activities/${payload.id}`);
    } catch (e) {
      setError(errText(e, tt('activity.createFailed', '创建活动失败')));
    } finally {
      setSaving(false);
    }
  }, [title, type, isWedding, groomName, brideName, activityDate, ceremonyAt, banquetAt, venueName, venueAddress, hostName, circle, pickedMembers, blockedByExistingActivity, subject, navigate, tt]);

  return (
    <div style={{ maxWidth: 768, margin: '0 auto' }}>
      <PageHeader
        title={tt('activity.title', '发起请柬活动')}
        subtitle={tt('activity.subtitle', '填写活动公共常量；嘉宾姓名随名单行')}
        actions={<button type="button" style={btnGhost} onClick={() => navigate(-1)}>{tt('common.cancel', '取消')}</button>}
      />

      {error && <FeedbackBar tone="error">{error}</FeedbackBar>}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, border: `1px solid ${C.line}`, borderRadius: 6, background: '#fff', padding: 14 }}>
        <Field label={tt('activity.col.title', '活动标题')}>
          <input style={inputStyle} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={tt('activity.titlePlaceholder', '如：张先生 & 李女士 新婚盛典')} />
        </Field>
        <Field label={tt('activity.col.type', '活动类型')} hint={tt('activity.typeHint', '婚礼活动需填写新郎 / 新娘名义；其它类型不需要')}>
          <select style={inputStyle} value={type} onChange={(e) => setType(e.target.value)}>
            {ACTIVITY_TYPES.map((a) => (
              <option key={a} value={a}>{tt(`activity.type.${a}`, a)}</option>
            ))}
          </select>
        </Field>

        {isWedding && (
          <>
            <Field label={tt('activity.col.groomName', '新郎姓名')} hint={tt('activity.groomHint', '婚礼请柬的新郎名义')}>
              <input style={inputStyle} value={groomName} onChange={(e) => setGroomName(e.target.value)} />
            </Field>
            <Field label={tt('activity.col.brideName', '新娘姓名')} hint={tt('activity.brideHint', '婚礼请柬的新娘名义')}>
              <input style={inputStyle} value={brideName} onChange={(e) => setBrideName(e.target.value)} />
            </Field>
          </>
        )}

        <Field label={tt('activity.col.activityDate', '活动日期')}>
          <input style={inputStyle} type="datetime-local" value={activityDate} onChange={(e) => setActivityDate(e.target.value)} />
        </Field>
        <Field label={tt('activity.col.circle', '所属社交圈')}>
          <select style={inputStyle} value={circle} onChange={(e) => setCircle(e.target.value)}>
            <option value="">{tt('activity.noCircle', '不挂社交圈')}</option>
            {circles.map((c) => (
              <option key={c.id} value={c.id}>{c.name}{c.activity ? `（${tt('circle.action.activityDetail', '活动详情')}）` : ''}</option>
            ))}
          </select>
        </Field>
        {blockedByExistingActivity && selectedCircle?.activity && (
          <FeedbackBar tone="warn">
            <span>{tt('activity.circleActivityExists', '该社交圈已有活动，不能重复发起；请进入「活动详情」继续管理。')}</span>
            <button
              type="button"
              onClick={() => navigate(`/user/social-activities/${selectedCircle.activity!.id}`)}
              style={{ background: 'none', border: 'none', color: '#0074c2', cursor: 'pointer', padding: '0 0 0 8px', fontSize: 13 }}
            >
              {tt('circle.action.activityDetail', '活动详情')} →
            </button>
          </FeedbackBar>
        )}
        <Field label={tt('activity.col.ceremonyAt', '仪式时间')}>
          <input style={inputStyle} type="datetime-local" value={ceremonyAt} onChange={(e) => setCeremonyAt(e.target.value)} />
        </Field>
        <Field label={tt('activity.col.banquetAt', '宴席时间')}>
          <input style={inputStyle} type="datetime-local" value={banquetAt} onChange={(e) => setBanquetAt(e.target.value)} />
        </Field>
        <Field label={tt('activity.col.venueName', '场地名称')}>
          <input style={inputStyle} value={venueName} onChange={(e) => setVenueName(e.target.value)} />
        </Field>
        <Field label={tt('activity.col.venueAddress', '场地地址')}>
          <input style={inputStyle} value={venueAddress} onChange={(e) => setVenueAddress(e.target.value)} />
        </Field>
        <Field label={tt('activity.col.hostName', '主办方署名')}>
          <input style={inputStyle} value={hostName} onChange={(e) => setHostName(e.target.value)} placeholder={tt('activity.hostPlaceholder', '如：双方父母敬邀')} />
        </Field>
      </div>

      <div style={{ marginTop: 12 }}>
        <div style={{ fontSize: 12, color: C.ink4, marginBottom: 4 }}>{tt('activity.guests', '活动宾客')}</div>
        <button type="button" onClick={() => setPickerOpen(true)} style={{ ...btnGhost, borderColor: C.brand, color: C.brand }}>
          {tt('circle.picker.open', '从社交圈 / 名单一键选取')}
        </button>
        {pickedMembers.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
            {pickedMembers.map((m, i) => (
              <span key={`${m.userId ?? m.name}-${i}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: C.line, borderRadius: 12, padding: '2px 8px', fontSize: 12, color: C.ink1 }}>
                {m.name}
                <button type="button" onClick={() => setPickedMembers((prev) => prev.filter((_, idx) => idx !== i))} style={{ color: C.ink4, cursor: 'pointer' }} aria-label={tt('activity.removeGuest', '移除')}>
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {isWedding && (
        <div style={{ marginTop: 12, background: C.infoBg, color: C.info, borderRadius: 4, padding: '8px 12px', fontSize: 12 }}>
          {tt('activity.weddingNotice', '新郎 / 新娘为活动级名义常量（仅此活动生效）；宾客的夫妻 / 伴侣姓名在名单行填写。')}
        </div>
      )}

      {notice && <FeedbackBar tone="ok">{notice}</FeedbackBar>}

      <div style={{ marginTop: 16, display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button type="button" style={btnGhost} onClick={() => navigate(-1)}>{tt('common.cancel', '取消')}</button>
        <button type="button" style={btnPrimary} disabled={saving || !canWrite || blockedByExistingActivity} onClick={() => void submit()}>
          {saving ? tt('common.saving', '保存中...') : tt('activity.action.create', '创建活动')}
        </button>
      </div>

      <p style={{ marginTop: 16, fontSize: 12, color: C.ink4 }}>{tt('activity.nextStepHint', '创建后可导入宾客并发布，系统会为每位宾客生成专属邀请码。')}</p>

      <UserPersonPickerDialog
        open={pickerOpen}
        mode="multi"
        templateId=""
        onClose={() => setPickerOpen(false)}
        onConfirmMulti={(members) => {
          setPickedMembers((prev) => {
            const seen = new Set(prev.map((p) => `${p.userId ?? ''}|${p.name}`));
            const merged = [...prev];
            for (const m of members) {
              const key = `${m.userId ?? ''}|${m.name}`;
              if (!seen.has(key)) {
                seen.add(key);
                merged.push(m);
              }
            }
            return merged;
          });
          setPickerOpen(false);
        }}
      />
    </div>
  );
}
