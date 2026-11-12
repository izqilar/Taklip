/**
 * 共享记录追溯对话框（我的图库 → 他人分享给我的图片 → 点击「共享图片」标签）。
 *
 * 只读弹窗：以 序号 / 共享者 / 分享时间 三列展示该图对我的分享来源。
 * 数据来自 GET /api/assets/:id/shares（接收方调用时后端只返回授权给本人且未被本人隐藏的记录，
 * 无记录返回 404 → 前端按「暂无共享记录」空态处理）。
 *
 * 视觉严格对齐 ShareAssetModal：外壳 fixed inset-0 z-[90]、遮罩 bg-[rgba(30,24,16,0.6)]、
 * 内层 rounded-[14px] bg-[#fffefb] shadow-xl max-w-md。
 * 不引入 antd（web 端无该依赖），弹窗与原生按钮自实现。
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/client';
import { EmptyState } from './shared';

/** 一条共享记录（接收方视角：sharerName 为共享者，即分享来源）；类型直接取自 API 定义，避免双份漂移 */
type ShareTraceRow = Awaited<ReturnType<typeof api.listAssetShares>>[number];

/** 表格三列列宽：序号 / 共享者 / 分享时间 */
const COLS = '34px minmax(0,1fr) 150px';

export function ShareTraceModal({
  assetId,
  assetName,
  onClose,
}: {
  assetId: string;
  assetName?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [rows, setRows] = useState<ShareTraceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState(false);

  /** 拉取共享记录（接收方无记录时后端 404 → 视作空数据） */
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setErr(false);
    api
      .listAssetShares(assetId)
      .then((list) => {
        if (!alive) return;
        setRows(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        if (!alive) return;
        setErr(true);
        setRows([]);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [assetId]);

  /** Esc 关闭 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-[rgba(30,24,16,0.6)] p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-[14px] bg-[#fffefb] shadow-xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        {/* 标题区 */}
        <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3">
          <div>
            <h3 className="text-[14.5px] font-semibold text-[#2a2118]">
              {t('gallery.shareRecords', { defaultValue: '分享记录' })}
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
          {loading ? (
            <div className="py-8 text-center text-sm text-gray-400">
              {t('gallery.loading', { defaultValue: '加载中…' })}
            </div>
          ) : err || rows.length === 0 ? (
            <EmptyState text={t('gallery.noShares', { defaultValue: '暂无分享记录' })} />
          ) : (
            <div className="overflow-hidden rounded-lg border border-[#e8e2da]">
              <div
                className="grid items-center gap-1 bg-[#faf7f2] px-2 py-1.5 text-[11.5px] font-medium text-[#6e5f4a]"
                style={{ gridTemplateColumns: COLS }}
              >
                <span>{t('gallery.colIndex', { defaultValue: '序号' })}</span>
                <span>{t('gallery.colSharer', { defaultValue: '分享者' })}</span>
                <span>{t('gallery.colSharedAt', { defaultValue: '分享时间' })}</span>
              </div>
              {rows.map((row, i) => {
                const sharer = row.sharerName || '—';
                const when = row.sharedAt ? new Date(row.sharedAt).toLocaleString() : '';
                return (
                  <div
                    key={row.id}
                    className="grid items-center gap-1 border-t border-[#f0ece5] px-2 py-1.5 text-[12px]"
                    style={{ gridTemplateColumns: COLS }}
                  >
                    <span className="tabular-nums text-gray-400">{i + 1}</span>
                    <span className="truncate text-[#3a322a]" title={sharer}>
                      {sharer}
                    </span>
                    <span className="truncate text-gray-400" title={when}>
                      {when}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 底部操作栏 */}
        <div className="flex justify-end border-t border-gray-100 px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="whitespace-nowrap rounded-lg border border-gray-300 px-4 py-1.5 text-sm text-gray-600 hover:bg-gray-50"
          >
            {t('gallery.close', { defaultValue: '关闭' })}
          </button>
        </div>
      </div>
    </div>
  );
}
