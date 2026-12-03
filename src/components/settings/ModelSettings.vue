<script setup>
// 设置 → 模型配置：语言模型、图片模型、视频模型均可配置多个条目。
// - 语言模型：同时仅启用一个（通过启用/禁用开关一键切换，也可全部禁用）。
// - 图片 / 视频模型：支持同时启用多个，并可指定默认项；在各使用页面可随时下拉选择。
import { reactive, ref, computed, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { IconMessageChatbot, IconPhoto, IconMovie, IconChevronDown, IconLink, IconPlus, IconPencil, IconTrash, IconStar } from '@tabler/icons-vue'
import {
  MODEL_KINDS, KIND_ORDER, modelConfigRevision,
  listModelEntries, readModelConfig, isConfigured,
  validateModelConfig, upsertModelConfig, setModelEnabled, setDefaultModel, deleteModelConfig,
} from '../../state/model-config.js'

const props = defineProps({ focus: { type: Object, default: null } }) // { kind, at }：要直接展开的那一行
const icons = { chat: IconMessageChatbot, image: IconPhoto, video: IconMovie }

const openKind = ref('')
const editing = reactive({ active: false, kind: '', id: '' })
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

const chatReady = computed(() => rows.value[0].configured)
const chatHost = computed(() => rows.value[0].activeEntry?.source || '')

function toggleKind(kind) {
  if (openKind.value === kind) {
    openKind.value = ''
    cancelForm()
    return
  }
  expandKind(kind)
}

function expandKind(kind) {
  openKind.value = kind
  cancelForm()
  const entries = listModelEntries(kind)
  if (!entries.length) startAdd(kind)
}

function startAdd(kind) {
  editing.active = true
  editing.kind = kind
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
    // 语言模型仅在还没有启用项时默认启用，避免静默顶掉正在使用的主力模型
    enabled: kind === 'chat' ? !entries.some(e => e.enabled) : true,
  })
}

function startEdit(kind, entry) {
  editing.active = true
  editing.kind = kind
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
  editing.kind = ''
  editing.id = ''
  error.value = ''
}

watch(() => props.focus, focus => {
  if (KIND_ORDER.includes(focus?.kind)) expandKind(focus.kind)
}, { immediate: true })

function saveForm(kind) {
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

function onToggleEnabled(kind, entry, val) {
  setModelEnabled(kind, entry.id, val)
  if (kind === 'chat') {
    ElMessage.success(val ? `已启用「${entry.displayName}」，其余语言模型已自动停用` : `已停用「${entry.displayName}」`)
  }
}

function onSetDefault(kind, entry) {
  setDefaultModel(kind, entry.id)
  ElMessage.success(`已将「${entry.displayName}」设为默认${MODEL_KINDS[kind].label}`)
}

async function onDelete(kind, entry) {
  try {
    await ElMessageBox.confirm(`删除「${entry.displayName}」的配置？`, '删除模型配置', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    })
  } catch { return }
  deleteModelConfig(kind, entry.id)
  if (editing.active && editing.id === entry.id) cancelForm()
  ElMessage.success('已删除模型配置')
}
</script>

<template>
  <div class="model-settings">
    <p class="model-settings-intro">
      均采用 OpenAI 协议。可为每类模型保存多个配置：<b>语言模型</b>同时仅启用 1 个；<b>图片 / 视频模型</b>可同时启用多个并在各功能页自由切换。
    </p>

    <ul class="model-list" role="list">
      <li v-for="row in rows" :key="row.kind" class="model-row" :class="{ 'is-open': openKind === row.kind }">
        <button type="button" class="model-row-head" :aria-expanded="openKind === row.kind" :aria-controls="`model-panel-${row.kind}`" @click="toggleKind(row.kind)">
          <span class="model-row-icon" aria-hidden="true"><component :is="row.icon" :size="20" /></span>
          <span class="model-row-text"><strong>{{ row.label }}</strong><small>{{ row.usage }}</small></span>
          <span class="model-row-status">
            <template v-if="row.configured">
              <b>{{ row.activeEntry.displayName }}</b>
              <small>
                <template v-if="row.kind === 'chat'">
                  {{ row.activeEntry.source }}<template v-if="row.totalCount > 1"> · 共 {{ row.totalCount }} 个</template>
                </template>
                <template v-else>
                  已启用 {{ row.enabledCount }} / {{ row.totalCount }} 个
                </template>
              </small>
            </template>
            <span v-else-if="row.hasBroken" class="model-badge is-warn">需先启用语言模型</span>
            <span v-else-if="row.totalCount > 0" class="model-badge is-warn">已停用（{{ row.totalCount }}）</span>
            <span v-else class="model-badge">未配置</span>
          </span>
          <IconChevronDown :size="18" class="model-row-chevron" aria-hidden="true" />
        </button>

        <div v-if="openKind === row.kind" :id="`model-panel-${row.kind}`" class="model-row-body">
          <!-- 已保存条目列表 -->
          <div v-if="row.entries.length" class="model-entry-list">
            <div
              v-for="entry in row.entries"
              :key="entry.id"
              class="model-entry"
              :class="{ 'is-disabled': !entry.enabled, 'is-editing': editing.active && editing.id === entry.id }"
            >
              <el-switch
                :model-value="entry.enabled"
                size="small"
                :aria-label="entry.enabled ? `停用 ${entry.displayName}` : `启用 ${entry.displayName}`"
                @update:model-value="val => onToggleEnabled(row.kind, entry, val)"
              />
              <div class="model-entry-info">
                <div class="model-entry-title">
                  <strong>{{ entry.label || entry.model }}</strong>
                  <code v-if="entry.label">{{ entry.model }}</code>
                  <span v-if="row.kind === 'chat' && entry.enabled" class="model-chip is-active">使用中</span>
                  <span v-else-if="row.kind !== 'chat' && entry.isDefault && entry.enabled" class="model-chip is-active">默认</span>
                  <span v-if="entry.enabled && entry.broken" class="model-chip is-warn">语言模型未启用</span>
                </div>
                <small class="model-entry-source">
                  <IconLink v-if="entry.inherit" :size="11" aria-hidden="true" />{{ entry.source || '未填写地址' }}
                </small>
              </div>
              <div class="model-entry-ops">
                <el-button
                  v-if="row.kind !== 'chat' && entry.enabled && !entry.isDefault"
                  text
                  size="small"
                  title="设为默认"
                  @click="onSetDefault(row.kind, entry)"
                ><IconStar :size="14" /></el-button>
                <el-button text size="small" title="编辑" @click="startEdit(row.kind, entry)"><IconPencil :size="14" /></el-button>
                <el-button text size="small" type="danger" title="删除" @click="onDelete(row.kind, entry)"><IconTrash :size="14" /></el-button>
              </div>
            </div>
          </div>

          <!-- 添加按钮 -->
          <div v-if="!editing.active || editing.kind !== row.kind" class="model-add-bar">
            <el-button size="small" @click="startAdd(row.kind)">
              <IconPlus :size="14" aria-hidden="true" />添加{{ row.label }}
            </el-button>
            <span class="model-rule-hint">
              {{ row.kind === 'chat' ? '文本模型可存多个，启用一个会自动停用其他' : '已启用的模型可在对应页面随时下拉切换' }}
            </span>
          </div>

          <!-- 新增 / 编辑表单 -->
          <div v-else class="model-editor-box">
            <div class="model-editor-title">{{ editing.id ? `编辑${row.label}` : `新增${row.label}` }}</div>
            <el-form label-position="top" @submit.prevent="saveForm(row.kind)">
              <div v-if="row.kind !== 'chat'" class="model-source" role="radiogroup" aria-label="接口地址和 Key 的来源">
                <button type="button" role="radio" :aria-checked="form.inherit" :class="{ active: form.inherit }" @click="form.inherit = true">沿用语言模型</button>
                <button type="button" role="radio" :aria-checked="!form.inherit" :class="{ active: !form.inherit }" @click="form.inherit = false">单独填写</button>
              </div>
              <p v-if="row.kind !== 'chat' && form.inherit" class="model-source-note">
                <template v-if="chatReady">接口地址和 API Key 沿用当前启用的语言模型（{{ chatHost }}），这里只填模型名称。</template>
                <template v-else>当前没有启用的语言模型，请先启用一个语言模型，或改成“单独填写”。</template>
              </p>

              <el-form-item label="显示名称（可选，便于区分不同渠道）">
                <el-input v-model="form.label" placeholder="例如：官方直连、主力模型、低价中转" maxlength="40" autocomplete="off" />
              </el-form-item>

              <template v-if="row.kind === 'chat' || !form.inherit">
                <el-form-item label="接口地址（Base URL）"><el-input v-model="form.baseUrl" placeholder="https://api.openai.com/v1" autocomplete="off" /></el-form-item>
                <el-form-item label="API Key"><el-input v-model="form.apiKey" type="password" show-password placeholder="输入你的 API Key" autocomplete="new-password" /></el-form-item>
              </template>

              <el-form-item label="模型名称">
                <el-input v-model="form.model" :placeholder="`例如 ${row.placeholder}`" autocomplete="off" maxlength="100" />
                <div class="model-suggest" aria-label="常用模型">
                  <button v-for="name in row.suggestions" :key="name" type="button" :class="{ active: form.model.trim() === name }" @click="form.model = name">{{ name }}</button>
                </div>
                <p v-if="row.hint" class="config-hint">{{ row.hint }}</p>
              </el-form-item>

              <el-form-item>
                <el-checkbox v-model="form.enabled">
                  {{ row.kind === 'chat' ? '保存后立即启用（将自动停用其他语言模型）' : '启用该模型（可在页面下拉选择）' }}
                </el-checkbox>
              </el-form-item>

              <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon class="model-error" />
              <div class="model-actions">
                <span class="model-actions-gap" />
                <el-button @click="cancelForm">取消</el-button>
                <el-button type="primary" native-type="submit">保存</el-button>
              </div>
            </el-form>
          </div>
        </div>
      </li>
    </ul>

    <p class="config-storage-note">配置只保存在这台设备的浏览器里；API Key 未加密，请在可信设备上使用。调用时 Key 随请求发给本机后端，由它转发到对应的接口地址，不会保存到服务器。</p>
  </div>
</template>
