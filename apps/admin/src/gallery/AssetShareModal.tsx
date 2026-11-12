/**
 * 运营端「分享图片」对话框（我的图库 → 单图分享）。
 *
 * 与 web 端 apps/web/src/user/ShareAssetModal.tsx 同逻辑、不同皮肤（antd）：
 *  第 1 步 选目标类型（用户 / 服务商 / 代理商 / 全平台）；
 *         选「全平台」→ 无检索，直接确认（已有 PLATFORM 记录则展示「已全平台共享 + 取消共享」）；
 *         选具体角色 → 进入第 2 步。
 *  第 2 步 关键词检索对象（300ms 防抖）+ 下方「共享记录」表（可直接逐条删除共享）。
 *
 * 四视角（用户 / 服务商 / 代理商 / 总台）行为完全一致：subject 由调用方传入，
 * 所有请求统一经 withSubject + authHeaders，API_URL 已含 `/api`，切勿重复拼接。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, Button, Table, Spin, message } from 'antd';
import { API_URL, authHeaders } from '../utility';
import { t } from '../i18n/t';
import {
  listAssetShares,
  revokeAssetShare,
  withSubject,
  type AssetShareRow,
} from './galleryShared';

type TargetType = 'USER' | 'SERVICE_PROVIDER' | 'AGENT' | 'PLATFORM';
type Step = 1 | 2;

interface ShareTargetOption {
  type: TargetType;
  /** 检索用 role（PLATFORM 不参与检索；targetType 即 role） */
  role?: string;
  labelKey: string;
  defaultLabel: string;
}

const OPTIONS: ShareTargetOption[] = [
  { type: 'USER', role: 'USER', labelKey: 'gallery.targetUser', defaultLabel: '用户' },
  {
    type: 'SERVICE_PROVIDER',
    role: 'SERVICE_PROVIDER',
    labelKey: 'gallery.targetProvider',
    defaultLabel: '服务商',
  },
  { type: 'AGENT', role: 'AGENT', labelKey: 'gallery.targetAgent', defaultLabel: '代理商' },
  { type: 'PLATFORM', labelKey: 'gallery.targetPlatform', defaultLabel: '全平台' },
];

/** 角色中文标签（候选列表 Tag） */
function roleLabel(role?: string | null): string {
  switch (role) {
    case 'USER':
      return t('gallery.targetUser', { defaultValue: '用户' });
    case 'SERVICE_PROVIDER':
      return t('gallery.targetProvider', { defaultValue: '服务商' });
    case 'AGENT':
      return t('gallery.targetAgent', { defaultValue: '代理商' });
    default:
      return t('gallery.roleUnknown', { defaultValue: '未知' });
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

export function AssetShareModal({
  open,
  assetId,
  assetName,
  subject,
  onClose,
  onShared,
}: {
  open: boolean;
  assetId: string;
  assetName?: string;
  subject: string | null;
  onClose: () => void;
  onShared?: () => void;
}) {
  const [step, setStep] = useState<Step>(1);
  const [targetType, setTargetType] = useState<TargetType | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchUser[]>([]);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState<SearchUser | null>(null);
  const [submitting, setSubmitting] = useState(false);
  /** 该图当前有效共享记录（第 2 步表格 + 全平台状态均以此为准） */
  const [shares, setShares] = useState<AssetShareRow[]>([]);
  /** 第 2 步「列表输入框」下拉候选面板开关 */
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const inputWrapRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** 拉取共享记录（失败置空，不阻塞主流程） */
  const loadShares = useCallback(async () => {
    try {
      const rows = await listAssetShares(subject, assetId);
      setShares(Array.isArray(rows) ? rows : []);
    } catch {
      setShares([]);
    }
  }, [subject, assetId]);

  // 打开 / 换图时重置交互态并拉取共享记录
  useEffect(() => {
    if (!open) return;
    setStep(1);
    setTargetType(null);
    setQuery('');
    setResults([]);
    setSelected(null);
    setDropdownOpen(false);
    void loadShares();
  }, [open, assetId, loadShares]);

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

  /** 回到第 1 步（清空检索态与选中） */
  const goBack = () => {
    setStep(1);
    setTargetType(null);
    setSelected(null);
    setResults([]);
    setQuery('');
  };

  /** 第 1 步：选目标类型 */
  const pickTarget = (opt: ShareTargetOption) => {
    if (opt.type === 'PLATFORM') {
      // 全平台：无需检索，停留在第 1 步，由底部「确认分享」提交
      setTargetType('PLATFORM');
    } else {
      setTargetType(opt.type);
      setStep(2);
    }
  };

  /** 300ms 防抖检索（仅第 2 步、targetType 为具体角色） */
  useEffect(() => {
    if (!open || step !== 2 || !targetType || targetType === 'PLATFORM') return;
    if (timerRef.current) clearTimeout(timerRef.current);
    const kw = query.trim();
    if (!kw) {
      setResults([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    timerRef.current = setTimeout(async () => {
      try {
        const role = OPTIONS.find((o) => o.type === targetType)?.role ?? targetType;
        const res = await fetch(
          withSubject(
            `${API_URL}/social-circles/search-users?q=${encodeURIComponent(kw)}&role=${encodeURIComponent(role)}`,
            subject,
          ),
          { headers: authHeaders() },
        );
        setResults(res.ok ? ((await res.json()) as SearchUser[]) : []);
      } catch {
        setResults([]);
      } finally {
        setSearching(false);
      }
    }, 300);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [open, query, step, targetType, subject]);

  /** 撤销一条共享（表格「删除共享」/ 全平台「取消共享」共用） */
  const revokeShare = (shareId: string) => {
    Modal.confirm({
      title: t('gallery.revokeConfirmTitle', { defaultValue: '删除分享' }),
      content: t('gallery.revokeConfirm', {
        defaultValue: '确认删除该分享？删除后对方将无法再查看该图片。',
      }),
      okText: t('common:button.delete', { defaultValue: '删除' }),
      okButtonProps: { danger: true },
      cancelText: t('common:button.cancel', { defaultValue: '取消' }),
      // 本弹窗自身 zIndex=1200：确认框必须更高，否则会被压在遮罩之下不可见
      zIndex: 1300,
      onOk: async () => {
        try {
          await revokeAssetShare(subject, shareId);
          await loadShares();
          onShared?.();
          message.success(t('gallery.revokeSuccess', { defaultValue: '已删除分享' }));
        } catch {
          message.error(t('gallery.revokeFailed', { defaultValue: '删除分享失败，请重试' }));
        }
      },
    });
  };

  /** 执行分享 */
  const doShare = async () => {
    if (!targetType || submitting) return;
    if (targetType !== 'PLATFORM' && !selected) return;
    setSubmitting(true);
    try {
      const res = await fetch(withSubject(`${API_URL}/assets/${assetId}/share`, subject), {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetType, targetId: selected?.id }),
      });
      if (res.status === 409) {
        const d: any = await res.json().catch(() => null);
        if (d?.code === 'ASSET_ALREADY_SHARED' || d?.message) {
          message.info(
            d?.code === 'ASSET_ALREADY_SHARED'
              ? t('gallery.alreadyShared', { defaultValue: '该图片已分享给此对象' })
              : d?.message,
          );
          await loadShares();
          return;
        }
        message.info(t('gallery.alreadyShared', { defaultValue: '该图片已分享给此对象' }));
        await loadShares();
        return;
      }
      if (!res.ok) {
        message.error(t('gallery.shareFailed', { defaultValue: '分享失败，请重试' }));
        return;
      }
      message.success(t('gallery.shareSuccess', { defaultValue: '分享成功' }));
      // 成功不自动关闭：刷新共享记录，便于继续添加对象或直接管理（删除）共享
      await loadShares();
      setSelected(null);
      setQuery('');
      setResults([]);
      onShared?.();
    } catch {
      message.error(t('gallery.shareFailed', { defaultValue: '分享失败，请重试' }));
    } finally {
      setSubmitting(false);
    }
  };

  /** 全平台共享记录（存在即表示已全平台共享） */
  const platformShare = shares.find((s) => s.targetType === 'PLATFORM') ?? null;
  /** 当前目标类型下的共享记录（第 2 步表格数据源） */
  const typeShares =
    targetType && targetType !== 'PLATFORM' ? shares.filter((s) => s.targetType === targetType) : [];

  const closeBtn = (
    <Button key="cancel" onClick={onClose}>
      {t('common:cancel', { defaultValue: '取消' })}
    </Button>
  );
  const confirmBtn = (
    <Button
      key="ok"
      type="primary"
      loading={submitting}
      disabled={step === 2 && !selected}
      onClick={() => void doShare()}
      style={{ background: '#C24B2E', borderColor: '#C24B2E' }}
    >
      {t('gallery.confirm', { defaultValue: '确认分享' })}
    </Button>
  );
  const footer =
    step === 2
      ? [
          <Button key="back" onClick={goBack}>
            {t('gallery.prevStep', { defaultValue: '上一步' })}
          </Button>,
          closeBtn,
          confirmBtn,
        ]
      : [
          closeBtn,
          // 全平台且未共享时才出现「确认分享」（已共享则只有「取消共享」）
          ...(targetType === 'PLATFORM' && !platformShare ? [confirmBtn] : []),
        ];

  return (
    <Modal
      open={open}
      title={
        <div>
          <div>{t('gallery.shareTitle', { defaultValue: '分享图片' })}</div>
          {assetName ? (
            <div
              style={{ fontSize: 12, color: '#999', fontWeight: 400, marginTop: 2, maxWidth: 320 }}
              title={assetName}
            >
              {assetName}
            </div>
          ) : null}
        </div>
      }
      onCancel={onClose}
      footer={footer}
      width={520}
      destroyOnHidden
      zIndex={1200}
    >
      {step === 1 ? (
        <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
          {/* 左：目标类型选项 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: '1 1 0', minWidth: 0 }}>
            {OPTIONS.map((opt) => {
              const active = targetType === opt.type;
              return (
                <button
                  key={opt.type}
                  type="button"
                  onClick={() => pickTarget(opt)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: 8,
                    border: `1px solid ${active ? '#D24830' : '#e8e2da'}`,
                    background: active ? 'rgba(210,72,48,0.08)' : '#fff',
                    color: active ? '#D24830' : '#3a322a',
                    fontWeight: active ? 600 : 500,
                    fontSize: 14,
                    cursor: 'pointer',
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
            {/* 全平台：已共享 → 状态 + 取消共享；未共享 → 文案提示，确认按钮在 footer */}
            {targetType === 'PLATFORM' ? (
              <div
                style={{
                  marginTop: 4,
                  padding: '8px 12px',
                  border: '1px solid #e8e2da',
                  borderRadius: 8,
                  background: '#fff',
                  fontSize: 13,
                }}
              >
                {platformShare ? (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ fontWeight: 600, color: '#3a322a' }}>
                      {t('gallery.platformShared', { defaultValue: '已全平台分享' })}
                    </span>
                    <Button size="small" danger onClick={() => revokeShare(platformShare.id)}>
                      {t('gallery.cancelShare', { defaultValue: '取消分享' })}
                    </Button>
                  </div>
                ) : (
                  <span style={{ color: '#888' }}>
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
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="#bbb"
                strokeWidth="1.8"
                style={{ flex: 'none' }}
              >
                <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
              </svg>
              <input
                value={query}
                autoFocus
                onChange={(e) => {
                  setQuery(e.target.value);
                  setSelected(null);
                }}
                onFocus={() => setDropdownOpen(true)}
                placeholder={t('gallery.searchPlaceholder', {
                  defaultValue: '输入 ID / 手机号 / 姓名 / 昵称',
                })}
                style={{
                  flex: 1,
                  minWidth: 0,
                  border: 'none',
                  outline: 'none',
                  padding: '9px 0',
                  fontSize: 14,
                  color: '#2a2118',
                  background: 'transparent',
                }}
              />
              <button
                type="button"
                onClick={() => setDropdownOpen((o) => !o)}
                aria-label={t('gallery.toggleDropdown', { defaultValue: '展开/收起候选' })}
                style={{
                  flex: 'none',
                  color: '#999',
                  display: 'flex',
                  alignItems: 'center',
                  cursor: 'pointer',
                  border: 'none',
                  background: 'transparent',
                }}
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
                  <div style={{ padding: '32px 0', textAlign: 'center' }}>
                    <Spin size="small" />
                    <div style={{ color: '#999', fontSize: 12, marginTop: 6 }}>
                      {t('gallery.searching', { defaultValue: '搜索中…' })}
                    </div>
                  </div>
                ) : query.trim() === '' ? (
                  <div style={{ padding: '24px 0', textAlign: 'center', color: '#999', fontSize: 12 }}>
                    {t('gallery.searchEmpty', { defaultValue: '输入关键词检索要分享的对象' })}
                  </div>
                ) : results.length === 0 ? (
                  <div style={{ padding: '24px 0', textAlign: 'center', color: '#999', fontSize: 12 }}>
                    {t('gallery.noResult', { defaultValue: '未找到匹配的用户' })}
                  </div>
                ) : (
                  <div style={{ padding: 4 }}>
                    {results.map((u) => {
                      const active = selected?.id === u.id;
                      // 已分享过（同目标类型 + 同目标 id）→ 显示「已分享」且不可选
                      const alreadyShared = shares.some(
                        (s) => s.targetId === u.id && s.targetType === targetType,
                      );
                      const displayName =
                        u.realName ||
                        u.nickname ||
                        u.phoneMasked ||
                        t('gallery.unnamed', { defaultValue: '未命名用户' });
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
                          }}
                          aria-disabled={alreadyShared}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            width: '100%',
                            padding: '6px 12px',
                            borderRadius: 8,
                            opacity: alreadyShared ? 0.6 : 1,
                            background: active ? 'rgba(210,72,48,0.08)' : 'transparent',
                            cursor: alreadyShared ? 'not-allowed' : 'pointer',
                            textAlign: 'left',
                            border: 'none',
                          }}
                        >
                          <span style={{ minWidth: 0 }}>
                            <div
                              style={{
                                fontSize: 13,
                                fontWeight: 500,
                                color: '#2a2118',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {displayName}
                            </div>
                            {u.phoneMasked ? (
                              <div style={{ fontSize: 12, color: '#aaa' }}>{u.phoneMasked}</div>
                            ) : null}
                          </span>
                          <span style={{ display: 'flex', alignItems: 'center', gap: 4, flex: 'none' }}>
                            {alreadyShared ? (
                              <span
                                style={{
                                  fontSize: 11,
                                  padding: '1px 6px',
                                  borderRadius: 4,
                                  background: 'rgba(210,72,48,0.10)',
                                  color: '#B2442B',
                                }}
                              >
                                {t('gallery.sharedTag', { defaultValue: '已分享' })}
                              </span>
                            ) : null}
                            <span
                              style={{
                                fontSize: 11,
                                padding: '1px 6px',
                                borderRadius: 4,
                                background: 'rgba(0,0,0,0.05)',
                                color: '#8c8c8c',
                              }}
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

          {/* 共享记录表：仅展示当前目标类型的有效共享，可逐条删除共享 */}
          <div style={{ marginTop: 16 }}>
            <div style={{ fontSize: 12.5, fontWeight: 600, color: '#2a2118', marginBottom: 6 }}>
              {t('gallery.shareRecords', { defaultValue: '分享记录' })}
            </div>
            <Table<AssetShareRow>
              size="small"
              bordered
              rowKey="id"
              pagination={false}
              dataSource={typeShares}
              locale={{
                emptyText: (
                  <div style={{ color: '#aaa', fontSize: 12, padding: '8px 0' }}>
                    {t('gallery.noShares', { defaultValue: '暂无分享记录' })}
                  </div>
                ),
              }}
              columns={[
                {
                  title: t('gallery.colIndex', { defaultValue: '序号' }),
                  dataIndex: 'id',
                  width: 56,
                  render: (_v, _row, i) => <span style={{ color: '#aaa' }}>{i + 1}</span>,
                },
                {
                  title: t('gallery.colTargetName', { defaultValue: '目标名称' }),
                  dataIndex: 'targetName',
                  ellipsis: true,
                  render: (v: string) => v || '—',
                },
                {
                  title: t('gallery.colSharedAt', { defaultValue: '分享时间' }),
                  dataIndex: 'sharedAt',
                  width: 160,
                  render: (v: string) => (
                    <span style={{ color: '#999', fontSize: 12 }}>
                      {v ? new Date(v).toLocaleString() : ''}
                    </span>
                  ),
                },
                {
                  title: t('gallery.colRevoke', { defaultValue: '删除分享' }),
                  dataIndex: 'id',
                  width: 88,
                  render: (id: string) => (
                    <Button type="link" size="small" danger onClick={() => revokeShare(id)}>
                      {t('gallery.colRevoke', { defaultValue: '删除分享' })}
                    </Button>
                  ),
                },
              ]}
            />
          </div>
        </div>
      )}
    </Modal>
  );
}

/**
 * 第 1 步右侧「共享图片说明」引导面板（与 web 端 apps/web/src/user/ShareAssetModal.tsx
 * 的引导面板视觉规格一致：标题居中 + 分隔线 + 4 条带色引导文案；文案色：① ② 青蓝、
 * ③ 橙黄、④ 浅红棕）。i18n 仅用 defaultValue 兜底，不改动 CRLF locale 文件。
 */
function ShareGuidePanel() {
  const line: React.CSSProperties = { fontSize: 12.5, lineHeight: '19px', color: '#7a7a7a' };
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
