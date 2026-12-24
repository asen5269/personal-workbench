<script setup>
// 生成卡的提示词输入区：
// 顶部两端布局：左侧为参考素材托盘（已连线的文本/笔记、图片缩略图 + 序号 + 「+」上传参考图），右侧为放大弹窗按钮；下方为 TipTap 内联标签编辑器。
import { computed, inject, nextTick, ref, watch } from 'vue'
import { ElTooltip } from 'element-plus'
import { IconMaximize, IconPlus, IconX, IconAlignLeft, IconLoader2, IconPhotoEdit } from '@tabler/icons-vue'
import AppDialog from '../AppDialog.vue'
import CanvasPromptEditor from './CanvasPromptEditor.vue'

const props = defineProps({
  modelValue: String,
  nodeId: String,
  placeholder: String,
  ariaLabel: String,
  first: Boolean,
  canEditSelf: Boolean,
})
defineEmits(['update:modelValue', 'enable-edit-self'])

const canvas = inject('canvas')
const expanded = ref(false)
const uploading = ref(false)
const inlineEditor = ref(null)
const modalEditor = ref(null)
const refFileInput = ref(null)

const refs = computed(() => (canvas && props.nodeId ? canvas.references(props.nodeId) : []))
const texts = computed(() => (canvas?.upstreamTexts && props.nodeId ? canvas.upstreamTexts(props.nodeId) : []))
const hoveredRef = ref(null)
const previewStyle = ref({})

function onRefEnter(item, event) {
  if (!item?.url) return
  const rect = event.currentTarget?.getBoundingClientRect?.()
  if (!rect) return
  const width = 240
  const left = Math.max(12, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 12))
  const showBelow = rect.top < 200
  previewStyle.value = showBelow
    ? { left: `${left}px`, top: `${rect.bottom + 8}px`, width: `${width}px` }
    : { left: `${left}px`, bottom: `${window.innerHeight - rect.top + 8}px`, width: `${width}px` }
  hoveredRef.value = item
}

function onRefLeave() {
  hoveredRef.value = null
}

watch(expanded, open => {
  if (open) { hoveredRef.value = null; nextTick(() => modalEditor.value?.focus()) }
})

function insertRef(index) {
  hoveredRef.value = null
  inlineEditor.value?.insertMention(index)
}

function unlink(sourceId) {
  hoveredRef.value = null
  canvas?.unlinkReference?.(sourceId, props.nodeId)
}

async function onPickRefFiles(event) {
  const files = [...(event.target.files || [])]
  event.target.value = ''
  if (!files.length || !canvas?.uploadReference) return
  uploading.value = true
  try {
    await canvas.uploadReference(props.nodeId, files)
  } finally {
    uploading.value = false
  }
}
</script>

<template>
  <div class="canvas-prompt">
    <div class="canvas-prompt-bar">
      <div class="canvas-ref-dock" role="group" aria-label="已连线参考素材">
        <div v-for="t in texts" :key="t.id" class="canvas-ref-item is-text">
          <ElTooltip :content="t.excerpt ? `${t.label}：${t.excerpt}` : `${t.label}（已连线提示词）`">
            <span class="canvas-ref-text-tile" :aria-label="t.label"><IconAlignLeft :size="17" /></span>
          </ElTooltip>
          <button type="button" class="canvas-ref-remove" aria-label="断开文本连线" @click.stop="unlink(t.id)">
            <IconX :size="10" />
          </button>
        </div>

        <div v-for="item in refs" :key="item.id" class="canvas-ref-item" :class="{ 'is-self': item.isSelf }">
          <button
            type="button"
            class="canvas-ref-thumb"
            :aria-label="`插入 @图${item.index} ${item.name}`"
            @mouseenter="onRefEnter(item, $event)"
            @mouseleave="onRefLeave"
            @click="insertRef(item.index)"
          >
            <img :src="item.url" :alt="item.name" loading="lazy" draggable="false" />
            <span class="canvas-ref-badge" :class="{ 'is-self': item.isSelf }">{{ item.isSelf ? `${item.index}·底图` : item.index }}</span>
          </button>
          <button type="button" class="canvas-ref-remove" :aria-label="item.isSelf ? '取消以当前图为底图（改回文生图）' : '移除参考图连线'" @click.stop="unlink(item.id)">
            <IconX :size="10" />
          </button>
        </div>

        <ElTooltip v-if="canEditSelf" content="把当前卡片的图片作为底图进行图生图修改">
          <button
            type="button"
            class="canvas-ref-self-btn"
            aria-label="基于当前图编辑"
            @click="$emit('enable-edit-self')"
          >
            <IconPhotoEdit :size="14" aria-hidden="true" />
            <span>改此图</span>
          </button>
        </ElTooltip>

        <button
          type="button"
          class="canvas-ref-add"
          :disabled="uploading"
          aria-label="上传参考图"
          @click="refFileInput?.click()"
        >
          <IconLoader2 v-if="uploading" class="canvas-spin-icon" :size="16" />
          <IconPlus v-else :size="17" />
        </button>
        <input ref="refFileInput" hidden type="file" accept="image/png,image/jpeg,image/webp" multiple @change="onPickRefFiles" />
      </div>

      <ElTooltip content="放大提示词">
        <button type="button" class="canvas-prompt-expand" aria-label="放大提示词" @click="expanded = true">
          <IconMaximize :size="15" />
        </button>
      </ElTooltip>
    </div>

    <CanvasPromptEditor
      ref="inlineEditor"
      :model-value="modelValue"
      :node-id="nodeId"
      :placeholder="placeholder"
      :aria-label="ariaLabel"
      :first="first"
      @update:model-value="$emit('update:modelValue', $event)"
    />

    <AppDialog v-model="expanded" title="编辑提示词" :width="760">
      <CanvasPromptEditor
        ref="modalEditor"
        :model-value="modelValue"
        :node-id="nodeId"
        :placeholder="placeholder"
        :aria-label="ariaLabel"
        :first="first"
        :is-modal="true"
        @update:model-value="$emit('update:modelValue', $event)"
      />
      <template #footer>
        <div class="canvas-prompt-modal-footer">
          <span>{{ (modelValue || '').length }} 字</span>
          <el-button type="primary" @click="expanded = false">完成</el-button>
        </div>
      </template>
    </AppDialog>

    <Teleport to="body">
      <Transition name="canvas-pop">
        <div v-if="hoveredRef?.url" class="canvas-chip-preview" :style="previewStyle" role="tooltip">
          <img :src="hoveredRef.url" :alt="hoveredRef.name" />
        </div>
      </Transition>
    </Teleport>
  </div>
</template>
