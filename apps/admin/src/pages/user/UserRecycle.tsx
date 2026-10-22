/**
 * 运营端（用户 / 服务商视角）· 回收站（2026-10-23 重构为通用回收站）
 *
 * 基准 = web 端 `apps/web/src/user/Recycle.tsx`（信息架构一一对应，视觉换运营端内联样式体系）。
 * 规则：软删即入站；站内可恢复；站内才可彻底删除（与管理总台回收站同口径）。
 * 四类内容统一入站：社交圈 / 宾客名单 / 配对记录 / 请柬作品；
 * 已付费配对记录的彻底删除有不可逆后果，必须经风险警示弹窗二次确认。
 *
 * 数据源：
 *  - 主列表 GET /api/recycle（通用登记行，四类一端口）；
 *  - 社交圈「查看名单」GET /api/social-circles/recycle-bin（圈主视角成员，phone 已脱敏）。
 *
 * 作用域：subject 透传（ADMIN 视察他人时 GET 带 ?subject=、写操作展开进 body）+ readonly 闸门。
 */
import { useCallback, useEffect, useState } from 'react';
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
  useWcT,
  type MemberView,
} from './socialCircleParts';

/** 回收站条目内容类型（与服务端注册表一致） */
type RecycleContentType = 'CIRCLE' | 'GUEST_LIST' | 'PAIR_RECORD' | 'PROJECT';

/** 通用回收站条目（GET /api/recycle）；meta 为类型特有快照 */
interface RecycleItemView {
  id: string;
  contentType: RecycleContentType;
  contentId: string;
  contentName: string;
  deletedAt: string;
  meta: Record<string, unknown>;
}

/** 回收站条目（服务端 recycle-bin 下发；members 为圈主视角，phone 已脱敏） */
interface RecycleCircleItem {
  id: string;
  name: string;
  type: string;
  description: string | null;
  tags: string[];
  visibility: string;
  archivedAt: string | null;
  deletedAt: string;
  createdAt: string;
  memberCount: number;
  members: MemberView[];
}

/** 配对记录 meta 快照（服务端 removeProject 写入） */
interface PairMeta {
  state?: string;
  purchasedHeadcount?: number;
  paidRendered?: number;
  pairCount?: number;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

const TYPE_TONE: Record<RecycleContentType, { bg: string; fg: string }> = {
  CIRCLE: { bg: '#e8f1fb', fg: '#1f6fb2' },
  GUEST_LIST: { bg: '#e6f5f1', fg: '#0f7b63' },
  PAIR_RECORD: { bg: '#fdf3e0', fg: '#a9701a' },
  PROJECT: { bg: '#f3e8fd', fg: '#7c3aed' },
};

function ContentTypeBadge({ type, label }: { type: RecycleContentType; label: string }) {
  const tone = TYPE_TONE[type] ?? { bg: '#f3f4f6', fg: '#6b7280' };
  return (
    <span style={{ background: tone.bg, color: tone.fg, borderRadius: 4, padding: '1px 6px', fontSize: 12 }}>
      {label}
    </span>
  );
}

export default function UserRecycle() {
  const tt = useWcT();
  const { objectScope, isOwnView, readonly } = useLayer();
  const subject = isOwnView ? undefined : objectScope?.id;
  const canWrite = isOwnView || !readonly;
  const q = subject ? `?subject=${encodeURIComponent(subject)}` : '';

  const [items, setItems] = useState<RecycleItemView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState('');
  /** 类型过滤（'' = 全部） */
  const [typeFilter, setTypeFilter] = useState<RecycleContentType | ''>('');
  const [membersOf, setMembersOf] = useState<RecycleCircleItem | null>(null);
  /** 待彻底删除的已付费配对记录（风险警示弹窗） */
  const [purgeTarget, setPurgeTarget] = useState<RecycleItemView | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`${API_URL}/recycle${q}`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json();
      setItems(Array.isArray(d?.items) ? d.items : []);
    } catch (e) {
      setError(errText(e, tt('circle.loadFailed', '加载回收站失败')));
    } finally {
      setLoading(false);
    }
  }, [q, tt]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 站内写操作：restore（POST，HttpCode 200）/ permanent（DELETE）；
   *  subject 一律展开进 body（照本页既有 api() helper 惯例） */
  const act = useCallback(
    async (id: string, path: 'restore' | 'permanent', method: 'POST' | 'DELETE', okMsg: string) => {
      setBusyId(id);
      setError('');
      setNotice('');
      try {
        const res = await fetch(`${API_URL}/recycle/${id}/${path}${q}`, {
          method,
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: subject ? JSON.stringify({ subject }) : undefined,
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { body: payload });
        setMembersOf((cur) => (cur && cur.id === id ? null : cur));
        setPurgeTarget(null);
        setNotice(okMsg);
        await load();
      } catch (e) {
        setError(errText(e, tt('circle.actionFailed', '操作失败，请稍后重试')));
      } finally {
        setBusyId('');
      }
    },
    [load, q, subject, tt],
  );

  /** 社交圈「查看名单」：软删圈详情接口 404，只能从 recycle-bin 端点按 id 找 */
  const onViewMembers = useCallback(
    async (item: RecycleItemView) => {
      setBusyId(item.id);
      setError('');
      try {
        const res = await fetch(`${API_URL}/social-circles/recycle-bin${q}`, { headers: authHeaders() });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const d = await res.json();
        const circle = (Array.isArray(d?.items) ? d.items : []).find((c: RecycleCircleItem) => c.id === item.contentId);
        if (!circle) {
          setError(tt('recycle.membersGone', '该社交圈已不在回收站中（可能已恢复或被彻底删除）'));
          return;
        }
        setMembersOf(circle);
      } catch (e) {
        setError(errText(e, tt('circle.actionFailed', '操作失败，请稍后重试')));
      } finally {
        setBusyId('');
      }
    },
    [q, tt],
  );

  /** 彻底删除：已付费配对记录必须走风险警示弹窗；其余类型 window.confirm 一句确认 */
  const onPurge = useCallback(
    (item: RecycleItemView) => {
      if (!canWrite) return;
      if (item.contentType === 'PAIR_RECORD' && (num(item.meta?.purchasedHeadcount) > 0 || item.meta?.state === 'PAID')) {
        setPurgeTarget(item);
        return;
      }
      if (
        !window.confirm(
          tt('recycle.confirmPurge', '确认彻底删除「{{name}}」？此操作将永久清除该内容及全部关联数据，无法恢复。', {
            name: item.contentName,
          }),
        )
      )
        return;
      void act(item.id, 'permanent', 'DELETE', tt('circle.recycle.purged', '已彻底删除'));
    },
    [act, canWrite, tt],
  );

  const shown = typeFilter ? items.filter((i) => i.contentType === typeFilter) : items;
  const members = membersOf?.members ?? [];

  /** 配对记录附加信息（配对数 / 已购人次） */
  const pairExtra = (item: RecycleItemView): string => {
    if (item.contentType !== 'PAIR_RECORD') return '';
    const m = (item.meta ?? {}) as PairMeta;
    const parts: string[] = [];
    if (num(m.pairCount) > 0) parts.push(`配对 ${num(m.pairCount)}`);
    if (num(m.purchasedHeadcount) > 0) parts.push(`已购 ${num(m.purchasedHeadcount)} 人次`);
    return parts.join(' · ');
  };

  const typeLabel = (type: RecycleContentType): string =>
    tt(
      `recycle.type.${type}`,
      type === 'CIRCLE' ? '社交圈' : type === 'GUEST_LIST' ? '宾客名单' : type === 'PAIR_RECORD' ? '配对记录' : '请柬作品',
    );

  return (
    <div>
      <PageHeader
        title={tt('recycle.title', '回收站')}
        subtitle={tt('recycle.desc', '已删除的社交圈、宾客名单、配对记录、请柬作品都会在此保留，可恢复或彻底删除。')}
      />

      <p style={{ margin: '0 0 12px', fontSize: 12, color: C.ink4 }}>
        {tt('recycle.scope', '仅你本人（或你所代客的客户）可见此处内容，其他成员不会看到已删除的内容。')}
      </p>
      <p
        style={{
          margin: '0 0 16px',
          border: '1px solid #fde68a',
          background: C.warnBg,
          borderRadius: 4,
          padding: '8px 12px',
          fontSize: 12,
          color: C.warn,
        }}
      >
        {tt(
          'recycle.purgeWarn',
          '彻底删除将永久清除对应内容及其全部关联数据，不可恢复；已付费的配对记录彻底删除后，已付费用与剩余重渲染权限均无法追溯。',
        )}
      </p>

      {error && <FeedbackBar tone="error">{error}</FeedbackBar>}
      {notice && <FeedbackBar tone="ok">{notice}</FeedbackBar>}
      {readonly && !isOwnView && <FeedbackBar tone="warn">{tt('circle.readonlyHint', '当前为只读监督视角，写操作已禁用')}</FeedbackBar>}

      {/* 类型过滤（全部 / 社交圈 / 宾客名单 / 配对记录 / 请柬作品） */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
        {(['', 'CIRCLE', 'GUEST_LIST', 'PAIR_RECORD', 'PROJECT'] as (RecycleContentType | '')[]).map((key) => {
          const label = key ? typeLabel(key) : tt('recycle.filterAll', '全部');
          const count = key ? items.filter((i) => i.contentType === key).length : items.length;
          const active = typeFilter === key;
          return (
            <button
              key={key || 'all'}
              type="button"
              onClick={() => setTypeFilter(key)}
              style={{
                borderRadius: 4,
                border: `1px solid ${active ? C.brand : C.line}`,
                background: active ? '#fdf1f7' : '#fff',
                color: active ? C.brand : C.ink3,
                padding: '4px 10px',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              {label}（{count}）
            </button>
          );
        })}
      </div>

      <SectionCard title={tt('recycle.sectionTitle', '已删除的内容')}>
        {loading ? (
          <div style={{ padding: '64px 0', textAlign: 'center', color: C.ink4, fontSize: 13 }}>{tt('common.loading', '加载中...')}</div>
        ) : (
          <>
            <TableShell
              head={
                <tr>
                  <Th style={{ width: 32 }}>#</Th>
                  <Th>{tt('circle.col.name', '名称')}</Th>
                  <Th style={{ width: 96 }}>{tt('recycle.col.type', '类型')}</Th>
                  <Th>{tt('circle.recycle.col.deletedAt', '删除时间')}</Th>
                  <Th>{tt('circle.col.actions', '操作')}</Th>
                </tr>
              }
            >
              {shown.length === 0 ? (
                <EmptyRow colSpan={5} text={tt('circle.recycle.empty', '回收站是空的')} />
              ) : (
                shown.map((c, i) => (
                  <tr key={c.id}>
                    <Td style={{ color: C.ink4 }}>{i + 1}</Td>
                    <Td>
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                        <span style={{ color: C.ink1 }}>{c.contentName || '—'}</span>
                        {pairExtra(c) && <span style={{ fontSize: 12, color: C.ink4 }}>{pairExtra(c)}</span>}
                      </div>
                    </Td>
                    <Td>
                      <ContentTypeBadge type={c.contentType} label={typeLabel(c.contentType)} />
                    </Td>
                    <Td style={{ color: C.ink4 }}>{fmtDateTime(c.deletedAt)}</Td>
                    <Td>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {c.contentType === 'CIRCLE' && (
                          <button type="button" style={btnGhost} disabled={busyId === c.id} onClick={() => void onViewMembers(c)}>
                            {tt('circle.recycle.viewMembers', '查看名单')}
                          </button>
                        )}
                        <button
                          type="button"
                          style={btnPrimary}
                          disabled={!canWrite || busyId === c.id}
                          onClick={() => {
                            if (
                              !window.confirm(
                                tt('recycle.confirmRestore', '确认恢复「{{name}}」？恢复后将重新出现在对应列表中。', {
                                  name: c.contentName,
                                }),
                              )
                            )
                              return;
                            void act(c.id, 'restore', 'POST', tt('circle.recycle.restored', '已恢复'));
                          }}
                        >
                          {tt('circle.recycle.action.restore', '恢复')}
                        </button>
                        <button
                          type="button"
                          style={{ ...btnGhost, color: C.err, borderColor: '#fecaca' }}
                          disabled={!canWrite || busyId === c.id}
                          onClick={() => onPurge(c)}
                        >
                          {tt('circle.recycle.action.purge', '彻底删除')}
                        </button>
                      </div>
                    </Td>
                  </tr>
                ))
              )}
            </TableShell>
            {shown.length === 0 && (
              <p style={{ margin: '12px 0 0', fontSize: 12, color: C.ink4 }}>
                {tt('recycle.emptyHint', '删除的社交圈、宾客名单、配对记录、请柬作品会先进入回收站，可随时恢复或彻底删除。')}
              </p>
            )}
          </>
        )}
      </SectionCard>

      {/* 成员名单弹窗：只看名单（手机号 / 微信 / QQ / 家庭住址等敏感列一律不展示） */}
      {membersOf && (
        <Modal
          title={tt('circle.recycle.membersTitle', '成员名单（{{name}}）', { name: membersOf.name })}
          onClose={() => setMembersOf(null)}
        >
          <TableShell
            head={
              <tr>
                <Th style={{ width: 32 }}>#</Th>
                <Th>{tt('circle.col.memberName', '姓名')}</Th>
                <Th>{tt('circle.col.title', '称谓')}</Th>
                <Th>{tt('circle.col.relation', '关系')}</Th>
                <Th>{tt('circle.col.status', '状态')}</Th>
                <Th>{tt('circle.col.joinedAt', '加入时间')}</Th>
              </tr>
            }
          >
            {members.length === 0 ? (
              <EmptyRow colSpan={6} text={tt('circle.empty.members', '圈内还没有成员')} />
            ) : (
              members.map((m, i) => (
                <tr key={m.id}>
                  <Td style={{ color: C.ink4 }}>{i + 1}</Td>
                  <Td>{m.memberName.trim() || '—'}</Td>
                  <Td>{m.memberTitle || '—'}</Td>
                  <Td>{m.relation ? tt(`circle.relation.${m.relation}`, m.relation) : '—'}</Td>
                  <Td><MemberStatusBadge status={m.status} /></Td>
                  <Td style={{ color: C.ink4 }}>{fmtDateTime(m.joinedAt)}</Td>
                </tr>
              ))
            )}
          </TableShell>
          <p style={{ margin: '12px 0 0', fontSize: 12, color: C.ink4 }}>
            {tt('circle.recycle.membersHiddenHint', '成员名单随社交圈一起隐藏，恢复社交圈后自动回归。')}
          </p>
        </Modal>
      )}

      {/* 已付费配对记录 · 彻底删除不可逆风险警示弹窗 */}
      {purgeTarget && (
        <Modal title={tt('recycle.purgePairTitle', '彻底删除已付费的配对记录？')} onClose={() => setPurgeTarget(null)}>
          <p style={{ margin: '0 0 12px', fontSize: 13, lineHeight: 1.6, color: C.ink2 }}>
            {tt(
              'recycle.purgePairDesc',
              '彻底删除「{{name}}」将一次性清空该记录的全部批量生成内容（含已生成的请柬图片），此操作不可逆。',
              { name: purgeTarget.contentName },
            )}
          </p>
          <div
            style={{
              marginBottom: 16,
              border: '1px solid #fde68a',
              background: C.warnBg,
              borderRadius: 4,
              padding: '8px 12px',
              fontSize: 12,
              lineHeight: 1.6,
              color: C.warn,
            }}
          >
            {tt(
              'recycle.purgePairRisk',
              '⚠️ 已付费用与剩余的单条记录 5 次重渲染权限均无法追溯与恢复，请谨慎确认。',
            )}
            {num(purgeTarget.meta?.purchasedHeadcount) > 0 && (
              <span style={{ display: 'block', marginTop: 4, fontWeight: 500 }}>
                {tt('recycle.purgePairPaidInfo', '本条记录已购买 {{n}} 人次请柬币，已渲染 {{r}} 人次。', {
                  n: num(purgeTarget.meta?.purchasedHeadcount),
                  r: num(purgeTarget.meta?.paidRendered),
                })}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" style={btnGhost} onClick={() => setPurgeTarget(null)}>
              {tt('common.cancel', '取消')}
            </button>
            <button
              type="button"
              style={{ ...btnDanger, opacity: busyId === purgeTarget.id ? 0.6 : 1 }}
              disabled={!canWrite || busyId === purgeTarget.id}
              onClick={() => void act(purgeTarget.id, 'permanent', 'DELETE', tt('circle.recycle.purged', '已彻底删除'))}
            >
              {busyId === purgeTarget.id ? tt('common.loading', '处理中...') : tt('recycle.purgePairConfirm', '确认彻底删除')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
