<script setup>
import { computed } from 'vue'

const props = defineProps({
  platform: { type: String, required: true },
  size: { type: Number, default: 28 },
  rounded: { type: Boolean, default: true },
})

const LABELS = {
  douyin: '抖音',
  tencent: '微信视频号',
  xiaohongshu: '小红书',
  kuaishou: '快手',
  bilibili: 'B站',
  wechat: '公众号',
}

const KNOWN = new Set(Object.keys(LABELS))
const label = computed(() => LABELS[props.platform] || props.platform)
const src = computed(() => (KNOWN.has(props.platform) ? `/brands/${props.platform}.svg` : ''))
const boxStyle = computed(() => ({
  width: `${props.size}px`,
  height: `${props.size}px`,
  borderRadius: props.rounded ? `${Math.round(props.size * 0.25)}px` : '50%',
}))
</script>

<template>
  <span class="platform-brand-icon" :style="boxStyle" :title="label" :aria-label="label">
    <img v-if="src" :src="src" :alt="label" draggable="false" />
    <span v-else class="platform-brand-fallback">{{ label.slice(0, 1) }}</span>
  </span>
</template>

<style scoped>
.platform-brand-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  overflow: hidden;
  user-select: none;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.14);
}
.platform-brand-icon img {
  width: 100%;
  height: 100%;
  display: block;
}
.platform-brand-fallback {
  width: 100%;
  height: 100%;
  display: grid;
  place-items: center;
  background: #64748b;
  color: #fff;
  font-size: 12px;
  font-weight: 600;
}
</style>
