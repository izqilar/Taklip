<script setup lang="ts">
/**
 * schema → uni-app 原生渲染（文档 §9.2）。
 * 用 view/text/image 映射元素，绝对定位按 375px 设计稿等比缩放。
 * 与成品预览共用同一组件，保证「预览所见 == 成品」。
 */
import { computed } from 'vue';
import type { ProjectSchema, SchemaElement } from '../utils/api';

const props = defineProps<{
  schema: ProjectSchema;
  pageIndex?: number;
  /** 是否按容器宽度等比缩放（预览用），false 则按原始 px */
  responsive?: boolean;
}>();

const DESIGN_WIDTH = 375;
const DESIGN_HEIGHT = 667;

const page = computed(() => props.schema.pages?.[props.pageIndex ?? 0]);
const pageHeight = computed(() => page.value?.height || DESIGN_HEIGHT);

/** rpx 换算：设计稿 375px = 750rpx，所以 px * 2 = rpx */
function rpx(px: number | undefined): string {
  return `${Math.round((px ?? 0) * 2)}rpx`;
}

function styleOf(el: SchemaElement): Record<string, string> {
  const s: Record<string, string> = {
    position: 'absolute',
    left: rpx(el.x),
    top: rpx(el.y),
    width: rpx(el.width),
    zIndex: String(el.zIndex ?? 1),
    opacity: String(el.opacity ?? 1),
  };
  if (el.height !== undefined) s.height = rpx(el.height);
  if (el.rotation) s.transform = `rotate(${el.rotation}deg)`;
  if (el.fill && el.type !== 'image') s.color = el.fill;
  if (el.type === 'rect' && el.fill) s.background = el.fill;
  if (el.cornerRadius) s.borderRadius = rpx(el.cornerRadius);
  if (el.align) s.textAlign = el.align === 'center' ? 'center' : el.align === 'right' ? 'right' : 'left';
  return s;
}

function textStyleOf(el: SchemaElement): Record<string, string> {
  const s: Record<string, string> = {};
  if (el.fontSize) s.fontSize = rpx(el.fontSize);
  if (el.lineHeight) s.lineHeight = String(el.lineHeight);
  if (el.letterSpacing) s.letterSpacing = rpx(el.letterSpacing);
  // 超长文本按 fit 策略适配
  if (el.binding?.fit === 'clip') {
    s.overflow = 'hidden';
    s.whiteSpace = 'nowrap';
  } else if (el.binding?.fit === 'wrap') {
    s.whiteSpace = 'pre-wrap';
    s.wordBreak = 'break-all';
  } else {
    s.overflow = 'hidden';
    s.whiteSpace = 'nowrap';
  }
  return s;
}

const visibleElements = computed(() =>
  (page.value?.elements ?? []).filter((el) => el.visible !== false).sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0)),
);
</script>

<template>
  <view class="canvas" :style="{ height: rpx(pageHeight) }">
    <block v-for="el in visibleElements" :key="el.id">
      <!-- 图片 -->
      <image
        v-if="el.type === 'image' && el.src"
        class="el-img"
        :style="styleOf(el)"
        :src="el.src"
        mode="aspectFill"
      />
      <!-- 文本 -->
      <text
        v-else-if="el.type === 'text'"
        class="el-text"
        :style="[styleOf(el), textStyleOf(el)]"
      >{{ el.text || '' }}</text>
      <!-- 矩形 -->
      <view v-else-if="el.type === 'rect'" class="el-rect" :style="styleOf(el)" />
    </block>
  </view>
</template>

<style scoped>
.canvas {
  width: 750rpx;
  position: relative;
  overflow: hidden;
  background: var(--paper);
}
.el-text { position: absolute; display: block; }
.el-img { position: absolute; }
.el-rect { position: absolute; }
</style>
