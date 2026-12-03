<script setup>
import { inject } from 'vue'
import { NodeResizer } from '@vue-flow/node-resizer'
import CanvasNodeToolbar from './CanvasNodeToolbar.vue'
import CanvasHandles from './CanvasHandles.vue'
import CanvasNodeHead from './CanvasNodeHead.vue'
import { TEXT_COLORS } from '../../state/canvas.js'

defineOptions({ inheritAttrs: false })
const props = defineProps({ id: String, data: Object, selected: Boolean })
const canvas = inject('canvas')
const set = patch => canvas.patch(props.id, patch)
</script>
<template>
  <div class="canvas-card canvas-text" :data-color="data.color || null">
    <NodeResizer :is-visible="selected" :min-width="160" :min-height="100" />
    <CanvasNodeToolbar :selected="selected">
      <div class="canvas-toolbar" role="group" aria-label="文本卡颜色">
        <button v-for="[value, label] in TEXT_COLORS" :key="value" type="button" :class="['canvas-swatch', { active: (data.color || '') === value }]" :data-color="value || null" :aria-label="label" :aria-pressed="(data.color || '') === value" @click="set({ color: value })" />
      </div>
    </CanvasNodeToolbar>
    <CanvasNodeHead type="text" :label="data.label" @update:label="set({ label: $event })" />
    <textarea class="nodrag nowheel" data-bare :value="data.text" placeholder="写点什么，连到图片或视频卡上，就是它的提示词" aria-label="文本卡内容" @input="set({ text: $event.target.value })" />
    <CanvasHandles :input="false" />
  </div>
</template>
