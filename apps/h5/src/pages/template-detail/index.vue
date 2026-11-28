<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import SchemaCanvas from '../../components/SchemaCanvas.vue';
import { api, isLoggedIn } from '../../utils/api';
import type { Template } from '../../utils/api';
import { collectFields, hasBindings } from '../../utils/personalize';
import type { VariableField } from '../../utils/personalize';

const tpl = ref<Template | null>(null);
const fields = ref<VariableField[]>([]);
const loading = ref(true);
const error = ref('');
const pageIndex = ref(0);

onMounted(async () => {
  const pages = getCurrentPages();
  const current = pages[pages.length - 1] as unknown as { options?: Record<string, string> };
  const id = current?.options?.id;
  if (!id) {
    error.value = '未找到模板';
    loading.value = false;
    return;
  }
  try {
    const t = await api.template(decodeURIComponent(id));
    if (!hasBindings(t.schema)) {
      error.value = '该模板暂不支持在线编辑';
    } else {
      tpl.value = t;
      fields.value = collectFields(t.schema);
    }
  } catch {
    error.value = '模板加载失败';
  } finally {
    loading.value = false;
  }
});

const pageCount = computed(() => tpl.value?.schema?.pages?.length ?? 0);

function startMake() {
  if (!tpl.value) return;
  if (!isLoggedIn()) {
    uni.navigateTo({ url: '/pages/login/index' });
    return;
  }
  uni.navigateTo({ url: `/pages/edit/index?id=${encodeURIComponent(tpl.value.id)}` });
}
</script>

<template>
  <view class="page">
    <view v-if="loading" class="empty">正在加载模板…</view>
    <view v-else-if="error" class="empty">{{ error }}</view>
    <block v-else-if="tpl">
      <!-- 预览画布 -->
      <view class="preview-wrap">
        <view class="preview-scale">
          <SchemaCanvas :schema="tpl.schema" :page-index="pageIndex" />
        </view>
        <view v-if="pageCount > 1" class="page-dots">
          <view
            v-for="(_, i) in pageCount"
            :key="i"
            class="dot"
            :class="{ active: i === pageIndex }"
            @tap="pageIndex = i"
          />
        </view>
      </view>

      <!-- 模板信息 -->
      <view class="info surface">
        <view class="h2">{{ tpl.name }}</view>
        <view class="muted meta-line">
          <text>{{ fields.length }} 处可编辑信息</text>
          <text class="tnum">{{ tpl.useCount ?? 0 }} 人使用</text>
        </view>
      </view>

      <!-- 可编辑字段预览 -->
      <view class="fields surface">
        <view class="fields-title">你将可以修改</view>
        <view v-for="f in fields" :key="f.key" class="field-row">
          <view class="field-name">{{ f.label }}</view>
          <view class="field-sample muted">{{ f.type === 'image' ? '图片' : f.sample }}</view>
        </view>
      </view>

      <view class="action-bar">
        <button class="btn-primary" @tap="startMake">立即制作</button>
      </view>
    </block>
  </view>
</template>

<style scoped>
.page { min-height: 100vh; padding: 32rpx 32rpx 160rpx; box-sizing: border-box; }
.preview-wrap { display: flex; flex-direction: column; align-items: center; }
/* 画布 750rpx 按屏宽等比缩放（文档 §5.6） */
.preview-scale { width: 100%; max-width: 750rpx; transform-origin: top center; border-radius: 16rpx; overflow: hidden; box-shadow: 0 16rpx 48rpx rgba(42, 33, 24, 0.14); }
.page-dots { display: flex; gap: 12rpx; margin-top: 24rpx; }
.dot { width: 12rpx; height: 12rpx; border-radius: 50%; background: var(--stone-deep); }
.dot.active { background: var(--brand); }

.info { margin-top: 36rpx; padding: 32rpx; }
.meta-line { display: flex; justify-content: space-between; margin-top: 16rpx; font-size: 26rpx; }
.fields { margin-top: 24rpx; padding: 32rpx; }
.fields-title { font-size: 30rpx; font-weight: 600; margin-bottom: 16rpx; }
.field-row { display: flex; justify-content: space-between; align-items: center; padding: 18rpx 0; border-bottom: 1rpx solid var(--line); }
.field-row:last-child { border-bottom: none; }
.field-name { font-size: 28rpx; color: var(--ink); }
.field-sample { max-width: 60%; text-align: right; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 26rpx; }

.action-bar { position: fixed; left: 0; right: 0; bottom: 0; padding: 20rpx 32rpx calc(20rpx + env(safe-area-inset-bottom)); background: var(--paper); border-top: 1rpx solid var(--line); }
</style>
