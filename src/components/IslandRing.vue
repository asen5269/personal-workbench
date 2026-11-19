<script setup>
import { computed } from 'vue'

// 灵动岛里的圆环进度：progress 为 null 时是不确定进度，圆环一直转。颜色取当前文字颜色。
const props = defineProps({
  progress: { type: Number, default: null },
  size: { type: Number, default: 24 },
  stroke: { type: Number, default: 3 },
})
const radius = computed(() => (props.size - props.stroke) / 2)
const length = computed(() => 2 * Math.PI * radius.value)
const offset = computed(() => length.value * (1 - Math.max(0, Math.min(1, props.progress ?? 0.27))))
</script>

<template>
  <svg class="island-ring" :class="{ 'is-indeterminate': progress == null }" :width="size" :height="size" :viewBox="`0 0 ${size} ${size}`" aria-hidden="true">
    <circle class="ring-track" :cx="size / 2" :cy="size / 2" :r="radius" :stroke-width="stroke" fill="none" />
    <circle class="ring-arc" :cx="size / 2" :cy="size / 2" :r="radius" :stroke-width="stroke" fill="none" stroke-linecap="round"
      :stroke-dasharray="length" :stroke-dashoffset="offset" :transform="`rotate(-90 ${size / 2} ${size / 2})`" />
  </svg>
</template>

<style scoped>
.island-ring { display: block; flex: none; }
.ring-track { stroke: currentColor; opacity: .16; }
.ring-arc { stroke: currentColor; transition: stroke-dashoffset 420ms cubic-bezier(.3, .7, .3, 1); }
.is-indeterminate { animation: ring-spin 900ms linear infinite; }
.is-indeterminate .ring-arc { transition: none; }
@keyframes ring-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
  .is-indeterminate { animation-duration: 2400ms; }
  .ring-arc { transition: none; }
}
</style>
