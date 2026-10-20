/**
 * Recycle — 用户端「回收站」（2026-10-20）
 *
 * 与管理总台回收站同规则：软删即入站、站内可恢复、站内才可彻底删除（物理删除不可恢复）。
 * 注意：软删的圈在 GET /api/social-circles/:id 会 404，故本页只依赖
 * GET /api/social-circles/recycle-bin 一个端点拿全部数据（含圈主视角成员名单，phone 已脱敏），
 * 不调详情接口。
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { listRecycleCircles, purgeCircle, restoreCircle } from '@/api/client';
import {
  CircleTypeBadge,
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
  VisibilityBadge,
  errText,
  fmtDateTime,
  type RecycleCircleItem,
} from './socialCircleParts';

/** 成员名单弹窗（本地 Modal 零件，写法同 SocialCircleDetail.tsx） */
function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div
        className="max-h-[86vh] w-full max-w-2xl overflow-y-auto rounded-lg bg-white p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="mb-4 text-base font-semibold text-gray-800">{title}</h3>
        {children}
      </div>
    </div>
  );
}

export default function Recycle() {
  const { t } = useTranslation(['common']);
  const [items, setItems] = useState<RecycleCircleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState('');
  /** 成员名单弹窗当前查看的回收站项（null = 弹窗关闭） */
  const [viewing, setViewing] = useState<RecycleCircleItem | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const d = await listRecycleCircles();
      setItems(Array.isArray(d?.items) ? d.items : []);
    } catch (e) {
      setError(errText(e, t('common:userCenter.circle.loadFailed', { defaultValue: '加载社交圈失败' })));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const onRestore = useCallback(
    async (item: RecycleCircleItem) => {
      if (
        !window.confirm(
          t('common:userCenter.circle.recycle.confirmRestore', {
            name: item.name,
            defaultValue: '确认恢复社交圈「{{name}}」？恢复后将重新出现在「我的社交圈」列表中，成员名单一并回归。',
          }),
        )
      )
        return;
      setBusyId(item.id);
      setError('');
      setNotice('');
      try {
        await restoreCircle(item.id);
        setNotice(t('common:userCenter.circle.recycle.restored', { defaultValue: '已恢复' }));
        await load();
      } catch (e) {
        setError(errText(e, t('common:userCenter.circle.actionFailed', { defaultValue: '操作失败，请稍后重试' })));
      } finally {
        setBusyId('');
      }
    },
    [load, t],
  );

  const onPurge = useCallback(
    async (item: RecycleCircleItem) => {
      if (
        !window.confirm(
          t('common:userCenter.circle.recycle.confirmPurge', {
            name: item.name,
            defaultValue: '确认彻底删除社交圈「{{name}}」？此操作将永久清除该社交圈及全部成员名单，无法恢复。',
          }),
        )
      )
        return;
      setBusyId(item.id);
      setError('');
      setNotice('');
      try {
        await purgeCircle(item.id);
        setNotice(t('common:userCenter.circle.recycle.purged', { defaultValue: '已彻底删除' }));
        await load();
      } catch (e) {
        setError(errText(e, t('common:userCenter.circle.actionFailed', { defaultValue: '操作失败，请稍后重试' })));
      } finally {
        setBusyId('');
      }
    },
    [load, t],
  );

  const members = viewing?.members ?? [];

  return (
    <div>
      <PageHeader
        title={t('common:userCenter.circle.recycle.title', { defaultValue: '回收站' })}
        subtitle={t('common:userCenter.circle.recycle.desc', {
          defaultValue: '已删除的社交圈会在此保留，可恢复或彻底删除；删除后成员名单一并隐藏，恢复后随之回归。',
        })}
      />

      {/* 数据可见范围说明（灰色小字；不用 error/ok 色调） */}
      <p className="mb-2 text-xs text-gray-500">
        {t('common:userCenter.circle.recycle.scope', {
          defaultValue: '仅你本人（或你所代客的客户）可见此处内容，其他成员不会看到已删除的社交圈。',
        })}
      </p>
      {/* 彻底删除警示 */}
      <FeedbackBar tone="warn">
        {t('common:userCenter.circle.recycle.purgeWarn', { defaultValue: '彻底删除将永久清除该社交圈及其全部成员名单，不可恢复。' })}
      </FeedbackBar>

      {error && <FeedbackBar tone="error">{error}</FeedbackBar>}
      {notice && <FeedbackBar tone="ok">{notice}</FeedbackBar>}

      {loading ? (
        <div className="py-16 text-center text-sm text-gray-400">{t('common:status.loading', { defaultValue: '加载中...' })}</div>
      ) : (
        <SectionCard title={t('common:userCenter.circle.recycle.sectionTitle', { defaultValue: '已删除的社交圈' })}>
          <TableShell
            head={
              <tr>
                <Th className="w-10">#</Th>
                <Th>{t('common:userCenter.circle.col.name', { defaultValue: '名称' })}</Th>
                <Th>{t('common:userCenter.circle.recycle.col.members', { defaultValue: '成员数' })}</Th>
                <Th>{t('common:userCenter.circle.recycle.col.deletedAt', { defaultValue: '删除时间' })}</Th>
                <Th>{t('common:userCenter.circle.col.actions', { defaultValue: '操作' })}</Th>
              </tr>
            }
          >
            {items.length === 0 ? (
              <EmptyRow colSpan={5} text={t('common:userCenter.circle.recycle.empty', { defaultValue: '回收站是空的' })} />
            ) : (
              items.map((item, i) => (
                <tr key={item.id} className="hover:bg-gray-50">
                  <Td className="text-gray-400">{i + 1}</Td>
                  <Td>
                    <span className="text-gray-800">{item.name}</span>
                    <span className="ml-2 inline-flex flex-wrap items-center gap-1 align-middle">
                      <CircleTypeBadge type={item.type} />
                      <VisibilityBadge visibility={item.visibility} />
                      {item.archivedAt && (
                        <span className="text-xs text-gray-400">
                          {t('common:userCenter.circle.recycle.archivedTag', { defaultValue: '已归档' })}
                        </span>
                      )}
                    </span>
                  </Td>
                  <Td>{item.memberCount}</Td>
                  <Td className="text-gray-500">{fmtDateTime(item.deletedAt)}</Td>
                  <Td className="whitespace-nowrap">
                    <div className="flex flex-wrap items-center gap-2">
                      <GhostButton onClick={() => setViewing(item)}>
                        {t('common:userCenter.circle.recycle.viewMembers', { defaultValue: '查看名单' })}
                      </GhostButton>
                      <PrimaryButton onClick={() => void onRestore(item)} disabled={busyId === item.id}>
                        {t('common:userCenter.circle.recycle.action.restore', { defaultValue: '恢复' })}
                      </PrimaryButton>
                      <GhostButton tone="danger" onClick={() => void onPurge(item)} disabled={busyId === item.id}>
                        {t('common:userCenter.circle.recycle.action.purge', { defaultValue: '彻底删除' })}
                      </GhostButton>
                    </div>
                  </Td>
                </tr>
              ))
            )}
          </TableShell>
          {items.length === 0 && (
            <p className="mt-2 text-xs text-gray-500">
              {t('common:userCenter.circle.recycle.emptyHint', {
                defaultValue: '删除的社交圈会先进入回收站，可随时恢复或彻底删除。',
              })}
            </p>
          )}
        </SectionCard>
      )}

      {/* 成员名单弹窗（圈主视角；不展示手机号/微信号/QQ/家庭住址等敏感列） */}
      {viewing && (
        <Modal
          title={`${t('common:userCenter.circle.recycle.membersTitle', { defaultValue: '成员名单' })}（${viewing.name}）`}
          onClose={() => setViewing(null)}
        >
          <TableShell
            head={
              <tr>
                <Th className="w-10">#</Th>
                <Th>{t('common:userCenter.circle.col.memberName', { defaultValue: '姓名' })}</Th>
                <Th>{t('common:userCenter.circle.col.title', { defaultValue: '称谓' })}</Th>
                <Th>{t('common:userCenter.circle.col.relation', { defaultValue: '关系' })}</Th>
                <Th>{t('common:userCenter.circle.col.status', { defaultValue: '状态' })}</Th>
                <Th>{t('common:userCenter.circle.col.joinedAt', { defaultValue: '加入时间' })}</Th>
              </tr>
            }
          >
            {members.length === 0 ? (
              <EmptyRow colSpan={6} text={t('common:userCenter.circle.empty.members', { defaultValue: '圈内还没有成员' })} />
            ) : (
              members.map((m, i) => (
                <tr key={m.id} className="hover:bg-gray-50">
                  <Td className="text-gray-400">{i + 1}</Td>
                  <Td>{m.memberName}</Td>
                  <Td>{m.memberTitle || '—'}</Td>
                  <Td>{m.relation ? t(`common:userCenter.circle.relation.${m.relation}`) : '—'}</Td>
                  <Td>
                    <MemberStatusBadge status={m.status} />
                  </Td>
                  <Td className="text-gray-500">{fmtDateTime(m.joinedAt)}</Td>
                </tr>
              ))
            )}
          </TableShell>
          <p className="mt-3 text-xs text-gray-400">
            {t('common:userCenter.circle.recycle.membersHiddenHint', {
              defaultValue: '成员名单随社交圈一起隐藏，恢复社交圈后自动回归。',
            })}
          </p>
        </Modal>
      )}
    </div>
  );
}
