/**
 * 平台差异隔离层（T7）：图片选择、分享、登录授权。
 * 双端页面调用同一接口，差异在此收敛，页面不写条件编译指令。
 */
import { IS_H5, api, getToken, ApiError } from './api';

/** 选择并上传图片，返回可写入 schema 的 URL。 */
export function pickAndUploadImage(): Promise<string> {
  return new Promise((resolve, reject) => {
    uni.chooseImage({
      count: 1,
      sizeType: ['compressed'],
      sourceType: IS_H5 ? ['album'] : ['album', 'camera'],
      success: async (res) => {
        const filePath = res.tempFilePaths?.[0];
        if (!filePath) {
          reject(new ApiError('未选择图片', 0));
          return;
        }
        try {
          const asset = await api.upload(filePath);
          resolve(asset.url);
        } catch (e) {
          reject(e);
        }
      },
      fail: () => reject(new ApiError('已取消选择', 0)),
    });
  });
}

/** 分享请柬：H5 复制链接，小程序调用原生分享能力。 */
export function shareInvitation(url: string, title: string): Promise<void> {
  if (!IS_H5) {
    // 小程序：设置转发信息后，用户点右上角转发（无法主动拉起）
    uni.showToast({ title: '点右上角转发给亲友', icon: 'none' });
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    // #ifdef H5
    const nav = navigator as Navigator & { clipboard?: { writeText(t: string): Promise<void> } };
    if (nav.clipboard?.writeText) {
      nav.clipboard
        .writeText(url)
        .then(() => {
          uni.showToast({ title: '链接已复制', icon: 'success' });
          resolve();
        })
        .catch(reject);
      return;
    }
    // #endif
    uni.setClipboardData({
      data: url,
      success: () => {
        uni.showToast({ title: '链接已复制', icon: 'success' });
        resolve();
      },
      fail: reject,
    });
  });
}

/** 是否已登录（暴露给页面统一判断）。 */
export function requireLogin(): boolean {
  if (!getToken()) {
    uni.navigateTo({ url: '/pages/login/index' });
    return false;
  }
  return true;
}
