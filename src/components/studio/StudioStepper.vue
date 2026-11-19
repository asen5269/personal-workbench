<script setup>
// iOS 风格的数字步进器：减号、当前值、加号。长按不连发，点一下变一格。
import { IconMinus, IconPlus } from '@tabler/icons-vue'

const props = defineProps({ modelValue: { type: Number, required: true }, min: { type: Number, default: 1 }, max: { type: Number, default: 10 }, step: { type: Number, default: 1 }, label: { type: String, default: '' }, disabled: Boolean })
const emit = defineEmits(['update:modelValue'])
const change = delta => emit('update:modelValue', Math.min(props.max, Math.max(props.min, props.modelValue + delta)))
</script>

<template>
  <div class="ios-stepper" role="group" :aria-label="label" :aria-disabled="disabled">
    <button type="button" :disabled="disabled || modelValue <= min" aria-label="减少" @click="change(-step)"><IconMinus :size="16" aria-hidden="true" /></button>
    <output :aria-label="label" aria-live="polite">{{ modelValue }}</output>
    <button type="button" :disabled="disabled || modelValue >= max" aria-label="增加" @click="change(step)"><IconPlus :size="16" aria-hidden="true" /></button>
  </div>
</template>
