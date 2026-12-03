<script setup>
// TipTap 内联图片引用标签（atom node）：展示缩略图 + 素材名称，整体选中/删除，悬停在上方预览大图。
import { computed, inject, ref } from 'vue'
import { NodeViewWrapper } from '@tiptap/vue-3'
import { IconPhotoOff } from '@tabler/icons-vue'

const props = defineProps({
  node: { type: Object, required: true },
  selected: Boolean,
})

const canvas = inject('canvas')
const nodeId = inject('canvasPromptNodeId')

const index = computed(() => Number(props.node.attrs.index) || 1)
const option = computed(() => {
  const id = typeof nodeId === 'function' ? nodeId() : nodeId?.value
  if (!canvas || !id) return null
  return canvas.references(id).find(o => o.index === index.value) || null
})

const chipRef = ref(null)
const hovered = ref(false)
const previewStyle = ref({})

function onEnter() {
  if (!option.value?.url || !chipRef.value) return
  const rect = chipRef.value.getBoundingClientRect()
  const width = 240
  const left = Math.max(12, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 12))
  const showBelow = rect.top < 200
  previewStyle.value = showBelow
    ? { left: `${left}px`, top: `${rect.bottom + 8}px`, width: `${width}px` }
    : { left: `${left}px`, bottom: `${window.innerHeight - rect.top + 8}px`, width: `${width}px` }
  hovered.value = true
}

function onLeave() {
  hovered.value = false
}
</script>

<template>
  <NodeViewWrapper as="span" class="canvas-chip-wrap">
    <span
      ref="chipRef"
      class="canvas-mention-chip"
      :class="{ 'is-selected': selected, 'is-missing': !option }"
      contenteditable="false"
      @mouseenter="onEnter"
      @mouseleave="onLeave"
    >
      <img v-if="option?.url" :src="option.url" alt="" draggable="false" />
      <IconPhotoOff v-else :size="13" aria-hidden="true" />
      <span class="canvas-mention-chip-label">{{ option?.name || `图${index}` }}</span>
    </span>

    <Teleport to="body">
      <Transition name="canvas-pop">
        <div v-if="hovered && option?.url" class="canvas-chip-preview" :style="previewStyle" role="tooltip">
          <img :src="option.url" :alt="option.name" />
        </div>
      </Transition>
    </Teleport>
  </NodeViewWrapper>
</template>
