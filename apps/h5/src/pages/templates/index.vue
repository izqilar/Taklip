<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { onPullDownRefresh } from '@dcloudio/uni-app';
import { api } from '../../utils/api';
import type { Template } from '../../utils/api';
import { hasBindings } from '../../utils/personalize';

const CATEGORY_LABEL: Record<string, string> = {
  wedding: '婚礼',
  birthday: '生日',
  festival: '节日',
  conference: '会议',
  brand: '品牌',
  marketing: '营销',
  education: '教育',
  birthday_celebration: '寿宴',
  housewarming: '乔迁',
  school_promotion: '升学',
  memorial: '纪念',
  opening: '开业',
  biz_social: '商务',
  recruitment: '招聘',
  social_gathering: '聚会',
  '节日邀请': '节日邀请',
  请柬: '请柬',
};

const all = ref<Template[]>([]);
const categories = ref<string[]>([]);
const activeCategory = ref('all');
const keyword = ref('');
const loading = ref(false);
const error = ref('');

onMounted(load);
onPullDownRefresh(async () => {
  await load();
  uni.stopPullDownRefresh();
});

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const [list, cats] = await Promise.all([api.templates(), api.templateCategories()]);
    // 模板准入：仅保留含 binding 的可用模板（文档 §7.3）
    all.value = (Array.isArray(list) ? list : []).filter((t) => hasBindings(t.schema));
    categories.value = Array.isArray(cats) ? cats : [];
  } catch (e) {
    error.value = '模板加载失败，请下拉重试';
  } finally {
    loading.value = false;
  }
}

const filtered = computed(() => {
  let list = all.value;
  if (activeCategory.value !== 'all') {
    list = list.filter((t) => t.category === activeCategory.value);
  }
  const kw = keyword.value.trim().toLowerCase();
  if (kw) {
    list = list.filter((t) => t.name.toLowerCase().includes(kw) || t.tags?.some((x) => x.toLowerCase().includes(kw)));
  }
  return list;
});

/** 只展示有模板的分类，避免空 Tab */
const usedCategories = computed(() =>
  categories.value.filter((c) => all.value.some((t) => t.category === c)),
);

function catLabel(c: string): string {
  return CATEGORY_LABEL[c] ?? c;
}
function goDetail(id: string) {
  uni.navigateTo({ url: `/pages/template-detail/index?id=${encodeURIComponent(id)}` });
}
</script>

<template>
  <view class="page">
    <!-- 搜索 -->
    <view class="search-wrap">
      <input
        v-model="keyword"
        class="search"
        placeholder="搜索模板名称"
        placeholder-class="ph"
        confirm-type="search"
      />
    </view>

    <!-- 分类横滑 -->
    <scroll-view class="cats" scroll-x>
      <view class="cats-inner">
        <view
          class="cat"
          :class="{ active: activeCategory === 'all' }"
          @tap="activeCategory = 'all'"
        >全部</view>
        <view
          v-for="c in usedCategories"
          :key="c"
          class="cat"
          :class="{ active: activeCategory === c }"
          @tap="activeCategory = c"
        >{{ catLabel(c) }}</view>
      </view>
    </scroll-view>

    <view v-if="loading" class="empty">{{ all.length ? '加载中…' : '正在加载模板…' }}</view>
    <view v-else-if="error" class="empty">{{ error }}</view>
    <view v-else-if="!filtered.length" class="empty">没有匹配的模板，换个关键词试试</view>

    <!-- 卡片流（单列竖版，模板是竖屏请柬） -->
    <view v-else class="list">
      <view v-for="t in filtered" :key="t.id" class="card surface" @tap="goDetail(t.id)">
        <view class="thumb">
          <image v-if="t.cover" class="thumb-img" :src="t.cover" mode="aspectFill" />
          <view v-else class="thumb-ph"><text class="ph-char">囍</text></view>
          <view class="badge">{{ catLabel(t.category) }}</view>
        </view>
        <view class="card-body">
          <view class="name">{{ t.name }}</view>
          <view class="meta">
            <text class="muted">{{ catLabel(t.category) }}</text>
            <text class="uses tnum">{{ t.useCount ?? 0 }} 人使用</text>
          </view>
        </view>
      </view>
    </view>
  </view>
</template>

<style scoped>
.page { min-height: 100vh; padding: 28rpx 32rpx 64rpx; box-sizing: border-box; }
.search-wrap { margin-bottom: 24rpx; }
.search {
  background: var(--paper);
  border: 1rpx solid var(--line);
  border-radius: 999rpx;
  padding: 18rpx 32rpx;
  font-size: 28rpx;
  height: 76rpx;
}
.ph { color: #6e5f4a; }

.cats { width: 100%; white-space: nowrap; margin-bottom: 28rpx; }
.cats-inner { display: inline-flex; gap: 16rpx; }
.cat {
  display: inline-block;
  padding: 12rpx 28rpx;
  font-size: 26rpx;
  color: var(--muted);
  background: var(--paper);
  border: 1rpx solid var(--line);
  border-radius: 999rpx;
}
.cat.active { color: var(--paper); background: var(--brand); border-color: var(--brand); }

.list { display: flex; flex-direction: column; gap: 28rpx; }
.card { overflow: hidden; }
.thumb { position: relative; width: 100%; height: 400rpx; background: var(--stone); }
.thumb-img { width: 100%; height: 100%; }
.thumb-ph { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; }
.ph-char { font-size: 140rpx; color: var(--brand-deep); opacity: 0.6; }
.badge {
  position: absolute; left: 20rpx; top: 20rpx;
  background: rgba(42, 33, 24, 0.72);
  color: var(--paper);
  font-size: 22rpx;
  padding: 8rpx 18rpx;
  border-radius: 999rpx;
}
.card-body { padding: 24rpx 28rpx 28rpx; }
.name { font-size: 32rpx; font-weight: 600; color: var(--ink); }
.meta { display: flex; justify-content: space-between; margin-top: 12rpx; font-size: 24rpx; }
.uses { color: var(--muted); }
</style>
