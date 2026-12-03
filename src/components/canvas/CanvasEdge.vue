<script setup>
// 画布连线：画成一根“水管”。外层是半透明的管壁，中间是细线（带箭头），上面一串光点从上游流向下游。
// 平时缓缓流动；两端有卡片正在生成时（animated），光点变亮、流得更快。
import { computed } from 'vue'
import { BaseEdge, getBezierPath } from '@vue-flow/core'

const props = defineProps({
  id: String, sourceX: Number, sourceY: Number, targetX: Number, targetY: Number,
  sourcePosition: String, targetPosition: String, markerEnd: String, style: Object,
})
const path = computed(() => getBezierPath(props)[0])
</script>

<template>
  <path class="canvas-pipe-wall" :d="path" fill="none" />
  <BaseEdge :id="id" :path="path" :marker-end="markerEnd" :style="style" :interaction-width="22" />
  <path class="canvas-pipe-flow" :d="path" fill="none" />
</template>
