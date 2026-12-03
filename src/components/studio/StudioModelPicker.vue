<script setup>
// 图片 / 视频模型快捷选择器：在图片生成、视频生成、桌宠工坊、无限画布卡片间复用。
// 未配置时直接打开“设置 → 模型配置”；配置了 1 个或多个已启用模型时可一键下拉切换，并附带“管理模型配置”入口。
import { computed } from 'vue'
import { ElDropdown, ElDropdownMenu, ElDropdownItem, ElTooltip } from 'element-plus'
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
  return options.value.find(o => o.id === cfg.id) || { id: cfg.id || '', displayName: cfg.label ? `${cfg.label} (${cfg.model})` : cfg.model, model: cfg.model }
})

const configured = computed(() => Boolean(current.value))
const isWarn = computed(() => !configured.value || props.warn)

function onCommand(cmd) {
  if (cmd === '__manage__') {
    openSettings('models', props.kind)
    return
  }
  emit('update:modelValue', cmd)
}
</script>

<template>
  <el-tooltip v-if="!configured" :content="tip || '还没有启用的模型，点这里配置'" placement="top" popper-class="studio-tip" :show-after="150">
    <button
      type="button"
      class="studio-pill"
      :class="{ 'is-small': small, 'is-warn': true }"
      @click="openSettings('models', kind)"
    >
      <IconSettings :size="14" aria-hidden="true" /><span>配置接口</span>
    </button>
  </el-tooltip>

  <ElDropdown v-else trigger="click" placement="bottom-end" @command="onCommand">
    <el-tooltip :content="tip || `当前模型：${current.displayName}（点击切换）`" placement="top" popper-class="studio-tip" :show-after="180">
      <button type="button" class="studio-pill studio-model-trigger" :class="{ 'is-small': small, 'is-warn': isWarn }">
        <IconAlertTriangle v-if="isWarn" :size="14" aria-hidden="true" />
        <IconSettings v-else :size="14" aria-hidden="true" />
        <span class="studio-model-name">{{ current.displayName }}</span>
        <IconChevronDown :size="13" aria-hidden="true" />
      </button>
    </el-tooltip>
    <template #dropdown>
      <ElDropdownMenu class="studio-model-menu">
        <ElDropdownItem v-for="opt in options" :key="opt.id" :command="opt.id">
          <div class="studio-model-opt" :class="{ active: current.id === opt.id }">
            <span class="studio-model-opt-check"><IconCheck v-if="current.id === opt.id" :size="14" /></span>
            <span class="studio-model-opt-text">
              <strong>{{ opt.label || opt.model }}</strong>
              <small>{{ opt.label ? `${opt.model} · ` : '' }}{{ opt.source }}</small>
            </span>
          </div>
        </ElDropdownItem>
        <ElDropdownItem divided command="__manage__">
          <div class="studio-model-manage"><IconSettings :size="14" />管理模型配置…</div>
        </ElDropdownItem>
      </ElDropdownMenu>
    </template>
  </ElDropdown>
</template>

<style scoped>
.studio-model-trigger { max-width: 210px; }
.studio-model-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.studio-model-opt { display: flex; align-items: center; gap: 8px; min-width: 180px; max-width: 280px; }
.studio-model-opt-check { width: 16px; display: inline-flex; justify-content: center; color: var(--color-accent); flex: none; }
.studio-model-opt-text { display: flex; flex-direction: column; line-height: 1.3; min-width: 0; }
.studio-model-opt-text strong { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.studio-model-opt.active strong { color: var(--color-accent); }
.studio-model-opt-text small { font-size: 11px; color: var(--color-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.studio-model-manage { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; color: var(--color-muted); }
</style>
