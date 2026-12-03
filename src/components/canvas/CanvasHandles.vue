<script setup>
// 连线锚点：左边是输入、右边是输出，数据从左往右流。没有输入的卡片（文本、笔记）只留右边。
import { Handle, Position } from '@vue-flow/core'
defineProps({ input: { type: Boolean, default: true }, output: { type: Boolean, default: true } })
</script>
<template>
  <Handle v-if="input" id="in" type="target" :position="Position.Left" class="canvas-handle" />
  <Handle v-if="output" id="out" type="source" :position="Position.Right" class="canvas-handle" />
</template>
