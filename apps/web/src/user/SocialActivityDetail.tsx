/**
 * SocialActivityDetail — 请柬活动详情页（规范 §7.1 / §8）
 *
 * 内容区：
 *  ① 活动信息卡：标题 / 类型 / 日期 / 场地 / 署名；婚礼活动额外展示新郎/新娘名义常量；
 *  ② 状态机步进条：DRAFT → COLLECTING → RENDERING → READY → PUSHING → DONE；
 *  ③ 宾客表：姓名 / 推送状态 / 回执 / 首次查看；行内「复制专属链接」与「移除」（仅草稿/征集态）；
 *  ④ 操作区：导入宾客（社交圈 / 宾客名单两个来源，服务端跨源去重）→ 发布（事务内生成邀请码）。
 *
 * 状态跃迁由服务端把关（非法跃迁 409），本页只对可达动作渲染按钮。
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import { authFetch, ApiError } from '@/api/client';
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

const INPUT = 'w-full rounded border border-gray-300 px-2.5 py-1.5 text-sm focus:border-[#0089e6] focus:outline-none';

/** 活动状态机（与服务端 ActivityStatus 同序） */
const STATUS_FLOW = ['DRAFT', 'COLLECTING', 'RENDERING', 'READY', 'PUSHING', 'DONE'] as const;

const PUSH_TONE: Record<string, string> = {
  PENDING: 'bg-amber-50 text-amber-700',
  SENT: 'bg-green-50 text-green-700',
  FAILED: 'bg-red-50 text-red-700',
  SKIPPED: 'bg-gray-100 text-gray-500',
};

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
    collectFieldDefs: unknown;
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
  const [importOpen, setImportOpen] = useState(false);
  const [importSource, setImportSource] = useState<'CIRCLE' | 'LIST'>('CIRCLE');
  const [importCircleId, setImportCircleId] = useState('');
  const [importListId, setImportListId] = useState('');
  const [importTableNo, setImportTableNo] = useState('');
  const [circles, setCircles] = useState<Array<{ id: string; name: string }>>([]);
  const [lists, setLists] = useState<Array<{ id: string; name: string }>>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await authFetch(`/api/social-activities/${activityId}`);
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`);
      setData(await res.json());
    } catch (e) {
      setError(errText(e, t('common:userCenter.activity.loadFailed', { defaultValue: '加载活动失败' })));
    } finally {
      setLoading(false);
    }
  }, [activityId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void (async () => {
      try {
        const [rc, rl] = await Promise.all([authFetch('/api/social-circles'), authFetch('/api/guest-lists')]);
        if (rc.ok) {
          const d = await rc.json();
          setCircles(Array.isArray(d?.joined) ? d.joined.map((c: { id: string; name: string }) => ({ id: c.id, name: c.name })) : []);
        }
        if (rl.ok) {
          const d = await rl.json();
          setLists(Array.isArray(d) ? d.map((l: { id: string; name: string }) => ({ id: l.id, name: l.name })) : []);
        }
      } catch {
        /* ignore */
      }
    })();
  }, []);

  const runImport = useCallback(async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await authFetch(`/api/social-activities/${activityId}/guests/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: importSource,
          circleId: importSource === 'CIRCLE' ? importCircleId || undefined : undefined,
          listId: importSource === 'LIST' ? importListId || undefined : undefined,
          tableNo: importTableNo.trim() || null,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`, undefined, payload);
      const errs: Array<{ name: string; message: string }> = Array.isArray(payload?.errors) ? payload.errors : [];
      const dups: Array<{ name: string }> = Array.isArray(payload?.duplicates) ? payload.duplicates : [];
      setNotice(
        `${t('common:userCenter.activity.imported', { added: payload?.added ?? 0, skipped: payload?.skipped ?? 0 })}` +
          (errs.length ? ` ${t('common:userCenter.activity.importPartial', { count: errs.length })}：${errs.map((e) => `${e.name}（${e.message}）`).join('；')}` : '') +
          (dups.length
            ? ` ${t('common:userCenter.activity.importDuplicated', {
                count: dups.length,
                names: dups.map((d) => d.name).join('、'),
              })}`
            : ''),
      );
      setImportOpen(false);
      await load();
    } catch (e) {
      setError(errText(e, t('common:userCenter.activity.actionFailed', { defaultValue: '操作失败，请稍后重试' })));
    } finally {
      setBusy(false);
    }
  }, [activityId, importSource, importCircleId, importListId, importTableNo, load, t]);

  const publish = useCallback(async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await authFetch(`/api/social-activities/${activityId}/publish`, { method: 'POST' });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`, undefined, payload);
      setNotice(t('common:userCenter.activity.publishedOk', { count: payload?.count ?? 0 }));
      await load();
    } catch (e) {
      setError(errText(e, t('common:userCenter.activity.actionFailed', { defaultValue: '操作失败，请稍后重试' })));
    } finally {
      setBusy(false);
    }
  }, [activityId, load, t]);

  const copyInvite = useCallback(
    async (code: string) => {
      const url = `${window.location.origin}/p/invite/${code}`;
      try {
        await navigator.clipboard.writeText(url);
        setNotice(t('common:userCenter.activity.linkCopied', { defaultValue: '专属链接已复制' }));
      } catch {
        setNotice(url);
      }
    },
    [t],
  );

  /** 移除单个宾客（仅草稿/征集态由 canImport 门控；确认后删除并刷新，不影响其他宾客） */
  const removeGuest = useCallback(
    async (guestId: string, guestName: string) => {
      const msg = t('common:userCenter.activity.confirmRemoveGuest', {
        name: guestName,
        defaultValue: '确定移除宾客「{{name}}」？移除后其专属邀请链接将立即失效，此操作不可恢复。',
      });
      if (typeof window === 'undefined' || typeof window.confirm !== 'function' || !window.confirm(msg)) return;
      setBusy(true);
      setError('');
      setNotice('');
      try {
        const res = await authFetch(`/api/social-activities/${activityId}/guests/${guestId}`, { method: 'DELETE' });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`, undefined, payload);
        setNotice(t('common:userCenter.activity.guestRemoved', { name: payload?.guestName ?? guestName, defaultValue: '已移除宾客「{{name}}」' }));
        await load();
      } catch (e) {
        setError(errText(e, t('common:userCenter.activity.actionFailed', { defaultValue: '操作失败，请稍后重试' })));
      } finally {
        setBusy(false);
      }
    },
    [activityId, load, t],
  );

  if (loading) return <div className="py-16 text-center text-sm text-gray-400">{t('common:status.loading', { defaultValue: '加载中...' })}</div>;
  if (error && !data) return <FeedbackBar tone="error">{error}</FeedbackBar>;
  if (!data) return null;

  const a = data.activity;
  const isWedding = a.type === 'WEDDING';
  const statusIdx = STATUS_FLOW.indexOf(a.status as (typeof STATUS_FLOW)[number]);
  const canImport = a.status === 'DRAFT' || a.status === 'COLLECTING';
  const canPublish = (a.status === 'DRAFT' || a.status === 'COLLECTING') && data.guests.length > 0;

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
            {canImport && (
              <GhostButton onClick={() => {
                setImportCircleId(a.circleId ?? '');
                setImportOpen(true);
              }}>
                {t('common:userCenter.activity.action.importGuests', { defaultValue: '导入宾客' })}
              </GhostButton>
            )}
            {canPublish && (
              <PrimaryButton onClick={() => void publish()} disabled={busy}>
                {t('common:userCenter.activity.action.publish', { defaultValue: '发布并生成邀请码' })}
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
        desc={t('common:userCenter.activity.guestsDesc', { defaultValue: '发布后系统为每位宾客生成唯一邀请码，可通过专属链接访问请柬。' })}
        actions={
          canImport && (
            <GhostButton onClick={() => { setImportCircleId(a.circleId ?? ''); setImportOpen(true); }}>
              {t('common:userCenter.activity.action.importGuests', { defaultValue: '导入宾客' })}
            </GhostButton>
          )
        }
      >
        <TableShell
          head={
            <tr>
              <Th className="w-10">#</Th>
              <Th>{t('common:userCenter.activity.col.guestName', { defaultValue: '宾客姓名' })}</Th>
              <Th>{t('common:userCenter.activity.col.pushStatus', { defaultValue: '推送状态' })}</Th>
              <Th>{t('common:userCenter.activity.col.rsvp', { defaultValue: '回执' })}</Th>
              <Th>{t('common:userCenter.activity.col.firstViewedAt', { defaultValue: '首次查看' })}</Th>
              <Th>{t('common:userCenter.activity.col.actions')}</Th>
            </tr>
          }
        >
          {data.guests.length === 0 ? (
            <EmptyRow colSpan={6} text={t('common:userCenter.activity.emptyGuests', { defaultValue: '还没有宾客，先从社交圈或宾客名单导入' })} />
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
                  <div className="flex items-center gap-2">
                    <GhostButton onClick={() => void copyInvite(g.id)}>{t('common:userCenter.activity.action.copyLink', { defaultValue: '复制专属链接' })}</GhostButton>
                    {canImport && (
                      <GhostButton tone="danger" disabled={busy} onClick={() => void removeGuest(g.id, g.guestName)}>
                        {t('common:userCenter.activity.action.removeGuest', { defaultValue: '移除' })}
                      </GhostButton>
                    )}
                  </div>
                </Td>
              </tr>
            ))
          )}
        </TableShell>
      </SectionCard>

      {/* ─── 导入宾客弹窗 ─── */}
      {importOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setImportOpen(false)}>
          <div className="w-full max-w-lg rounded-lg bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="mb-4 text-base font-semibold text-gray-800">{t('common:userCenter.activity.action.importGuests', { defaultValue: '导入宾客' })}</h3>
            <div className="grid grid-cols-1 gap-3">
              <label className="block">
                <span className="mb-1 block text-xs text-gray-500">{t('common:userCenter.activity.importSource', { defaultValue: '导入来源' })}</span>
                <select className={INPUT} value={importSource} onChange={(e) => setImportSource(e.target.value as 'CIRCLE' | 'LIST')}>
                  <option value="CIRCLE">{t('common:userCenter.activity.source.CIRCLE', { defaultValue: '从社交圈导入' })}</option>
                  <option value="LIST">{t('common:userCenter.activity.source.LIST', { defaultValue: '从宾客名单导入' })}</option>
                </select>
              </label>
              {importSource === 'CIRCLE' ? (
                <label className="block">
                  <span className="mb-1 block text-xs text-gray-500">{t('common:userCenter.activity.col.circle', { defaultValue: '所属社交圈' })}</span>
                  <select className={INPUT} value={importCircleId} onChange={(e) => setImportCircleId(e.target.value)}>
                    <option value="">—</option>
                    {circles.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <label className="block">
                  <span className="mb-1 block text-xs text-gray-500">{t('common:userCenter.activity.col.list', { defaultValue: '宾客名单' })}</span>
                  <select className={INPUT} value={importListId} onChange={(e) => setImportListId(e.target.value)}>
                    <option value="">—</option>
                    {lists.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="block">
                <span className="mb-1 block text-xs text-gray-500">{t('common:userCenter.activity.col.tableNo', { defaultValue: '桌席号' })}</span>
                <input className={INPUT} value={importTableNo} onChange={(e) => setImportTableNo(e.target.value)} placeholder={t('common:userCenter.activity.tableNoPlaceholder', { defaultValue: '如：A-12（可选）' })} />
              </label>
              <p className="rounded bg-amber-50 px-3 py-2 text-xs text-amber-700">{t('common:userCenter.activity.importNotice', { defaultValue: '婚礼活动要求宾客提供夫妻 / 伴侣双方姓名；仅填单人姓名的成员会被跳过并提示。' })}</p>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <GhostButton onClick={() => setImportOpen(false)}>{t('common:button.cancel', { defaultValue: '取消' })}</GhostButton>
              <PrimaryButton
                onClick={() => void runImport()}
                disabled={busy || (importSource === 'CIRCLE' ? !importCircleId : !importListId)}
              >
                {busy ? t('common:status.saving', { defaultValue: '保存中...' }) : t('common:button.confirm', { defaultValue: '确认' })}
              </PrimaryButton>
            </div>
          </div>
        </div>
      )}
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
