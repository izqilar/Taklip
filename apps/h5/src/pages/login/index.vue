<script setup lang="ts">
import { ref } from 'vue';
import { api, IS_H5, setToken, ApiError } from '../../utils/api';

const account = ref('');
const password = ref('');
const loading = ref(false);
const error = ref('');

/** 登录后回跳：uni-app 用 redirectTo 避免回退到登录页 */
function afterLogin() {
  const pages = getCurrentPages();
  // 若从编辑页被踢来登录，返回上一页；否则回首页
  if (pages.length > 1) uni.navigateBack();
  else uni.reLaunch({ url: '/pages/index/index' });
}

async function onPhoneLogin() {
  error.value = '';
  if (!account.value.trim()) {
    error.value = '请输入手机号';
    return;
  }
  if (password.value.length < 6) {
    error.value = '密码至少 6 位';
    return;
  }
  loading.value = true;
  try {
    const res = await api.login(account.value.trim(), password.value);
    setToken(res.accessToken, res.refreshToken);
    uni.showToast({ title: '登录成功', icon: 'success' });
    setTimeout(afterLogin, 600);
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : '登录失败，请重试';
  } finally {
    loading.value = false;
  }
}

async function onMpLogin() {
  error.value = '';
  loading.value = true;
  try {
    const loginRes = await new Promise<UniApp.LoginRes>((resolve, reject) => {
      uni.login({ provider: 'weixin', success: resolve, fail: reject });
    });
    const res = await api.mpLogin(loginRes.code);
    setToken(res.accessToken, res.refreshToken);
    uni.showToast({ title: '登录成功', icon: 'success' });
    setTimeout(afterLogin, 600);
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : '微信登录失败，请重试';
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <view class="page">
    <view class="brand-block">
      <view class="brand">庆柬云</view>
      <view class="tagline">登录后开始制作你的请柬</view>
    </view>

    <view class="surface card">
      <!-- H5：手机号 + 密码 -->
      <block v-if="IS_H5">
        <view class="field-label">手机号</view>
        <input
          v-model="account"
          class="field"
          type="number"
          maxlength="11"
          placeholder="请输入手机号"
          placeholder-class="ph"
        />
        <view class="field-label">密码</view>
        <input
          v-model="password"
          class="field"
          password
          maxlength="64"
          placeholder="请输入密码"
          placeholder-class="ph"
          @confirm="onPhoneLogin"
        />
        <button class="btn-primary submit" :disabled="loading" @tap="onPhoneLogin">
          {{ loading ? '登录中…' : '登录' }}
        </button>
      </block>

      <!-- 小程序：微信一键登录 -->
      <block v-else>
        <view class="mp-hint">使用微信账号快速登录，无需密码</view>
        <button class="btn-primary submit" :disabled="loading" @tap="onMpLogin">
          {{ loading ? '登录中…' : '微信一键登录' }}
        </button>
      </block>

      <view v-if="error" class="error">{{ error }}</view>
    </view>

    <view class="foot muted">登录即表示同意平台服务协议与隐私政策</view>
  </view>
</template>

<style scoped>
.page { min-height: 100vh; padding: 120rpx 48rpx 48rpx; box-sizing: border-box; }
.brand-block { margin-bottom: 64rpx; }
.brand { font-size: 64rpx; font-weight: 700; color: var(--brand); letter-spacing: 4rpx; }
.tagline { margin-top: 16rpx; font-size: 30rpx; color: var(--muted); }
.card { padding: 48rpx 40rpx; }
.field-label { font-size: 26rpx; color: var(--muted); margin: 24rpx 0 12rpx; }
.ph { color: #6e5f4a; }
.submit { margin-top: 48rpx; width: 100%; }
.mp-hint { font-size: 28rpx; color: var(--muted); text-align: center; padding: 48rpx 0 16rpx; }
.error { margin-top: 24rpx; font-size: 26rpx; color: var(--danger); text-align: center; }
.foot { margin-top: 48rpx; text-align: center; font-size: 24rpx; }
</style>
