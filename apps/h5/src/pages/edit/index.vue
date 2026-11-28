<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue';
import SchemaCanvas from '../../components/SchemaCanvas.vue';
import { api, ApiError } from '../../utils/api';
import type { Project, ProjectSchema, Template } from '../../utils/api';
import { collectFields, personalize } from '../../utils/personalize';
import type { VariableField } from '../../utils/personalize';
import { pickAndUploadImage } from '../../utils/platform';

const project = ref<Project | null>(null);
const fields = ref<VariableField[]>([]);
const values = ref<Record<string, string>>({});
const title = ref('');
const loading = ref(true);
const saving = ref(false);
const error = ref('');
const dirty = ref(false);

/** 实时预览：values 变化 → 防抖重算 schema */
const previewSchema = ref<ProjectSchema | null>(null);
const pageIndex = ref(0);
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

onMounted(async () => {
  const pages = getCurrentPages();
  const current = pages[pages.length - 1] as unknown as { options?: Record<string, string> };
  const templateId = current?.options?.id;
  const projectId = current?.options?.projectId;
  if (!templateId && !projectId) {
    error.value = '未找到模板或作品';
    loading.value = false;
    return;
  }
  try {
    // projectId：续编已有作品；否则用模板创建作品
    const p = projectId
      ? await api.project(decodeURIComponent(projectId))
      : await api.useTemplate(decodeURIComponent(templateId!));
    initProject(p);
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : '加载作品失败，请重试';
  } finally {
    loading.value = false;
  }
});

function initProject(p: Project) {
  project.value = p;
  title.value = p.title;
  fields.value = collectFields(p.schema);
  const init: Record<string, string> = {};
  for (const f of fields.value) {
    init[f.key] = f.type === 'image' ? '' : f.sample;
  }
  values.value = init;
  previewSchema.value = personalize(p.schema, init);
  dirty.value = false;
}

// 防抖刷新预览
watch(
  values,
  () => {
    if (!project.value) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      previewSchema.value = personalize(project.value!.schema, values.value);
      dirty.value = true;
    }, 150);
  },
  { deep: true },
);

function isRequiredMissing(): boolean {
  return fields.value.some((f) => f.required && !values.value[f.key]?.trim());
}

/** 保存草稿（不发布） */
async function saveDraft(): Promise<boolean> {
  if (!project.value) return false;
  saving.value = true;
  try {
    const schema = personalize(project.value.schema, values.value);
    await api.updateProject(project.value.id, { schema, title: title.value });
    dirty.value = false;
    uni.showToast({ title: '已保存', icon: 'success' });
    return true;
  } catch (e) {
    uni.showToast({ title: e instanceof ApiError ? e.message : '保存失败', icon: 'none' });
    return false;
  } finally {
    saving.value = false;
  }
}

/** 生成：先保存，再发布，跳结果页 */
async function generate() {
  if (!project.value) return;
  if (isRequiredMissing()) {
    uni.showToast({ title: '请填写必填项', icon: 'none' });
    return;
  }
  const ok = await saveDraft();
  if (!ok) return;
  saving.value = true;
  try {
    const result = await api.publish(project.value.id);
    uni.navigateTo({
      url: `/pages/result/index?code=${encodeURIComponent(result.publishCode)}&title=${encodeURIComponent(result.title)}`,
    });
  } catch (e) {
    uni.showToast({ title: e instanceof ApiError ? e.message : '生成失败', icon: 'none' });
  } finally {
    saving.value = false;
  }
}

/** 图片占位符：选择并上传 */
async function onPickImage(key: string) {
  try {
    const url = await pickAndUploadImage();
    values.value[key] = url;
  } catch (e) {
    const msg = e instanceof ApiError ? e.message : '图片上传失败';
    if (msg !== '已取消选择') uni.showToast({ title: msg, icon: 'none' });
  }
}

/** 传整个 event，避免模板里 $event.detail.value 被 vue-tsc 推断为 number */
function onInput(key: string, e: unknown) {
  const detail = (e as { detail?: { value?: unknown } })?.detail;
  const val = detail?.value;
  values.value[key] = typeof val === 'string' ? val : String(val ?? '');
}
</script>

<template>
  <view class="page">
    <view v-if="loading" class="empty">正在准备编辑…</view>
    <view v-else-if="error" class="empty">{{ error }}</view>
    <block v-else-if="project && previewSchema">
      <!-- 实时预览 -->
      <view class="preview-section">
        <view class="section-label">实时预览</view>
        <view class="preview-scale">
          <SchemaCanvas :schema="previewSchema" :page-index="pageIndex" />
        </view>
      </view>

      <!-- 标题 -->
      <view class="form-section surface">
        <view class="field-label">请柬标题</view>
        <input v-model="title" class="field" placeholder="给请柬起个名字" placeholder-class="ph" />
      </view>

      <!-- 动态表单：字段清单由 binding 决定 -->
      <view class="form-section surface">
        <view class="section-label">填写个体信息 <text class="required-hint">（{{ fields.length }} 项）</text></view>
        <view v-for="f in fields" :key="f.key" class="form-field">
          <view class="field-head">
            <text class="field-name">{{ f.label }}</text>
            <text v-if="f.required" class="required-star">必填</text>
          </view>

          <!-- 图片字段 -->
          <view v-if="f.type === 'image'" class="image-picker" @tap="onPickImage(f.key)">
            <image v-if="values[f.key]" class="picked-img" :src="values[f.key]" mode="aspectFill" />
            <view v-else class="picker-ph">
              <text class="picker-icon">＋</text>
              <text class="picker-text">选择图片</text>
            </view>
          </view>

          <!-- 长文本字段：邀约文案/正文/祝福语等 -->
          <textarea
            v-else-if="['invitation', 'content', 'info', 'blessing', 'requirements', 'highlights'].includes(f.key)"
            class="field textarea"
            :value="values[f.key]"
            maxlength="500"
            placeholder="请输入"
            placeholder-class="ph"
            @input="onInput(f.key, $event)"
          />

          <!-- 普通文本字段 -->
          <input
            v-else
            class="field"
            :value="values[f.key]"
            maxlength="100"
            placeholder="请输入"
            placeholder-class="ph"
            @input="onInput(f.key, $event)"
          />
        </view>
      </view>

      <view class="bottom-space" />
      <!-- 操作栏 -->
      <view class="action-bar">
        <button class="btn-ghost save-btn" :disabled="saving" @tap="saveDraft">保存</button>
        <button class="btn-primary gen-btn" :disabled="saving" @tap="generate">
          {{ saving ? '处理中…' : '生成请柬' }}
        </button>
      </view>
    </block>
  </view>
</template>

<style scoped>
.page { min-height: 100vh; padding: 32rpx 32rpx 180rpx; box-sizing: border-box; }
.section-label { font-size: 30rpx; font-weight: 600; color: var(--ink); margin-bottom: 20rpx; }
.required-hint { font-size: 24rpx; color: var(--muted); font-weight: 400; }

.preview-section { margin-bottom: 32rpx; }
.preview-scale { width: 100%; transform-origin: top center; border-radius: 16rpx; overflow: hidden; box-shadow: 0 16rpx 48rpx rgba(42, 33, 24, 0.14); }

.form-section { padding: 32rpx; margin-bottom: 24rpx; }
.field-label { font-size: 26rpx; color: var(--muted); margin-bottom: 12rpx; }
.ph { color: #6e5f4a; }
.form-field { margin-top: 32rpx; }
.form-field:first-of-type { margin-top: 8rpx; }
.field-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12rpx; }
.field-name { font-size: 28rpx; color: var(--ink); font-weight: 500; }
.required-star { font-size: 22rpx; color: var(--danger); }
.textarea { height: 180rpx; padding-top: 18rpx; }

.image-picker {
  width: 100%;
  height: 280rpx;
  border: 1rpx dashed var(--line);
  border-radius: 12rpx;
  overflow: hidden;
  background: var(--stone);
  display: flex;
  align-items: center;
  justify-content: center;
}
.picked-img { width: 100%; height: 100%; }
.picker-ph { display: flex; flex-direction: column; align-items: center; gap: 8rpx; }
.picker-icon { font-size: 64rpx; color: var(--brand); line-height: 1; }
.picker-text { font-size: 26rpx; color: var(--muted); }

.bottom-space { height: 40rpx; }
.action-bar {
  position: fixed; left: 0; right: 0; bottom: 0;
  display: flex; gap: 20rpx;
  padding: 20rpx 32rpx calc(20rpx + env(safe-area-inset-bottom));
  background: var(--paper); border-top: 1rpx solid var(--line);
}
.save-btn { width: 240rpx; }
.gen-btn { flex: 1; }
</style>
