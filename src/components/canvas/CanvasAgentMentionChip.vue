<script setup>
// 画布 Agent 输入框内的 TipTap 内联原子引用标签（完全对齐 CanvasMentionChip.vue 视觉与交互）：
// 缩略图（或节点类型图标）+ 名称，作为整体选中与退格删除，悬停在上方弹出大图预览。
import { computed, ref } from 'vue'
import { NodeViewWrapper } from '@tiptap/vue-3'
import { IconAlignLeft, IconMovie, IconNotebook, IconPhoto } from '@tabler/icons-vue'

const props = defineProps({
  node: { type: Object, required: true },
  selected: Boolean,
})

const label = computed(() => props.node.attrs.label || '引用')
const thumbUrl = computed(() => props.node.attrs.thumbUrl || '')
const nodeType = computed(() => props.node.attrs.nodeType || 'image')

const fallbackIcon = computed(() => ({
  text: IconAlignLeft,
  video: IconMovie,
  note: IconNotebook,
  image: IconPhoto,
}[nodeType.value] || IconPhoto))

const chipRef = ref(null)
const hovered = ref(false)
const previewStyle = ref({})

function onEnter() {
  if (!thumbUrl.value || !chipRef.value) return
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
      :class="{ 'is-selected': selected }"
      contenteditable="false"
      @mouseenter="onEnter"
      @mouseleave="onLeave"
    >
      <img v-if="thumbUrl" :src="thumbUrl" alt="" draggable="false" />
      <component :is="fallbackIcon" v-else :size="13" aria-hidden="true" />
      <span class="canvas-mention-chip-label">{{ label }}</span>
    </span>

    <Teleport to="body">
      <Transition name="canvas-pop">
        <div v-if="hovered && thumbUrl" class="canvas-chip-preview" :style="previewStyle" role="tooltip">
          <img :src="thumbUrl" :alt="label" />
        </div>
      </Transition>
    </Teleport>
  </NodeViewWrapper>
</template>
