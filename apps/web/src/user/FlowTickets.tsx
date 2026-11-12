/**
 * 流转中心（终端用户视角）—— 多层角色交互流转状态机的 web 端页面（任务 T31，文档 §19）。
 *
 * 数据：GET /api/flow/tickets（读侧 SELF 作用域，服务端已按登录身份过滤）。
 * 操作：POST /api/flow/tickets/:id/transition —— 唯一写入口；可用动作集来自服务端
 *       availableActions，前端不本地推导状态跳转（与 admin 双端同源）。
 *
 * 可视化组件：@h5design/flow-ui（FlowTicketList / FlowTicketDetail，内联样式），
 * 状态与动作术语同源 @h5design/flow-core；文案走 i18n `flow.*` 键，缺键回落组件内中文兜底。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFlow } from '@/api/client';
import { Section, EmptyState, ErrorState, TableSkeleton } from './shared';
import { FlowTicketDetail, FlowTicketList } from '@h5design/flow-ui';

const REASON_REQUIRED = ['REJECT', 'REQUEST_SUPPLEMENT', 'CLOSE'];

/** 工单列表每页条数（客户端分页，与运营端四视角保持一致：一屏内可见全部记录） */
const PAGE_SIZE = 5;

/** 分页按钮（禁用态灰显；与运营端同款视觉，web 端用 Tailwind 表达） */
function PagerButton({
  disabled,
  onClick,
  children,
}: {
  disabled?: boolean;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`rounded-md border px-2.5 py-[3px] text-[13px] transition ${
        disabled
          ? 'cursor-not-allowed border-gray-200 bg-gray-50 text-gray-300'
          : 'border-gray-200 bg-white text-gray-700 hover:border-blue-300 hover:text-blue-600'
      }`}
    >
      {children}
    </button>
  );
}

export default function FlowTickets() {
  const { t } = useTranslation();
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<any | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [acting, setActing] = useState(false);

  // 分页 / 检索状态：searchInput 为输入框受控值，searchTerm 为已提交的检索词（点「检索」或回车后生效）
  const [page, setPage] = useState(1);
  const [jumpValue, setJumpValue] = useState('1');
  const [searchInput, setSearchInput] = useState('');
  const [searchTerm, setSearchTerm] = useState('');

  // 标题多语言需要插值参数（titleKey + titleParams），故 Fallback 与 params 一并转交 i18next
  const ft = (key: string, fallback: string, params?: Record<string, string>) =>
    t(`common:${key}`, { defaultValue: fallback, ...(params ?? {}) });

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // size 取服务端 maxPageSize(=100)：客户端分页每页仅 5 条，取全量才能正确分页；
      // q 为服务端检索词（单号 / 标题 / 工单 ID + 命中用户：用户名 / 昵称 / 手机号 / 邮箱 / 用户 ID）
      const data = await apiFlow.list(100, searchTerm || undefined);
      const items = data.items ?? [];
      setRows(items);
      // 检索结果变化后保持当前选中（若仍在结果内），否则回落到首条
      setSelectedId((cur) => (cur && items.some((r) => r.id === cur) ? cur : items[0]?.id ?? null));
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setLoading(false);
    }
  }, [searchTerm]);

  const loadDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    try {
      setDetail(await apiFlow.detail(id));
    } catch {
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
    else setDetail(null);
  }, [selectedId, loadDetail]);

  const onAction = useCallback(
    (action: string) => {
      if (!selectedId || acting) return;
      const submit = async (reason?: string) => {
        setActing(true);
        try {
          await apiFlow.transition(selectedId, { action, ...(reason ? { reason } : {}) });
          await Promise.all([loadDetail(selectedId), loadList()]);
        } catch (e: any) {
          window.alert(t('common:flow.actionFailed', '操作失败') + (e?.message ? ` (${e.message})` : ''));
        } finally {
          setActing(false);
        }
      };
      if (REASON_REQUIRED.includes(action)) {
        const reason = window.prompt(t('common:flow.reasonPlaceholder', '请填写原因（将写入流转留痕）'));
        if (!reason || !reason.trim()) return;
        void submit(reason.trim());
      } else {
        void submit();
      }
    },
    [selectedId, acting, loadDetail, loadList, t],
  );

  /** 检索词变化时回到第一页，避免停留在已不存在的页码上 */
  useEffect(() => {
    setPage(1);
  }, [searchTerm]);

  const pager = useMemo(() => {
    const total = rows.length;
    const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const current = Math.min(Math.max(1, page), pageCount);
    return { total, pageCount, current };
  }, [rows.length, page]);

  /** 当前页码变化（翻页 / 重置 / 跳转后）同步到跳转输入框，避免输入框滞后 */
  useEffect(() => {
    setJumpValue(String(pager.current));
  }, [pager.current]);

  /** 提交检索（点「检索」或回车）：写入 searchTerm 触发重新拉取，并回到第一页 */
  const commitSearch = useCallback(() => {
    setSearchTerm(searchInput.trim());
    setPage(1);
  }, [searchInput]);

  /** 页码跳转：输入目标页码后回车，clamp 到 [1, pageCount]；非法输入回填当前页 */
  const goToPage = useCallback(() => {
    const n = parseInt(jumpValue, 10);
    if (Number.isFinite(n) && n >= 1) {
      setPage(Math.min(n, pager.pageCount));
    } else {
      setJumpValue(String(pager.current));
    }
  }, [jumpValue, pager.pageCount, pager.current]);

  const pageItems = useMemo(
    () => rows.slice((pager.current - 1) * PAGE_SIZE, pager.current * PAGE_SIZE),
    [rows, pager.current],
  );

  const listView = useMemo(
    () =>
      pageItems.map((r) => ({
        id: r.id,
        code: r.code,
        title: r.title,
        titleKey: r.titleKey ?? null,
        titleParams: r.titleParams ?? null,
        kind: r.kind,
        status: r.status,
        updatedAt: r.updatedAt,
      })),
    [pageItems],
  );

  const detailView = useMemo(() => {
    if (!detail) return null;
    return {
      id: detail.id,
      code: detail.code,
      title: detail.title,
      titleKey: detail.titleKey ?? null,
      titleParams: detail.titleParams ?? null,
      kind: detail.kind,
      status: detail.status,
      summary: detail.summary,
      updatedAt: detail.updatedAt,
      availableActions: detail.availableActions ?? [],
      transitions: (detail.transitions ?? []).map((tr: any) => ({
        seq: tr.seq,
        action: tr.action,
        fromStatus: tr.fromStatus,
        toStatus: tr.toStatus,
        actorRole: tr.actorRole,
        note: tr.reason,
        reasonCode: tr.reasonCode,
        createdAt: tr.createdAt,
      })),
    };
  }, [detail]);

  return (
    <div className="space-y-4">
      <Section
        title={t('common:flow.userTitle', '流转中心')}
        subtitle={t('common:flow.userSub', '交互流转 · 进度与留痕')}
        action={
          <div className="flex items-center gap-2">
            <input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitSearch();
              }}
              placeholder={t('common:flow.searchPlaceholder', '检索单号 / 用户名 / 手机号 / ID / 昵称')}
              className="w-[300px] shrink-0 rounded-lg border border-gray-200 px-3 py-1.5 text-[13px] text-gray-700 outline-none placeholder:text-gray-400 focus:border-blue-400"
            />
            <button
              type="button"
              onClick={commitSearch}
              className="rounded-lg border border-blue-500 bg-blue-500 px-4 py-1.5 text-[13px] text-white transition hover:border-blue-600 hover:bg-blue-600"
            >
              {t('common:flow.searchBtn', '检索')}
            </button>
          </div>
        }
      >
        {loading ? (
          <TableSkeleton rows={4} />
        ) : error ? (
          <ErrorState text={error} onRetry={() => void loadList()} />
        ) : listView.length === 0 ? (
          <EmptyState text={t('common:flow.empty', '暂无工单')} />
        ) : (
          <div className="grid gap-4 lg:grid-cols-[minmax(260px,340px)_minmax(0,1fr)] items-start">
            <div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
              <div className="px-1.5 pb-1.5">
                <FlowTicketList
                  items={listView}
                  t={ft}
                  onSelect={setSelectedId}
                  selectedId={selectedId ?? undefined}
                />
              </div>
              {pager.total > 0 && (
                <div className="flex items-center justify-between border-t border-gray-200 bg-[#f6f7f9] px-3 py-2 text-[13px] text-gray-500">
                  <span>
                    {t('common:flow.totalCount', { n: pager.total, defaultValue: `共 ${pager.total} 条` })}
                  </span>
                  <div className="flex items-center gap-2">
                    <PagerButton
                      disabled={pager.current <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      {t('common:flow.prevPage', '上一页')}
                    </PagerButton>
                    <input
                      value={jumpValue}
                      onChange={(e) => setJumpValue(e.target.value.replace(/[^\d]/g, ''))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') goToPage();
                      }}
                      onBlur={goToPage}
                      title={t('common:flow.pageJumpTitle', '输入页码后回车跳转')}
                      inputMode="numeric"
                      className="w-11 rounded-md border border-gray-200 px-1 py-[3px] text-center text-[13px] text-gray-800 outline-none focus:border-blue-400"
                    />
                    <PagerButton
                      disabled={pager.current >= pager.pageCount}
                      onClick={() => setPage((p) => Math.min(pager.pageCount, p + 1))}
                    >
                      {t('common:flow.nextPage', '下一页')}
                    </PagerButton>
                  </div>
                </div>
              )}
            </div>
            <div>
              {detailLoading && !detailView ? (
                <TableSkeleton rows={3} />
              ) : detailView ? (
                <FlowTicketDetail
                  ticket={detailView}
                  t={ft}
                  onAction={onAction}
                  readonlyHint={
                    detail?.mirrorOnly
                      ? {
                          note: t(
                            'common:flow.mirror.readonly',
                            '该工单由业务侧自动生成，此处仅查看进度与留痕，操作请在原业务页完成。',
                          ),
                        }
                      : null
                  }
                />
              ) : (
                <EmptyState text={t('common:flow.emptyDetail', '左侧选择工单查看详情')} />
              )}
            </div>
          </div>
        )}
      </Section>
    </div>
  );
}
