/**
 * 运营端「共享记录」溯源对话框（我的图库 → 他人分享给我的图片）。
 *
 * 场景：卡片上的「共享图片」标签被点击时弹出，回答「这张图是谁、什么时候分享给我的」。
 * 数据源：GET /assets/:id/shares（listAssetShares）。同一接口对接收方也可调用，
 * 后端只返回授权给本人且本人未隐藏的记录；无记录时返回 404（listAssetShares 会 throw）。
 *
 * 视觉对齐 AssetShareModal.tsx（antd Modal + 内联样式、主色 #c24b2e）。
 * 四视角（用户 / 服务商 / 代理商 / 总台）行为一致：subject 由调用方传入。
 */
import { useEffect, useState, type CSSProperties } from 'react';
import { Modal, Button, Empty, Spin } from 'antd';
import { t } from '../i18n/t';
import { listAssetShares, type AssetShareRow } from './galleryShared';

/** 三列栅格：与 web 端共享记录列宽保持一致 */
const GRID_TEMPLATE = '34px minmax(0, 1fr) 150px';

const cellStyle: CSSProperties = {
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

export function AssetShareTraceModal({
  open,
  assetId,
  assetName,
  subject,
  onClose,
}: {
  open: boolean;
  assetId: string;
  assetName?: string;
  subject: string | null;
  onClose: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState<AssetShareRow[]>([]);

  // 打开 / 换图时拉取；任何失败（含无记录 404）都视为「暂无共享记录」，不弹错
  useEffect(() => {
    if (!open || !assetId) return;
    let alive = true;
    setLoading(true);
    setRows([]);
    listAssetShares(subject, assetId)
      .then((data) => {
        if (alive) setRows(Array.isArray(data) ? data : []);
      })
      .catch(() => {
        if (alive) setRows([]);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, assetId, subject]);

  const closeBtn = (
    <Button key="close" onClick={onClose}>
      {t('gallery.close', { defaultValue: '关闭' })}
    </Button>
  );

  return (
    <Modal
      open={open}
      title={
        <div>
          <div>{t('gallery.shareRecords', { defaultValue: '分享记录' })}</div>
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
      footer={[closeBtn]}
      width={520}
      destroyOnHidden
    >
      {loading ? (
        <div style={{ padding: '32px 0', textAlign: 'center' }}>
          <Spin size="small" />
        </div>
      ) : rows.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('gallery.noShares', { defaultValue: '暂无分享记录' })}
        />
      ) : (
        <div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: GRID_TEMPLATE,
              gap: 8,
              padding: '0 8px 6px',
              fontSize: 12.5,
              fontWeight: 600,
              color: '#2a2118',
              borderBottom: '1px solid #f0f0f0',
            }}
          >
            <span>{t('gallery.colIndex', { defaultValue: '序号' })}</span>
            <span>{t('gallery.colSharer', { defaultValue: '分享者' })}</span>
            <span>{t('gallery.colSharedAt', { defaultValue: '分享时间' })}</span>
          </div>
          <div style={{ maxHeight: 280, overflow: 'auto' }}>
            {rows.map((row, i) => (
              <div
                key={row.id}
                style={{
                  display: 'grid',
                  gridTemplateColumns: GRID_TEMPLATE,
                  gap: 8,
                  alignItems: 'center',
                  padding: '7px 8px',
                  fontSize: 13,
                  borderBottom: '1px solid #fafafa',
                }}
              >
                <span style={{ color: '#aaa', fontVariantNumeric: 'tabular-nums' }}>{i + 1}</span>
                <span style={{ ...cellStyle, color: '#2a2118' }} title={row.sharerName || undefined}>
                  {row.sharerName || '—'}
                </span>
                <span style={{ ...cellStyle, color: '#999', fontSize: 12 }}>
                  {row.sharedAt ? new Date(row.sharedAt).toLocaleString() : ''}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}
