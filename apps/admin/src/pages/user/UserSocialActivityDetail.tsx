import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { API_URL, authHeaders } from '../../utility';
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
  btnDanger,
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
    id: string; title: string; type: string;
    groomName: string | null; brideName: string | null;
    activityDate: string; ceremonyAt: string | null; banquetAt: string | null;
    venueName: string | null; venueAddress: string | null; hostName: string | null;
    circleId: string | null; listId: string | null; status: string;
    guestCount: number; createdAt: string;
  };
  guests: GuestRow[];
}

/**
 * 运营端（用户 / 服务商视角）· 请柬活动详情
 * 基准 = web 端 `apps/web/src/user/SocialActivityDetail.tsx`。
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
      const res = await fetch(`${API_URL}/social-activities/${activityId}${q}`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setData(await res.json());
    } catch (e) {
      setError(errText(e, tt('activity.loadFailed', '加载活动失败')));
    } finally {
      setLoading(false);
    }
  }, [activityId, q, tt]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void (async () => {
      try {
        const [rc, rl] = await Promise.all([
          fetch(`${API_URL}/social-circles${q}`, { headers: authHeaders() }),
          fetch(`${API_URL}/guest-lists${q}`, { headers: authHeaders() }),
        ]);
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
  }, [q]);

  const runImport = useCallback(async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await fetch(`${API_URL}/social-activities/${activityId}/guests/import${q}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          source: importSource,
          circleId: importSource === 'CIRCLE' ? importCircleId || undefined : undefined,
          listId: importSource === 'LIST' ? importListId || undefined : undefined,
          tableNo: importTableNo.trim() || null,
          ...(subject ? { subject } : {}),
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { body: payload });
      const errs: Array<{ name: string; message: string }> = Array.isArray(payload?.errors) ? payload.errors : [];
      const dups: Array<{ name: string }> = Array.isArray(payload?.duplicates) ? payload.duplicates : [];
      setNotice(
        `${tt('activity.imported', '已导入 {{added}} 人', { added: payload?.added ?? 0 })}` +
          (errs.length ? ` ${tt('activity.importPartial', '{{count}} 人被跳过', { count: errs.length })}：${errs.map((e) => `${e.name}（${e.message}）`).join('；')}` : '') +
          (dups.length
            ? ` ${tt('activity.importDuplicated', '{{count}} 位重复宾客已跳过：{{names}}', {
                count: dups.length,
                names: dups.map((d) => d.name).join('、'),
              })}`
            : ''),
      );
      setImportOpen(false);
      await load();
    } catch (e) {
      setError(errText(e, tt('activity.actionFailed', '操作失败，请稍后重试')));
    } finally {
      setBusy(false);
    }
  }, [activityId, importSource, importCircleId, importListId, importTableNo, subject, q, load, tt]);

  const publish = useCallback(async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await fetch(`${API_URL}/social-activities/${activityId}/publish${q}`, { method: 'POST', headers: authHeaders() });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { body: payload });
      setNotice(tt('activity.publishedOk', '已发布，共生成 {{count}} 个专属邀请码', { count: payload?.count ?? 0 }));
      await load();
    } catch (e) {
      setError(errText(e, tt('activity.actionFailed', '操作失败，请稍后重试')));
    } finally {
      setBusy(false);
    }
  }, [activityId, q, load, tt]);

  const copyInvite = useCallback(
    async (code: string) => {
      const url = `${window.location.origin}/p/invite/${code}`;
      try {
        await navigator.clipboard.writeText(url);
        setNotice(tt('activity.linkCopied', '专属链接已复制'));
      } catch {
        setNotice(url);
      }
    },
    [tt],
  );

  /** 移除单个宾客（仅草稿/征集态由 canImport 门控；只读监督态不渲染按钮） */
  const removeGuest = useCallback(
    async (guestId: string, guestName: string) => {
      const msg = tt('activity.confirmRemoveGuest', '确定移除宾客「{{name}}」？移除后其专属邀请链接将立即失效，此操作不可恢复。', { name: guestName });
      if (typeof window === 'undefined' || typeof window.confirm !== 'function' || !window.confirm(msg)) return;
      setBusy(true);
      setError('');
      setNotice('');
      try {
        const res = await fetch(`${API_URL}/social-activities/${activityId}/guests/${guestId}${q}`, {
          method: 'DELETE',
          headers: authHeaders(),
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { body: payload });
        setNotice(tt('activity.guestRemoved', '已移除宾客「{{name}}」', { name: payload?.guestName ?? guestName }));
        await load();
      } catch (e) {
        setError(errText(e, tt('activity.actionFailed', '操作失败，请稍后重试')));
      } finally {
        setBusy(false);
      }
    },
    [activityId, q, load, tt],
  );

  if (loading) return <div style={{ padding: '64px 0', textAlign: 'center', color: C.ink4, fontSize: 13 }}>{tt('common.loading', '加载中...')}</div>;
  if (error && !data) return <FeedbackBar tone="error">{error}</FeedbackBar>;
  if (!data) return null;

  const a = data.activity;
  const isWedding = a.type === 'WEDDING';
  const statusIdx = STATUS_FLOW.indexOf(a.status as (typeof STATUS_FLOW)[number]);
  const canImport = a.status === 'DRAFT' || a.status === 'COLLECTING';
  const canPublish = canImport && data.guests.length > 0;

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
            {canImport && canWrite && (
              <button type="button" style={btnGhost} onClick={() => { setImportCircleId(a.circleId ?? ''); setImportOpen(true); }}>
                {tt('activity.action.importGuests', '导入宾客')}
              </button>
            )}
            {canPublish && canWrite && (
              <button type="button" style={btnPrimary} disabled={busy} onClick={() => void publish()}>
                {tt('activity.action.publish', '发布并生成邀请码')}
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
        desc={tt('activity.guestsDesc', '发布后系统为每位宾客生成唯一邀请码')}
        actions={
          canImport && canWrite ? (
            <button type="button" style={btnGhost} onClick={() => { setImportCircleId(a.circleId ?? ''); setImportOpen(true); }}>
              {tt('activity.action.importGuests', '导入宾客')}
            </button>
          ) : null
        }
      >
        <TableShell
          head={
            <tr>
              <Th style={{ width: 32 }}>#</Th>
              <Th>{tt('activity.col.guestName', '宾客姓名')}</Th>
              <Th>{tt('activity.col.pushStatus', '推送状态')}</Th>
              <Th>{tt('activity.col.rsvp', '回执')}</Th>
              <Th>{tt('activity.col.firstViewedAt', '首次查看')}</Th>
              <Th>{tt('activity.col.actions', '操作')}</Th>
            </tr>
          }
        >
          {data.guests.length === 0 ? (
            <EmptyRow colSpan={6} text={tt('activity.emptyGuests', '还没有宾客，先从社交圈或宾客名单导入')} />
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
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <button type="button" style={btnGhost} onClick={() => void copyInvite(g.id)}>{tt('activity.action.copyLink', '复制专属链接')}</button>
                    {canImport && canWrite && (
                      <button type="button" style={{ ...btnDanger, opacity: busy ? 0.6 : 1 }} disabled={busy} onClick={() => void removeGuest(g.id, g.guestName)}>
                        {tt('activity.action.removeGuest', '移除')}
                      </button>
                    )}
                  </div>
                </Td>
              </tr>
            ))
          )}
        </TableShell>
      </SectionCard>

      {importOpen && (
        <Modal title={tt('activity.action.importGuests', '导入宾客')} onClose={() => setImportOpen(false)}>
          <div style={{ display: 'grid', gap: 12 }}>
            <label style={{ display: 'block' }}>
              <span style={{ display: 'block', marginBottom: 4, fontSize: 12, color: C.ink3 }}>{tt('activity.importSource', '导入来源')}</span>
              <select style={inputStyle} value={importSource} onChange={(e) => setImportSource(e.target.value as 'CIRCLE' | 'LIST')}>
                <option value="CIRCLE">{tt('activity.source.CIRCLE', '从社交圈导入')}</option>
                <option value="LIST">{tt('activity.source.LIST', '从宾客名单导入')}</option>
              </select>
            </label>
            {importSource === 'CIRCLE' ? (
              <label style={{ display: 'block' }}>
                <span style={{ display: 'block', marginBottom: 4, fontSize: 12, color: C.ink3 }}>{tt('activity.col.circle', '所属社交圈')}</span>
                <select style={inputStyle} value={importCircleId} onChange={(e) => setImportCircleId(e.target.value)}>
                  <option value="">—</option>
                  {circles.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </label>
            ) : (
              <label style={{ display: 'block' }}>
                <span style={{ display: 'block', marginBottom: 4, fontSize: 12, color: C.ink3 }}>{tt('activity.col.list', '宾客名单')}</span>
                <select style={inputStyle} value={importListId} onChange={(e) => setImportListId(e.target.value)}>
                  <option value="">—</option>
                  {lists.map((l) => (
                    <option key={l.id} value={l.id}>{l.name}</option>
                  ))}
                </select>
              </label>
            )}
            <label style={{ display: 'block' }}>
              <span style={{ display: 'block', marginBottom: 4, fontSize: 12, color: C.ink3 }}>{tt('activity.col.tableNo', '桌席号')}</span>
              <input style={inputStyle} value={importTableNo} onChange={(e) => setImportTableNo(e.target.value)} placeholder={tt('activity.tableNoPlaceholder', '如：A-12（可选）')} />
            </label>
            <p style={{ background: C.warnBg, color: C.warn, borderRadius: 4, padding: '8px 12px', fontSize: 12 }}>
              {tt('activity.importNotice', '婚礼活动要求宾客提供夫妻 / 伴侣双方姓名；仅填单人姓名的成员会被跳过并提示。')}
            </p>
          </div>
          <div style={{ marginTop: 16, display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" style={btnGhost} onClick={() => setImportOpen(false)}>{tt('common.cancel', '取消')}</button>
            <button
              type="button"
              style={btnPrimary}
              disabled={busy || (importSource === 'CIRCLE' ? !importCircleId : !importListId)}
              onClick={() => void runImport()}
            >
              {busy ? tt('common.saving', '保存中...') : tt('common.confirm', '确认')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
