/**
 * ShareCirclePage — 「社交圈名单共享」详情页（Feature A：代客制作，2026-10-23 由弹窗改为页面）
 *
 * 路由：/user/social-circles/:circleId/share（自「我的社交圈」列表圈主行「共享」按钮进入）。
 * 设计基准：运营端设计稿（截图_20261023214310.png）——页头标题 + 返回、检索服务商卡片
 *（输入框 + 字段下拉「已选 x / y 项」+ 添加共享按钮 + 提示语）、共享列表表格
 *（序号 / 社交圈名称 / 接收方 / 共享时间 / 操作=取消共享）。
 *
 * 能力（与旧 ShareCircleModal 逐条对齐）：
 *  - 检索服务商（GET /api/social-circles/search-users?q=&role=SERVICE_PROVIDER），支持 ID / 姓名 / 昵称 / 手机号；
 *  - 勾选要共享的字段（隐私保护，默认全选本圈已使用字段）；
 *  - 添加共享（POST /api/social-circles/:circleId/shares { shareKind:'PROVIDER', targetId, fieldKeys }）；
 *  - 共享列表 = 我发起的全部有效共享（GET /api/social-circles/shares/mine，跨圈含圈子名称），可随时取消。
 * 归属：ownerId = 发起用户，服务商非 owner → 服务端 mustOwn 天然禁编辑 / 克隆。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { authFetch, ApiError } from '@/api/client';
import {
  EmptyRow,
  FeedbackBar,
  GhostButton,
  PageHeader,
  PrimaryButton,
  SectionCard,
  TableShell,
  Td,
  Th,
  errText,
  fmtDateTime,
  type MyShareView,
  type ShareFieldOption,
  type UserSearchView,
  usedCircleFieldKeys,
} from './socialCircleParts';

const INPUT = 'w-full rounded border border-gray-300 px-2.5 py-1.5 text-sm focus:border-[#0089e6] focus:outline-none';
const ACCENT = '#0089e6';

export default function ShareCirclePage() {
  const { t } = useTranslation(['common']);
  const navigate = useNavigate();
  const { circleId = '' } = useParams<{ circleId: string }>();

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

  /** 上下文圈子详情（字段下拉数据源；圈子不存在时给出明确错误） */
  const loadCircle = useCallback(async () => {
    try {
      const res = await authFetch(`/api/social-circles/${circleId}`);
      if (!res.ok) {
        setError(t('common:userCenter.circle.sharePage.loadFailed', { defaultValue: '加载共享列表失败' }));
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
  }, [circleId, t]);

  /** 我发起的全部有效共享（跨圈全局列表） */
  const loadMine = useCallback(async () => {
    try {
      const res = await authFetch('/api/social-circles/shares/mine');
      if (!res.ok) return;
      const d = await res.json();
      setShares(Array.isArray(d) ? d : []);
    } catch {
      /* 共享清单失败不阻断页面 */
    }
  }, []);

  useEffect(() => {
    void loadCircle();
    void loadMine();
  }, [loadCircle, loadMine]);

  const doSearch = useCallback(async (term: string) => {
    const q = term.trim();
    if (!q) {
      setResults([]);
      return;
    }
    setSearching(true);
    try {
      const res = await authFetch(`/api/social-circles/search-users?q=${encodeURIComponent(q)}&role=SERVICE_PROVIDER`);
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
  }, []);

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

  const allFieldsSelected = fieldOptions.length > 0 && fieldOptions.every((o) => selectedFieldKeys.has(o.key));

  const addShare = async () => {
    if (!selectedTargetId) {
      setError(t('common:userCenter.circle.sharePage.selectTarget', { defaultValue: '请先选择要共享的服务商' }));
      return;
    }
    if (selectedFieldKeys.size === 0) {
      setError(t('common:userCenter.circle.sharePage.emptyFields', { defaultValue: '请至少勾选 1 个可共享字段' }));
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await authFetch(`/api/social-circles/${circleId}/shares`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shareKind: 'PROVIDER',
          targetId: selectedTargetId,
          fieldKeys: [...selectedFieldKeys],
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`, undefined, payload);
      setNotice(t('common:userCenter.circle.sharePage.sharedOk', { defaultValue: '已添加共享，服务商将基于名单代制作专属请柬' }));
      setSelectedTargetId('');
      setQuery('');
      setResults([]);
      await loadMine();
    } catch (e) {
      setError(errText(e, t('common:userCenter.circle.sharePage.failed', { defaultValue: '操作失败，请稍后重试' })));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (shareId: string) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await authFetch(`/api/social-circles/${circleId}/shares/${shareId}`, { method: 'DELETE' });
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`);
      setNotice(t('common:userCenter.circle.sharePage.revokedOk', { defaultValue: '已取消共享' }));
      await loadMine();
    } catch (e) {
      setError(errText(e, t('common:userCenter.circle.sharePage.failed', { defaultValue: '操作失败，请稍后重试' })));
    } finally {
      setBusy(false);
    }
  };

  const selectedTarget = results.find((r) => r.id === selectedTargetId) ?? null;
  const picked = selectedFieldKeys.size;
  const total = fieldOptions.length;

  return (
    <div data-testid="share-page">
      <PageHeader
        title={t('common:userCenter.circle.sharePage.title', { defaultValue: '社交圈名单共享' })}
        subtitle={t('common:userCenter.circle.sharePage.subtitle', {
          defaultValue: '将本社交圈名单共享给服务商，由服务商基于名单代制作专属请柬。共享来源将归属为你，服务商仅可读、不可编辑或克隆。',
        })}
        actions={
          <GhostButton testId="share-back" onClick={() => navigate('/user/social-circles')}>
            {t('common:userCenter.circle.sharePage.back', { defaultValue: '返回' })}
          </GhostButton>
        }
      />

      {error && <FeedbackBar tone="error">{error}</FeedbackBar>}
      {notice && <FeedbackBar tone="ok">{notice}</FeedbackBar>}

      {/* 检索服务商 */}
      <SectionCard title={t('common:userCenter.circle.sharePage.searchTitle', { defaultValue: '检索服务商' })}>
        <div className="flex flex-wrap items-start gap-2">
          <input
            data-testid="share-search-input"
            className={`${INPUT} min-w-[220px] flex-1`}
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder={t('common:userCenter.circle.sharePage.searchPlaceholder', { defaultValue: '输入服务商 ID / 姓名 / 昵称 / 手机号' })}
          />
          {/* 共享字段下拉（隐私保护）：默认全选本圈已使用字段 */}
          <div className="relative">
            <button
              type="button"
              data-testid="share-field-toggle"
              onClick={() => setFieldDropOpen((v) => !v)}
              disabled={fieldOptions.length === 0}
              className="flex items-center gap-2 rounded border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span>{t('common:userCenter.circle.sharePage.fieldSelect', { defaultValue: '请选择可共享字段' })}</span>
              <span className="text-gray-400">
                {t('common:userCenter.circle.sharePage.fieldSelected', { picked, total, defaultValue: '已选 {{picked}} / {{total}} 项' })}
              </span>
              <span className="text-[10px] text-gray-400">▾</span>
            </button>
            {fieldDropOpen && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setFieldDropOpen(false)} />
                <div
                  data-testid="share-field-panel"
                  className="absolute right-0 z-20 mt-1 max-h-60 w-52 overflow-y-auto rounded border border-gray-200 bg-white py-1 shadow-lg"
                >
                  <div className="flex items-center justify-between border-b border-gray-100 px-3 pb-1.5 pt-0.5 text-xs">
                    <button
                      type="button"
                      data-testid="share-field-all"
                      onClick={() => setSelectedFieldKeys(new Set(fieldOptions.map((o) => o.key)))}
                      className="text-[#0089e6] hover:underline"
                    >
                      {t('common:userCenter.circle.sharePage.fieldAll', { defaultValue: '全选' })}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedFieldKeys(new Set())}
                      className="text-gray-500 hover:underline"
                    >
                      {t('common:userCenter.circle.sharePage.fieldClear', { defaultValue: '清空' })}
                    </button>
                  </div>
                  {fieldOptions.map((o) => (
                    <label key={o.key} className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50">
                      <input
                        data-testid={`share-field-${o.key}`}
                        type="checkbox"
                        className="h-3.5 w-3.5 cursor-pointer accent-[#0089e6]"
                        checked={selectedFieldKeys.has(o.key)}
                        onChange={() => toggleField(o.key)}
                      />
                      {o.label}
                    </label>
                  ))}
                </div>
              </>
            )}
          </div>
          <PrimaryButton testId="share-add" onClick={() => void addShare()} disabled={busy || fieldOptions.length === 0}>
            {t('common:userCenter.circle.sharePage.addShare', { defaultValue: '添加共享' })}
          </PrimaryButton>
        </div>
        <p className="mt-2 text-[11px] leading-snug text-gray-400">
          {t('common:userCenter.circle.sharePage.searchHint', { defaultValue: '支持 ID / 姓名 / 昵称 / 手机号；仅显示已通过入驻审核的服务商' })}
          {fieldOptions.length === 0 ? ` · ${t('common:userCenter.circle.sharePage.noFields', { defaultValue: '本社交圈暂无可共享字段（成员资料为空）' })}` : ''}
          {circleName ? ` · ${t('common:userCenter.circle.sharePage.circleHint', { name: circleName, defaultValue: '当前社交圈：{{name}}' })}` : ''}
        </p>

        {searching && <p className="mt-2 text-xs text-gray-400">{t('common:userCenter.circle.sharePage.searching', { defaultValue: '搜索中...' })}</p>}
        {!searching && results.length > 0 && (
          <ul className="mt-2 max-h-44 space-y-1 overflow-y-auto rounded border border-gray-200">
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
                    className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm ${active ? 'bg-blue-50' : 'hover:bg-gray-50'} ${approved ? '' : 'cursor-not-allowed opacity-50'}`}
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-gray-800">{r.realName || r.nickname || r.id}</span>
                      <span className="block truncate text-xs text-gray-500">
                        {r.phoneMasked || ''}
                        {!approved ? ` · ${t('common:userCenter.circle.sharePage.notApproved', { defaultValue: '未通过审核' })}` : ''}
                      </span>
                    </span>
                    {active && <span style={{ color: ACCENT }}>✓</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {!searching && query.trim() && results.length === 0 && (
          <p className="mt-2 text-xs text-gray-400">
            {t('common:userCenter.circle.sharePage.searchEmpty', { defaultValue: '未找到匹配的服务商' })}
          </p>
        )}

        {selectedTarget && (
          <div className="mt-3 rounded bg-gray-50 px-3 py-2 text-xs text-gray-600">
            {t('common:userCenter.circle.sharePage.selected', { defaultValue: '已选服务商' })}：
            <span className="font-medium text-gray-800">{selectedTarget.realName || selectedTarget.nickname}</span>
          </div>
        )}
      </SectionCard>

      {/* 共享列表（我发起的全部有效共享，跨圈） */}
      <SectionCard
        title={`${t('common:userCenter.circle.sharePage.listTitle', { defaultValue: '共享列表' })}（${shares.length}）`}
      >
        <TableShell
          head={
            <tr>
              <Th className="w-14">{t('common:userCenter.circle.sharePage.colNo', { defaultValue: '序号' })}</Th>
              <Th>{t('common:userCenter.circle.sharePage.colCircle', { defaultValue: '社交圈名称' })}</Th>
              <Th>{t('common:userCenter.circle.sharePage.colTarget', { defaultValue: '接收方' })}</Th>
              <Th>{t('common:userCenter.circle.sharePage.colSharedAt', { defaultValue: '共享时间' })}</Th>
              <Th className="w-24">{t('common:userCenter.circle.sharePage.colActions', { defaultValue: '操作' })}</Th>
            </tr>
          }
        >
          {shares.length === 0 ? (
            <EmptyRow colSpan={5} text={t('common:userCenter.circle.sharePage.empty', { defaultValue: '还没有共享记录，共享后服务商可基于名单代制作专属请柬' })} />
          ) : (
            shares.map((s, i) => (
              <tr key={s.id} className="hover:bg-gray-50">
                <Td className="text-gray-500">{i + 1}</Td>
                <Td>
                  <Link
                    to={`/user/social-circles/${s.circleId}`}
                    data-testid={`share-circle-link-${s.id}`}
                    className="text-[#0089e6] hover:underline"
                  >
                    {s.circleName || s.circleId}
                  </Link>
                </Td>
                <Td>
                  <span className="font-medium text-green-600">{s.targetName || s.targetId}</span>
                  <span className="ml-2 text-xs text-gray-400">
                    {t('common:userCenter.circle.share.fieldCount', {
                      count: s.fieldKeys?.length ?? 0,
                      defaultValue: '已共享 {{count}} 个字段',
                    })}
                  </span>
                </Td>
                <Td className="text-gray-500">{fmtDateTime(s.sharedAt)}</Td>
                <Td>
                  <GhostButton testId={`share-revoke-${s.id}`} tone="danger" onClick={() => void revoke(s.id)} disabled={busy}>
                    {t('common:userCenter.circle.sharePage.revoke', { defaultValue: '取消共享' })}
                  </GhostButton>
                </Td>
              </tr>
            ))
          )}
        </TableShell>
      </SectionCard>
    </div>
  );
}
