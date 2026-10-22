/**
 * Recycle — 用户端「回收站」（2026-10-23 重构为通用回收站）
 *
 * 演进：原仅支持社交圈（2026-10-20）→ 通用回收站，四类内容统一入站：
 *   CIRCLE 社交圈 / GUEST_LIST 宾客名单 / PAIR_RECORD 配对记录 / PROJECT 请柬作品。
 *
 * 规则（与管理总台同口径）：软删即入站；站内可恢复；站内才可彻底删除（物理删除不可恢复）。
 * 已付费配对记录的彻底删除有不可逆后果（清空全部生成内容、费用与重渲染权限不可追溯），
 * 必须经风险警示弹窗二次确认，不用 window.confirm 一句带过。
 *
 * 数据源：
 *  - 主列表 GET /api/recycle（通用登记行，四类一端口）；
 *  - 社交圈「查看名单」GET /api/social-circles/recycle-bin（圈主视角成员，phone 已脱敏）——
 *    软删圈在详情接口会 404，只能依赖该端点拿成员数据。
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  listRecycleCircles,
  listRecycleItems,
  purgeRecycleItem,
  restoreRecycleItem,
  type RecycleContentType,
  type RecycleItemView,
} from '@/api/client';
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

/** 内容类型徽章（社交圈蓝 / 名单青 / 配对记录琥珀 / 作品紫） */
function ContentTypeBadge({ type }: { type: RecycleContentType }) {
  const { t } = useTranslation(['common']);
  const cls =
    type === 'CIRCLE'
      ? 'bg-[#e8f1fb] text-[#1f6fb2]'
      : type === 'GUEST_LIST'
        ? 'bg-[#e6f5f1] text-[#0f7b63]'
        : type === 'PAIR_RECORD'
          ? 'bg-[#fdf3e0] text-[#a9701a]'
          : 'bg-[#f3e8fd] text-[#7c3aed]';
  const label = t(`common:userCenter.recycle.type.${type}`, {
    defaultValue:
      type === 'CIRCLE'
        ? '社交圈'
        : type === 'GUEST_LIST'
          ? '宾客名单'
          : type === 'PAIR_RECORD'
            ? '配对记录'
            : '请柬作品',
  });
  return (
    <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-xs ${cls}`}>{label}</span>
  );
}

/** 配对记录 meta 快照（服务端 removeProject 写入） */
interface PairMeta {
  state?: string;
  purchasedHeadcount?: number;
  paidRendered?: number;
  purchasedRerender?: number;
  pairCount?: number;
  templateTitle?: string;
  listName?: string;
  projectCode?: string;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export default function Recycle() {
  const { t } = useTranslation(['common']);
  const [items, setItems] = useState<RecycleItemView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState('');
  /** 类型过滤（'' = 全部） */
  const [typeFilter, setTypeFilter] = useState<RecycleContentType | ''>('');
  /** 成员名单弹窗当前查看的回收站项（仅 CIRCLE；members 来自 recycle-bin 端点） */
  const [viewing, setViewing] = useState<RecycleCircleItem | null>(null);
  /** 待彻底删除的条目（已付费配对记录走风险警示弹窗；其余走 window.confirm） */
  const [purgeTarget, setPurgeTarget] = useState<RecycleItemView | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const d = await listRecycleItems();
      setItems(Array.isArray(d?.items) ? d.items : []);
    } catch (e) {
      setError(errText(e, t('common:userCenter.circle.loadFailed', { defaultValue: '加载回收站失败' })));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 社交圈「查看名单」：软删圈详情接口 404，只能从 recycle-bin 端点按 id 找 */
  const onViewMembers = useCallback(
    async (item: RecycleItemView) => {
      setBusyId(item.id);
      setError('');
      try {
        const d = await listRecycleCircles();
        const circle = (d?.items ?? []).find((c) => c.id === item.contentId) ?? null;
        if (!circle) {
          setError(
            t('common:userCenter.recycle.membersGone', {
              defaultValue: '该社交圈已不在回收站中（可能已恢复或被彻底删除）',
            }),
          );
          return;
        }
        setViewing(circle);
      } catch (e) {
        setError(errText(e, t('common:userCenter.circle.actionFailed', { defaultValue: '操作失败，请稍后重试' })));
      } finally {
        setBusyId('');
      }
    },
    [t],
  );

  const onRestore = useCallback(
    async (item: RecycleItemView) => {
      if (
        !window.confirm(
          t('common:userCenter.recycle.confirmRestore', {
            name: item.contentName,
            defaultValue: '确认恢复「{{name}}」？恢复后将重新出现在对应列表中。',
          }),
        )
      )
        return;
      setBusyId(item.id);
      setError('');
      setNotice('');
      try {
        await restoreRecycleItem(item.id);
        setNotice(t('common:userCenter.recycle.restored', { defaultValue: '已恢复' }));
        await load();
      } catch (e) {
        setError(errText(e, t('common:userCenter.circle.actionFailed', { defaultValue: '操作失败，请稍后重试' })));
      } finally {
        setBusyId('');
      }
    },
    [load, t],
  );

  const doPurge = useCallback(
    async (item: RecycleItemView) => {
      setBusyId(item.id);
      setError('');
      setNotice('');
      try {
        await purgeRecycleItem(item.id);
        setNotice(t('common:userCenter.recycle.purged', { defaultValue: '已彻底删除' }));
        setPurgeTarget(null);
        await load();
      } catch (e) {
        setError(errText(e, t('common:userCenter.circle.actionFailed', { defaultValue: '操作失败，请稍后重试' })));
      } finally {
        setBusyId('');
      }
    },
    [load, t],
  );

  /** 彻底删除：已付费配对记录必须走风险警示弹窗；其余类型 window.confirm 一句确认 */
  const onPurge = useCallback(
    (item: RecycleItemView) => {
      if (item.contentType === 'PAIR_RECORD' && (num(item.meta?.purchasedHeadcount) > 0 || item.meta?.state === 'PAID')) {
        setPurgeTarget(item);
        return;
      }
      if (
        !window.confirm(
          t('common:userCenter.recycle.confirmPurge', {
            name: item.contentName,
            defaultValue: '确认彻底删除「{{name}}」？此操作将永久清除该内容及全部关联数据，无法恢复。',
          }),
        )
      )
        return;
      void doPurge(item);
    },
    [doPurge, t],
  );

  const shown = typeFilter ? items.filter((i) => i.contentType === typeFilter) : items;
  const members = viewing?.members ?? [];

  /** 配对记录附加信息（配对数 / 已购人次），列表行内灰色小字 */
  const pairExtra = (item: RecycleItemView): string => {
    const m = (item.meta ?? {}) as PairMeta;
    if (item.contentType !== 'PAIR_RECORD') return '';
    const parts: string[] = [];
    if (num(m.pairCount) > 0) parts.push(`${t('common:guest.batch.colPairTotal', { defaultValue: '配对总数' })} ${num(m.pairCount)}`);
    if (num(m.purchasedHeadcount) > 0) parts.push(`${t('common:userCenter.recycle.paidHeadcount', { defaultValue: '已购人次' })} ${num(m.purchasedHeadcount)}`);
    return parts.join(' · ');
  };

  return (
    <div>
      <PageHeader
        title={t('common:userCenter.recycle.title', { defaultValue: '回收站' })}
        subtitle={t('common:userCenter.recycle.desc', {
          defaultValue: '已删除的社交圈、宾客名单、配对记录、请柬作品都会在此保留，可恢复或彻底删除。',
        })}
      />

      {/* 数据可见范围说明（灰色小字；不用 error/ok 色调） */}
      <p className="mb-2 text-xs text-gray-500">
        {t('common:userCenter.recycle.scope', {
          defaultValue: '仅你本人（或你所代客的客户）可见此处内容，其他成员不会看到已删除的内容。',
        })}
      </p>
      {/* 彻底删除警示（含已付费配对记录的不可逆后果） */}
      <FeedbackBar tone="warn">
        {t('common:userCenter.recycle.purgeWarn', {
          defaultValue:
            '彻底删除将永久清除对应内容及其全部关联数据，不可恢复；已付费的配对记录彻底删除后，已付费用与剩余重渲染权限均无法追溯。',
        })}
      </FeedbackBar>

      {error && <FeedbackBar tone="error">{error}</FeedbackBar>}
      {notice && <FeedbackBar tone="ok">{notice}</FeedbackBar>}

      {/* 类型过滤（全部 / 社交圈 / 宾客名单 / 配对记录 / 请柬作品） */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {(
          [
            ['', t('common:userCenter.recycle.filterAll', { defaultValue: '全部' })],
            ['CIRCLE', t('common:userCenter.recycle.type.CIRCLE', { defaultValue: '社交圈' })],
            ['GUEST_LIST', t('common:userCenter.recycle.type.GUEST_LIST', { defaultValue: '宾客名单' })],
            ['PAIR_RECORD', t('common:userCenter.recycle.type.PAIR_RECORD', { defaultValue: '配对记录' })],
            ['PROJECT', t('common:userCenter.recycle.type.PROJECT', { defaultValue: '请柬作品' })],
          ] as [RecycleContentType | '', string][]
        ).map(([key, label]) => {
          const count = key ? items.filter((i) => i.contentType === key).length : items.length;
          const active = typeFilter === key;
          return (
            <button
              key={key || 'all'}
              type="button"
              data-testid={`recycle-filter-${key || 'all'}`}
              onClick={() => setTypeFilter(key)}
              className={`rounded border px-2.5 py-1 text-xs ${
                active
                  ? 'border-[#c81e42] bg-[#fdf1f7] text-[#c81e42]'
                  : 'border-gray-300 text-gray-600 hover:bg-gray-50'
              }`}
            >
              {label}（{count}）
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="py-16 text-center text-sm text-gray-400">{t('common:status.loading', { defaultValue: '加载中...' })}</div>
      ) : (
        <SectionCard
          title={t('common:userCenter.recycle.sectionTitle', { defaultValue: '已删除的内容' })}
          desc={t('common:userCenter.recycle.sectionDesc', {
            defaultValue: '软删的内容先进入回收站，可随时恢复；彻底删除后不可恢复。',
          })}
        >
          <TableShell
            head={
              <tr>
                <Th className="w-10">#</Th>
                <Th>{t('common:userCenter.circle.col.name', { defaultValue: '名称' })}</Th>
                <Th className="w-28">{t('common:userCenter.recycle.col.type', { defaultValue: '类型' })}</Th>
                <Th>{t('common:userCenter.circle.recycle.col.deletedAt', { defaultValue: '删除时间' })}</Th>
                <Th>{t('common:userCenter.circle.col.actions', { defaultValue: '操作' })}</Th>
              </tr>
            }
          >
            {shown.length === 0 ? (
              <EmptyRow colSpan={5} text={t('common:userCenter.recycle.empty', { defaultValue: '回收站是空的' })} />
            ) : (
              shown.map((item, i) => (
                <tr key={item.id} className="hover:bg-gray-50">
                  <Td className="text-gray-400">{i + 1}</Td>
                  <Td>
                    <span className="text-gray-800">{item.contentName || '—'}</span>
                    {pairExtra(item) && <span className="ml-2 text-xs text-gray-400">{pairExtra(item)}</span>}
                  </Td>
                  <Td>
                    <ContentTypeBadge type={item.contentType} />
                  </Td>
                  <Td className="text-gray-500">{fmtDateTime(item.deletedAt)}</Td>
                  <Td className="whitespace-nowrap">
                    <div className="flex flex-wrap items-center gap-2">
                      {item.contentType === 'CIRCLE' && (
                        <GhostButton onClick={() => void onViewMembers(item)} disabled={busyId === item.id}>
                          {t('common:userCenter.circle.recycle.viewMembers', { defaultValue: '查看名单' })}
                        </GhostButton>
                      )}
                      <PrimaryButton onClick={() => void onRestore(item)} disabled={busyId === item.id}>
                        {t('common:userCenter.circle.recycle.action.restore', { defaultValue: '恢复' })}
                      </PrimaryButton>
                      <GhostButton
                        tone="danger"
                        testId={`recycle-purge-${item.id}`}
                        onClick={() => onPurge(item)}
                        disabled={busyId === item.id}
                      >
                        {t('common:userCenter.circle.recycle.action.purge', { defaultValue: '彻底删除' })}
                      </GhostButton>
                    </div>
                  </Td>
                </tr>
              ))
            )}
          </TableShell>
          {shown.length === 0 && (
            <p className="mt-2 text-xs text-gray-500">
              {t('common:userCenter.recycle.emptyHint', {
                defaultValue: '删除的社交圈、宾客名单、配对记录、请柬作品会先进入回收站，可随时恢复或彻底删除。',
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

      {/* 已付费配对记录 · 彻底删除不可逆风险警示弹窗 */}
      {purgeTarget && (
        <div className="fixed inset-0 z-[1360] flex items-center justify-center bg-black/70 p-4" onClick={() => setPurgeTarget(null)}>
          <div
            className="w-[420px] rounded-lg bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 flex items-center gap-2">
              <svg className="h-5 w-5 flex-none text-amber-500" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path
                  fillRule="evenodd"
                  d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 5a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 5zm0 9a1 1 0 100-2 1 1 0 000 2z"
                  clipRule="evenodd"
                />
              </svg>
              <h3 className="text-base font-semibold text-gray-800">
                {t('common:userCenter.recycle.purgePairTitle', { defaultValue: '彻底删除已付费的配对记录？' })}
              </h3>
            </div>
            <p className="mb-3 text-sm leading-relaxed text-gray-600">
              {t('common:userCenter.recycle.purgePairDesc', {
                name: purgeTarget.contentName,
                defaultValue:
                  '彻底删除「{{name}}」将一次性清空该记录的全部批量生成内容（含已生成的请柬图片），此操作不可逆。',
              })}
            </p>
            <div
              data-testid="recycle-purge-risk"
              className="mb-4 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-700"
            >
              {t('common:userCenter.recycle.purgePairRisk', {
                defaultValue: '⚠️ 已付费用与剩余的单条记录 5 次重渲染权限均无法追溯与恢复，请谨慎确认。',
              })}
              {(() => {
                const m = (purgeTarget.meta ?? {}) as PairMeta;
                if (num(m.purchasedHeadcount) <= 0) return null;
                return (
                  <span className="mt-1 block font-medium">
                    {t('common:userCenter.recycle.purgePairPaidInfo', {
                      defaultValue: '本条记录已购买 {{n}} 人次请柬币，已渲染 {{r}} 人次。',
                      n: num(m.purchasedHeadcount),
                      r: num(m.paidRendered),
                    })}
                  </span>
                );
              })()}
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setPurgeTarget(null)}
                className="rounded border border-gray-300 px-4 py-1.5 text-sm hover:bg-gray-50"
              >
                {t('common:guest.batch.cancel', { defaultValue: '取消' })}
              </button>
              <button
                data-testid="recycle-purge-confirm"
                disabled={busyId === purgeTarget.id}
                onClick={() => void doPurge(purgeTarget)}
                className="rounded bg-[#c81e42] px-4 py-1.5 text-sm text-white hover:opacity-90 disabled:opacity-50"
              >
                {busyId === purgeTarget.id
                  ? t('common:status.loading', { defaultValue: '处理中...' })
                  : t('common:userCenter.recycle.purgePairConfirm', { defaultValue: '确认彻底删除' })}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
