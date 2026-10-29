/**
 * 流转工单中心（管理总台 ADMIN）—— 多层角色交互流转状态机的运营端页面（任务 T31，文档 §19）。
 *
 * 数据：GET /api/flow/tickets（列表，读侧自带 ADMIN=ALL 作用域）；GET /api/flow/tickets/:id（详情）。
 * 操作：POST /api/flow/tickets/:id/transition —— 唯一写入口（FlowPipelineService.transition），
 *       前端不本地推导状态跳转，可用动作集一律来自服务端 availableActions。
 *
 * 可视化组件：@h5design/flow-ui（FlowTicketList / FlowTicketDetail，内联样式零 Tailwind 依赖），
 * 状态与动作术语同源于 @h5design/flow-core；文案走 i18n `flow.*` 键，缺键回落组件内中文兜底。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Input, Modal, message as antdMessage } from 'antd';
import { PageHead } from '../components/ui/PageHead';
import { Panel } from '../components/ui/Panel';
import { API_URL, authHeaders } from '../utility';
import { t } from '../i18n/t';
import { FlowTicketDetail, FlowTicketList } from '@h5design/flow-ui';
import type { FlowAction } from '@h5design/flow-core';

interface TicketRow {
  id: string;
  code: string;
  title: string;
  kind: string;
  status: string;
  updatedAt: string;
  summary?: string | null;
}

interface TransitionRow {
  seq: number;
  action: string;
  fromStatus: string;
  toStatus: string;
  actorRole?: string | null;
  reason?: string | null;
  reasonCode?: string | null;
  createdAt: string;
}

interface TicketDetail extends TicketRow {
  availableActions: FlowAction[];
  transitions: TransitionRow[];
  participants?: Array<{ userId: string; role: string; seat: string }>;
}

async function flowApi<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...authHeaders(), ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    let code = '';
    try {
      code = (await res.json())?.code ?? '';
    } catch {
      /* ignore */
    }
    throw new Error(code || `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

/** 需要填写原因的动作（与服务端 §9.3 约束一致：REJECT / REQUEST_SUPPLEMENT / CLOSE 必填） */
const REASON_REQUIRED: FlowAction[] = ['REJECT', 'REQUEST_SUPPLEMENT', 'CLOSE'];

export const FlowTicketsPage = () => {
  const [rows, setRows] = useState<TicketRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TicketDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const data = await flowApi<{ items: TicketRow[] }>('/api/flow/tickets?take=100');
      setRows(data.items ?? []);
      setSelectedId((cur) => cur ?? data.items?.[0]?.id ?? null);
    } catch (e: any) {
      antdMessage.error(t('flow.loadFailed', '工单加载失败') + (e?.message ? ` (${e.message})` : ''));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    try {
      const data = await flowApi<TicketDetail>(`/api/flow/tickets/${id}`);
      setDetail(data);
    } catch (e: any) {
      antdMessage.error(t('flow.loadFailed', '工单加载失败') + (e?.message ? ` (${e.message})` : ''));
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

  /** 动作提交：必填原因的动作弹 Modal 收原因，其余直接确认提交 */
  const onAction = useCallback(
    (action: FlowAction) => {
      if (!selectedId) return;
      const submit = async (reason?: string) => {
        try {
          await flowApi(`/api/flow/tickets/${selectedId}/transition`, {
            method: 'POST',
            body: JSON.stringify({ action, ...(reason ? { reason } : {}) }),
          });
          antdMessage.success(t('flow.actionOk', '操作成功'));
          await loadDetail(selectedId);
          await loadList();
        } catch (e: any) {
          antdMessage.error(t('flow.actionFailed', '操作失败') + (e?.message ? ` (${e.message})` : ''));
        }
      };

      if (REASON_REQUIRED.includes(action)) {
        let reason = '';
        Modal.confirm({
          title: t(`flow.action.${action}`, action),
          content: (
            <Input.TextArea
              placeholder={t('flow.reasonPlaceholder', '请填写原因（将写入流转留痕）')}
              rows={3}
              onChange={(e) => {
                reason = e.target.value;
              }}
            />
          ),
          okText: t('flow.confirm', '确认'),
          cancelText: t('flow.cancel', '取消'),
          onOk: () => {
            if (!reason.trim()) {
              antdMessage.warning(t('flow.reasonRequired', '该动作必须填写原因'));
              return Promise.reject();
            }
            return submit(reason.trim());
          },
        });
      } else {
        void submit();
      }
    },
    [selectedId, loadDetail, loadList],
  );

  const listView = useMemo(
    () =>
      rows.map((r) => ({
        id: r.id,
        code: r.code,
        title: r.title,
        kind: r.kind as never,
        status: r.status as never,
        updatedAt: r.updatedAt,
      })),
    [rows],
  );

  const detailView = useMemo(() => {
    if (!detail) return null;
    const initiator = detail.participants?.find((p) => p.seat === 'INITIATOR');
    const handler = detail.participants?.find((p) => p.seat === 'ASSIGNEE');
    return {
      id: detail.id,
      code: detail.code,
      title: detail.title,
      kind: detail.kind,
      status: detail.status as never,
      summary: detail.summary,
      initiatorName: initiator?.role ?? null,
      handlerName: handler?.role ?? null,
      updatedAt: detail.updatedAt,
      availableActions: detail.availableActions ?? [],
      transitions: (detail.transitions ?? []).map((tr) => ({
        seq: tr.seq,
        action: tr.action as never,
        fromStatus: tr.fromStatus as never,
        toStatus: tr.toStatus as never,
        actorRole: tr.actorRole,
        note: tr.reason,
        reasonCode: tr.reasonCode,
        createdAt: tr.createdAt,
      })),
    };
  }, [detail]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <PageHead
        title={t('flow.adminTitle', '流转工单')}
        sub={t('flow.adminSub', '多层角色交互流转 · 编排留痕与统一入口')}
      />
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(280px, 380px) minmax(0, 1fr)', gap: 12, alignItems: 'start' }}>
        <Panel title={t('flow.listTitle', '工单列表')} hint={loading ? t('status.loading', '加载中…') : `${rows.length}`}>
          <FlowTicketList
            items={listView}
            t={(key, fallback) => t(key, fallback)}
            onSelect={setSelectedId}
            selectedId={selectedId ?? undefined}
          />
        </Panel>
        <Panel title={t('flow.detailTitle', '工单详情')}>
          {detailLoading && !detailView ? (
            <div style={{ padding: 24, color: '#999', fontSize: 13 }}>{t('status.loading', '加载中…')}</div>
          ) : detailView ? (
            <FlowTicketDetail ticket={detailView} t={(key, fallback) => t(key, fallback)} onAction={onAction} />
          ) : (
            <div style={{ padding: 24, color: '#999', fontSize: 13 }}>{t('flow.emptyDetail', '左侧选择工单查看详情')}</div>
          )}
        </Panel>
      </div>
    </div>
  );
};
