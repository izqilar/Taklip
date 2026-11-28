<script setup lang="ts">
/** 我的作品：已发布 / 草稿列表，入口来自结果页与个人中心。 */
import { ref, onMounted } from 'vue';
import { onPullDownRefresh } from '@dcloudio/uni-app';
import { api, ApiError, isLoggedIn } from '../../utils/api';
import type { Project } from '../../utils/api';

const list = ref<Project[]>([]);
const loading = ref(true);
const refreshing = ref(false);
const error = ref('');

async function load(silent = false) {
  if (!isLoggedIn()) {
    error.value = '请先登录';
    loading.value = false;
    return;
  }
  if (!silent) loading.value = true;
  error.value = '';
  try {
    list.value = await api.projects();
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : '加载失败，请重试';
  } finally {
    loading.value = false;
    refreshing.value = false;
    uni.stopPullDownRefresh();
  }
}

onMounted(() => load());
onPullDownRefresh(() => {
  refreshing.value = true;
  load(true);
});

function statusText(p: Project): string {
  if (p.status === 'published') return '已发布';
  if (p.status === 'review_pending') return '审核中';
  return '草稿';
}

function statusClass(p: Project): string {
  return p.status === 'published' ? 'published' : p.status === 'review_pending' ? 'pending' : 'draft';
}

function openProject(p: Project) {
  if (p.status === 'published' && p.publishCode) {
    uni.navigateTo({ url: `/pages/preview/index?code=${encodeURIComponent(p.publishCode)}` });
    return;
  }
  // 草稿续编：编辑页支持 projectId 直接加载
  uni.navigateTo({ url: `/pages/edit/index?projectId=${encodeURIComponent(p.id)}` });
}

function goTemplates() {
  uni.redirectTo({ url: '/pages/templates/index' });
}

function goLogin() {
  uni.navigateTo({ url: '/pages/login/index' });
}
</script>

<template>
  <view class="page">
    <view class="header">
      <view class="h2">我的作品</view>
      <view class="muted">共 {{ list.length }} 份请柬</view>
    </view>

    <view v-if="loading" class="empty">正在加载…</view>
    <view v-else-if="error" class="empty">
      <view>{{ error }}</view>
      <button v-if="error === '请先登录'" class="btn-primary retry" @tap="goLogin">去登录</button>
      <button v-else class="btn-ghost retry" @tap="load()">重试</button>
    </view>
    <view v-else-if="list.length === 0" class="empty">
      <view>还没有作品</view>
      <button class="btn-primary retry" @tap="goTemplates">去选模板</button>
    </view>

    <view v-else class="list">
      <view v-for="p in list" :key="p.id" class="item surface" @tap="openProject(p)">
        <image v-if="p.cover" class="cover" :src="p.cover" mode="aspectFill" />
        <view v-else class="cover cover-ph"><text>请柬</text></view>
        <view class="info">
          <view class="title">{{ p.title }}</view>
          <view class="meta">
            <text class="status" :class="statusClass(p)">{{ statusText(p) }}</text>
            <text v-if="p.updatedAt" class="time tnum">{{ p.updatedAt.slice(0, 10) }}</text>
          </view>
        </view>
        <text class="arrow">›</text>
      </view>
    </view>
  </view>
</template>

<style scoped>
.page { min-height: 100vh; padding: 32rpx; box-sizing: border-box; }
.header { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 28rpx; }
.list { display: flex; flex-direction: column; gap: 20rpx; }
.item { display: flex; align-items: center; padding: 20rpx; gap: 24rpx; }
.cover { width: 140rpx; height: 176rpx; border-radius: 10rpx; flex: none; }
.cover-ph { background: var(--stone-deep); display: flex; align-items: center; justify-content: center; color: var(--muted); font-size: 26rpx; }
.info { flex: 1; min-width: 0; }
.title { font-size: 30rpx; font-weight: 600; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.meta { display: flex; align-items: center; gap: 16rpx; margin-top: 12rpx; }
.status { font-size: 22rpx; padding: 4rpx 14rpx; border-radius: 20rpx; }
.status.published { color: var(--success); background: rgba(29, 122, 107, 0.1); }
.status.pending { color: var(--gold); background: rgba(184, 137, 58, 0.1); }
.status.draft { color: var(--muted); background: var(--stone); }
.time { font-size: 22rpx; color: var(--muted); }
.arrow { font-size: 44rpx; color: var(--muted); }
.retry { margin-top: 28rpx; width: 320rpx; }
</style>
