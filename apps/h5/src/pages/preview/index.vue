<script setup lang="ts">
/**
 * 已发布请柬预览：与宾客打开的 /p/:code 内容一致。
 * 复用 SchemaCanvas，保证「制作时所见 == 分享后所得」。
 */
import { ref, onMounted } from 'vue';
import SchemaCanvas from '../../components/SchemaCanvas.vue';
import { api, ApiError } from '../../utils/api';
import type { ProjectSchema } from '../../utils/api';

const title = ref('');
const schema = ref<ProjectSchema | null>(null);
const pageIndex = ref(0);
const loading = ref(true);
const error = ref('');

onMounted(async () => {
  const pages = getCurrentPages();
  const current = pages[pages.length - 1] as unknown as { options?: Record<string, string> };
  const code = current?.options?.code ? decodeURIComponent(current.options.code) : '';
  if (!code) {
    error.value = '请柬链接无效';
    loading.value = false;
    return;
  }
  try {
    const res = await api.published(code);
    title.value = res.title || '请柬';
    schema.value = res.schema;
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : '请柬加载失败';
  } finally {
    loading.value = false;
  }
});

function prev() {
  if (pageIndex.value > 0) pageIndex.value--;
}
function next() {
  if (schema.value && pageIndex.value < schema.value.pages.length - 1) pageIndex.value++;
}
</script>

<template>
  <view class="page">
    <view v-if="loading" class="empty">正在打开请柬…</view>
    <view v-else-if="error" class="empty">{{ error }}</view>
    <block v-else-if="schema">
      <view class="canvas-wrap">
        <SchemaCanvas :schema="schema" :page-index="pageIndex" />
      </view>
      <view v-if="schema.pages.length > 1" class="pager">
        <view class="pager-btn" :class="{ disabled: pageIndex === 0 }" @tap="prev">‹</view>
        <text class="pager-num tnum">{{ pageIndex + 1 }} / {{ schema.pages.length }}</text>
        <view class="pager-btn" :class="{ disabled: pageIndex === schema.pages.length - 1 }" @tap="next">›</view>
      </view>
    </block>
  </view>
</template>

<style scoped>
.page { min-height: 100vh; background: var(--stone); padding-bottom: 40rpx; }
.canvas-wrap { width: 100%; overflow: hidden; }
.pager { display: flex; align-items: center; justify-content: center; gap: 48rpx; padding: 32rpx; }
.pager-btn {
  width: 72rpx; height: 72rpx; line-height: 68rpx; text-align: center;
  border-radius: 50%; border: 1rpx solid var(--line); background: var(--paper);
  font-size: 44rpx; color: var(--ink);
}
.pager-btn.disabled { opacity: 0.3; }
.pager-num { font-size: 26rpx; color: var(--muted); }
</style>
