import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { API_URL, authHeaders } from '../../utility';
import { useLayer } from '../../providers/layerContext';
import {
  C,
  EmptyRow,
  FeedbackBar,
  PageHeader,
  SectionCard,
  TableShell,
  Td,
  Th,
  btnGhost,
  errText,
  fmtDateTime,
  inputStyle,
  useWcT,
  type MyShareView,
  type ShareFieldOption,
  type UserSearchView,
  usedCircleFieldKeys,
} from './socialCircleParts';

/**
 * 运营端（用户视角）·「社交圈名单共享」详情页（Feature A：代客制作）
 *
 * 2026-10-23 由 UserShareCircleModal 弹窗改为独立页面，设计基准 = 设计稿
 * （截图_20261023214310.png）：页头标题 + 返回；「检索服务商」卡片（输入框 + 字段下拉
 * 「已选 x / y 项」+ 金色「添加共享」+ 提示语）；「共享列表」表格
 * （序号 / 社交圈名称[蓝] / 接收方[绿] / 共享时间 / 操作=取消共享[红]）。
 *
 * 与 web 端 `apps/web/src/user/ShareCirclePage.tsx` 同源镜像：
 *  - 检索服务商（search-users?role=SERVICE_PROVIDER）；字段勾选（隐私保护，默认全选）；
 *  - 添加共享（POST :id/shares）；共享列表 = shares/mine（跨圈全局，含圈子名称）；
 *  - 取消共享（DELETE :id/shares/:shareId）。
 *
 * 运营端约定（与 web 差异）：
 *  - 全内联样式，无 CSS hover → hover / focus 态由 React state 驱动；
 *  - subject 透传：GET/DELETE 走查询串、POST 走 body（与 UserShareCircleModal 同口径）；
 *  - readonly 闸门：ADMIN 监督窗口默认只读，隐藏「添加共享 / 取消共享」写操作；
 *  - i18n 走 useWcT（web-common 命名空间 + defaultValue 兜底）。
 */

/* 设计稿专有色（截图_20261023214310.png 像素采样） */
const GOLD = '#ffcd0a';
const GOLD_HOVER = '#f0c400';
const GOLD_DISABLED = '#f7e49b';
const LINK_BLUE = '#047ae9';
const RECV_GREEN = '#04a600';
const REVOKE_RED = '#ff0000';

export default function UserShareCirclePage() {
  const tt = useWcT();
  const navigate = useNavigate();
  const { id: circleId = '' } = useParams<{ id: string }>();
  const { objectScope, isOwnView, readonly } = useLayer();
  const subject = isOwnView ? undefined : objectScope?.id;
  const canWrite = isOwnView || !readonly;
  const subjQ = subject ? `?subject=${encodeURIComponent(subject)}` : '';
  const subjBody = subject ? { subject } : {};

  const [circleName, setCircleName] = useState('');
  const [shares, setShares] = useState<MyShareView[]>([]);
  const [fieldOptions, setFieldOptions] = useState<ShareFieldOption[]>([]);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<UserSearchView[]>([]);
  const [searching, setSearching] = useState(false);
  const [selectedTargetId, setSelectedTargetId] = useState('');
  const [selectedFieldKeys, setSelectedFieldKeys] = useState<Set<string>>(new Set());
  const [fieldDropOpen, setFieldDropOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 运营端无 CSS hover：按钮 / 结果行 / 字段行的 hover 与聚焦态由 state 驱动
  const [hoverAdd, setHoverAdd] = useState(false);
  const [hoverBack, setHoverBack] = useState(false);
  const [hoverRow, setHoverRow] = useState('');
  const [hoverField, setHoverField] = useState('');
  const [hoverRevoke, setHoverRevoke] = useState('');

  /** 上下文圈子详情（字段下拉数据源；圈子不存在时给出明确错误） */
  const loadCircle = useCallback(async () => {
    try {
      const res = await fetch(`${API_URL}/social-circles/${circleId}${subjQ}`, { headers: authHeaders() });
      if (!res.ok) {
        setError(tt('circle.sharePage.loadFailed', '加载共享列表失败'));
        return;
      }
      const d = await res.json();
      setCircleName(d?.circle?.name ?? '');
      const members = Array.isArray(d?.members) ? d.members : [];
      const collectDefs = Array.isArray(d?.circle?.collectFieldDefs) ? d.circle.collectFieldDefs : [];
      const opts = usedCircleFieldKeys(members, collectDefs);
      setFieldOptions(opts);
      setSelectedFieldKeys(new Set(opts.map((o) => o.key)));
    } catch {
      /* 详情失败不阻断页面，字段清单为空时前端会提示 */
    }
  }, [circleId, subjQ, tt]);

  /** 我发起的全部有效共享（跨圈全局列表） */
  const loadMine = useCallback(async () => {
    try {
      const res = await fetch(`${API_URL}/social-circles/shares/mine${subjQ}`, { headers: authHeaders() });
      if (!res.ok) return;
      const d = await res.json();
      setShares(Array.isArray(d) ? d : []);
    } catch {
      /* 共享清单失败不阻断页面 */
    }
  }, [subjQ]);

  useEffect(() => {
    void loadCircle();
    void loadMine();
  }, [loadCircle, loadMine]);

  const doSearch = useCallback(
    async (term: string) => {
      const v = term.trim();
      if (!v) {
        setResults([]);
        return;
      }
      setSearching(true);
      try {
        const res = await fetch(
          `${API_URL}/social-circles/search-users?q=${encodeURIComponent(v)}&role=SERVICE_PROVIDER${subject ? `&subject=${encodeURIComponent(subject)}` : ''}`,
          { headers: authHeaders() },
        );
        if (!res.ok) {
          setResults([]);
          return;
        }
        const d = await res.json();
        setResults(Array.isArray(d) ? d : []);
      } catch {
        setResults([]);
      } finally {
        setSearching(false);
      }
    },
    [subject],
  );

  const onQueryChange = (v: string) => {
    setQuery(v);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => void doSearch(v), 300);
  };

  const toggleField = (key: string) =>
    setSelectedFieldKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const addShare = async () => {
    if (!selectedTargetId) {
      setError(tt('circle.sharePage.selectTarget', '请先选择要共享的服务商'));
      return;
    }
    if (selectedFieldKeys.size === 0) {
      setError(tt('circle.sharePage.emptyFields', '请至少勾选 1 个可共享字段'));
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await fetch(`${API_URL}/social-circles/${circleId}/shares${subjQ}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ shareKind: 'PROVIDER', targetId: selectedTargetId, fieldKeys: [...selectedFieldKeys], ...subjBody }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { body: payload });
      setNotice(tt('circle.sharePage.sharedOk', '已添加共享，服务商将基于名单代制作专属请柬'));
      setSelectedTargetId('');
      setQuery('');
      setResults([]);
      await loadMine();
    } catch (e) {
      setError(errText(e, tt('circle.sharePage.failed', '操作失败，请稍后重试')));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (shareId: string) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await fetch(`${API_URL}/social-circles/${circleId}/shares/${shareId}${subjQ}`, { method: 'DELETE', headers: authHeaders() });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { body: await res.json().catch(() => ({})) });
      setNotice(tt('circle.sharePage.revokedOk', '已取消共享'));
      await loadMine();
    } catch (e) {
      setError(errText(e, tt('circle.sharePage.failed', '操作失败，请稍后重试')));
    } finally {
      setBusy(false);
    }
  };

  const selectedTarget = results.find((r) => r.id === selectedTargetId) ?? null;
  const picked = selectedFieldKeys.size;
  const total = fieldOptions.length;
  const addDisabled = busy || !canWrite || fieldOptions.length === 0;

  const rowBase: React.CSSProperties = {
    display: 'flex',
    width: '100%',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    border: 'none',
    background: 'transparent',
    padding: '8px 10px',
    textAlign: 'left',
    fontSize: 13,
    cursor: 'pointer',
  };

  return (
    <div data-testid="share-page">
      <PageHeader
        title={tt('circle.sharePage.title', '社交圈名单共享')}
        subtitle={tt('circle.sharePage.subtitle', '将本社交圈名单共享给服务商，由服务商基于名单代制作专属请柬。共享来源将归属为你，服务商仅可读、不可编辑或克隆。')}
        actions={
          <button
            type="button"
            data-testid="share-back"
            onClick={() => navigate('/user/social-circles')}
            onMouseEnter={() => setHoverBack(true)}
            onMouseLeave={() => setHoverBack(false)}
            onFocus={() => setHoverBack(true)}
            onBlur={() => setHoverBack(false)}
            style={{ ...btnGhost, background: hoverBack ? C.lineSoft : '#fff' }}
          >
            {tt('circle.sharePage.back', '返回')}
          </button>
        }
      />

      {error && <FeedbackBar tone="error">{error}</FeedbackBar>}
      {notice && <FeedbackBar tone="ok">{notice}</FeedbackBar>}

      {/* 检索服务商 */}
      <SectionCard title={tt('circle.sharePage.searchTitle', '检索服务商')}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 8 }}>
          <input
            data-testid="share-search-input"
            style={{ ...inputStyle, flex: '1 1 220px', maxWidth: 360 }}
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder={tt('circle.sharePage.searchPlaceholder', '输入服务商 ID / 姓名 / 昵称 / 手机号')}
          />
          {/* 共享字段下拉（隐私保护）：默认全选本圈已使用字段 */}
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              data-testid="share-field-toggle"
              onClick={() => setFieldDropOpen((v) => !v)}
              disabled={fieldOptions.length === 0}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                borderRadius: 4,
                border: `1px solid ${C.line}`,
                background: '#fff',
                padding: '6px 10px',
                fontSize: 13,
                color: C.ink2,
                cursor: fieldOptions.length === 0 ? 'not-allowed' : 'pointer',
                opacity: fieldOptions.length === 0 ? 0.5 : 1,
              }}
            >
              <span>{tt('circle.sharePage.fieldSelect', '请选择可共享字段')}</span>
              <span style={{ color: C.ink4 }}>
                {tt('circle.sharePage.fieldSelected', '已选 {{picked}} / {{total}} 项').replace('{{picked}}', String(picked)).replace('{{total}}', String(total))}
              </span>
              <span style={{ fontSize: 10, color: C.ink4 }}>▾</span>
            </button>
            {fieldDropOpen && (
              <>
                <div style={{ position: 'fixed', inset: 0, zIndex: 10 }} onClick={() => setFieldDropOpen(false)} />
                <div
                  data-testid="share-field-panel"
                  style={{
                    position: 'absolute',
                    right: 0,
                    zIndex: 20,
                    marginTop: 4,
                    width: 208,
                    maxHeight: 240,
                    overflowY: 'auto',
                    borderRadius: 4,
                    border: `1px solid ${C.line}`,
                    background: '#fff',
                    boxShadow: '0 4px 12px rgba(0,0,0,.08)',
                    padding: '4px 0',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: `1px solid ${C.lineSoft}`, padding: '4px 10px 6px', fontSize: 12 }}>
                    <button
                      type="button"
                      data-testid="share-field-all"
                      onClick={() => setSelectedFieldKeys(new Set(fieldOptions.map((o) => o.key)))}
                      style={{ border: 'none', background: 'transparent', padding: 0, fontSize: 12, color: '#0074c2', cursor: 'pointer' }}
                    >
                      {tt('circle.sharePage.fieldAll', '全选')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedFieldKeys(new Set())}
                      style={{ border: 'none', background: 'transparent', padding: 0, fontSize: 12, color: C.ink3, cursor: 'pointer' }}
                    >
                      {tt('circle.sharePage.fieldClear', '清空')}
                    </button>
                  </div>
                  {fieldOptions.map((o) => (
                    <label
                      key={o.key}
                      onMouseEnter={() => setHoverField(o.key)}
                      onMouseLeave={() => setHoverField('')}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '6px 10px',
                        fontSize: 13,
                        color: C.ink2,
                        cursor: 'pointer',
                        background: hoverField === o.key ? C.lineSoft : 'transparent',
                      }}
                    >
                      <input
                        data-testid={`share-field-${o.key}`}
                        type="checkbox"
                        checked={selectedFieldKeys.has(o.key)}
                        onChange={() => toggleField(o.key)}
                        style={{ cursor: 'pointer', accentColor: '#0074c2' }}
                      />
                      {o.label}
                    </label>
                  ))}
                </div>
              </>
            )}
          </div>
          <button
            type="button"
            data-testid="share-add"
            disabled={addDisabled}
            onClick={() => void addShare()}
            onMouseEnter={() => setHoverAdd(true)}
            onMouseLeave={() => setHoverAdd(false)}
            onFocus={() => setHoverAdd(true)}
            onBlur={() => setHoverAdd(false)}
            style={{
              borderRadius: 4,
              border: 'none',
              background: addDisabled ? GOLD_DISABLED : hoverAdd ? GOLD_HOVER : GOLD,
              color: '#1f2937',
              padding: '6px 16px',
              fontSize: 14,
              fontWeight: 500,
              cursor: addDisabled ? 'not-allowed' : 'pointer',
              opacity: addDisabled ? 0.7 : 1,
            }}
          >
            {tt('circle.sharePage.addShare', '添加共享')}
          </button>
        </div>
        <p style={{ margin: '8px 0 0', fontSize: 12, color: C.ink4, lineHeight: 1.6 }}>
          {tt('circle.sharePage.searchHint', '支持 ID / 姓名 / 昵称 / 手机号；仅显示已通过入驻审核的服务商')}
          {fieldOptions.length === 0 ? ` · ${tt('circle.sharePage.noFields', '本社交圈暂无可共享字段（成员资料为空）')}` : ''}
          {circleName ? ` · ${tt('circle.sharePage.circleHint', '当前社交圈：{{name}}').replace('{{name}}', circleName)}` : ''}
        </p>

        {searching && <p style={{ margin: '8px 0 0', fontSize: 12, color: C.ink4 }}>{tt('circle.sharePage.searching', '搜索中...')}</p>}
        {!searching && results.length > 0 && (
          <ul style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, maxHeight: 176, overflowY: 'auto', border: `1px solid ${C.line}`, borderRadius: 4 }}>
            {results.map((r) => {
              const active = r.id === selectedTargetId;
              const approved = r.providerStatus === 'APPROVED';
              return (
                <li key={r.id}>
                  <button
                    type="button"
                    data-testid={`share-result-${r.id}`}
                    disabled={!approved}
                    onClick={() => setSelectedTargetId(r.id)}
                    onMouseEnter={() => setHoverRow(r.id)}
                    onMouseLeave={() => setHoverRow('')}
                    onFocus={() => setHoverRow(r.id)}
                    onBlur={() => setHoverRow('')}
                    style={{
                      ...rowBase,
                      background: active ? C.infoBg : hoverRow === r.id ? C.lineSoft : 'transparent',
                      cursor: approved ? 'pointer' : 'not-allowed',
                      opacity: approved ? 1 : 0.5,
                      color: C.ink1,
                    }}
                  >
                    <span style={{ minWidth: 0 }}>
                      <span style={{ display: 'block', fontSize: 13, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {r.realName || r.nickname || r.id}
                      </span>
                      <span style={{ display: 'block', fontSize: 12, color: C.ink3 }}>
                        {r.phoneMasked || ''}
                        {!approved ? ` · ${tt('circle.sharePage.notApproved', '未通过审核')}` : ''}
                      </span>
                    </span>
                    {active && <span style={{ color: '#0074c2', flexShrink: 0 }}>✓</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {!searching && query.trim() && results.length === 0 && (
          <p style={{ margin: '8px 0 0', fontSize: 12, color: C.ink4 }}>{tt('circle.sharePage.searchEmpty', '未找到匹配的服务商')}</p>
        )}

        {selectedTarget && (
          <div style={{ marginTop: 10, background: C.box, borderRadius: 4, padding: '8px 10px', fontSize: 12, color: C.ink2 }}>
            {tt('circle.sharePage.selected', '已选服务商')}：
            <span style={{ fontWeight: 500, color: C.ink1 }}>{selectedTarget.realName || selectedTarget.nickname}</span>
          </div>
        )}
      </SectionCard>

      {/* 共享列表（我发起的全部有效共享，跨圈） */}
      <SectionCard title={`${tt('circle.sharePage.listTitle', '共享列表')}（${shares.length}）`}>
        <TableShell
          head={
            <tr>
              <Th style={{ width: 56 }}>{tt('circle.sharePage.colNo', '序号')}</Th>
              <Th>{tt('circle.sharePage.colCircle', '社交圈名称')}</Th>
              <Th>{tt('circle.sharePage.colTarget', '接收方')}</Th>
              <Th>{tt('circle.sharePage.colSharedAt', '共享时间')}</Th>
              <Th style={{ width: 96 }}>{tt('circle.sharePage.colActions', '操作')}</Th>
            </tr>
          }
        >
          {shares.length === 0 ? (
            <EmptyRow colSpan={5} text={tt('circle.sharePage.empty', '还没有共享记录，共享后服务商可基于名单代制作专属请柬')} />
          ) : (
            shares.map((s, i) => (
              <tr key={s.id}>
                <Td style={{ color: C.ink3 }}>{i + 1}</Td>
                <Td>
                  {/* 站内导航（禁 <a href> 整页跳转：subject 是 scopeStore 内存态，刷新即丢） */}
                  <button
                    type="button"
                    data-testid={`share-circle-link-${s.id}`}
                    onClick={() => navigate(`/user/social-circles/${s.circleId}`)}
                    style={{ border: 'none', background: 'transparent', padding: 0, fontSize: 13, color: LINK_BLUE, cursor: 'pointer', textAlign: 'left' }}
                  >
                    {s.circleName || s.circleId}
                  </button>
                </Td>
                <Td>
                  <span style={{ color: RECV_GREEN, fontWeight: 500 }}>{s.targetName || s.targetId}</span>
                  <span style={{ marginLeft: 8, fontSize: 12, color: C.ink4 }}>
                    {tt('circle.share.fieldCount', '已共享 {{count}} 个字段').replace('{{count}}', String(s.fieldKeys?.length ?? 0))}
                  </span>
                </Td>
                <Td style={{ color: C.ink3 }}>{fmtDateTime(s.sharedAt)}</Td>
                <Td>
                  {canWrite && (
                    <button
                      type="button"
                      data-testid={`share-revoke-${s.id}`}
                      disabled={busy}
                      onClick={() => void revoke(s.id)}
                      onMouseEnter={() => setHoverRevoke(s.id)}
                      onMouseLeave={() => setHoverRevoke('')}
                      onFocus={() => setHoverRevoke(s.id)}
                      onBlur={() => setHoverRevoke('')}
                      style={{
                        ...btnGhost,
                        border: `1px solid ${REVOKE_RED}`,
                        background: hoverRevoke === s.id ? '#fff1f1' : '#fff',
                        color: REVOKE_RED,
                        padding: '4px 10px',
                        fontSize: 13,
                        opacity: busy ? 0.6 : 1,
                      }}
                    >
                      {tt('circle.sharePage.revoke', '取消共享')}
                    </button>
                  )}
                </Td>
              </tr>
            ))
          )}
        </TableShell>
      </SectionCard>
    </div>
  );
}
