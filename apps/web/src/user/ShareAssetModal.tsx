/**
 * 分享图片对话框（我的图库 → 单图分享）。
 *
 * 两步流程：
 *  1) 选择分享目标类型（用户 / 服务商 / 代理商 / 全平台）；选「全平台」直接进入确认；
 *     选具体角色则进入第 2 步检索对象。
 *  2) 按 ID/手机号/姓名/昵称 检索对象，点击选中后确认分享。
 *
 * 视觉严格对齐图库既有弹窗（PreviewModal/CropModal）：
 *  - 外壳 fixed inset-0 z-[90]，遮罩 bg-[rgba(30,24,16,0.6)]；
 *  - 内层 rounded-[14px] bg-[#fffefb] shadow-xl max-w-md；
 *  - 朱砂主色 #D24830、圆角、间距与 IconBtn/按钮风格一致。
 *
 * 不引入 antd（web 端无该依赖），弹窗与原生按钮自实现。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/client';
import { EmptyState } from './shared';

type TargetType = 'USER' | 'SERVICE_PROVIDER' | 'AGENT' | 'PLATFORM';
type Step = 1 | 2;
type Feedback = { type: 'success' | 'error' | 'info'; text: string } | null;

/** 一条有效共享记录（GET /api/assets/:id/shares） */
interface ShareRow {
  id: string;
  targetType: string;
  targetId: string;
  targetName: string;
  sharedAt: string;
}

interface ShareTargetOption {
  type: TargetType;
  /** 检索用 role（PLATFORM 不参与检索） */
  role?: string;
  labelKey: string;
  defaultLabel: string;
}

const OPTIONS: ShareTargetOption[] = [
  { type: 'USER', role: 'USER', labelKey: 'gallery.targetUser', defaultLabel: '用户' },
  { type: 'SERVICE_PROVIDER', role: 'SERVICE_PROVIDER', labelKey: 'gallery.targetProvider', defaultLabel: '服务商' },
  { type: 'AGENT', role: 'AGENT', labelKey: 'gallery.targetAgent', defaultLabel: '代理商' },
  { type: 'PLATFORM', labelKey: 'gallery.targetPlatform', defaultLabel: '全平台' },
];

/** 角色中文标签（检索结果 tag 展示用） */
function roleLabel(role?: string | null): string {
  switch (role) {
    case 'USER':
      return '用户';
    case 'SERVICE_PROVIDER':
      return '服务商';
    case 'AGENT':
      return '代理商';
    default:
      return '未知';
  }
}

interface SearchUser {
  id: string;
  realName?: string | null;
  nickname?: string | null;
  phoneMasked?: string | null;
  role?: string;
  providerStatus?: string | null;
}

export function ShareAssetModal({
  assetId,
  assetName,
  onClose,
  onShared,
}: {
  assetId: string;
  assetName?: string;
  onClose: () => void;
  onShared?: () => void;
}) {
  const { t } = useTranslation();
  const [step, setStep] = useState<Step>(1);
  const [targetType, setTargetType] = useState<TargetType | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchUser[]>([]);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState<SearchUser | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  /** 该图当前的有效共享记录（第 2 步表格 / 全平台状态均以此为准） */
  const [shares, setShares] = useState<ShareRow[]>([]);
  /** 第 2 步「列表输入框」下拉候选面板开关 */
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const inputWrapRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** 拉取共享记录（失败置空，不阻塞主流程） */
  const loadShares = useCallback(async () => {
    try {
      const rows = await api.listAssetShares(assetId);
      setShares(Array.isArray(rows) ? rows : []);
    } catch {
      setShares([]);
    }
  }, [assetId]);

  useEffect(() => {
    void loadShares();
  }, [loadShares]);

  /** 重置到第 1 步（清空检索态与选中） */
  const goBack = () => {
    setStep(1);
    setTargetType(null);
    setSelected(null);
    setResults([]);
    setQuery('');
    setFeedback(null);
  };

  /** 选择目标类型（第 1 步） */
  const pickTarget = (opt: ShareTargetOption) => {
    setFeedback(null);
    if (opt.type === 'PLATFORM') {
      // 全平台：无需检索对象，直接进入确认（停留在第 1 步，确认按钮可用）
      setTargetType('PLATFORM');
    } else {
      setTargetType(opt.type);
      setStep(2);
    }
  };

  /** 300ms 防抖检索（仅第 2 步、targetType 为具体角色时调用） */
  useEffect(() => {
    if (step !== 2 || !targetType || targetType === 'PLATFORM') return;
    if (timerRef.current) clearTimeout(timerRef.current);
    if (!query.trim()) {
      setResults([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    timerRef.current = setTimeout(async () => {
      try {
        const role = OPTIONS.find((o) => o.type === targetType)?.role ?? targetType;
        const list = await api.searchShareUsers(query.trim(), role);
        setResults(Array.isArray(list) ? list : []);
      } catch {
        setResults([]);
      } finally {
        setSearching(false);
      }
    }, 300);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [query, step, targetType]);

  /** Esc 关闭 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  /** 点击输入框区域外关闭下拉候选面板 */
  useEffect(() => {
    if (!dropdownOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (inputWrapRef.current && !inputWrapRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [dropdownOpen]);

  /** 撤销一条共享（表格「删除共享」/ 全平台「取消共享」共用） */
  const revokeShare = async (shareId: string) => {
    const ok = window.confirm(
      t('gallery.revokeConfirm', { defaultValue: '确认删除该分享？删除后对方将无法再查看该图片。' }),
    );
    if (!ok) return;
    try {
      await api.revokeAssetShare(shareId);
      await loadShares();
      onShared?.();
      setFeedback({
        type: 'success',
        text: t('gallery.revokeSuccess', { defaultValue: '已删除分享' }),
      });
    } catch (e: any) {
      setFeedback({
        type: 'error',
        text:
          t('gallery.revokeFailed', { defaultValue: '删除分享失败，请重试' }) +
          (e?.serverMessage ? '：' + e.serverMessage : ''),
      });
    }
  };

  /** 执行分享 */
  const doShare = async () => {
    if (!targetType || submitting) return;
    if (targetType !== 'PLATFORM' && !selected) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      await api.shareAsset(assetId, { targetType, targetId: selected?.id });
      setFeedback({ type: 'success', text: t('gallery.shareSuccess', { defaultValue: '分享成功' }) });
      // 分享成功后不关闭弹窗：刷新共享记录，让用户可继续添加对象或直接管理（删除）共享。
      await loadShares();
      setSelected(null);
      setQuery('');
      setResults([]);
      onShared?.();
    } catch (e: any) {
      if (e?.body?.code === 'ASSET_ALREADY_SHARED' || e?.statusCode === 409) {
        setFeedback({
          type: 'info',
          text:
            e?.body?.message ||
            e?.serverMessage ||
            t('gallery.alreadyShared', { defaultValue: '该图片已分享给此对象' }),
        });
      } else {
        setFeedback({
          type: 'error',
          text:
            t('gallery.shareFailed', { defaultValue: '分享失败，请重试' }) +
            (e?.serverMessage ? '：' + e.serverMessage : ''),
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const feedbackStyle: Record<NonNullable<Feedback>['type'], { bg: string; color: string }> = {
    success: { bg: 'rgba(34,139,69,0.12)', color: '#1f8b45' },
    error: { bg: 'rgba(192,57,43,0.12)', color: '#c0392b' },
    info: { bg: 'rgba(214,140,40,0.14)', color: '#b5760f' },
  };

  /** 全平台共享记录（存在即表示已全平台共享） */
  const platformShare = shares.find((s) => s.targetType === 'PLATFORM') ?? null;
  /** 当前目标类型下的共享记录（第 2 步表格数据源） */
  const typeShares =
    targetType && targetType !== 'PLATFORM' ? shares.filter((s) => s.targetType === targetType) : [];
  /** 表格四列列宽：序号 / 目标名称 / 分享时间 / 删除共享 */
  const COLS = '30px minmax(0,1fr) 116px 58px';

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-[rgba(30,24,16,0.6)] p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-[14px] bg-[#fffefb] shadow-xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        {/* 标题区 */}
        <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3">
          <div>
            <h3 className="text-[14.5px] font-semibold text-[#2a2118]">
              {t('gallery.shareTitle', { defaultValue: '分享图片' })}
            </h3>
            {assetName ? (
              <div className="mt-0.5 max-w-[280px] truncate text-xs text-gray-400" title={assetName}>
                {assetName}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[#6e5f4a] hover:text-[#4c4236]"
            aria-label={t('gallery.close', { defaultValue: '关闭' })}
          >
            ✕
          </button>
        </div>

        <div className="px-4 py-4">
          {step === 1 ? (
            <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
              {/* 左：目标类型选项 */}
              <div className="space-y-2" style={{ flex: '1 1 0', minWidth: 0 }}>
                {OPTIONS.map((opt) => {
                  const active = targetType === opt.type;
                  return (
                    <button
                      key={opt.type}
                      type="button"
                      onClick={() => pickTarget(opt)}
                      className="flex w-full items-center justify-between rounded-lg border px-3.5 py-2.5 text-left text-sm transition"
                      style={{
                        borderColor: active ? '#D24830' : '#e8e2da',
                        background: active ? 'rgba(210,72,48,0.08)' : '#fff',
                        color: active ? '#D24830' : '#3a322a',
                        fontWeight: active ? 600 : 500,
                      }}
                    >
                      <span>{t(opt.labelKey, { defaultValue: opt.defaultLabel })}</span>
                      <span
                        style={{
                          width: 16,
                          height: 16,
                          borderRadius: '50%',
                          border: `1.5px solid ${active ? '#D24830' : '#cfc7bc'}`,
                          background: active ? '#D24830' : 'transparent',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: '#fff',
                          fontSize: 11,
                        }}
                      >
                        {active ? '✓' : ''}
                      </span>
                    </button>
                  );
                })}
                {/* 全平台：已共享 → 展示状态 + 取消共享；未共享 → 提示后由底部「确认分享」提交 */}
                {targetType === 'PLATFORM' ? (
                  <div className="mt-1 rounded-lg border border-[#e8e2da] bg-white px-3 py-2.5 text-[13px]">
                    {platformShare ? (
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-[#3a322a]">
                          {t('gallery.platformShared', { defaultValue: '已全平台分享' })}
                        </span>
                        <button
                          type="button"
                          onClick={() => void revokeShare(platformShare.id)}
                          className="whitespace-nowrap rounded-md border border-[#D24830] px-2 py-0.5 text-[12px] text-[#D24830] transition hover:bg-[#fdeee9]"
                        >
                          {t('gallery.cancelShare', { defaultValue: '取消分享' })}
                        </button>
                      </div>
                    ) : (
                      <span className="text-gray-500">
                        {t('gallery.platformHint', {
                          defaultValue: '确认后该图片将分享到全平台，所有用户可见。',
                        })}
                      </span>
                    )}
                  </div>
                ) : null}
              </div>
              {/* 右：共享图片说明引导面板 */}
              <ShareGuidePanel />
            </div>
          ) : (
            <div>
              {/* 列表输入框：输入即内联下拉候选，选中即填入；移除独立结果列表区 */}
              <div ref={inputWrapRef} style={{ position: 'relative' }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    border: `1px solid ${dropdownOpen ? '#D24830' : '#d9d9d9'}`,
                    borderRadius: 10,
                    padding: '0 10px',
                    background: '#fff',
                  }}
                >
                  {/* 文件夹图标 */}
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#bbb" strokeWidth="1.8" style={{ flex: 'none' }}>
                    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
                  </svg>
                  <input
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setSelected(null);
                      setFeedback(null);
                    }}
                    onFocus={() => setDropdownOpen(true)}
                    placeholder={t('gallery.searchPlaceholder', { defaultValue: '输入 ID / 手机号 / 姓名 / 昵称' })}
                    className="w-full bg-transparent py-2.5 text-sm outline-none"
                    style={{ flex: 1, minWidth: 0, border: 'none', color: '#2a2118' }}
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={() => setDropdownOpen((o) => !o)}
                    aria-label={t('gallery.toggleDropdown', { defaultValue: '展开/收起候选' })}
                    style={{ flex: 'none', color: '#999', display: 'flex', alignItems: 'center' }}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M6 9l6 6 6-6" />
                    </svg>
                  </button>
                </div>
                {dropdownOpen && (query.trim() !== '' || searching) ? (
                  <div
                    style={{
                      position: 'absolute',
                      top: 'calc(100% + 6px)',
                      left: 0,
                      right: 0,
                      background: '#fff',
                      border: '1px solid #e8e2da',
                      borderRadius: 10,
                      boxShadow: '0 8px 24px rgba(0,0,0,0.10)',
                      maxHeight: 224,
                      overflow: 'auto',
                      zIndex: 30,
                    }}
                  >
                    {searching ? (
                      <div className="py-8 text-center text-sm text-gray-400">
                        {t('gallery.searching', { defaultValue: '搜索中…' })}
                      </div>
                    ) : query.trim() === '' ? (
                      <EmptyState text={t('gallery.searchEmpty', { defaultValue: '输入关键词检索要分享的对象' })} />
                    ) : results.length === 0 ? (
                      <EmptyState text={t('gallery.noResult', { defaultValue: '未找到匹配的用户' })} />
                    ) : (
                      <div style={{ padding: 4 }}>
                        {results.map((u) => {
                          const active = selected?.id === u.id;
                          // 已分享过（同目标类型 + 同目标 id）→ 显示「已分享」且不可选
                          const alreadyShared = shares.some(
                            (s) => s.targetId === u.id && s.targetType === targetType,
                          );
                          const displayName = u.realName || u.nickname || u.phoneMasked || t('gallery.unnamed', { defaultValue: '未命名用户' });
                          return (
                            <button
                              key={u.id}
                              type="button"
                              disabled={alreadyShared}
                              onClick={() => {
                                if (alreadyShared) return;
                                setSelected(u);
                                setQuery(displayName);
                                setDropdownOpen(false);
                                setFeedback(null);
                              }}
                              aria-disabled={alreadyShared}
                              className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left transition hover:bg-[#faf7f2]"
                              style={{
                                opacity: alreadyShared ? 0.6 : 1,
                                background: active ? 'rgba(210,72,48,0.08)' : 'transparent',
                                cursor: alreadyShared ? 'not-allowed' : 'pointer',
                              }}
                            >
                              <div className="min-w-0">
                                <div className="truncate text-[13px] font-medium text-[#2a2118]">{displayName}</div>
                                {u.phoneMasked ? (
                                  <div className="truncate text-xs text-gray-400">{u.phoneMasked}</div>
                                ) : null}
                              </div>
                              <span className="ml-2 flex shrink-0 items-center gap-1">
                                {alreadyShared ? (
                                  <span
                                    className="rounded px-1.5 py-0.5 text-[11px]"
                                    style={{ background: 'rgba(210,72,48,0.10)', color: '#B2442B' }}
                                  >
                                    {t('gallery.sharedTag', { defaultValue: '已分享' })}
                                  </span>
                                ) : null}
                                <span
                                  className="rounded px-1.5 py-0.5 text-[11px]"
                                  style={{ background: 'rgba(0,0,0,0.05)', color: '#8c8c8c' }}
                                >
                                  {roleLabel(u.role)}
                                </span>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : null}
              </div>

              {/* 共享记录表：仅展示当前目标类型的有效共享，可直接逐条删除共享 */}
              <div className="mt-4">
                <div className="mb-1.5 text-[12.5px] font-medium text-[#2a2118]">
                  {t('gallery.shareRecords', { defaultValue: '分享记录' })}
                </div>
                <div className="overflow-hidden rounded-lg border border-[#e8e2da]">
                  <div
                    className="grid items-center gap-1 bg-[#faf7f2] px-2 py-1.5 text-[11.5px] font-medium text-[#6e5f4a]"
                    style={{ gridTemplateColumns: COLS }}
                  >
                    <span>{t('gallery.colIndex', { defaultValue: '序号' })}</span>
                    <span>{t('gallery.colTargetName', { defaultValue: '目标名称' })}</span>
                    <span>{t('gallery.colSharedAt', { defaultValue: '分享时间' })}</span>
                    <span>{t('gallery.colRevoke', { defaultValue: '删除分享' })}</span>
                  </div>
                  {typeShares.length === 0 ? (
                    <div className="border-t border-[#f0ece5] px-2 py-3 text-center text-[12px] text-gray-400">
                      {t('gallery.noShares', { defaultValue: '暂无分享记录' })}
                    </div>
                  ) : (
                    typeShares.map((row, i) => {
                      const when = row.sharedAt ? new Date(row.sharedAt).toLocaleString() : '';
                      return (
                        <div
                          key={row.id}
                          className="grid items-center gap-1 border-t border-[#f0ece5] px-2 py-1.5 text-[12px]"
                          style={{ gridTemplateColumns: COLS }}
                        >
                          <span className="tabular-nums text-gray-400">{i + 1}</span>
                          <span className="truncate text-[#3a322a]" title={row.targetName}>
                            {row.targetName || '—'}
                          </span>
                          <span className="truncate text-gray-400" title={when}>
                            {when}
                          </span>
                          <button
                            type="button"
                            onClick={() => void revokeShare(row.id)}
                            className="whitespace-nowrap text-left text-[#D24830] hover:underline"
                          >
                            {t('gallery.colRevoke', { defaultValue: '删除分享' })}
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 反馈条（按钮上方） */}
          {feedback ? (
            <div
              className="mt-3 rounded-lg px-3 py-2 text-[13px]"
              style={{
                background: feedbackStyle[feedback.type].bg,
                color: feedbackStyle[feedback.type].color,
              }}
            >
              {feedback.text}
            </div>
          ) : null}
        </div>

        {/* 底部操作栏 */}
        <div className="flex justify-end gap-2 border-t border-gray-100 px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="whitespace-nowrap rounded-lg border border-gray-300 px-4 py-1.5 text-sm text-gray-600 hover:bg-gray-50"
          >
            {t('gallery.cancel', { defaultValue: '取消' })}
          </button>
          {step === 2 ? (
            <button
              type="button"
              onClick={goBack}
              className="whitespace-nowrap rounded-lg border border-gray-300 px-4 py-1.5 text-sm text-gray-600 hover:bg-gray-50"
            >
              {t('gallery.prevStep', { defaultValue: '上一步' })}
            </button>
          ) : null}
          {(targetType === 'PLATFORM' && !platformShare) || step === 2 ? (
            <button
              type="button"
              onClick={doShare}
              disabled={submitting || (targetType !== 'PLATFORM' && !selected)}
              className="whitespace-nowrap rounded-lg bg-[#D24830] px-4 py-1.5 text-sm font-medium text-white transition hover:bg-[#B23A22] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting
                ? t('gallery.submitting', { defaultValue: '处理中…' })
                : t('gallery.confirm', { defaultValue: '确认分享' })}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/**
 * 第 1 步右侧「共享图片说明」引导面板（与运营端 apps/admin/src/gallery/AssetShareModal.tsx
 * 的引导面板视觉规格一致：标题居中 + 分隔线 + 4 条带色引导文案；文案色：① ② 青蓝、
 * ③ 橙黄、④ 浅红棕）。i18n 仅用 defaultValue 兜底，不改动 CRLF locale 文件。
 */
function ShareGuidePanel() {
  const { t } = useTranslation();
  const line: React.CSSProperties = {
    fontSize: 12.5,
    lineHeight: '19px',
    color: '#7a7a7a',
  };
  return (
    <div
      style={{
        flex: '0 0 320px',
        border: '1px solid #e8e2da',
        borderRadius: 10,
        padding: '10px 12px',
        background: '#fff',
        alignSelf: 'flex-start',
      }}
    >
      <div style={{ textAlign: 'center', fontWeight: 600, fontSize: 14, color: '#7a7a7a' }}>
        {t('gallery.shareGuideTitle', { defaultValue: '分享图片说明' })}
      </div>
      <div style={{ height: 1, background: '#eee', margin: '8px 0' }} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ ...line }}>
          {t('gallery.guide1', { defaultValue: '1. 选择分享目标类型，自动进入下一步；' })}
        </div>
        <div style={{ ...line }}>
          {t('gallery.guide2', { defaultValue: '2. 输入 ID / 手机号 / 姓名 / 昵称，以检索分享对象名称，指定分享范围；' })}
        </div>
        <div style={{ ...line }}>
          {t('gallery.guide3', { defaultValue: '3. 点击“确认分享”按钮完成分享；' })}
        </div>
        <div style={{ ...line }}>
          {t('gallery.guide4', { defaultValue: '4. 分享的图片将出现在对方的图库里。' })}
        </div>
      </div>
    </div>
  );
}
