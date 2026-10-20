/**
 * 运营端（用户 / 服务商视角）· 回收站
 * 基准 = web 端 `apps/web/src/user/Recycle.tsx`（信息架构一一对应，视觉换运营端内联样式体系）。
 * 规则：软删即入站；站内可恢复；站内才可彻底删除（与管理总台回收站同口径）。
 * 注意：软删的圈在 `GET /social-circles/:id` 会 404，本页只依赖 `recycle-bin` 一个端点。
 * 作用域：subject 透传（ADMIN 视察他人时 GET 带 ?subject=、写操作展开进 body）+ readonly 闸门。
 */
import { useCallback, useEffect, useState } from 'react';
import { API_URL, authHeaders } from '../../utility';
import { useLayer } from '../../providers/layerContext';
import {
  C,
  CircleTypeBadge,
  EmptyRow,
  FeedbackBar,
  MemberStatusBadge,
  Modal,
  PageHeader,
  SectionCard,
  TableShell,
  Td,
  Th,
  VisibilityBadge,
  btnGhost,
  btnPrimary,
  errText,
  fmtDateTime,
  useWcT,
  type MemberView,
} from './socialCircleParts';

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

export default function UserRecycle() {
  const tt = useWcT();
  const { objectScope, isOwnView, readonly } = useLayer();
  const subject = isOwnView ? undefined : objectScope?.id;
  const canWrite = isOwnView || !readonly;
  const q = subject ? `?subject=${encodeURIComponent(subject)}` : '';

  const [items, setItems] = useState<RecycleCircleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState('');
  const [membersOf, setMembersOf] = useState<RecycleCircleItem | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`${API_URL}/social-circles/recycle-bin${q}`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json();
      setItems(Array.isArray(d?.items) ? d.items : []);
    } catch (e) {
      setError(errText(e, tt('circle.loadFailed', '加载社交圈失败')));
    } finally {
      setLoading(false);
    }
  }, [q, tt]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 站内写操作：restore（POST，HttpCode 200）/ permanent（DELETE）；
   *  subject 一律展开进 body（照 UserSocialCircleDetail.tsx 的 api() helper 惯例） */
  const act = useCallback(
    async (id: string, path: 'restore' | 'permanent', method: 'POST' | 'DELETE', okMsg: string) => {
      setBusyId(id);
      setError('');
      setNotice('');
      try {
        const res = await fetch(`${API_URL}/social-circles/${id}/${path}${q}`, {
          method,
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: subject ? JSON.stringify({ subject }) : undefined,
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { body: payload });
        setMembersOf((cur) => (cur && cur.id === id ? null : cur));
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

  return (
    <div>
      <PageHeader
        title={tt('circle.recycle.title', '回收站')}
        subtitle={tt('circle.recycle.desc', '已删除的社交圈会在此保留，可恢复或彻底删除；删除后成员名单一并隐藏，恢复后随之回归。')}
      />

      <p style={{ margin: '0 0 12px', fontSize: 12, color: C.ink4 }}>
        {tt('circle.recycle.scope', '仅你本人（或你所代客的客户）可见此处内容，其他成员不会看到已删除的社交圈。')}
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
        {tt('circle.recycle.purgeWarn', '彻底删除将永久清除该社交圈及其全部成员名单，不可恢复。')}
      </p>

      {error && <FeedbackBar tone="error">{error}</FeedbackBar>}
      {notice && <FeedbackBar tone="ok">{notice}</FeedbackBar>}
      {readonly && !isOwnView && <FeedbackBar tone="warn">{tt('circle.readonlyHint', '当前为只读监督视角，写操作已禁用')}</FeedbackBar>}

      <SectionCard title={tt('circle.recycle.deletedTitle', '已删除的社交圈')}>
        {loading ? (
          <div style={{ padding: '64px 0', textAlign: 'center', color: C.ink4, fontSize: 13 }}>{tt('common.loading', '加载中...')}</div>
        ) : (
          <>
            <TableShell
              head={
                <tr>
                  <Th style={{ width: 32 }}>#</Th>
                  <Th>{tt('circle.col.name', '名称')}</Th>
                  <Th>{tt('circle.recycle.col.members', '成员数')}</Th>
                  <Th>{tt('circle.recycle.col.deletedAt', '删除时间')}</Th>
                  <Th>{tt('circle.col.actions', '操作')}</Th>
                </tr>
              }
            >
              {items.length === 0 ? (
                <EmptyRow colSpan={5} text={tt('circle.recycle.empty', '回收站是空的')} />
              ) : (
                items.map((c, i) => (
                  <tr key={c.id}>
                    <Td style={{ color: C.ink4 }}>{i + 1}</Td>
                    <Td>
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                        <span style={{ color: C.ink1 }}>{c.name}</span>
                        <CircleTypeBadge type={c.type} />
                        <VisibilityBadge visibility={c.visibility} />
                        {c.archivedAt && <span style={{ fontSize: 12, color: C.ink4 }}>{tt('circle.archivedOk', '已归档')}</span>}
                      </div>
                    </Td>
                    <Td>{c.memberCount}</Td>
                    <Td style={{ color: C.ink4 }}>{fmtDateTime(c.deletedAt)}</Td>
                    <Td>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        <button type="button" style={btnGhost} onClick={() => setMembersOf(c)}>
                          {tt('circle.recycle.viewMembers', '查看名单')}
                        </button>
                        <button
                          type="button"
                          style={btnPrimary}
                          disabled={!canWrite || busyId === c.id}
                          onClick={() => {
                            if (!window.confirm(tt('circle.recycle.confirmRestore', '确认恢复社交圈「{{name}}」？恢复后将重新出现在「我的社交圈」列表中，成员名单一并回归。', { name: c.name }))) return;
                            void act(c.id, 'restore', 'POST', tt('circle.recycle.restored', '已恢复'));
                          }}
                        >
                          {tt('circle.recycle.action.restore', '恢复')}
                        </button>
                        <button
                          type="button"
                          style={{ ...btnGhost, color: C.err, borderColor: '#fecaca' }}
                          disabled={!canWrite || busyId === c.id}
                          onClick={() => {
                            if (!window.confirm(tt('circle.recycle.confirmPurge', '确认彻底删除社交圈「{{name}}」？此操作将永久清除该社交圈及全部成员名单，无法恢复。', { name: c.name }))) return;
                            void act(c.id, 'permanent', 'DELETE', tt('circle.recycle.purged', '已彻底删除'));
                          }}
                        >
                          {tt('circle.recycle.action.purge', '彻底删除')}
                        </button>
                      </div>
                    </Td>
                  </tr>
                ))
              )}
            </TableShell>
            {items.length === 0 && (
              <p style={{ margin: '12px 0 0', fontSize: 12, color: C.ink4 }}>
                {tt('circle.recycle.emptyHint', '删除的社交圈会先进入回收站，可随时恢复或彻底删除。')}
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
            {membersOf.members.length === 0 ? (
              <EmptyRow colSpan={6} text={tt('circle.empty.members', '圈内还没有成员')} />
            ) : (
              membersOf.members.map((m, i) => (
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
    </div>
  );
}
