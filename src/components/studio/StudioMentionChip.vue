<script setup>
// 图片生成 / 视频生成页的内联参考图标签芯片（TipTap atom node）：缩略图 + 名称，整体删除，悬停正上方预览大图。
import { computed, inject, ref } from 'vue'
import { NodeViewWrapper } from '@tiptap/vue-3'
import { IconPhotoOff } from '@tabler/icons-vue'

const props = defineProps({
  node: { type: Object, required: true },
  selected: Boolean,
})

const getRefs = inject('studioPromptRefs', () => [])
const index = computed(() => Number(props.node.attrs.index) || 1)
const refItem = computed(() => {
  const list = typeof getRefs === 'function' ? getRefs() : []
  return list[index.value - 1] || null
})

const chipRef = ref(null)
const hovered = ref(false)
const previewStyle = ref({})

function onEnter() {
  if (!refItem.value?.dataUrl || !chipRef.value) return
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
      class="studio-mention-chip"
      :class="{ 'is-selected': selected, 'is-missing': !refItem }"
      contenteditable="false"
      @mouseenter="onEnter"
      @mouseleave="onLeave"
    >
      <img v-if="refItem?.dataUrl" :src="refItem.dataUrl" alt="" draggable="false" />
      <IconPhotoOff v-else :size="13" aria-hidden="true" />
      <span class="studio-mention-chip-label">{{ refItem?.name || `图${index}` }}</span>
    </span>

    <Teleport to="body">
      <Transition name="canvas-pop">
        <div v-if="hovered && refItem?.dataUrl" class="canvas-chip-preview" :style="previewStyle" role="tooltip">
          <img :src="refItem.dataUrl" :alt="refItem.name" />
        </div>
      </Transition>
    </Teleport>
  </NodeViewWrapper>
</template>
