<script setup>
import { ref, computed } from 'vue'
import { IconX } from '@tabler/icons-vue'
import { cleanTag, LIMITS } from '../../utils/record-fields.js'

// 标签输入：回车或逗号添加，退格删掉最后一个；已有的标签会在下面给出建议。
const props = defineProps({ modelValue: { type: Array, default: () => [] }, suggestions: { type: Array, default: () => [] } })
const emit = defineEmits(['update:modelValue'])
const text = ref(''), input = ref(null), focused = ref(false)
const matches = computed(() => {
  const q = text.value.trim().toLowerCase()
  return props.suggestions.filter(t => !props.modelValue.includes(t) && (!q || t.toLowerCase().includes(q))).slice(0, 8)
})
function add(value = text.value) {
  const tag = cleanTag(value)
  text.value = ''
  if (!tag || props.modelValue.includes(tag) || props.modelValue.length >= LIMITS.tags) return
  emit('update:modelValue', [...props.modelValue, tag])
}
const remove = tag => emit('update:modelValue', props.modelValue.filter(t => t !== tag))
function onKey(event) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' || event.key === ',' || event.key === '，') { event.preventDefault(); add() }
  else if (event.key === 'Backspace' && !text.value && props.modelValue.length) remove(props.modelValue[props.modelValue.length - 1])
}
function onBlur() { focused.value = false; if (text.value.trim()) add() }
</script>

<template>
  <div class="tag-input" :class="{ 'is-focus': focused }" @click="input.focus()">
    <span v-for="t in modelValue" :key="t" class="tag-chip">{{ t }}<button type="button" :aria-label="'移除标签 ' + t" @click.stop="remove(t)"><IconX :size="12" /></button></span>
    <input ref="input" v-model="text" data-bare aria-label="添加标签" :placeholder="modelValue.length ? '' : '输入后回车，比如：工作、云服务、AI 工具'" :maxlength="LIMITS.tag" @keydown="onKey" @focus="focused = true" @blur="onBlur" />
  </div>
  <div v-if="matches.length" class="tag-suggest" aria-label="已有标签">
    <button v-for="t in matches" :key="t" type="button" @mousedown.prevent="add(t)">{{ t }}</button>
  </div>
</template>
