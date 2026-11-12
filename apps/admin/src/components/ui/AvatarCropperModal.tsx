import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Modal, Slider, message } from 'antd';

const V = 260; // 视窗边长
const OUT = 256; // 输出边长
const MIN_SCALE = 1;
const MAX_SCALE = 3;

/**
 * 头像方形裁切弹窗（运营端）。
 * 选择图片后弹出：在固定方形视窗内拖拽 / 滚轮 / 滑块缩放定位所选图片区域，
 * 确认后裁剪为 256×256 PNG Blob，由调用方上传。纯 canvas 实现，不依赖第三方裁剪库。
 *
 * 🔴 与 web 端同一处根因（2026-11-11 修复「弹窗里看不到已选图片」）：
 *   原实现在 `useEffect([open, imageSrc])` 里把图片原始尺寸（nat）归零。
 *   data URL 解码极快，`<img onLoad>` 可能先于该 effect 触发 → 先拿到真实尺寸、随后又被归零，
 *   `<img>` 的 width/height 变成 0 且 src 未变不会再次 onLoad ⇒ 整张图不可见（偶发、重开偶恢复）。
 *   现改为：nat 与所属 src 绑定（loaded.src === imageSrc 才算就绪）；只在关闭时复位；
 *   初始位置由「居中」惰性推导，与加载时序无关；未就绪显示占位并禁用确认按钮。
 */
export const AvatarCropperModal = ({
  open,
  imageSrc,
  onCancel,
  onCropped,
}: {
  open: boolean;
  imageSrc?: string | null;
  onCancel: () => void;
  onCropped: (blob: Blob) => void;
}) => {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [scale, setScale] = useState(1);
  /** null = 尚未手动拖动（位置由「居中」自动推导） */
  const [offset, setOffset] = useState<{ x: number; y: number } | null>(null);
  /** 已加载图片：src 与之绑定，避免「换图 / 归零」竞态 */
  const [loaded, setLoaded] = useState<{ src: string; w: number; h: number } | null>(null);
  const [broken, setBroken] = useState(false);
  const drag = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);

  const ready = !!imageSrc && loaded?.src === imageSrc && !broken;
  const nat = useMemo(
    () => (ready && loaded ? { w: loaded.w, h: loaded.h } : { w: 0, h: 0 }),
    [ready, loaded],
  );

  // 关闭时复位：下次打开必是干净状态；打开过程中不做任何归零，杜绝与 onLoad 抢时序
  useEffect(() => {
    if (open) return;
    setScale(1);
    setOffset(null);
    setLoaded(null);
    setBroken(false);
  }, [open]);

  // 铺满视窗的最小缩放倍数（短边贴满），再叠加用户缩放
  const displayScale = useMemo(() => {
    if (!nat.w || !nat.h) return 1;
    return Math.max(V / nat.w, V / nat.h) * scale;
  }, [nat, scale]);

  const clampAt = (off: { x: number; y: number }, s = displayScale) => {
    const dw = nat.w * s;
    const dh = nat.h * s;
    return {
      x: Math.min(0, Math.max(V - dw, off.x)),
      y: Math.min(0, Math.max(V - dh, off.y)),
    };
  };
  /** 居中位置：图片中心对齐视窗中心，进去即看到完整画面 */
  const centered = (s = displayScale) => ({
    x: (V - nat.w * s) / 2,
    y: (V - nat.h * s) / 2,
  });
  const pos = offset ?? centered();

  const onImgLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const el = e.currentTarget;
    const w = el.naturalWidth;
    const h = el.naturalHeight;
    if (!w || !h) {
      setBroken(true);
      return;
    }
    setLoaded({ src: imageSrc as string, w, h });
    setScale(1);
    setOffset(null); // 交回「居中」推导
  };

  /** 缩放：以视窗中心为锚点，缩放后夹取边界，避免露出空白 */
  const zoomTo = (next: number) => {
    if (!ready) return;
    const s0 = displayScale;
    const s1 = Math.max(V / nat.w, V / nat.h) * next;
    const cx = (V / 2 - pos.x) / s0;
    const cy = (V / 2 - pos.y) / s0;
    setScale(next);
    setOffset(clampAt({ x: V / 2 - cx * s1, y: V / 2 - cy * s1 }, s1));
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!ready) return;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    drag.current = { sx: e.clientX, sy: e.clientY, ox: pos.x, oy: pos.y };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const dx = e.clientX - drag.current.sx;
    const dy = e.clientY - drag.current.sy;
    setOffset(clampAt({ x: drag.current.ox + dx, y: drag.current.oy + dy }));
  };
  const onPointerUp = () => {
    drag.current = null;
  };
  const onWheel = (e: React.WheelEvent) => {
    if (!ready) return;
    e.preventDefault();
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale * (e.deltaY < 0 ? 1.08 : 0.92)));
    zoomTo(next);
  };

  const confirm = () => {
    const img = imgRef.current;
    if (!img) return;
    // 直接取图片实时尺寸兜底：避免「图片已渲染但 onLoad 回调尚未落地」时提前 return
    const nw = img.naturalWidth || nat.w;
    const nh = img.naturalHeight || nat.h;
    if (!nw || !nh) {
      message.error('图片尚未加载完成，请稍候重试');
      return;
    }
    const ds = Math.max(V / nw, V / nh) * scale;
    const srcSize = V / ds;
    const srcX = -pos.x / ds;
    const srcY = -pos.y / ds;
    const canvas = document.createElement('canvas');
    canvas.width = OUT;
    canvas.height = OUT;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(img, srcX, srcY, srcSize, srcSize, 0, 0, OUT, OUT);
    canvas.toBlob((blob) => {
      if (blob) onCropped(blob);
      else message.error('裁剪失败，请重试');
    }, 'image/png');
  };

  return (
    <Modal
      open={open}
      title="裁剪头像"
      width={340}
      onCancel={onCancel}
      footer={[
        <Button key="cancel" onClick={onCancel}>
          取消
        </Button>,
        <Button key="ok" type="primary" onClick={confirm} disabled={!ready} data-testid="avatar-crop-confirm">
          确认裁剪
        </Button>,
      ]}
      destroyOnClose
    >
      <div style={{ display: 'grid', gap: 12, justifyContent: 'center', padding: '8px 0 4px' }}>
        <div
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onWheel={onWheel}
          data-testid="avatar-crop-stage"
          style={{
            width: V,
            height: V,
            overflow: 'hidden',
            position: 'relative',
            borderRadius: 8,
            border: '1px solid #e5e0d8',
            background: '#f5f3ef',
            cursor: ready ? 'grab' : 'default',
            touchAction: 'none',
            userSelect: 'none',
          }}
        >
          {imageSrc ? (
            <img
              ref={imgRef}
              src={imageSrc}
              alt=""
              draggable={false}
              data-testid="avatar-crop-image"
              onLoad={onImgLoad}
              onError={() => setBroken(true)}
              style={{
                position: 'absolute',
                left: pos.x,
                top: pos.y,
                // 未就绪不参与布局；宽度由「已加载尺寸 × 显示比例」决定
                width: ready ? nat.w * displayScale : 0,
                height: ready ? nat.h * displayScale : 0,
                pointerEvents: 'none',
                maxWidth: 'none',
                visibility: ready ? 'visible' : 'hidden',
              }}
            />
          ) : null}
          {!ready && (
            <div
              data-testid="avatar-crop-placeholder"
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 12.5,
                color: '#9b8f7d',
              }}
            >
              {broken ? '图片加载失败，请重新选择' : '图片加载中…'}
            </div>
          )}
        </div>
        <div style={{ width: V }}>
          <div style={{ fontSize: 12, color: '#6e5f4a', marginBottom: 4 }}>缩放</div>
          <Slider min={MIN_SCALE} max={MAX_SCALE} step={0.01} value={scale} onChange={zoomTo} disabled={!ready} />
          <div style={{ fontSize: 12, color: '#9b8f7d' }}>拖拽图片定位，滚轮可缩放</div>
        </div>
      </div>
    </Modal>
  );
};
