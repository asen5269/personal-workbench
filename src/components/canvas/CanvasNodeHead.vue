<script setup>
// 卡片顶部一行：类型图标、可编辑名称、状态。空白处同时是拖动卡片的抓手。
import { ref, computed, nextTick } from 'vue'
import { IconTypography, IconPhoto, IconMovie, IconNotebook } from '@tabler/icons-vue'

const props = defineProps({
  type: { type: String, required: true },
  label: String,
  fallback: String,
  status: String,
})
const emit = defineEmits(['update:label'])

const icons = { text: IconTypography, image: IconPhoto, video: IconMovie, note: IconNotebook }
const names = { text: '文本', image: '图片', video: '视频', note: '笔记' }

const defaultText = computed(() => props.fallback || names[props.type] || '')
const displayText = computed(() => (props.label || '').trim() || defaultText.value)

const editing = ref(false)
const draft = ref('')
const inputRef = ref(null)

async function startEdit() {
  draft.value = (props.label || '').trim() || defaultText.value
  editing.value = true
  await nextTick()
  inputRef.value?.focus()
  inputRef.value?.select()
}

function finishEdit() {
  if (!editing.value) return
  editing.value = false
  const next = draft.value.trim().slice(0, 120)
  const prev = (props.label || '').trim()
  // 清空时恢复默认标题；若原本未自定义且未改动内容，也保持未自定义状态以便跟随默认标题
  const value = !next || (!prev && next === defaultText.value) ? '' : next
  if (value !== prev) emit('update:label', value)
}

function cancelEdit() {
  editing.value = false
}
</script>
<template>
  <header class="canvas-head" :data-type="type">
    <component :is="icons[type]" :size="15" aria-hidden="true" />
    <input
      v-if="editing"
      ref="inputRef"
      v-model="draft"
      class="canvas-head-input nodrag"
      type="text"
      maxlength="120"
      :placeholder="defaultText"
      aria-label="编辑卡片标题"
      data-bare
      @blur="finishEdit"
      @keydown.stop
      @keydown.enter.prevent="finishEdit"
      @keydown.esc.prevent="cancelEdit"
    />
    <span
      v-else
      class="canvas-head-title"
      :title="displayText + '（点击修改标题）'"
      @click.stop="startEdit"
    >{{ displayText }}</span>
    <em v-if="status" class="canvas-head-status">{{ status }}</em>
    <slot />
  </header>
</template>
