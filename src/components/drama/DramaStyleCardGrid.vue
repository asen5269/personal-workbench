<script setup>
import { ref, computed } from 'vue'
import {
  IconSearch, IconTrash, IconPhoto, IconRefresh, IconUpload,
  IconZoomIn, IconPlayerStop, IconSparkles, IconLoader2, IconPencil,
} from '@tabler/icons-vue'
import AppDialog from '../AppDialog.vue'

const props = defineProps({
  cards: { type: Array, default: () => [] },
  selectedId: { type: String, default: '' },
  visualBases: { type: Array, default: () => [] },
  previewBusyIds: { type: Array, default: () => [] },
  batchPreview: {
    type: Object,
    default: () => ({ running: false, cancelled: false, total: 0, done: 0, failed: 0, currentName: '' }),
  },
  compact: Boolean,
})

const emit = defineEmits([
  'select', 'generate-preview', 'batch-generate', 'stop-batch',
  'upload-preview', 'preview-image', 'delete-custom',
])

const baseFilter = ref('all') // 'all' | 'custom' | visualBase
const imgFilter = ref('all') // 'all' | 'missing' | 'ready'
const cardQuery = ref('')

const uploadInput = ref(null)
const pendingUploadCard = ref(null)

const promptDialogOpen = ref(false)
const promptEditCard = ref(null)
const promptEditText = ref('')

const busySet = computed(() => new Set(props.previewBusyIds || []))
const customCount = computed(() => props.cards.filter(c => c.isCustom).length)
const readyCount = computed(() => props.cards.filter(c => Boolean(c.previewImageUrl)).length)
const missingAllCount = computed(() => props.cards.length - readyCount.value)

const filteredCards = computed(() => {
  const q = cardQuery.value.trim().toLowerCase()
  return props.cards.filter(card => {
    if (baseFilter.value === 'custom' && !card.isCustom) return false
    if (baseFilter.value !== 'all' && baseFilter.value !== 'custom' && card.base !== baseFilter.value) return false
    if (imgFilter.value === 'ready' && !card.previewImageUrl) return false
    if (imgFilter.value === 'missing' && card.previewImageUrl) return false
    if (!q) return true
    return `${card.name} ${card.base} ${card.group || ''} ${card.nativeGenre || ''} ${card.phrase || ''}`
      .toLowerCase()
      .includes(q)
  })
})

const stars = n => (Number(n) > 0 ? '★'.repeat(Math.min(3, Number(n))) : '—')

function triggerUpload(card) {
  pendingUploadCard.value = card
  uploadInput.value?.click()
}

function onFilePicked(e) {
  const file = e.target.files?.[0]
  e.target.value = ''
  const card = pendingUploadCard.value
  pendingUploadCard.value = null
  if (file && card) emit('upload-preview', { card, file })
}

function openPromptEditor(card) {
  promptEditCard.value = card
  promptEditText.value = card.previewPrompt || card.defaultPreviewPrompt || ''
  promptDialogOpen.value = true
}

function resetDefaultPrompt() {
  if (!promptEditCard.value) return
  promptEditText.value = promptEditCard.value.defaultPreviewPrompt || ''
}

function submitPromptGenerate() {
  if (!promptEditCard.value) return
  emit('generate-preview', {
    card: promptEditCard.value,
    prompt: promptEditText.value.trim(),
  })
  promptDialogOpen.value = false
}

const batchPercent = computed(() => {
  const total = Number(props.batchPreview?.total || 0)
  if (!total) return 0
  return Math.min(100, Math.round((Number(props.batchPreview?.done || 0) / total) * 100))
})
</script>

<template>
  <div class="ds-style-grid-wrap">
    <!-- 批量样张状态条 -->
    <div class="ds-batch-bar">
      <div class="ds-batch-meta">
        <span class="ds-batch-stat">样张进度：<strong>{{ readyCount }}</strong> / {{ cards.length }}</span>
        <div class="ds-seg-tabs">
          <button type="button" class="ds-seg-tab" :class="{ 'is-active': imgFilter === 'all' }" @click="imgFilter = 'all'">全部</button>
          <button type="button" class="ds-seg-tab" :class="{ 'is-active': imgFilter === 'missing' }" @click="imgFilter = 'missing'">
            缺图 <small>{{ missingAllCount }}</small>
          </button>
          <button type="button" class="ds-seg-tab" :class="{ 'is-active': imgFilter === 'ready' }" @click="imgFilter = 'ready'">
            已有图 <small>{{ readyCount }}</small>
          </button>
        </div>
      </div>

      <div class="ds-batch-actions">
        <template v-if="batchPreview.running">
          <span class="ds-batch-progress-text">
            批量生图中 {{ batchPreview.done }}/{{ batchPreview.total }}（{{ batchPercent }}%）
            <template v-if="batchPreview.currentName">· {{ batchPreview.currentName }}</template>
          </span>
          <el-button size="small" type="danger" plain @click="emit('stop-batch')">
            <IconPlayerStop :size="14" />{{ batchPreview.cancelled ? '正在停止…' : '停止批量' }}
          </el-button>
        </template>
        <el-button
          v-else-if="missingAllCount > 0"
          size="small"
          type="primary"
          plain
          @click="emit('batch-generate', cards)"
        >
          <IconSparkles :size="14" />全部批量生样张（{{ missingAllCount }} 张）
        </el-button>
        <span v-else class="ds-muted-sub">全部风格样张已生成完毕</span>
      </div>
    </div>

    <!-- 基底分类 + 搜索 -->
    <div class="ds-card-filter-row">
      <div class="ds-seg-tabs">
        <button type="button" class="ds-seg-tab" :class="{ 'is-active': baseFilter === 'all' }" @click="baseFilter = 'all'">全部</button>
        <button
          v-for="b in visualBases"
          :key="b"
          type="button"
          class="ds-seg-tab"
          :class="{ 'is-active': baseFilter === b }"
          @click="baseFilter = b"
        >
          {{ b.replace('质感', '').replace('动画', '') }}
        </button>
        <button
          v-if="customCount"
          type="button"
          class="ds-seg-tab"
          :class="{ 'is-active': baseFilter === 'custom' }"
          @click="baseFilter = 'custom'"
        >
          自定义 <small>{{ customCount }}</small>
        </button>
      </div>
      <el-input v-model="cardQuery" size="small" clearable placeholder="搜索风格/题材…" style="width:190px">
        <template #prefix><IconSearch :size="14" /></template>
      </el-input>
    </div>

    <!-- 可视化图文网格 -->
    <div v-if="!filteredCards.length" class="drama-empty" style="padding:30px 16px">
      <p>当前筛选条件下没有匹配的风格卡。</p>
    </div>

    <div v-else class="ds-style-grid" :class="{ 'is-compact': compact }">
      <article
        v-for="card in filteredCards"
        :key="card.id"
        role="button"
        tabindex="0"
        class="ds-style-card"
        :class="{ 'is-active': selectedId === card.id }"
        @click="emit('select', card.id)"
        @keydown.enter.prevent="emit('select', card.id)"
      >
        <div class="ds-style-thumb" :class="{ 'is-empty': !card.previewImageUrl }">
          <img
            v-if="card.previewImageUrl"
            :src="card.previewImageUrl"
            :alt="card.name"
            loading="lazy"
          />
          <div v-else class="ds-thumb-placeholder">
            <span class="ds-thumb-base">{{ card.base }}</span>
            <button
              v-if="!busySet.has(card.id)"
              type="button"
              class="ds-thumb-gen-btn"
              @click.stop="emit('generate-preview', { card })"
            >
              <IconPhoto :size="14" />生成样张
            </button>
          </div>

          <div v-if="busySet.has(card.id)" class="ds-thumb-loading" @click.stop>
            <IconLoader2 :size="18" class="is-spin" />
            <span>生图中…</span>
          </div>

          <!-- 悬停操作按钮 -->
          <div v-if="!busySet.has(card.id)" class="ds-thumb-actions" @click.stop>
            <button
              v-if="card.previewImageUrl"
              type="button"
              title="放大预览"
              @click="emit('preview-image', card.previewImageUrl)"
            >
              <IconZoomIn :size="13" />
            </button>
            <button
              type="button"
              :title="card.previewImageUrl ? '重绘 / 编辑样张提示词' : '编辑中文提示词并生图'"
              @click="openPromptEditor(card)"
            >
              <component :is="card.previewImageUrl ? IconRefresh : IconPencil" :size="13" />
            </button>
            <button type="button" title="上传本地样张替换" @click="triggerUpload(card)">
              <IconUpload :size="13" />
            </button>
          </div>

          <span v-if="selectedId === card.id" class="ds-thumb-active-tag">已选</span>
        </div>

        <div class="ds-style-card-body">
          <div class="ds-style-chip-top">
            <strong>{{ card.name }}</strong>
            <button
              v-if="card.isCustom"
              type="button"
              class="ds-chip-del"
              title="删除自定义风格卡"
              @click.stop="emit('delete-custom', card)"
            >
              <IconTrash :size="12" />
            </button>
          </div>
          <small class="ds-style-card-meta">
            {{ card.base }} · {{ card.nativeGenre || card.group }}
            <template v-if="card.readiness && card.readiness !== 'A'"> · 落地度{{ card.readiness }}</template>
          </small>
          <small class="ds-style-card-scores">打斗 {{ stars(card.fight) }} · 特效 {{ stars(card.vfx) }}</small>
        </div>
      </article>
    </div>

    <input ref="uploadInput" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="onFilePicked" />

    <!-- 编辑中文对照提示词 & 重绘弹窗 -->
    <AppDialog v-model="promptDialogOpen" :title="`编辑样张提示词 · ${promptEditCard?.name || ''}`" width="560px">
      <div class="drama-form-grid">
        <div class="drama-field is-full">
          <p class="ds-muted-sub" style="margin:0 0 6px">
            按该风格最擅长的原生题材与美术规范（中文提示词）生成 16:9 代表性定调样张，也可按需微调后重新生图。
          </p>
          <el-input v-model="promptEditText" type="textarea" :rows="6" placeholder="输入简体中文样张生图提示词…" />
        </div>
      </div>
      <template #footer>
        <el-button text @click="resetDefaultPrompt">恢复默认中文对照词</el-button>
        <el-button @click="promptDialogOpen = false">取消</el-button>
        <el-button type="primary" :disabled="!promptEditText.trim()" @click="submitPromptGenerate">生成并保存样张</el-button>
      </template>
    </AppDialog>
  </div>
</template>
