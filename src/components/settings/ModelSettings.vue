<script setup>
// 设置 → 模型配置：语言模型、图片模型、视频模型均可配置多个条目。
// - 语言模型：同时仅启用一个（通过启用/禁用开关一键切换，也可全部禁用）。
// - 图片 / 视频模型：支持同时启用多个，并可指定默认项；在各使用页面可随时下拉选择。
import { reactive, ref, computed, watch } from 'vue'
import { ElMessage, ElMessageBox, ElSwitch } from 'element-plus'
import { IconMessageChatbot, IconPhoto, IconMovie, IconLink, IconPlus, IconPencil, IconTrash, IconStar } from '@tabler/icons-vue'
import {
  MODEL_KINDS, KIND_ORDER, modelConfigRevision,
  listModelEntries, readModelConfig, isConfigured,
  validateModelConfig, upsertModelConfig, setModelEnabled, setDefaultModel, deleteModelConfig,
} from '../../state/model-config.js'

const props = defineProps({ focus: { type: Object, default: null } })
const icons = { chat: IconMessageChatbot, image: IconPhoto, video: IconMovie }

const activeKind = ref('chat')
const editing = reactive({ active: false, id: '' })
const form = reactive({ id: '', label: '', baseUrl: '', apiKey: '', model: '', inherit: false, enabled: true })
const error = ref('')

const rows = computed(() => {
  void modelConfigRevision.value
  const chatActive = readModelConfig('chat')
  const chatConfigured = isConfigured(chatActive)
  return KIND_ORDER.map(kind => {
    const entries = listModelEntries(kind)
    const enabledEntries = entries.filter(e => e.enabled && e.configured)
    const activeEntry = entries.find(e => e.isDefault && e.enabled && e.configured) || enabledEntries[0] || null
    const hasBroken = entries.some(e => e.enabled && e.broken)
    return {
      kind,
      ...MODEL_KINDS[kind],
      icon: icons[kind],
      entries,
      enabledCount: enabledEntries.length,
      totalCount: entries.length,
      activeEntry,
      configured: enabledEntries.length > 0,
      hasBroken,
      chatConfigured,
    }
  })
})

const currentRow = computed(() => rows.value.find(r => r.kind === activeKind.value) || rows.value[0])
const chatReady = computed(() => rows.value[0].configured)
const chatHost = computed(() => rows.value[0].activeEntry?.source || '')

function selectKind(kind) {
  if (activeKind.value === kind) return
  activeKind.value = kind
  cancelForm()
}

function startAdd(kind = activeKind.value) {
  editing.active = true
  editing.id = ''
  error.value = ''
  const entries = listModelEntries(kind)
  Object.assign(form, {
    id: '',
    label: '',
    baseUrl: '',
    apiKey: '',
    model: '',
    inherit: kind !== 'chat' && chatReady.value,
    enabled: kind === 'chat' ? !entries.some(e => e.enabled) : true,
  })
}

function startEdit(entry) {
  editing.active = true
  editing.id = entry.id
  error.value = ''
  Object.assign(form, {
    id: entry.id,
    label: entry.label || '',
    baseUrl: entry.baseUrl || '',
    apiKey: entry.apiKey || '',
    model: entry.model || '',
    inherit: Boolean(entry.inherit),
    enabled: Boolean(entry.enabled),
  })
}

function cancelForm() {
  editing.active = false
  editing.id = ''
  error.value = ''
}

watch(() => props.focus, focus => {
  if (KIND_ORDER.includes(focus?.kind)) {
    activeKind.value = focus.kind
    cancelForm()
    if (!listModelEntries(focus.kind).length) startAdd(focus.kind)
  }
}, { immediate: true })

function saveForm() {
  const kind = activeKind.value
  const result = validateModelConfig(kind, form)
  if (result.error) { error.value = result.error; return }
  try {
    upsertModelConfig(kind, result.config)
  } catch {
    error.value = '保存失败，请检查浏览器存储权限'
    return
  }
  const isNew = !editing.id
  cancelForm()
  ElMessage.success(isNew ? `已添加${MODEL_KINDS[kind].label}` : `${MODEL_KINDS[kind].label}已更新`)
}

function onToggleEnabled(entry, val) {
  const kind = activeKind.value
  setModelEnabled(kind, entry.id, val)
  if (kind === 'chat') {
    ElMessage.success(val ? `已启用「${entry.displayName}」，其余语言模型已自动停用` : `已停用「${entry.displayName}」`)
  }
}

function onSetDefault(entry) {
  const kind = activeKind.value
  setDefaultModel(kind, entry.id)
  ElMessage.success(`已将「${entry.displayName}」设为默认${MODEL_KINDS[kind].label}`)
}

async function onDelete(entry) {
  const kind = activeKind.value
  try {
    await ElMessageBox.confirm(`删除「${entry.displayName}」的配置？`, '删除模型配置', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      confirmButtonClass: 'el-button--danger',
    })
  } catch { return }
  deleteModelConfig(kind, entry.id)
  if (editing.active && editing.id === entry.id) cancelForm()
  ElMessage.success('已删除模型配置')
}
</script>

<template>
  <div class="stg-stack">
    <!-- 顶部三类模型切换栏 -->
    <div class="stg-tabs-bar" role="tablist" aria-label="模型类别">
      <button
        v-for="row in rows"
        :key="row.kind"
        type="button"
        role="tab"
        class="stg-tab-btn"
        :class="{ 'is-active': activeKind === row.kind }"
        :aria-selected="activeKind === row.kind"
        @click="selectKind(row.kind)"
      >
        <component :is="row.icon" :size="17" aria-hidden="true" />
        <span>{{ row.label }}</span>
        <span v-if="row.hasBroken" class="stg-tab-badge is-warn">待修复</span>
        <span v-else-if="row.configured" class="stg-tab-badge">{{ row.enabledCount }}/{{ row.totalCount }}</span>
        <span v-else class="stg-tab-badge is-off">未配置</span>
      </button>
    </div>

    <!-- 已保存条目区（仅在有条目或未打开新增表单时展示标题） -->
    <div v-if="currentRow.entries.length || !editing.active" class="stg-section">
      <div class="stg-section-head">
        <span class="stg-section-title">
          {{ currentRow.label }}列表
          <span class="stg-section-sub">用于{{ currentRow.usage }}</span>
        </span>
        <el-button v-if="!editing.active" type="primary" size="small" @click="startAdd(currentRow.kind)">
          <IconPlus :size="14" aria-hidden="true" />添加{{ currentRow.label }}
        </el-button>
      </div>

      <div v-if="currentRow.entries.length" class="stg-model-list">
        <div
          v-for="entry in currentRow.entries"
          :key="entry.id"
          class="stg-model-item"
          :class="{ 'is-disabled': !entry.enabled, 'is-editing': editing.active && editing.id === entry.id }"
        >
          <ElSwitch
            :model-value="entry.enabled"
            size="small"
            :aria-label="entry.enabled ? `停用 ${entry.displayName}` : `启用 ${entry.displayName}`"
            @update:model-value="val => onToggleEnabled(entry, val)"
          />
          <div class="stg-model-info">
            <div class="stg-model-title">
              <strong>{{ entry.label || entry.model }}</strong>
              <code v-if="entry.label">{{ entry.model }}</code>
              <span v-if="currentRow.kind === 'chat' && entry.enabled" class="stg-pill is-active">使用中</span>
              <span v-else-if="currentRow.kind !== 'chat' && entry.isDefault && entry.enabled" class="stg-pill is-active">默认</span>
              <span v-if="entry.enabled && entry.broken" class="stg-pill is-warn">语言模型未启用</span>
            </div>
            <small class="stg-model-source">
              <IconLink v-if="entry.inherit" :size="12" aria-hidden="true" />{{ entry.source || '未填写接口地址' }}
            </small>
          </div>
          <div class="stg-model-ops">
            <el-button
              v-if="currentRow.kind !== 'chat' && entry.enabled && !entry.isDefault"
              text
              size="small"
              title="设为默认"
              @click="onSetDefault(entry)"
            ><IconStar :size="15" /></el-button>
            <el-button text size="small" title="编辑" @click="startEdit(entry)"><IconPencil :size="15" /></el-button>
            <el-button text size="small" type="danger" title="删除" @click="onDelete(entry)"><IconTrash :size="15" /></el-button>
          </div>
        </div>
      </div>

      <div v-else class="stg-card">
        <div class="stg-empty">
          还没有配置{{ currentRow.label }}，点击右上角「添加{{ currentRow.label }}」开始使用。
        </div>
      </div>
    </div>

    <!-- 新增 / 编辑表单 -->
    <div v-if="editing.active" class="stg-editor-card">
      <div class="stg-editor-head">
        <strong>{{ editing.id ? `编辑${currentRow.label}` : `新增${currentRow.label}` }}</strong>
        <div v-if="currentRow.kind !== 'chat'" class="stg-seg" role="radiogroup" aria-label="接口地址和 Key 的来源">
          <button type="button" role="radio" :aria-checked="form.inherit" :class="{ active: form.inherit }" @click="form.inherit = true">沿用语言模型</button>
          <button type="button" role="radio" :aria-checked="!form.inherit" :class="{ active: !form.inherit }" @click="form.inherit = false">单独填写</button>
        </div>
      </div>

      <p v-if="currentRow.kind !== 'chat' && form.inherit" class="stg-note" style="margin-bottom: 14px">
        <template v-if="chatReady">接口地址和 API Key 将沿用当前启用的语言模型（{{ chatHost }}），下方只需填写模型名称。</template>
        <template v-else>当前没有启用的语言模型，请先启用一个语言模型，或切换为「单独填写」。</template>
      </p>

      <el-form label-position="top" @submit.prevent="saveForm">
        <el-form-item label="模型名称">
          <el-input v-model="form.model" :placeholder="`例如 ${currentRow.placeholder}`" autocomplete="off" maxlength="100" />
          <div class="stg-suggest" aria-label="常用模型">
            <button
              v-for="name in currentRow.suggestions"
              :key="name"
              type="button"
              :class="{ active: form.model.trim() === name }"
              @click="form.model = name"
            >{{ name }}</button>
          </div>
        </el-form-item>

        <el-form-item label="显示名称（可选，便于区分不同渠道）">
          <el-input v-model="form.label" placeholder="例如：官方直连、主力模型、低价中转" maxlength="40" autocomplete="off" />
        </el-form-item>

        <div v-if="currentRow.kind === 'chat' || !form.inherit" class="stg-form-grid">
          <el-form-item label="接口地址（Base URL / mcp://服务ID）">
            <el-input v-model="form.baseUrl" placeholder="https://api.openai.com/v1 或 mcp://flow" autocomplete="off" />
          </el-form-item>
          <el-form-item label="API Key（MCP 模式可留空）">
            <el-input v-model="form.apiKey" type="password" show-password placeholder="输入你的 API Key" autocomplete="new-password" />
          </el-form-item>
        </div>

        <p v-if="currentRow.hint" class="stg-note" style="margin: -4px 0 12px">{{ currentRow.hint }}</p>

        <el-form-item style="margin-bottom: 10px">
          <el-checkbox v-model="form.enabled">
            {{ currentRow.kind === 'chat' ? '保存后立即启用（将自动停用其他语言模型）' : '启用该模型（可在功能页随时下拉切换）' }}
          </el-checkbox>
        </el-form-item>

        <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon style="margin-bottom: 12px" />

        <div class="stg-form-footer">
          <span class="stg-note">
            {{ currentRow.kind === 'chat' ? '语言模型同时仅启用 1 个' : '图片 / 视频模型支持同时启用多个' }}
          </span>
          <div class="stg-form-footer-actions">
            <el-button @click="cancelForm">取消</el-button>
            <el-button type="primary" native-type="submit">保存配置</el-button>
          </div>
        </div>
      </el-form>
    </div>

    <p class="stg-note">
      配置仅保存在当前设备的浏览器本地存储中；API Key 未加密，请在可信设备上使用。调用时 Key 随请求发给本机后端转发，不会写入服务器。
    </p>
  </div>
</template>
