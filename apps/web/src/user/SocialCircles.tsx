/**
 * SocialCircles — 用户端「我的社交圈」列表页（规范 §7.2）
 *
 * 三个分区对应后端 GET /api/social-circles 的 joined / pending / available：
 *  - 已加入：编辑（进名单页）/ 活动详情（已有活动）或发起活动 / 退出；
 *  - 待加入：INVITE_LINK（发起人邀请）→ 接受 / 拒绝；REQUEST（我自助申请）→ 撤销申请；
 *  - 可加入：申请加入（落 PENDING 等发起人确认）。
 * 另加「推荐」区（GET /api/social-circles/recommend），与可加入互斥去重。
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { authFetch, ApiError } from '@/api/client';
import {
  CircleTypeBadge,
  EmptyRow,
  FeedbackBar,
  GhostButton,
  PageHeader,
  PrimaryButton,
  TableShell,
  Td,
  Th,
  VisibilityBadge,
  errText,
  fmtDateTime,
  type CircleView,
  type PartitionedCircles,
} from './socialCircleParts';

export default function SocialCircles() {
  const { t } = useTranslation(['common']);
  const navigate = useNavigate();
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
      const res = await authFetch('/api/social-circles');
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`);
      const d = await res.json();
      setData({
        joined: Array.isArray(d?.joined) ? d.joined : [],
        pending: Array.isArray(d?.pending) ? d.pending : [],
        available: Array.isArray(d?.available) ? d.available : [],
      });
    } catch (e) {
      setError(errText(e, t('common:userCenter.circle.loadFailed', { defaultValue: '加载社交圈失败' })));
    } finally {
      setLoading(false);
    }
  }, [t]);

  const loadRecommend = useCallback(async () => {
    try {
      const res = await authFetch('/api/social-circles/recommend');
      if (!res.ok) return;
      const d = await res.json();
      setRecommended(Array.isArray(d) ? d : []);
    } catch {
      /* 推荐失败不阻塞主列表 */
    }
  }, []);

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
        const res = await authFetch(`/api/social-circles/${id}/${path}`, { method: 'POST' });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`, undefined, body);
        setNotice(okMsg);
        await load();
        void loadRecommend();
      } catch (e) {
        setError(errText(e, t('common:userCenter.circle.actionFailed', { defaultValue: '操作失败，请稍后重试' })));
      } finally {
        setBusyId('');
      }
    },
    [load, loadRecommend, t],
  );

  const joined = data.joined;
  const pending = data.pending;
  const available = data.available;
  const recommendedIds = new Set([...joined, ...pending, ...available].map((c) => c.id));
  const recommendOnly = recommended.filter((c) => !recommendedIds.has(c.id));

  const renderRow = (c: CircleView, zone: 'joined' | 'pending' | 'available') => (
    <tr key={c.id} className="hover:bg-gray-50">
      <Td>
        <Link to={`/user/social-circles/${c.id}`} className="text-[#0089e6] hover:underline">
          {c.name}
        </Link>
      </Td>
      <Td>
        <CircleTypeBadge type={c.type} />
      </Td>
      <Td>
        <VisibilityBadge visibility={c.visibility} />
      </Td>
      <Td>{c.memberCount}</Td>
      <Td>{c.myRole === 'CREATOR' ? t('common:userCenter.circle.role.creator', { defaultValue: '发起人' }) : t('common:userCenter.circle.role.member', { defaultValue: '成员' })}</Td>
      <Td className="text-gray-500">{fmtDateTime(c.updatedAt)}</Td>
      <Td className="whitespace-nowrap">
        <div className="flex flex-wrap items-center gap-2">
          {zone === 'joined' && (
            <>
              <Link
                to={`/user/social-circles/${c.id}`}
                className="rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-700 hover:bg-gray-50"
              >
                {t('common:userCenter.circle.action.edit', { defaultValue: '编辑' })}
              </Link>
              {c.activity ? (
                /* 一票一活动：已有活动 → 「活动详情」直达活动页（禁重复发起） */
                <Link
                  to={`/user/social-activities/${c.activity.id}`}
                  className="rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-700 hover:bg-gray-50"
                >
                  {t('common:userCenter.circle.action.activityDetail', { defaultValue: '活动详情' })}
                </Link>
              ) : (
                <Link
                  to={`/user/social-circles/${c.id}/activities/new`}
                  className="rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-700 hover:bg-gray-50"
                >
                  {t('common:userCenter.circle.action.startActivity', { defaultValue: '发起活动' })}
                </Link>
              )}
              {c.myRole !== 'CREATOR' && (
                <GhostButton onClick={() => void act(c.id, 'leave', t('common:userCenter.circle.leftOk', { defaultValue: '已退出该社交圈' }))} disabled={busyId === c.id}>
                  {t('common:userCenter.circle.action.leave', { defaultValue: '退出' })}
                </GhostButton>
              )}
              {c.myRole === 'CREATOR' && (
                <Link
                  to={`/user/social-circles/${c.id}/share`}
                  data-testid={`share-btn-${c.id}`}
                  className="rounded border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-700 hover:bg-gray-50"
                >
                  {t('common:userCenter.circle.action.share', { defaultValue: '共享' })}
                </Link>
              )}
            </>
          )}
          {zone === 'pending' &&
            (c.myJoinSource === 'REQUEST' ? (
              <GhostButton onClick={() => void act(c.id, 'cancel-request', t('common:userCenter.circle.cancelOk', { defaultValue: '已撤销申请' }))} disabled={busyId === c.id}>
                {t('common:userCenter.circle.action.cancelRequest', { defaultValue: '撤销申请' })}
              </GhostButton>
            ) : (
              <>
                <PrimaryButton onClick={() => void act(c.id, 'join', t('common:userCenter.circle.joinedOk', { defaultValue: '已加入该社交圈' }))} disabled={busyId === c.id}>
                  {t('common:userCenter.circle.action.accept', { defaultValue: '接受' })}
                </PrimaryButton>
                <GhostButton tone="danger" onClick={() => void act(c.id, 'reject', t('common:userCenter.circle.rejectedOk', { defaultValue: '已拒绝邀请' }))} disabled={busyId === c.id}>
                  {t('common:userCenter.circle.action.reject', { defaultValue: '拒绝' })}
                </GhostButton>
              </>
            ))}
          {zone === 'available' && (
            <PrimaryButton onClick={() => void act(c.id, 'request-join', t('common:userCenter.circle.requestedOk', { defaultValue: '申请已提交，等待发起人确认' }))} disabled={busyId === c.id}>
              {t('common:userCenter.circle.action.requestJoin', { defaultValue: '申请加入' })}
            </PrimaryButton>
          )}
        </div>
      </Td>
    </tr>
  );

  return (
    <div>
      <PageHeader
        title={t('common:userCenter.circle.title', { defaultValue: '我的社交圈' })}
        subtitle={t('common:userCenter.circle.subtitle', { defaultValue: '管理你的社交圈与圈内人员，可一键从既有圈重组新圈，或从宾客名单导入人员。' })}
        actions={
          <PrimaryButton onClick={() => navigate('/user/social-circles/new')}>{t('common:userCenter.circle.action.createCircle', { defaultValue: '创建社交圈' })}</PrimaryButton>
        }
      />

      {error && <FeedbackBar tone="error">{error}</FeedbackBar>}
      {notice && <FeedbackBar tone="ok">{notice}</FeedbackBar>}

      {loading ? (
        <div className="py-16 text-center text-sm text-gray-400">{t('common:status.loading', { defaultValue: '加载中...' })}</div>
      ) : (
        <>
          <section className="mb-6">
            <h3 className="mb-2 text-sm font-semibold text-gray-800">
              {t('common:userCenter.circle.zone.joined', { defaultValue: '已加入' })}（{joined.length}）
            </h3>
            <TableShell
              head={
                <tr>
                  <Th>{t('common:userCenter.circle.col.name', { defaultValue: '名称' })}</Th>
                  <Th>{t('common:userCenter.circle.col.type', { defaultValue: '类型' })}</Th>
                  <Th>{t('common:userCenter.circle.col.visibility', { defaultValue: '可见范围' })}</Th>
                  <Th>{t('common:userCenter.circle.col.memberCount', { defaultValue: '成员数' })}</Th>
                  <Th>{t('common:userCenter.circle.col.myRole', { defaultValue: '我的角色' })}</Th>
                  <Th>{t('common:userCenter.circle.col.updatedAt', { defaultValue: '更新时间' })}</Th>
                  <Th>{t('common:userCenter.circle.col.actions', { defaultValue: '操作' })}</Th>
                </tr>
              }
            >
              {joined.length === 0 ? (
                <EmptyRow colSpan={7} text={t('common:userCenter.circle.empty.joined', { defaultValue: '还没有已加入的社交圈' })} />
              ) : (
                joined.map((c) => renderRow(c, 'joined'))
              )}
            </TableShell>
          </section>

          <section className="mb-6">
            <h3 className="mb-2 text-sm font-semibold text-gray-800">
              {t('common:userCenter.circle.zone.pending', { defaultValue: '待加入' })}（{pending.length}）
            </h3>
            <p className="mb-2 text-xs text-gray-500">{t('common:userCenter.circle.zone.pendingHint', { defaultValue: '「发起人邀请」可接受或拒绝；「我的申请」待发起人确认，可撤销。' })}</p>
            <TableShell
              head={
                <tr>
                  <Th>{t('common:userCenter.circle.col.name', { defaultValue: '名称' })}</Th>
                  <Th>{t('common:userCenter.circle.col.type', { defaultValue: '类型' })}</Th>
                  <Th>{t('common:userCenter.circle.col.visibility', { defaultValue: '可见范围' })}</Th>
                  <Th>{t('common:userCenter.circle.col.memberCount', { defaultValue: '成员数' })}</Th>
                  <Th>{t('common:userCenter.circle.col.source', { defaultValue: '来源' })}</Th>
                  <Th>{t('common:userCenter.circle.col.updatedAt', { defaultValue: '更新时间' })}</Th>
                  <Th>{t('common:userCenter.circle.col.actions', { defaultValue: '操作' })}</Th>
                </tr>
              }
            >
              {pending.length === 0 ? (
                <EmptyRow colSpan={7} text={t('common:userCenter.circle.empty.pending', { defaultValue: '暂无待加入的社交圈' })} />
              ) : (
                pending.map((c) => (
                  <tr key={c.id} className="hover:bg-gray-50">
                    <Td>{c.name}</Td>
                    <Td>
                      <CircleTypeBadge type={c.type} />
                    </Td>
                    <Td>
                      <VisibilityBadge visibility={c.visibility} />
                    </Td>
                    <Td>{c.memberCount}</Td>
                    <Td className="text-gray-500">
                      {c.myJoinSource === 'REQUEST' ? t('common:userCenter.circle.source.REQUEST', { defaultValue: '我的申请' }) : t('common:userCenter.circle.source.INVITE_LINK', { defaultValue: '发起人邀请' })}
                    </Td>
                    <Td className="text-gray-500">{fmtDateTime(c.updatedAt)}</Td>
                    <Td className="whitespace-nowrap">
                      <div className="flex flex-wrap items-center gap-2">
                        {c.myJoinSource === 'REQUEST' ? (
                          <GhostButton onClick={() => void act(c.id, 'cancel-request', t('common:userCenter.circle.cancelOk', { defaultValue: '已撤销申请' }))} disabled={busyId === c.id}>
                            {t('common:userCenter.circle.action.cancelRequest', { defaultValue: '撤销申请' })}
                          </GhostButton>
                        ) : (
                          <>
                            <PrimaryButton onClick={() => void act(c.id, 'join', t('common:userCenter.circle.joinedOk', { defaultValue: '已加入该社交圈' }))} disabled={busyId === c.id}>
                              {t('common:userCenter.circle.action.accept', { defaultValue: '接受' })}
                            </PrimaryButton>
                            <GhostButton
                              tone="danger"
                              onClick={() => void act(c.id, 'reject', t('common:userCenter.circle.rejectedOk', { defaultValue: '已拒绝邀请' }))}
                              disabled={busyId === c.id}
                            >
                              {t('common:userCenter.circle.action.reject', { defaultValue: '拒绝' })}
                            </GhostButton>
                          </>
                        )}
                      </div>
                    </Td>
                  </tr>
                ))
              )}
            </TableShell>
          </section>

          <section className="mb-6">
            <h3 className="mb-2 text-sm font-semibold text-gray-800">
              {t('common:userCenter.circle.zone.available', { defaultValue: '可加入' })}（{available.length}）
            </h3>
            <TableShell
              head={
                <tr>
                  <Th>{t('common:userCenter.circle.col.name', { defaultValue: '名称' })}</Th>
                  <Th>{t('common:userCenter.circle.col.type', { defaultValue: '类型' })}</Th>
                  <Th>{t('common:userCenter.circle.col.memberCount', { defaultValue: '成员数' })}</Th>
                  <Th>{t('common:userCenter.circle.col.updatedAt', { defaultValue: '更新时间' })}</Th>
                  <Th>{t('common:userCenter.circle.col.actions', { defaultValue: '操作' })}</Th>
                </tr>
              }
            >
              {available.length === 0 ? (
                <EmptyRow colSpan={5} text={t('common:userCenter.circle.empty.available', { defaultValue: '暂无可加入的共享社交圈' })} />
              ) : (
                available.map((c) => renderRow(c, 'available'))
              )}
            </TableShell>
          </section>

          {recommendOnly.length > 0 && (
            <section>
              <h3 className="mb-2 text-sm font-semibold text-gray-800">{t('common:userCenter.circle.zone.recommended', { defaultValue: '为你推荐' })}</h3>
              <TableShell
                head={
                  <tr>
                    <Th>{t('common:userCenter.circle.col.name', { defaultValue: '名称' })}</Th>
                    <Th>{t('common:userCenter.circle.col.type', { defaultValue: '类型' })}</Th>
                    <Th>{t('common:userCenter.circle.col.memberCount', { defaultValue: '成员数' })}</Th>
                    <Th>{t('common:userCenter.circle.col.actions', { defaultValue: '操作' })}</Th>
                  </tr>
                }
              >
                {recommendOnly.map((c) => (
                  <tr key={c.id} className="hover:bg-gray-50">
                    <Td>{c.name}</Td>
                    <Td>
                      <CircleTypeBadge type={c.type} />
                    </Td>
                    <Td>{c.memberCount}</Td>
                    <Td>
                      <PrimaryButton onClick={() => void act(c.id, 'request-join', t('common:userCenter.circle.requestedOk', { defaultValue: '申请已提交，等待发起人确认' }))} disabled={busyId === c.id}>
                        {t('common:userCenter.circle.action.requestJoin', { defaultValue: '申请加入' })}
                      </PrimaryButton>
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
