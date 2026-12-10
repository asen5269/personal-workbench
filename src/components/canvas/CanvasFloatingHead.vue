<script setup>
// 媒体卡（图片、视频）独立悬浮在卡片左上方的标题栏：名称与卡片内容分离，不随画布缩放，始终保持固定清晰尺寸。
// 支持从标题栏直接拖动卡片，单击文字则进入重命名。
import { computed, inject, ref } from 'vue'
import { Position, useVueFlow } from '@vue-flow/core'
import { NodeToolbar } from '@vue-flow/node-toolbar'
import CanvasNodeHead from './CanvasNodeHead.vue'

const props = defineProps({
  nodeId: { type: String, required: true },
  type: { type: String, required: true },
  label: String,
  fallback: String,
  status: String,
})
const emit = defineEmits(['update:label'])
const canvas = inject('canvas', null)
const { viewport, findNode, applyNodeChanges } = useVueFlow()

const maxWidth = computed(() => {
  const node = findNode(props.nodeId)
  const w = node?.dimensions?.width || node?.width || (props.type === 'video' ? 360 : 340)
  return `${Math.max(84, Math.round(w * viewport.value.zoom))}px`
})

const dragged = ref(false)
function onPointerDown(e) {
  if (e.button !== 0 || e.target?.closest?.('input')) return
  const node = findNode(props.nodeId)
  if (!node) return
  const startX = e.clientX
  const startY = e.clientY
  const origX = node.position.x
  const origY = node.position.y
  let moved = false

  function onMove(ev) {
    const dx = ev.clientX - startX
    const dy = ev.clientY - startY
    if (!moved && Math.hypot(dx, dy) < 4) return
    moved = true
    const zoom = viewport.value.zoom || 1
    applyNodeChanges([{ id: props.nodeId, type: 'position', position: { x: origX + dx / zoom, y: origY + dy / zoom }, dragging: true }])
  }

  function onUp() {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
    if (!moved) return
    dragged.value = true
    applyNodeChanges([{ id: props.nodeId, type: 'position', dragging: false }])
    canvas?.touch?.()
    requestAnimationFrame(() => { dragged.value = false })
  }

  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onUp)
}

function onClickCapture(e) {
  if (!dragged.value) return
  e.stopPropagation()
  dragged.value = false
}
</script>

<template>
  <NodeToolbar class="nopan nodrag nowheel" :node-id="nodeId" :is-visible="true" :position="Position.Top" align="start" :offset="10">
    <CanvasNodeHead
      class="canvas-head-floating"
      :style="{ maxWidth }"
      :type="type"
      :label="label"
      :fallback="fallback"
      :status="status"
      @pointerdown="onPointerDown"
      @click.capture="onClickCapture"
      @update:label="emit('update:label', $event)"
    />
  </NodeToolbar>
</template>
