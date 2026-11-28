<script setup lang="ts">
/**
 * 制作完成页：分享链接 + 二维码 + 后续入口。
 * 二维码只在用户主动进入本页时生成，不阻塞发布链路。
 */
import { ref, onMounted, getCurrentInstance, nextTick } from 'vue';
import { api, IS_H5 } from '../../utils/api';
import { makeQrCode } from '../../utils/qrcode';

const publishCode = ref('');
const title = ref('');
const shareUrl = ref('');
const qrSrc = ref('');
const qrError = ref(false);
const instance = getCurrentInstance();

onMounted(() => {
  const pages = getCurrentPages();
  const current = pages[pages.length - 1] as unknown as { options?: Record<string, string> };
  const code = current?.options?.code ? decodeURIComponent(current.options.code) : '';
  publishCode.value = code;
  title.value = current?.options?.title ? decodeURIComponent(current.options.title) : '我的请柬';
  shareUrl.value = code ? api.shareUrl(code) : '';
  if (shareUrl.value) nextTick(() => generateQr());
});

async function generateQr() {
  try {
    qrSrc.value = await makeQrCode(shareUrl.value, 'share-qr', instance?.proxy);
  } catch {
    qrError.value = true;
  }
}

function copyLink() {
  if (!shareUrl.value) return;
  // #ifdef H5
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(shareUrl.value).then(() => uni.showToast({ title: '链接已复制', icon: 'success' })).catch(() => fallbackCopy());
    return;
  }
  fallbackCopy();
  // #endif
  // #ifndef H5
  uni.setClipboardData({ data: shareUrl.value, success: () => uni.showToast({ title: '链接已复制', icon: 'success' }) });
  // #endif
}

/** H5 非安全上下文（局域网 http）剪贴板 API 不可用时的降级 */
function fallbackCopy() {
  // #ifdef H5
  const ta = document.createElement('textarea');
  ta.value = shareUrl.value;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    uni.showToast({ title: '链接已复制', icon: 'success' });
  } catch {
    uni.showToast({ title: '请长按链接复制', icon: 'none' });
  }
  document.body.removeChild(ta);
  // #endif
}

/** 小程序原生分享走 onShareAppMessage（见下）；H5 微信内分享需 JS-SDK（依赖认证服务号） */
function share() {
  if (!IS_H5) {
    uni.showToast({ title: '点击右上角分享给好友', icon: 'none' });
    return;
  }
  copyLink();
}

function goPreview() {
  uni.navigateTo({ url: `/pages/preview/index?code=${encodeURIComponent(publishCode.value)}` });
}

function goWorks() {
  uni.redirectTo({ url: '/pages/works/index' });
}
</script>

<script lang="ts">
export default {
  onShareAppMessage() {
    const pages = getCurrentPages();
    const current = pages[pages.length - 1] as unknown as { options?: Record<string, string> };
    const code = current?.options?.code ? decodeURIComponent(current.options.code) : '';
    const title = current?.options?.title ? decodeURIComponent(current.options.title) : '我的请柬';
    return {
      title,
      path: `/pages/preview/index?code=${code}`,
    };
  },
};
</script>

<template>
  <view class="page">
    <view class="success-badge surface">
      <view class="check">✓</view>
      <view class="h2">请柬制作完成</view>
      <view class="muted">{{ title }} 已发布，可以分享给亲友了</view>
    </view>

    <view class="qr-card surface">
      <view class="section-label">扫码查看</view>
      <view class="qr-box">
        <image v-if="qrSrc" class="qr-img" :src="qrSrc" mode="widthFix" />
        <canvas v-else class="qr-canvas" canvas-id="share-qr" id="share-qr" type="2d" />
        <view v-if="qrError" class="qr-fallback">二维码生成失败，请复制链接分享</view>
      </view>
      <view class="qr-hint muted">亲友扫码或复制链接即可打开请柬</view>
    </view>

    <view class="link-card surface">
      <view class="section-label">请柬链接</view>
      <view class="link-row">
        <text class="link-text tnum">{{ shareUrl }}</text>
        <button class="copy-btn" @tap="copyLink">复制</button>
      </view>
    </view>

    <view class="actions">
      <button class="btn-primary" @tap="goPreview">查看请柬</button>
      <button class="btn-ghost" @tap="share">分享给好友</button>
      <view class="text-link" @tap="goWorks">查看我的作品 →</view>
    </view>
  </view>
</template>

<style scoped>
.page { min-height: 100vh; padding: 48rpx 32rpx 64rpx; box-sizing: border-box; }
.success-badge { padding: 48rpx 32rpx; text-align: center; margin-bottom: 28rpx; }
.check {
  width: 88rpx; height: 88rpx; line-height: 88rpx; margin: 0 auto 20rpx;
  border-radius: 50%; background: var(--success); color: #fff;
  font-size: 48rpx; font-weight: 700;
}
.section-label { font-size: 28rpx; font-weight: 600; color: var(--ink); margin-bottom: 20rpx; }

.qr-card { padding: 32rpx; text-align: center; margin-bottom: 28rpx; }
.qr-box {
  width: 400rpx; height: 400rpx; margin: 0 auto 20rpx;
  display: flex; align-items: center; justify-content: center;
  background: #fffefb; border: 1rpx solid var(--line); border-radius: 12rpx;
  position: relative; overflow: hidden;
}
.qr-img { width: 400rpx; height: 400rpx; }
.qr-canvas { position: absolute; width: 400rpx; height: 400rpx; left: 0; top: 0; }
.qr-fallback { position: absolute; font-size: 24rpx; color: var(--muted); }
.qr-hint { font-size: 24rpx; }

.link-card { padding: 32rpx; margin-bottom: 40rpx; }
.link-row { display: flex; align-items: center; gap: 16rpx; }
.link-text {
  flex: 1; min-width: 0; font-size: 24rpx; color: var(--jade);
  word-break: break-all; line-height: 1.5;
}
.copy-btn {
  flex: none; margin: 0; padding: 0 28rpx; height: 68rpx; line-height: 68rpx;
  background: var(--brand); color: #fff; font-size: 26rpx; border-radius: 10rpx;
}
.copy-btn::after { border: none; }

.actions > button { width: 100%; margin-bottom: 20rpx; }
.text-link { text-align: center; color: var(--jade); font-size: 26rpx; padding: 20rpx; }
</style>
