<script setup>
// iOS 分段控件：一个会滑动的白色滑块，左右方向键切换。只用于选项不多（2–5 个）、标签很短的单选。
import { computed } from 'vue'

const props = defineProps({ modelValue: { type: [String, Number], default: '' }, options: { type: Array, required: true }, label: { type: String, default: '' }, disabled: Boolean })
const emit = defineEmits(['update:modelValue'])
const index = computed(() => Math.max(0, props.options.findIndex(option => option.value === props.modelValue)))

function move(step) {
  const next = props.options[(index.value + step + props.options.length) % props.options.length]
  emit('update:modelValue', next.value)
}
function onKey(event) {
  if (props.disabled) return
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') { event.preventDefault(); move(1) }
  else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') { event.preventDefault(); move(-1) }
}
</script>

<template>
  <div class="ios-segmented" role="radiogroup" :aria-label="label" :aria-disabled="disabled" :style="{ '--count': options.length, '--index': index }" @keydown="onKey">
    <span class="ios-segmented-thumb" aria-hidden="true"></span>
    <button v-for="option in options" :key="option.value" type="button" role="radio" class="ios-segmented-item" :class="{ 'is-active': option.value === modelValue }"
      :aria-checked="option.value === modelValue" :tabindex="option.value === modelValue ? 0 : -1" :disabled="disabled" @click="emit('update:modelValue', option.value)">{{ option.label }}</button>
  </div>
</template>
