<script setup lang="ts">
// uni-app 根组件：H5 / 微信小程序双端共用
</script>

<template>
  <slot />
</template>

<style>
/* 暖石典藏室 · 全局设计 token（DESIGN.md） */
page {
  --brand: #d24830;
  --brand-deep: #b23a22;
  --jade: #14676b;
  --gold: #b8893a;
  --paper: #fffefb;
  --stone: #f5f2ec;
  --stone-deep: #ebe5da;
  --ink: #2a2118;
  --muted: #6b6157;
  --line: #e5ded2;
  --success: #1d7a6b;
  --danger: #b23a22;

  color: var(--ink);
  background: var(--stone);
  font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif;
  font-size: 28rpx;
  line-height: 1.6;
}

/* 数值统一等宽（DESIGN.md · Tabular-Numeral Rule） */
.tnum {
  font-family: 'Bahnschrift', 'DIN Alternate', system-ui, sans-serif;
  font-variant-numeric: tabular-nums;
}

/* 页面容器 */
.surface {
  background: var(--paper);
  border: 1rpx solid var(--line);
  border-radius: 20rpx;
}

/* 主行动按钮：朱砂，静止态扁平无阴影 */
.btn-primary {
  background: var(--brand);
  color: #fffefb;
  border: none;
  border-radius: 12rpx;
  font-size: 30rpx;
  font-weight: 600;
  line-height: 88rpx;
  height: 88rpx;
}
.btn-primary::after { border: none; }
.btn-primary:hover { background: var(--brand-deep); }
.btn-primary:disabled { background: var(--stone-deep); color: var(--muted); }

/* 次级按钮：青玉描边 */
.btn-ghost {
  background: transparent;
  color: var(--jade);
  border: 1rpx solid var(--jade);
  border-radius: 12rpx;
  font-size: 30rpx;
  line-height: 84rpx;
  height: 88rpx;
}
.btn-ghost::after { border: none; }

/* 表单输入
   注意：uni-app H5 端 <input> 编译为 <uni-input class="field"><input class="uni-input-input">，
   外层 uni-input 的默认高度会被内部 input 的 0 高度拖垮，导致点击热区几乎为零、
   无法聚焦输入。必须显式给外层一个触控高度，并把高度/行高穿透到内部真实 input。
   小程序端 .field 直接作用在 input 自身，下面的后代选择器不匹配，无副作用。 */
.field {
  background: var(--paper);
  border: 1rpx solid var(--line);
  border-radius: 10rpx;
  padding: 0 22rpx;
  font-size: 28rpx;
  color: var(--ink);
  width: 100%;
  height: 88rpx;
  line-height: 88rpx;
  box-sizing: border-box;
}
/* H5：撑开内部真实 input 的点击热区（88rpx ≈ 44px 触控高度） */
uni-input.field .uni-input-input,
uni-input.field input {
  height: 88rpx;
  line-height: 88rpx;
  width: 100%;
  flex: 1;
}

/* 文本层级 */
.h1 { font-size: 48rpx; font-weight: 700; color: var(--ink); letter-spacing: 1rpx; }
.h2 { font-size: 34rpx; font-weight: 600; color: var(--ink); }
.muted { color: var(--muted); font-size: 26rpx; }

/* 空态 / 加载态 */
.empty {
  padding: 96rpx 32rpx;
  text-align: center;
  color: var(--muted);
  font-size: 28rpx;
}
</style>
