<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { api, IS_H5, isLoggedIn, API_BASE } from '../../utils/api';
import type { Template } from '../../utils/api';
import { hasBindings } from '../../utils/personalize';

const platform = IS_H5 ? 'H5' : '微信小程序';
const apiBase = API_BASE;
const loggedIn = ref(false);
const templateCount = ref<number | null>(null);
const backendOk = ref(false);
const checking = ref(true);

// 精选模板（首页只展示 2 个，引导进入完整列表）
const featured = ref<Template[]>([]);

onMounted(async () => {
  loggedIn.value = isLoggedIn();
  await load();
});

async function load() {
  checking.value = true;
  try {
    const all = await api.templates();
    const usable = (Array.isArray(all) ? all : []).filter((t) => hasBindings(t.schema));
    templateCount.value = usable.length;
    backendOk.value = true;
    featured.value = usable.slice(0, 2);
  } catch (e) {
    templateCount.value = null;
    backendOk.value = false;
  } finally {
    checking.value = false;
  }
}

function goTemplates() {
  uni.navigateTo({ url: '/pages/templates/index' });
}
function goWorks() {
  if (!loggedIn.value) {
    uni.navigateTo({ url: '/pages/login/index' });
    return;
  }
  uni.navigateTo({ url: '/pages/works/index' });
}
function goTemplate(id: string) {
  uni.navigateTo({ url: `/pages/template-detail/index?id=${encodeURIComponent(id)}` });
}
</script>

<template>
  <view class="page">
    <!-- 品牌头 -->
    <view class="hero">
      <view class="brand">庆柬云</view>
      <view class="tagline">挑选模板 · 替换信息 · 一键成柬</view>
      <view class="hero-line" />
    </view>

    <!-- 主入口 -->
    <view class="entries">
      <view class="entry primary" @tap="goTemplates">
        <view class="entry-title">浏览请柬模板</view>
        <view class="entry-sub">{{ templateCount === null ? '—' : templateCount }} 款可选</view>
        <view class="entry-arrow">→</view>
      </view>
      <view class="entry" @tap="goWorks">
        <view class="entry-title">我的作品</view>
        <view class="entry-sub">{{ loggedIn ? '查看已制作的请柬' : '登录后查看' }}</view>
        <view class="entry-arrow">›</view>
      </view>
    </view>

    <!-- 精选模板 -->
    <view v-if="featured.length" class="section">
      <view class="section-head">
        <text class="h2">精选模板</text>
        <text class="more" @tap="goTemplates">查看全部 ›</text>
      </view>
      <view class="featured-row">
        <view v-for="t in featured" :key="t.id" class="featured-card surface" @tap="goTemplate(t.id)">
          <view class="thumb">
            <image v-if="t.cover" class="thumb-img" :src="t.cover" mode="aspectFill" />
            <view v-else class="thumb-ph">
              <text class="thumb-ph-char">囍</text>
            </view>
          </view>
          <view class="featured-name">{{ t.name }}</view>
          <view class="featured-meta muted">{{ t.category }}</view>
        </view>
      </view>
    </view>

    <!-- 环境自检（开发态信息，折叠感处理为低对比脚注） -->
    <view class="diagnostics">
      <view class="diag-row"><text>运行平台</text><text>{{ platform }}</text></view>
      <view class="diag-row"><text>后端状态</text><text :class="backendOk ? 'ok' : 'fail'">{{ checking ? '检测中' : backendOk ? '联通' : '离线' }}</text></view>
      <view class="diag-row"><text>API 基址</text><text class="mono">{{ apiBase }}</text></view>
    </view>
  </view>
</template>

<style scoped>
.page { min-height: 100vh; padding: 72rpx 40rpx 64rpx; box-sizing: border-box; }
.hero { margin-bottom: 56rpx; }
.brand { font-size: 72rpx; font-weight: 700; color: var(--brand); letter-spacing: 6rpx; line-height: 1.2; }
.tagline { margin-top: 16rpx; font-size: 30rpx; color: var(--muted); }
.hero-line { margin-top: 32rpx; width: 96rpx; height: 4rpx; background: var(--brand); border-radius: 2rpx; }

.entries { display: flex; flex-direction: column; gap: 24rpx; }
.entry {
  position: relative;
  background: var(--paper);
  border: 1rpx solid var(--line);
  border-radius: 18rpx;
  padding: 36rpx 40rpx;
}
.entry.primary { background: var(--brand); border-color: var(--brand); }
.entry-title { font-size: 36rpx; font-weight: 600; color: var(--ink); }
.entry.primary .entry-title { color: var(--paper); }
.entry-sub { margin-top: 10rpx; font-size: 26rpx; color: var(--muted); }
.entry.primary .entry-sub { color: rgba(255, 254, 251, 0.82); }
.entry-arrow { position: absolute; right: 40rpx; top: 50%; transform: translateY(-50%); font-size: 44rpx; color: var(--muted); }
.entry.primary .entry-arrow { color: var(--paper); }

.section { margin-top: 64rpx; }
.section-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 28rpx; }
.more { font-size: 26rpx; color: var(--jade); }
.featured-row { display: flex; gap: 24rpx; }
.featured-card { flex: 1; padding: 16rpx; overflow: hidden; }
.thumb { width: 100%; height: 260rpx; border-radius: 12rpx; overflow: hidden; background: var(--stone); }
.thumb-img { width: 100%; height: 100%; }
.thumb-ph { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; background: var(--stone); }
.thumb-ph-char { font-size: 96rpx; color: var(--brand-deep); opacity: 0.7; }
.featured-name { margin-top: 18rpx; font-size: 28rpx; font-weight: 600; color: var(--ink); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.featured-meta { margin-top: 6rpx; font-size: 24rpx; }

.diagnostics { margin-top: 72rpx; padding-top: 28rpx; border-top: 1rpx solid var(--line); }
.diag-row { display: flex; justify-content: space-between; padding: 8rpx 0; font-size: 22rpx; color: var(--muted); }
.mono { font-family: monospace; }
.ok { color: var(--success); }
.fail { color: var(--danger); }
</style>
