<script setup>
// 画布左上角：返回画布列表、当前画布名称（可直接改）以及保存状态。
import { computed } from 'vue'
import { ElTooltip } from 'element-plus'
import { IconArrowLeft } from '@tabler/icons-vue'

const props = defineProps({ title: String, status: String })
defineEmits(['update:title', 'back'])
const statusText = computed(() => ({ saving: '保存中…', saved: '已保存', failed: '保存失败' })[props.status] || '')
</script>
<template>
  <div class="canvas-switcher">
    <ElTooltip content="返回画布列表"><button type="button" class="canvas-switch-button" aria-label="返回画布列表" @click="$emit('back')"><IconArrowLeft :size="16" /></button></ElTooltip>
    <span class="canvas-switch-sep" aria-hidden="true"></span>
    <input class="canvas-name" :value="title" maxlength="100" placeholder="画布名称" aria-label="画布名称" data-bare @input="$emit('update:title', $event.target.value)" />
    <span v-if="statusText" class="canvas-status" role="status" :data-status="status">{{ statusText }}</span>
  </div>
</template>
