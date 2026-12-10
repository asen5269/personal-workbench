<script setup>
// 图片 / 视频模型快捷选择器：在图片生成、视频生成、桌宠工坊、无限画布卡片间复用。
// 未配置时直接打开“设置 → 模型配置”；配置了 1 个或多个已启用模型时可一键下拉切换，并附带“管理模型配置”入口。
import { computed } from 'vue'
import { ElDropdown, ElDropdownMenu, ElDropdownItem } from 'element-plus'
import { IconSettings, IconChevronDown, IconCheck, IconAlertTriangle } from '@tabler/icons-vue'
import { modelConfigRevision, listEnabledModels, readModelConfig, isConfigured } from '../../state/model-config.js'
import { openSettings } from '../../state/ui.js'

const props = defineProps({
  kind: { type: String, required: true }, // 'image' | 'video'
  modelValue: { type: String, default: '' },
  small: { type: Boolean, default: true },
  warn: { type: Boolean, default: false },
  tip: { type: String, default: '' },
})
const emit = defineEmits(['update:modelValue'])

const options = computed(() => (modelConfigRevision.value, listEnabledModels(props.kind)))
const current = computed(() => {
  void modelConfigRevision.value
  const cfg = readModelConfig(props.kind, props.modelValue)
  if (!isConfigured(cfg)) return null
  return options.value.find(o => o.id === cfg.id) || { id: cfg.id || '', label: cfg.label || '', model: cfg.model }
})

const configured = computed(() => Boolean(current.value))
const isWarn = computed(() => !configured.value || props.warn)

function onCommand(cmd) {
  emit('update:modelValue', cmd)
}
</script>

<template>
  <button
    v-if="!configured"
    type="button"
    class="studio-pill"
    :class="{ 'is-small': small, 'is-warn': true }"
    @click="openSettings('models', kind)"
  >
    <IconSettings :size="14" aria-hidden="true" /><span>配置接口</span>
  </button>

  <ElDropdown v-else trigger="click" placement="bottom-end" popper-class="studio-model-popper" @command="onCommand">
    <button type="button" class="studio-pill studio-model-trigger" :class="{ 'is-small': small, 'is-warn': isWarn }">
      <IconAlertTriangle v-if="isWarn" :size="14" aria-hidden="true" />
      <IconSettings v-else :size="14" aria-hidden="true" />
      <span class="studio-model-name">{{ current.label || current.model }}</span>
      <IconChevronDown :size="13" aria-hidden="true" />
    </button>
    <template #dropdown>
      <ElDropdownMenu class="studio-model-menu">
        <ElDropdownItem v-for="opt in options" :key="opt.id" :command="opt.id">
          <div class="studio-model-opt" :class="{ active: current.id === opt.id }">
            <span class="studio-model-opt-check"><IconCheck v-if="current.id === opt.id" :size="14" /></span>
            <span class="studio-model-opt-label">{{ opt.label || opt.model }}</span>
          </div>
        </ElDropdownItem>
      </ElDropdownMenu>
    </template>
  </ElDropdown>
</template>

<style>
.el-popper.studio-model-popper { padding: 5px; border: 0; border-radius: 14px; box-shadow: 0 12px 32px rgb(0 0 0 / 15%); }
.el-popper.studio-model-popper .el-popper__arrow { display: none; }
.el-popper.studio-model-popper .el-dropdown-menu { padding: 0; border: 0; background: transparent; box-shadow: none; }
.el-popper.studio-model-popper .el-dropdown-menu__item { padding: 7px 10px; border-radius: 9px; line-height: 1.4; }
</style>

<style scoped>
.studio-model-trigger { max-width: 210px; line-height: 1.5; }
.studio-model-name { line-height: 1.5; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.studio-model-opt { display: flex; align-items: center; gap: 8px; min-width: 110px; max-width: 240px; }
.studio-model-opt-check { width: 15px; display: inline-flex; justify-content: center; color: var(--color-accent); flex: none; }
.studio-model-opt-label { font-size: 13px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.studio-model-opt.active .studio-model-opt-label { color: var(--color-accent); font-weight: 600; }
</style>
