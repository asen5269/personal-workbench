<script setup>
// 卡片外的浮动面板（上方的操作栏、下方的生成参数）：只在单独选中这一张卡片时显示。
// 框选多张时每张都弹一个会叠在一起，多选改用画布顶部的“已选 N 项”对齐栏；拖动卡片时也先收起。
// 出现和收起都带淡入淡出：收起时先播完动画再把面板从画布上拿掉。
import { computed, ref, watch } from 'vue'
import { useVueFlow, Position } from '@vue-flow/core'
import { NodeToolbar } from '@vue-flow/node-toolbar'

const props = defineProps({ selected: Boolean, position: { type: String, default: Position.Top }, offset: { type: Number, default: 10 } })
const { getSelectedNodes } = useVueFlow()
const visible = computed(() => {
  if (!props.selected) return false
  const picked = getSelectedNodes.value
  return picked.length === 1 && !picked[0].dragging
})
// mounted：面板还挂在画布上（收起动画播放期间仍为 true）；visible：面板该不该显示
const mounted = ref(visible.value)
watch(visible, v => { if (v) mounted.value = true })
</script>

<template>
  <!-- 面板被 vue-flow 挂进画布视口里，nopan/nodrag/nowheel 让画布不把面板上的按下、滚轮当成拖动画布 -->
  <NodeToolbar class="nopan nodrag nowheel" :is-visible="mounted" :position="position" :offset="offset">
    <Transition name="canvas-float" appear @after-leave="mounted = false">
      <div v-if="visible" class="canvas-float" :data-side="position"><slot /></div>
    </Transition>
  </NodeToolbar>
</template>
