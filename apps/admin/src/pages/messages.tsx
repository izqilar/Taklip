import { useEffect, useMemo, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Select, Form, Input, Typography, Tag, Drawer, Descriptions, message as antdMessage } from 'antd';
import { LongTextArea } from '../components/ui/LongTextArea';
import { dataProvider } from '../providers/dataProvider';
import { getStoredUser } from '../utility';
import { StatusTag } from '../components/common/StatusTag';
import { PageHead } from '../components/ui/PageHead';
import { Panel } from '../components/ui/Panel';
import { FilterBar } from '../components/ui/FilterBar';
import { DataTable } from '../components/ui/DataTable';
import { Pager } from '../components/ui/Pager';
import { ReviewModal } from '../components/ui/ReviewModal';
import { EmptyState } from '../components/common/EmptyState';
import { T } from '../config/theme';
import { useLayer } from '../providers/layerContext';
import { t } from "../i18n/t";
import { publisherText } from '../config/labels';

const PAGE_SIZE = 15;

const { Text } = Typography;

/** 消息类型/范围 → i18n 键（调用时经 t() 解析，避免模块加载期把标签冻结为当时语言） */
const MSG_TYPE: Record<string, string> = {
  ANNOUNCEMENT: "pages.msg.authorityNotice",
  ANNOUNCED: "pages.msg.authorityNotice",
  NOTICE: "pages.msg.generalMsg",
  APPEAL: "pages.fb.appeal",
};
const MSG_SCOPE: Record<string, string> = {
  GLOBAL: "pages.lbl.global",
  REGION: "pages.col.regionSlash",
  OWN: "pages.col.targetRole",
};
const MSG_STATUS: Record<string, { key: string; color: string }> = {
  DRAFT: { key: 'pages.enum.draft', color: 'default' },
  PENDING: { key: 'pages.enum.pending', color: 'orange' },
  PUBLISHED: { key: 'pages.enum.published', color: 'green' },
  REJECTED: { key: 'pages.enum.rejected', color: 'red' },
};
const ROLE_LABEL: Record<string, string> = {
  USER: 'pages.col.user',
  SERVICE_PROVIDER: 'pages.col.provider',
  AGENT: 'pages.col.agent',
  ADMIN: 'pages.col.admin',
};

export const MessageList = () => {
  const { readonly } = useLayer();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const me = getStoredUser<{ role: string; regionPath?: string | null; id: string }>();
  const role = me?.role;
  const isAdmin = role === 'ADMIN';
  const isAgent = role === 'AGENT';
  const isSp = role === 'SERVICE_PROVIDER';

  /**
   * 通道真相源 = 当前路由，而非登录者 role。
   *
   * 运营端「代理商视角」是 ADMIN 的视察窗口（菜单走 /agent/*，但登录者 role 仍是 ADMIN）。
   * 若用 role==='AGENT' 判定通道，ADMIN 视察时会走全量通道，权威公告就会混入「业务消息」——
   * 这正是本缺陷的根因。故一律以 pathname 判定：
   *   /agent/messages  → 代理商「业务消息」（kind=business，排除 ANNOUNCEMENT）
   *   /admin/messages  → 总台「通知公告」综合视图（全量，同时承担发布与公告审核职能）
   */
  const isAgentView = pathname.startsWith('/agent/');

  // 原型消息中心：收件箱 / 公告审核（仅总台）/ 发布管理 由胶囊筛选切换
  const [tab, setTab] = useState<string>('inbox');
  const [inbox, setInbox] = useState<any[]>([]);
  const [pending, setPending] = useState<any[]>([]);
  const [mine, setMine] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);

  // 发布表单
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm();

  // 审核抽屉（B 类查看+审核，文档 §9.1 / 消息中心审核流）
  const [auditCurrent, setAuditCurrent] = useState<any>(null);
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditBusy, setAuditBusy] = useState(false);

  // 业务消息「查看详情」抽屉（每条记录均可查看正文与元数据）
  const [detail, setDetail] = useState<any>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  const msgStatusTag = (s: string) => {
    if (s === 'DRAFT') return <StatusTag value="INACTIVE" />;
    return <StatusTag value={s} />;
  };

  /**
   * 收件箱取数。
   *
   * 通道互斥（按路由判定，覆盖 ADMIN 视察代理商窗口）：
   *   /agent/messages → kind=business（非 ANNOUNCEMENT），权威公告归「通知公告」页
   *                     （/agent/notices，取 kind=announcement），两页互不交叉。
   *   /admin/messages → 总台通知公告综合视图，保持全量。
   */
  const loadInbox = async () => {
    setLoading(true);
    try {
      const url = isAgentView ? 'messages?kind=business' : 'messages';
      const { data } = await dataProvider.custom!({ url, method: 'get' });
      const all = Array.isArray(data) ? data : [];
      // 兜底防御：代理商通道再校验一次，杜绝权威公告混入「业务消息」
      const view = isAgentView ? all.filter((m: any) => m.type !== 'ANNOUNCEMENT') : all;
      // 前端二次去重（按主键 id）：即便后端已去重，仍在此兜底，确保每条记录仅渲染一次
      const seen = new Set<string>();
      setInbox(view.filter((m: any) => (seen.has(m.id) ? false : (seen.add(m.id), true))));
    } catch (e: any) {
      antdMessage.error(e?.message || t('pages.toast.loadInboxFailed'));
    } finally {
      setLoading(false);
    }
  };
  const loadAudit = async () => {
    setLoading(true);
    try {
      const { data } = await dataProvider.custom!({ url: 'messages/audit', method: 'get' });
      setPending(Array.isArray(data) ? data : []);
    } catch (e: any) {
      antdMessage.error(e?.message || t('pages.toast.loadReviewQueueFailed'));
    } finally {
      setLoading(false);
    }
  };

  /**
   * 我的发布记录（发布管理页签）。
   * 此前该页签复用「待审队列 messages/audit」（仅 PENDING，且前端还把 PENDING 过滤掉），
   * 导致 AGENT 直发的业务消息（PUBLISHED）与自己的待审公告都看不到 —— 即「发布后记录无新增」。
   * 现改用 /messages/mine：按作者本人查全状态，由状态列区分「待审 / 已发布」。
   */
  const loadMine = async () => {
    setLoading(true);
    try {
      const { data } = await dataProvider.custom!({ url: 'messages/mine', method: 'get' });
      setMine(Array.isArray(data) ? data : []);
    } catch (e: any) {
      antdMessage.error(e?.message || t('pages.toast.loadInboxFailed'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (tab === 'inbox') loadInbox();
    if (tab === 'audit') loadAudit();
    if (tab === 'publish') loadMine();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const getTypeOptions = () => {
    if (isSp) return [{ value: 'NOTICE', label: t(MSG_TYPE.NOTICE) }];
    if (isAgent) return [{ value: 'ANNOUNCEMENT', label: t(MSG_TYPE.ANNOUNCEMENT) }, { value: 'NOTICE', label: t(MSG_TYPE.NOTICE) }];
    return [{ value: 'ANNOUNCEMENT', label: t(MSG_TYPE.ANNOUNCEMENT) }, { value: 'NOTICE', label: t(MSG_TYPE.NOTICE) }];
  };
  // 发布范围：代理商固定辖区；服务商固定指定角色；管理员可选全局/区域
  const scopeOptions = isAdmin
    ? [{ value: 'GLOBAL', label: t(MSG_SCOPE.GLOBAL) }, { value: 'REGION', label: t(MSG_SCOPE.REGION) }]
    : isAgent
      ? [{ value: 'REGION', label: t(MSG_SCOPE.REGION) }]
      : [{ value: 'OWN', label: t(MSG_SCOPE.OWN) }];

  const submit = async () => {
    const v = await form.validateFields();
    setSubmitting(true);
    try {
      await dataProvider.custom!({ url: 'messages', method: 'post', payload: v });
      antdMessage.success(t('pages.toast.msgSubmitted') + (isAgent && v.type === 'ANNOUNCEMENT' ? t('pages.note.waitConsoleReview') : t('pages.btn.andPublish')));
      setDrawerOpen(false);
      form.resetFields();
      // 发布后刷新：发布记录（本人发布）必然更新；若为辖区 REGION 业务消息，业务消息收件箱也可能新增
      loadMine();
      if (tab === 'inbox' || tab === 'publish') loadInbox();
    } catch (e: any) {
      antdMessage.error(e?.message || t('pages.toast.publishFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  const audit = async (id: string, action: 'approve' | 'reject', note?: string) => {
    try {
      await dataProvider.custom!({
        url: `messages/${id}/${action}`,
        method: 'patch',
        payload: action === 'reject' ? { note } : {},
      });
      antdMessage.success(action === 'approve' ? t('pages.enum.approvedPublished') : t('pages.enum.rejected'));
      loadAudit();
    } catch (e: any) {
      antdMessage.error(e?.message || t('pages.toast.actionFailed'));
    }
  };

  const inboxCols = useMemo(
    () => [
      { title: t("pages.col.type"), dataIndex: 'type', width: 110, render: (v: string) => t(MSG_TYPE[v] ?? v) },
      {
        title: t('pages.col.status', '状态'),
        dataIndex: 'status',
        width: 90,
        render: (s: string) => msgStatusTag(s),
      },
      {
        title: t("pages.lbl.scope"),
        dataIndex: 'scope',
        width: 100,
        render: (s: string, r: any) => (s === 'REGION' ? `${t(MSG_SCOPE.REGION)}${r.regionPath ? `(${r.regionPath})` : ''}` : t(MSG_SCOPE[s] ?? s)),
      },
      {
        title: t("pages.col.title"),
        dataIndex: 'title',
        ellipsis: true,
        render: (v: string, r: any) =>
          r.bizType === 'QUALIFICATION' && r.bizId ? (
            <span>
              <Tag color="gold" style={{ marginRight: 6 }}>
                {t('pages.tag.todo', '终审待办')}
              </Tag>
              {v}
            </span>
          ) : (
            v
          ),
      },
      {
        title: t("pages.col.publisher"),
        dataIndex: ['author', 'nickname'],
        width: 120,
        render: (_: any, r: any) => publisherText(r.author, r.authorRole),
      },
      {
        title: t("pages.col.time"),
        dataIndex: 'createdAt',
        width: 160,
        render: (v: string) => new Date(v).toLocaleString('zh-CN'),
      },
      {
        title: t('pages.col.action', '操作'),
        key: 'op',
        width: 150,
        render: (_: any, r: any) => {
          // 入驻终审待办：提供「查看 / 审核」直达业务处理整页（键盘可达）
          if (r.bizType === 'QUALIFICATION' && r.bizId) {
            const to = (mode: string) => navigate(`/admin/qualifications/${r.bizId}?mode=${mode}`);
            const linkStyle = (active: boolean): CSSProperties => ({
              fontSize: 13,
              cursor: active ? 'pointer' : 'not-allowed',
              color: active ? T.accent : T.ink3,
              opacity: active ? 1 : 0.55,
              whiteSpace: 'nowrap',
            });
            const onKey = (fn: () => void) => (e: KeyboardEvent) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fn();
              }
            };
            const reviewActive = !readonly;
            return (
              <div style={{ display: 'flex', gap: 12 }}>
                <span
                  role="button"
                  aria-label={t('common.view', '查看')}
                  tabIndex={0}
                  onClick={() => to('view')}
                  onKeyDown={onKey(() => to('view'))}
                  onMouseEnter={(e) => (e.currentTarget.style.textDecoration = 'underline')}
                  onMouseLeave={(e) => (e.currentTarget.style.textDecoration = 'none')}
                  style={linkStyle(true)}
                >
                  {t('common.view', '查看')}
                </span>
                <span
                  role="button"
                  aria-label={t('common.review', '审核')}
                  tabIndex={reviewActive ? 0 : -1}
                  onClick={reviewActive ? () => to('review') : undefined}
                  onKeyDown={reviewActive ? onKey(() => to('review')) : undefined}
                  onMouseEnter={(e) => reviewActive && (e.currentTarget.style.textDecoration = 'underline')}
                  onMouseLeave={(e) => (e.currentTarget.style.textDecoration = 'none')}
                  style={linkStyle(reviewActive)}
                >
                  {t('common.review', '审核')}
                </span>
              </div>
            );
          }
          return (
            <span
              role="button"
              aria-label={t('common.viewDetail', '查看详情')}
              tabIndex={0}
              onClick={() => {
                setDetail(r);
                setDetailOpen(true);
              }}
              onKeyDown={(e: KeyboardEvent) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setDetail(r);
                  setDetailOpen(true);
                }
              }}
              onMouseEnter={(e) => (e.currentTarget.style.textDecoration = 'underline')}
              onMouseLeave={(e) => (e.currentTarget.style.textDecoration = 'none')}
              style={{ fontSize: 13, cursor: 'pointer', color: T.accent, whiteSpace: 'nowrap' }}
            >
              {t('common.viewDetail', '查看详情')}
            </span>
          );
        },
      },
    ],
    [],
  );

  const auditCols = useMemo(
    () => [
      { title: t("pages.col.type"), dataIndex: 'type', width: 110, render: (t: string) => MSG_TYPE[t] ?? t },
      { title: t("pages.col.title"), dataIndex: 'title', ellipsis: true },
      {
        title: t("pages.col.content"),
        dataIndex: 'content',
        ellipsis: true,
        render: (v: string) => <Text type="secondary">{v}</Text>,
      },
      {
        title: t("pages.col.publishAgent"),
        dataIndex: ['author', 'nickname'],
        width: 120,
        render: (_: any, r: any) => publisherText(r.author, r.authorRole),
      },
      {
        title: t("pages.col.action"),
        key: 'op',
        width: 72,
        render: (_: any, r: any) => (
          <div style={{ display: 'flex', gap: 12 }}>
            <span
              onClick={
                readonly
                  ? undefined
                  : () => {
                      setAuditCurrent(r);
                      setAuditOpen(true);
                    }
              }
              style={{
                fontSize: 13,
                cursor: readonly ? 'not-allowed' : 'pointer',
                color: readonly ? T.ink3 : T.ink2,
                opacity: readonly ? 0.55 : 1,
                whiteSpace: 'nowrap',
              }}
            >
              {t('common.approve')}
            </span>
          </div>
        ),
      },
    ],
    [t, readonly],
  );

  const rows = tab === 'audit' ? pending : inbox;
  // 发布管理页签展示本人发布记录（mine），而非已废弃的待审队列过滤逻辑
  const base = tab === 'publish' ? mine : rows;
  /**
   * 搜索在同一数据源上做本地过滤（标题 + 正文）。
   * 此前 keyword 只被收集、从未参与过滤，搜索框形同虚设；补全后翻页总数随之收敛，
   * 与「共 N 条」、Pager 的 total 保持同一口径（均由 shown 派生）。
   */
  const shown = useMemo(() => {
    const kw = keyword.trim();
    if (!kw) return base;
    return base.filter(
      (r: any) =>
        String(r.title ?? '').includes(kw) || String(r.content ?? '').includes(kw),
    );
  }, [base, keyword]);

  return (
    <>
      <PageHead
        title={isAgentView ? t('menu.agent.messages') : t('menu.admin.messages')}
        sub={
          isAgentView
            ? '一般消息 / 诉求 · 权威公告归「通知公告」，两通道互斥'
            : '收件箱 / 权威公告审核 · 同业务两段合一'
        }
        chip={
          isAgentView
            ? '代理商 · 业务消息'
            : isAdmin
              ? '总台 · 通知公告'
              : '通知公告'
        }
      />

      <FilterBar
        filters={[
          { label: t("pages.lbl.inbox"), value: 'inbox' },
          // 权威公告审核属总台职能：代理商通道（含 ADMIN 视察代理商）不出现该页签
          ...(isAdmin && !isAgentView
            ? [
                {
                  label: `${t('pages.sec.authorityNoticeReview')}${pending.length ? `（${pending.length}）` : ''}`,
                  value: 'audit',
                },
              ]
            : []),
          { label: t("pages.sec.publishManage"), value: 'publish' },
        ]}
        activeFilter={tab}
        onFilterChange={(v) => {
          setTab(v);
          setPage(1);
        }}
        searchable
        searchPlaceholder="搜索消息标题…"
        searchValue={keyword}
        onSearchChange={(v) => {
          setKeyword(v);
          setPage(1);
        }}
        onSearch={setKeyword}
        actions={
          <button
            type="button"
            disabled={readonly}
            onClick={() => setDrawerOpen(true)}
            style={{
              border: `1px solid ${T.accent}`,
              borderRadius: T.rSm,
              padding: '6px 13px',
              background: T.accent,
              color: T.onAccent,
              fontSize: 13,
              fontWeight: 600,
              cursor: readonly ? 'not-allowed' : 'pointer',
              opacity: readonly ? 0.45 : 1,
              minHeight: 0,
              lineHeight: 1.6,
            }}
          >
            ＋ 发布公告
          </button>
        }
      />

      {tab === 'publish' && (
        <div
          style={{
            display: 'flex',
            gap: 10,
            alignItems: 'flex-start',
            padding: '11px 14px',
            borderRadius: T.rMd,
            background: T.accent2Soft,
            color: T.accent2,
            fontSize: 13,
          }}
        >
          <span>
            {isAgent
              ? t('pages.note.publishHintAgent')
              : isSp
                ? t('pages.note.publishHintSp')
                : t('pages.note.publishHintAdmin')}
          </span>
        </div>
      )}

      <Panel
        title={<span>{isAgentView ? t('menu.agent.messages') : t('menu.admin.messages')}</span>}
        hint={
          <>
            共 <b style={{ color: T.accent }}>{shown.length}</b> 条 ·{' '}
            {isAgentView ? '仅业务消息（已排除权威公告）' : '数据隔离由后端强制'}
          </>
        }
      >
        {tab === 'audit' ? (
          <DataTable<any>
            rowKey="id"
            loading={loading}
            dataSource={shown.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)}
            scroll={{ x: 900 }}
            locale={{ emptyText: <EmptyState description={t("pages.empty.noPendingNotice")} /> }}
            columns={auditCols}
          />
        ) : (
          <DataTable<any>
            rowKey="id"
            loading={loading}
            dataSource={shown.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)}
            scroll={{ x: 900 }}
            columns={inboxCols}
          />
        )}
        <Pager total={shown.length} current={page} pageSize={PAGE_SIZE} onChange={setPage} />
      </Panel>

      {/* 发布公告（原型 .modal）：表单置于弹窗体内，提交按钮在弹窗底部操作组 */}
      <ReviewModal
        open={drawerOpen}
        tag="公告"
        title={t("pages.btn.publishMsg")}
        readonly={readonly}
        loading={submitting}
        approveText={t('common.submit')}
        onApprove={submit}
        onClose={() => setDrawerOpen(false)}
      >
        <Form
          form={form}
          layout="vertical"
          style={{ marginTop: 14 }}
          initialValues={{
            type: isSp ? 'NOTICE' : 'ANNOUNCEMENT',
            scope: isAdmin ? 'GLOBAL' : isAgent ? 'REGION' : 'OWN',
          }}
        >
          <Form.Item name="type" label={t("pages.field.msgType")} rules={[{ required: true }]} style={{ marginBottom: 12 }}>
            <Select options={getTypeOptions()} />
          </Form.Item>
          <Form.Item name="scope" label={t("pages.field.publishScope")} rules={[{ required: true }]} style={{ marginBottom: 12 }}>
            <Select options={scopeOptions} disabled={!isAdmin} />
          </Form.Item>
          {isAdmin && (
            <Form.Item noStyle shouldUpdate={(p: any, c: any) => p.scope !== c.scope}>
              {({ getFieldValue }) =>
                getFieldValue('scope') === 'REGION' ? (
                  <Form.Item
                    name="regionPath"
                    label={t("pages.col.regionPath")}
                    tooltip={t("pages.ph.regionAllHint")}
                    style={{ marginBottom: 12 }}
                  >
                    <Input placeholder={t("pages.ph.regionPathHint")} />
                  </Form.Item>
                ) : null
              }
            </Form.Item>
          )}
          {!isAdmin && !isAgent && (
            <Form.Item
              name="targetRole"
              label={t("pages.field.receiveRole")}
              rules={[{ required: true, message: '请选择接收角色' }]}
              style={{ marginBottom: 12 }}
            >
              <Select
                options={[
                  { value: 'USER', label: t(ROLE_LABEL.USER) },
                  { value: 'AGENT', label: t(ROLE_LABEL.AGENT) },
                  { value: 'ADMIN', label: t(ROLE_LABEL.ADMIN) },
                ]}
              />
            </Form.Item>
          )}
          <Form.Item name="title" label={t("pages.col.title")} rules={[{ required: true, message: '请输入标题' }]} style={{ marginBottom: 12 }}>
            <Input maxLength={120} placeholder={t("pages.field.msgTitle")} />
          </Form.Item>
          <Form.Item
            name="content"
            label={t("pages.col.content")}
            rules={[{ required: true, message: t('pages.msg.plsInputContent') }]}
            style={{ marginBottom: 0 }}
          >
            <LongTextArea rows={6} maxLength={4000} placeholder={t("pages.field.msgContent")} aiScene="message" />
          </Form.Item>
        </Form>
      </ReviewModal>

      <ReviewModal
        open={auditOpen}
        tag="公告"
        title={
          auditCurrent
            ? `${t('pages.sec.authorityNoticeReview')} · ${auditCurrent.title}`
            : t('pages.sec.authorityNoticeReview')
        }
        readonly={readonly}
        loading={auditBusy}
        opinion
        opinionRequired
        approveText={t("pages.btn.approvePublish")}
        onApprove={async () => {
          if (!auditCurrent) return;
          setAuditBusy(true);
          try {
            await audit(auditCurrent.id, 'approve');
            setAuditOpen(false);
          } finally {
            setAuditBusy(false);
          }
        }}
        onReject={async (reason: string) => {
          if (!auditCurrent) return;
          setAuditBusy(true);
          try {
            await audit(auditCurrent.id, 'reject', reason);
            setAuditOpen(false);
          } finally {
            setAuditBusy(false);
          }
        }}
        onClose={() => setAuditOpen(false)}
        fields={
          auditCurrent
            ? [
                { label: t("pages.col.type"), value: t(MSG_TYPE[auditCurrent.type] ?? auditCurrent.type) },
                { label: t("pages.col.title"), value: auditCurrent.title },
                {
                  label: t("pages.col.content"),
                  value: auditCurrent.content || '—',
                },
                {
                  label: t("pages.col.publishAgent"),
                  value: publisherText(auditCurrent.author, auditCurrent.authorRole),
                },
                {
                  label: t("pages.col.status"),
                  value: msgStatusTag(auditCurrent.status),
                },
                {
                  label: t("pages.col.time"),
                  value: auditCurrent.createdAt
                    ? new Date(auditCurrent.createdAt).toLocaleString('zh-CN', { hour12: false })
                    : '—',
                },
              ]
            : []
        }
      />

      {/* 业务消息「查看详情」：每条收件箱记录均可点开查看正文与元数据 */}
      <Drawer
        title={detail?.title || t('common.viewDetail', '查看详情')}
        open={detailOpen}
        width={520}
        onClose={() => setDetailOpen(false)}
      >
        {detail && (
          <Descriptions column={1} bordered size="small" styles={{ label: { width: 96 } }}>
            <Descriptions.Item label={t("pages.col.type")}>
              {t(MSG_TYPE[detail.type] ?? detail.type ?? '—')}
            </Descriptions.Item>
            <Descriptions.Item label={t("pages.col.status", '状态')}>
              {msgStatusTag(detail.status)}
            </Descriptions.Item>
            <Descriptions.Item label={t("pages.lbl.scope")}>
              {detail.scope === 'REGION'
                ? `${t(MSG_SCOPE.REGION)}${detail.regionPath ? `（${detail.regionPath}）` : ''}`
                : t(MSG_SCOPE[detail.scope] ?? detail.scope)}
            </Descriptions.Item>
            {detail.scope === 'OWN' && detail.targetRole ? (
              <Descriptions.Item label={t("pages.field.receiveRole")}>
                {t(ROLE_LABEL[detail.targetRole] ?? detail.targetRole)}
              </Descriptions.Item>
            ) : null}
            <Descriptions.Item label={t("pages.col.publisher")}>
              {publisherText(detail.author, detail.authorRole)}
            </Descriptions.Item>
            <Descriptions.Item label={t("pages.col.time")}>
              {detail.createdAt ? new Date(detail.createdAt).toLocaleString('zh-CN', { hour12: false }) : '—'}
            </Descriptions.Item>
            <Descriptions.Item label={t("pages.col.content")}>
              {detail.content || '—'}
            </Descriptions.Item>
          </Descriptions>
        )}
      </Drawer>
    </>
  );
};
