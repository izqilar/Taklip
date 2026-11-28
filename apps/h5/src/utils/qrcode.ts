/**
 * 二维码生成：双端共用 qrcode 的布尔矩阵，画布 API 按端分流。
 * - H5：DOM canvas 2d → dataURL
 * - 小程序：uni.createCanvasContext → canvasToTempFilePath
 *
 * 注意：不用条件编译指令（vue-tsc 会把两个分支的 ctx 视为重复声明），
 * 与 api.ts 一致改为运行时 DOM 判断。
 */
import QRCode from 'qrcode';
import { IS_H5 } from './api';

function matrixOf(text: string): Promise<{ modules: boolean[][]; size: number }> {
  return Promise.resolve().then(() => {
    const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
    const size = qr.modules.size;
    const data = qr.modules.data;
    const modules: boolean[][] = [];
    for (let r = 0; r < size; r++) {
      const row: boolean[] = [];
      for (let c = 0; c < size; c++) row.push(!!data[r * size + c]);
      modules.push(row);
    }
    return { modules, size };
  });
}

/** 生成二维码图片，返回可直接在 <image> 显示的 src。 */
export async function makeQrCode(
  text: string,
  canvasId: string,
  componentInstance: unknown,
): Promise<string> {
  const { modules, size } = await matrixOf(text);
  const margin = 2;
  const total = size + margin * 2;
  const scale = 8;
  const px = total * scale;

  const drawModules = (paint: (x: number, y: number, w: number, h: number) => void) => {
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (modules[r][c]) paint((c + margin) * scale, (r + margin) * scale, scale, scale);
      }
    }
  };

  if (IS_H5) {
    // uni-app H5 把 <canvas id> 编译为内部 .uni-canvas-canvas 子节点（外层 id 为空），
    // 必须用 querySelector 找实际 canvas，不能用 getElementById。
    const host = document.querySelector(`[canvas-id="${canvasId}"], uni-canvas`) as HTMLElement | null;
    const canvas = (host?.querySelector('canvas.uni-canvas-canvas') ?? host?.querySelector('canvas') ?? document.querySelector('canvas.uni-canvas-canvas')) as HTMLCanvasElement | null;
    if (!canvas) throw new Error('canvas 未就绪');
    canvas.width = px;
    canvas.height = px;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建画布');
    ctx.fillStyle = '#fffefb';
    ctx.fillRect(0, 0, px, px);
    ctx.fillStyle = '#2a2118';
    drawModules((x, y, w, h) => ctx.fillRect(x, y, w, h));
    return canvas.toDataURL('image/png');
  }

  // 小程序
  return new Promise((resolve, reject) => {
    const ctx = uni.createCanvasContext(canvasId, componentInstance as never);
    ctx.setFillStyle('#fffefb');
    ctx.fillRect(0, 0, px, px);
    ctx.setFillStyle('#2a2118');
    drawModules((x, y, w, h) => ctx.fillRect(x, y, w, h));
    ctx.draw(false, () => {
      uni.canvasToTempFilePath(
        {
          canvasId,
          success: (res) => resolve(res.tempFilePath),
          fail: () => reject(new Error('二维码绘制失败')),
        },
        componentInstance as never,
      );
    });
  });
}
