import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { API_URL, authHeaders } from '../../utility';
import { useLayer } from '../../providers/layerContext';
import {
  C,
  CircleTypeBadge,
  EmptyRow,
  FeedbackBar,
  PageHeader,
  TableShell,
  Td,
  Th,
  VisibilityBadge,
  btnGhost,
  btnPrimary,
  errText,
  fmtDateTime,
  useWcT,
  type CircleView,
  type PartitionedCircles,
} from './socialCircleParts';

/**
 * 运营端（用户 / 服务商视角）· 我的社交圈（列表三分区）
 * 基准 = web 端 `apps/web/src/user/SocialCircles.tsx`，键名与分区口径逐一对齐。
 * 作用域：subject 透传 + readonly 闸门（只读时隐藏写操作按钮）。
 */
export default function UserSocialCircles() {
  const navigate = useNavigate();
  const tt = useWcT();
  const { objectScope, isOwnView, readonly } = useLayer();
  const subject = isOwnView ? undefined : objectScope?.id;
  const canWrite = isOwnView || !readonly;
  const q = subject ? `?subject=${encodeURIComponent(subject)}` : '';

  const [data, setData] = useState<PartitionedCircles>({ joined: [], pending: [], available: [] });
  const [recommended, setRecommended] = useState<CircleView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`${API_URL}/social-circles${q}`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json();
      setData({
        joined: Array.isArray(d?.joined) ? d.joined : [],
        pending: Array.isArray(d?.pending) ? d.pending : [],
        available: Array.isArray(d?.available) ? d.available : [],
      });
    } catch (e) {
      setError(errText(e, tt('circle.loadFailed', '加载社交圈失败')));
    } finally {
      setLoading(false);
    }
  }, [q, tt]);

  const loadRecommend = useCallback(async () => {
    try {
      const res = await fetch(`${API_URL}/social-circles/recommend${q}`, { headers: authHeaders() });
      if (!res.ok) return;
      const d = await res.json();
      setRecommended(Array.isArray(d) ? d : []);
    } catch {
      /* 推荐失败不阻塞主列表 */
    }
  }, [q]);

  useEffect(() => {
    void load();
    void loadRecommend();
  }, [load, loadRecommend]);

  const act = useCallback(
    async (id: string, path: string, okMsg: string) => {
      setBusyId(id);
      setError('');
      setNotice('');
      try {
        const res = await fetch(`${API_URL}/social-circles/${id}/${path}${q}`, { method: 'POST', headers: authHeaders() });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { body });
        setNotice(okMsg);
        await load();
        void loadRecommend();
      } catch (e) {
        setError(errText(e, tt('circle.actionFailed', '操作失败，请稍后重试')));
      } finally {
        setBusyId('');
      }
    },
    [load, loadRecommend, q, tt],
  );

  const joined = data.joined;
  const pending = data.pending;
  const available = data.available;
  const knownIds = new Set([...joined, ...pending, ...available].map((c) => c.id));
  const recommendOnly = recommended.filter((c) => !knownIds.has(c.id));

  const joinedHead = (
    <tr>
      <Th>{tt('circle.col.name', '名称')}</Th>
      <Th>{tt('circle.col.type', '类型')}</Th>
      <Th>{tt('circle.col.visibility', '可见范围')}</Th>
      <Th>{tt('circle.col.memberCount', '成员数')}</Th>
      <Th>{tt('circle.col.myRole', '我的角色')}</Th>
      <Th>{tt('circle.col.updatedAt', '更新时间')}</Th>
      <Th>{tt('circle.col.actions', '操作')}</Th>
    </tr>
  );

  return (
    <div>
      <PageHeader
        title={tt('circle.title', '我的社交圈')}
        subtitle={tt('circle.subtitle', '管理你的社交圈与圈内人员')}
        actions={
          canWrite ? (
            <button type="button" style={btnPrimary} onClick={() => navigate('/user/social-circles/new')}>
              {tt('circle.action.createCircle', '创建社交圈')}
            </button>
          ) : null
        }
      />

      {error && <FeedbackBar tone="error">{error}</FeedbackBar>}
      {notice && <FeedbackBar tone="ok">{notice}</FeedbackBar>}
      {readonly && !isOwnView && <FeedbackBar tone="warn">{tt('circle.readonlyHint', '当前为只读监督视角，写操作已禁用')}</FeedbackBar>}

      {loading ? (
        <div style={{ padding: '64px 0', textAlign: 'center', color: C.ink4, fontSize: 13 }}>{tt('common.loading', '加载中...')}</div>
      ) : (
        <>
          <section style={{ marginBottom: 20 }}>
            <h3 style={{ margin: '0 0 8px', fontSize: 14, fontWeight: 600, color: C.ink1 }}>
              {tt('circle.zone.joined', '已加入')}（{joined.length}）
            </h3>
            <TableShell head={joinedHead}>
              {joined.length === 0 ? (
                <EmptyRow colSpan={7} text={tt('circle.empty.joined', '还没有已加入的社交圈')} />
              ) : (
                joined.map((c) => (
                  <tr key={c.id}>
                    <Td>
                      <button type="button" onClick={() => navigate(`/user/social-circles/${c.id}`)} style={{ background: 'none', border: 'none', color: '#0074c2', cursor: 'pointer', padding: 0, fontSize: 13 }}>
                        {c.name}
                      </button>
                    </Td>
                    <Td><CircleTypeBadge type={c.type} /></Td>
                    <Td><VisibilityBadge visibility={c.visibility} /></Td>
                    <Td>{c.memberCount}</Td>
                    <Td>{c.myRole === 'CREATOR' ? tt('circle.role.creator', '发起人') : tt('circle.role.member', '成员')}</Td>
                    <Td style={{ color: C.ink4 }}>{fmtDateTime(c.updatedAt)}</Td>
                    <Td>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        <button type="button" style={btnGhost} onClick={() => navigate(`/user/social-circles/${c.id}`)}>{tt('circle.action.edit', '编辑')}</button>
                        {c.activity ? (
                          /* 一票一活动：已有活动 → 「活动详情」直达活动页（禁重复发起） */
                          <button type="button" style={btnGhost} onClick={() => navigate(`/user/social-activities/${c.activity!.id}`)}>{tt('circle.action.activityDetail', '活动详情')}</button>
                        ) : (
                          canWrite && (
                            <button type="button" style={btnGhost} onClick={() => navigate(`/user/social-circles/${c.id}/activities/new`)}>{tt('circle.action.startActivity', '发起活动')}</button>
                          )
                        )}
                        {canWrite && c.myRole !== 'CREATOR' && (
                          <button type="button" style={btnGhost} disabled={busyId === c.id} onClick={() => void act(c.id, 'leave', tt('circle.leftOk', '已退出该社交圈'))}>
                            {tt('circle.action.leave', '退出')}
                          </button>
                        )}
                        {/* Feature A：共享给服务商（代客制作）—— 仅圈主可发起，位于操作列末位；2026-10-23 改为跳详情页 */}
                        {canWrite && c.myRole === 'CREATOR' && (
                          <button
                            type="button"
                            data-testid={`share-btn-${c.id}`}
                            style={btnGhost}
                            onClick={() => navigate(`/user/social-circles/${c.id}/share`)}
                          >
                            {tt('circle.action.share', '共享')}
                          </button>
                        )}
                      </div>
                    </Td>
                  </tr>
                ))
              )}
            </TableShell>
          </section>

          <section style={{ marginBottom: 20 }}>
            <h3 style={{ margin: '0 0 4px', fontSize: 14, fontWeight: 600, color: C.ink1 }}>
              {tt('circle.zone.pending', '待加入')}（{pending.length}）
            </h3>
            <p style={{ margin: '0 0 8px', fontSize: 12, color: C.ink3 }}>{tt('circle.zone.pendingHint', '「发起人邀请」可接受或拒绝；「我的申请」待发起人确认，可撤销。')}</p>
            <TableShell
              head={
                <tr>
                  <Th>{tt('circle.col.name', '名称')}</Th>
                  <Th>{tt('circle.col.type', '类型')}</Th>
                  <Th>{tt('circle.col.visibility', '可见范围')}</Th>
                  <Th>{tt('circle.col.memberCount', '成员数')}</Th>
                  <Th>{tt('circle.col.source', '来源')}</Th>
                  <Th>{tt('circle.col.updatedAt', '更新时间')}</Th>
                  <Th>{tt('circle.col.actions', '操作')}</Th>
                </tr>
              }
            >
              {pending.length === 0 ? (
                <EmptyRow colSpan={7} text={tt('circle.empty.pending', '暂无待加入的社交圈')} />
              ) : (
                pending.map((c) => (
                  <tr key={c.id}>
                    <Td>{c.name}</Td>
                    <Td><CircleTypeBadge type={c.type} /></Td>
                    <Td><VisibilityBadge visibility={c.visibility} /></Td>
                    <Td>{c.memberCount}</Td>
                    <Td style={{ color: C.ink4 }}>{c.myJoinSource === 'REQUEST' ? tt('circle.source.REQUEST', '我的申请') : tt('circle.source.INVITE_LINK', '发起人邀请')}</Td>
                    <Td style={{ color: C.ink4 }}>{fmtDateTime(c.updatedAt)}</Td>
                    <Td>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {!canWrite ? (
                          <span style={{ fontSize: 12, color: C.ink4 }}>—</span>
                        ) : c.myJoinSource === 'REQUEST' ? (
                          <button type="button" style={btnGhost} disabled={busyId === c.id} onClick={() => void act(c.id, 'cancel-request', tt('circle.cancelOk', '已撤销申请'))}>
                            {tt('circle.action.cancelRequest', '撤销申请')}
                          </button>
                        ) : (
                          <>
                            <button type="button" style={btnPrimary} disabled={busyId === c.id} onClick={() => void act(c.id, 'join', tt('circle.joinedOk', '已加入该社交圈'))}>
                              {tt('circle.action.accept', '接受')}
                            </button>
                            <button type="button" style={{ ...btnGhost, color: C.err, borderColor: '#fecaca' }} disabled={busyId === c.id} onClick={() => void act(c.id, 'reject', tt('circle.rejectedOk', '已拒绝邀请'))}>
                              {tt('circle.action.reject', '拒绝')}
                            </button>
                          </>
                        )}
                      </div>
                    </Td>
                  </tr>
                ))
              )}
            </TableShell>
          </section>

          <section style={{ marginBottom: 20 }}>
            <h3 style={{ margin: '0 0 8px', fontSize: 14, fontWeight: 600, color: C.ink1 }}>
              {tt('circle.zone.available', '可加入')}（{available.length}）
            </h3>
            <TableShell
              head={
                <tr>
                  <Th>{tt('circle.col.name', '名称')}</Th>
                  <Th>{tt('circle.col.type', '类型')}</Th>
                  <Th>{tt('circle.col.memberCount', '成员数')}</Th>
                  <Th>{tt('circle.col.updatedAt', '更新时间')}</Th>
                  <Th>{tt('circle.col.actions', '操作')}</Th>
                </tr>
              }
            >
              {available.length === 0 ? (
                <EmptyRow colSpan={5} text={tt('circle.empty.available', '暂无可加入的共享社交圈')} />
              ) : (
                available.map((c) => (
                  <tr key={c.id}>
                    <Td>{c.name}</Td>
                    <Td><CircleTypeBadge type={c.type} /></Td>
                    <Td>{c.memberCount}</Td>
                    <Td style={{ color: C.ink4 }}>{fmtDateTime(c.updatedAt)}</Td>
                    <Td>
                      {canWrite && (
                        <button type="button" style={btnPrimary} disabled={busyId === c.id} onClick={() => void act(c.id, 'request-join', tt('circle.requestedOk', '申请已提交，等待发起人确认'))}>
                          {tt('circle.action.requestJoin', '申请加入')}
                        </button>
                      )}
                    </Td>
                  </tr>
                ))
              )}
            </TableShell>
          </section>

          {recommendOnly.length > 0 && (
            <section>
              <h3 style={{ margin: '0 0 8px', fontSize: 14, fontWeight: 600, color: C.ink1 }}>{tt('circle.zone.recommended', '为你推荐')}</h3>
              <TableShell
                head={
                  <tr>
                    <Th>{tt('circle.col.name', '名称')}</Th>
                    <Th>{tt('circle.col.type', '类型')}</Th>
                    <Th>{tt('circle.col.memberCount', '成员数')}</Th>
                    <Th>{tt('circle.col.actions', '操作')}</Th>
                  </tr>
                }
              >
                {recommendOnly.map((c) => (
                  <tr key={c.id}>
                    <Td>{c.name}</Td>
                    <Td><CircleTypeBadge type={c.type} /></Td>
                    <Td>{c.memberCount}</Td>
                    <Td>
                      {canWrite && (
                        <button type="button" style={btnPrimary} disabled={busyId === c.id} onClick={() => void act(c.id, 'request-join', tt('circle.requestedOk', '申请已提交，等待发起人确认'))}>
                          {tt('circle.action.requestJoin', '申请加入')}
                        </button>
                      )}
                    </Td>
                  </tr>
                ))}
              </TableShell>
            </section>
          )}
        </>
      )}
    </div>
  );
}
