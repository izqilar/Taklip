/**
 * 我的工单（终端用户视角）—— 多层角色交互流转状态机的 web 端页面（任务 T31，文档 §19）。
 *
 * 数据：GET /api/flow/tickets（读侧 SELF 作用域，服务端已按登录身份过滤）。
 * 操作：POST /api/flow/tickets/:id/transition —— 唯一写入口；可用动作集来自服务端
 *       availableActions，前端不本地推导状态跳转（与 admin 双端同源）。
 *
 * 可视化组件：@h5design/flow-ui（FlowTicketList / FlowTicketDetail，内联样式），
 * 状态与动作术语同源 @h5design/flow-core；文案走 i18n `flow.*` 键，缺键回落组件内中文兜底。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFlow } from '@/api/client';
import { Section, EmptyState, ErrorState, TableSkeleton } from './shared';
import { FlowTicketDetail, FlowTicketList } from '@h5design/flow-ui';

const REASON_REQUIRED = ['REJECT', 'REQUEST_SUPPLEMENT', 'CLOSE'];

export default function FlowTickets() {
  const { t } = useTranslation();
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<any | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [acting, setActing] = useState(false);

  const ft = (key: string, fallback: string) => t(`common:${key}`, fallback);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFlow.list(50);
      setRows(data.items ?? []);
      setSelectedId((cur) => cur ?? data.items?.[0]?.id ?? null);
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setLoading(false);
    }
  }, []);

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

  const listView = useMemo(
    () =>
      rows.map((r) => ({
        id: r.id,
        code: r.code,
        title: r.title,
        kind: r.kind,
        status: r.status,
        updatedAt: r.updatedAt,
      })),
    [rows],
  );

  const detailView = useMemo(() => {
    if (!detail) return null;
    return {
      id: detail.id,
      code: detail.code,
      title: detail.title,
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
      <Section title={t('common:flow.userTitle', '我的工单')} subtitle={t('common:flow.userSub', '交互流转 · 进度与留痕')}>
        {loading ? (
          <TableSkeleton rows={4} />
        ) : error ? (
          <ErrorState text={error} onRetry={() => void loadList()} />
        ) : listView.length === 0 ? (
          <EmptyState text={t('common:flow.empty', '暂无工单')} />
        ) : (
          <div className="grid gap-4 lg:grid-cols-[minmax(260px,340px)_minmax(0,1fr)] items-start">
            <FlowTicketList
              items={listView}
              t={ft}
              onSelect={setSelectedId}
              selectedId={selectedId ?? undefined}
            />
            <div>
              {detailLoading && !detailView ? (
                <TableSkeleton rows={3} />
              ) : detailView ? (
                <FlowTicketDetail ticket={detailView} t={ft} onAction={onAction} />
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
