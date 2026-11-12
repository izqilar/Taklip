/**
 * AvatarCropperDialog — 头像方形裁切弹窗（web 端）。
 *
 * 头像选择链路：点击 Hero 头像 → 系统文件选择 → 本弹窗裁切所选区域 → 确认后上传并立即生效。
 * 在固定方形视窗内拖拽定位 / 滚轮或滑块缩放，确认后由 canvas 裁为 256×256 PNG Blob，
 * 交由调用方走既有 POST /api/assets/upload 管线。纯 canvas 实现，不引入第三方裁剪库。
 *
 * 🔴 2026-11-11 修复「偶尔弹窗里看不到已选图片」：
 *   原实现用 `useEffect([open, imageSrc])` 在打开时把 nat（图片原始尺寸）重置为 {0,0}。
 *   但这是 data URL，图片解码很快，`<img onLoad>` 可能在 React 提交后的 effect 之前就触发：
 *     ① onLoad 写入 nat = 真实尺寸 → 图可见
 *     ② 随后 effect 把 nat 归零 → width/height 变成 0 → **图片彻底不可见**（src 未变不会再触发 onLoad）
 *   典型的「偶发、重开一次又正常」。现改为：
 *     - nat 与所属 src 绑定（loaded.src 必须等于当前 imageSrc），不再由 effect 归零；
 *     - 缩放/偏移只在关闭时复位，初始位置由「居中」惰性推导，与加载时序无关；
 *     - 未就绪时渲染占位文案，确认按钮禁用，避免用户在空白视窗上盲操作。
 *
 * 样式与 ShareAssetModal / CreateListFromCircleDialog 同源：fixed 遮罩 + 白卡 + 朱砂主色。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

const VIEW = 260; // 视窗边长
const OUT = 256; // 输出边长
const MIN_SCALE = 1;
const MAX_SCALE = 3;

export const AvatarCropperDialog = ({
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
  const { t } = useTranslation();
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
    return Math.max(VIEW / nat.w, VIEW / nat.h) * scale;
  }, [nat, scale]);

  const clampAt = (off: { x: number; y: number }, s = displayScale) => {
    const dw = nat.w * s;
    const dh = nat.h * s;
    return {
      x: Math.min(0, Math.max(VIEW - dw, off.x)),
      y: Math.min(0, Math.max(VIEW - dh, off.y)),
    };
  };
  /** 居中位置：图片中心对齐视窗中心，进去即看到完整画面 */
  const centered = (s = displayScale) => ({
    x: (VIEW - nat.w * s) / 2,
    y: (VIEW - nat.h * s) / 2,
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
    const s1 = Math.max(VIEW / nat.w, VIEW / nat.h) * next;
    const cx = (VIEW / 2 - pos.x) / s0;
    const cy = (VIEW / 2 - pos.y) / s0;
    setScale(next);
    setOffset(clampAt({ x: VIEW / 2 - cx * s1, y: VIEW / 2 - cy * s1 }, s1));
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
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale * (e.deltaY < 0 ? 1.08 : 0.92)));
    zoomTo(next);
  };

  const confirm = () => {
    const img = imgRef.current;
    if (!img) return;
    // 直接取图片实时尺寸兜底：避免「图片已渲染但 onLoad 回调尚未落地」时提前 return
    const nw = img.naturalWidth || nat.w;
    const nh = img.naturalHeight || nat.h;
    if (!nw || !nh) return;
    const ds = Math.max(VIEW / nw, VIEW / nh) * scale;
    const srcSize = VIEW / ds;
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
    }, 'image/png');
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-[380px] overflow-hidden rounded-lg bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-gray-200 px-5 py-3">
          <h3 className="text-base font-semibold text-gray-800">
            {t('common:member.avatarCropTitle', { defaultValue: '裁剪头像' })}
          </h3>
          <button type="button" onClick={onCancel} className="rounded p-1 text-gray-500 hover:bg-gray-100">
            ✕
          </button>
        </div>

        <div className="flex flex-col items-center gap-3 px-5 py-4">
          <div
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onWheel={onWheel}
            data-testid="avatar-crop-stage"
            className="relative overflow-hidden rounded-lg border border-[#e5e0d8] bg-[#f5f3ef]"
            style={{
              width: VIEW,
              height: VIEW,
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
                className="absolute inset-0 flex items-center justify-center text-xs text-[#9b8f7d]"
              >
                {broken
                  ? t('common:member.avatarCropFailed', { defaultValue: '图片加载失败，请重新选择' })
                  : t('common:member.avatarCropLoading', { defaultValue: '图片加载中…' })}
              </div>
            )}
          </div>

          <div style={{ width: VIEW }}>
            <div className="mb-1 text-xs text-[#6e5f4a]">
              {t('common:member.avatarCropZoom', { defaultValue: '缩放' })}
            </div>
            <input
              type="range"
              min={MIN_SCALE}
              max={MAX_SCALE}
              step={0.01}
              value={scale}
              disabled={!ready}
              onChange={(e) => zoomTo(Number(e.target.value))}
              className="w-full accent-[#D24830]"
            />
            <div className="text-xs text-[#9b8f7d]">
              {t('common:member.avatarCropHint', { defaultValue: '拖拽图片定位，滚轮可缩放' })}
            </div>
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-gray-100 px-5 py-3">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-gray-300 px-4 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            {t('common:cancel', { defaultValue: '取消' })}
          </button>
          <button
            type="button"
            onClick={confirm}
            disabled={!ready}
            data-testid="avatar-crop-confirm"
            className="rounded-lg bg-[#D24830] px-4 py-1.5 text-sm font-medium text-white transition hover:bg-[#B23A22] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t('common:member.avatarCropConfirm', { defaultValue: '确认裁剪' })}
          </button>
        </div>
      </div>
    </div>
  );
};
