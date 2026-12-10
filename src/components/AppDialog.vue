<script setup>
import { ref, watch } from 'vue'
import { IconArrowsMaximize, IconArrowsMinimize } from '@tabler/icons-vue'

const props = defineProps({
  modelValue: Boolean,
  title: { type: String, required: true },
  description: String,
  width: { type: [String, Number], default: 560 },
  expandable: Boolean,
})
const emit = defineEmits(['update:modelValue', 'closed'])

const isFullscreen = ref(false)
watch(() => props.modelValue, open => {
  if (!open) isFullscreen.value = false
})
</script>

<style>
.el-dialog .el-dialog__headerbtn{border-radius:50%;background:var(--color-accent-soft);color:var(--color-accent);display:grid;place-items:center;transition:transform var(--duration) var(--ease),opacity var(--duration) var(--ease)}
.el-dialog .el-dialog__headerbtn .el-dialog__close{color:inherit;font-size:17px}
.el-dialog .el-dialog__headerbtn:active{transform:scale(.9)}
.el-dialog .el-dialog__headerbtn:focus-visible,.ep-dialog-expand-btn:focus-visible{outline:2px solid var(--color-focus);outline-offset:3px}
.ep-dialog-expand-btn{position:absolute;top:14px;right:54px;width:32px;height:32px;padding:0;border:0;border-radius:50%;background:color-mix(in srgb,var(--color-ink) 6%,transparent);color:var(--color-muted);display:grid;place-items:center;cursor:pointer;transition:background var(--duration) var(--ease),color var(--duration) var(--ease),transform var(--duration) var(--ease)}
.ep-dialog-expand-btn:active{transform:scale(.9)}
@media(hover:hover){
  .el-dialog .el-dialog__headerbtn:hover{opacity:.72;transform:rotate(90deg)}
  .ep-dialog-expand-btn:hover{background:var(--color-accent-soft);color:var(--color-accent)}
}
@media(prefers-reduced-motion:reduce){.el-dialog .el-dialog__headerbtn,.ep-dialog-expand-btn{transition:none}.el-dialog .el-dialog__headerbtn:hover,.el-dialog .el-dialog__headerbtn:active,.ep-dialog-expand-btn:active{transform:none}}
</style>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="title"
    :width="width"
    :fullscreen="isFullscreen"
    :class="{ 'is-expandable': expandable }"
    align-center
    append-to-body
    destroy-on-close
    :close-on-click-modal="false"
    @update:model-value="emit('update:modelValue', $event)"
    @closed="emit('closed')"
  >
    <template #header="{ titleId, titleClass }">
      <span :id="titleId" :class="titleClass">{{ title }}</span>
      <button
        v-if="expandable"
        type="button"
        class="ep-dialog-expand-btn"
        :title="isFullscreen ? '还原弹窗大小' : '铺满当前窗口'"
        @click="isFullscreen = !isFullscreen"
      >
        <component :is="isFullscreen ? IconArrowsMinimize : IconArrowsMaximize" :size="15" />
      </button>
    </template>
    <p v-if="description" class="ep-dialog-description">{{ description }}</p>
    <slot />
    <template v-if="$slots.footer" #footer><slot name="footer" /></template>
  </el-dialog>
</template>
