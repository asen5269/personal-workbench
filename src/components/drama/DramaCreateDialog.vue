<script setup>
import { ref, computed, watch } from 'vue'
import { ElMessage } from 'element-plus'
import {
  IconBook, IconSparkles, IconUpload, IconArrowRight, IconArrowLeft, IconWand,
} from '@tabler/icons-vue'
import AppDialog from '../AppDialog.vue'
import DramaStyleCardGrid from './DramaStyleCardGrid.vue'

const props = defineProps({
  modelValue: Boolean,
  createTab: { type: String, default: 'novel' },
  createForm: { type: Object, required: true },
  novels: { type: Array, default: () => [] },
  localBooks: { type: Array, default: () => [] },
  novelChapters: { type: Array, default: () => [] },
  directorCards: { type: Array, default: () => [] },
  visualBases: { type: Array, default: () => [] },
  aspectRatios: { type: Array, default: () => [] },
  videoModels: { type: Array, default: () => [] },
  charLayouts: { type: Array, default: () => [] },
  previewBusyIds: { type: Array, default: () => [] },
  batchPreview: { type: Object, required: true },
  creating: Boolean,
  uploadingTxt: Boolean,
})

const emit = defineEmits([
  'update:modelValue', 'update:createTab', 'pick-source', 'upload-txt',
  'select-card', 'generate-preview', 'batch-generate', 'stop-batch',
  'upload-preview', 'preview-image', 'delete-custom', 'submit',
])

const step = ref(1) // 1: 故事与规格 | 2: 看图挑风格
const txtPicker = ref(null)
const recLoading = ref(false)
const recResult = ref(null)

watch(() => props.modelValue, open => {
  if (open) {
    step.value = 1
    recResult.value = null
  }
})

const cardById = computed(() => {
  const m = new Map()
  for (const c of props.directorCards) m.set(c.id, c)
  return m
})

const selectedCard = computed(() => (
  cardById.value.get(props.createForm.locks?.directorCardId) || props.directorCards[0] || null
))

const durationPresets = [
  { label: '自动', value: null },
  { label: '60秒', value: 60 },
  { label: '90秒', value: 90 },
  { label: '120秒', value: 120 },
]

function buildRecommendQuery() {
  if (props.createTab === 'idea') {
    return `${props.createForm.title || ''} ${props.createForm.idea_text || ''}`.trim()
  }
  const srcKey = String(props.createForm.source_key || '')
  const [kind, id] = srcKey.split(':')
  const novel = kind === 'novel' ? props.novels.find(n => n.id === id) : null
  const local = kind === 'local' ? props.localBooks.find(b => b.id === id) : null
  return `${props.createForm.title || ''} ${novel?.genre || ''} ${novel?.title || local?.title || ''}`.trim()
}

async function fetchQuickRecommend() {
  const query = buildRecommendQuery()
  if (!query) { recResult.value = null; return }
  recLoading.value = true
  try {
    const res = await fetch('/api/drama/styles/recommend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, top: 5 }),
    })
    if (res.ok) recResult.value = await res.json()
  } catch {} finally {
    recLoading.value = false
  }
}

function goStep2() {
  if (props.createTab === 'novel' && !props.createForm.source_key) {
    return ElMessage.warning('请先选择要改编的小说或上传 TXT，或切换到「灵感写剧本」')
  }
  if (props.createTab === 'idea' && !props.createForm.title?.trim()) {
    return ElMessage.warning('请先填写剧本项目名称')
  }
  step.value = 2
  fetchQuickRecommend()
}

const dialogWidth = computed(() => (
  step.value === 1
    ? 'min(760px, calc(100vw - 48px))'
    : 'min(1380px, calc(100vw - 48px))'
))
</script>

<template>
  <AppDialog
    :model-value="modelValue"
    title="新建剧本项目"
    :width="dialogWidth"
    :expandable="step === 2"
    :class="step === 2 ? 'ds-create-wizard-step2' : 'ds-create-wizard-step1'"
    @update:model-value="v => emit('update:modelValue', v)"
  >
    <!-- 顶部两步进度条 -->
    <div class="ds-wizard-stepper">
      <button type="button" class="ds-step-pill" :class="{ 'is-active': step === 1, 'is-done': step > 1 }" @click="step = 1">
        <span class="ds-step-num">1</span>
        <span>故事来源与画幅</span>
      </button>
      <span class="ds-step-line" aria-hidden="true" />
      <button type="button" class="ds-step-pill" :class="{ 'is-active': step === 2 }" @click="goStep2">
        <span class="ds-step-num">2</span>
        <span>看图挑风格与规格</span>
      </button>
    </div>

    <!-- 第 1 步：故事来源 -->
    <div v-show="step === 1" class="ds-wizard-step1">
      <div class="ds-source-switch" role="tablist" aria-label="剧本来源">
        <button
          type="button"
          role="tab"
          :aria-selected="createTab === 'novel'"
          class="ds-source-tab"
          :class="{ 'is-active': createTab === 'novel' }"
          @click="emit('update:createTab', 'novel')"
        >
          <IconBook :size="16" /><span>小说改剧本</span>
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="createTab === 'idea'"
          class="ds-source-tab"
          :class="{ 'is-active': createTab === 'idea' }"
          @click="emit('update:createTab', 'idea')"
        >
          <IconSparkles :size="16" /><span>灵感写剧本</span>
        </button>
      </div>

      <div class="drama-form-grid">
        <template v-if="createTab === 'novel'">
          <div class="drama-field is-full">
            <div class="ds-field-bar">
              <label>选择原著小说（本地书架 / 在线创作）</label>
              <el-button size="small" :loading="uploadingTxt" @click="txtPicker?.click()">
                <IconUpload :size="14" />上传 TXT / MD
              </el-button>
              <input ref="txtPicker" type="file" accept=".txt,.md,text/plain" hidden @change="e => emit('upload-txt', e)" />
            </div>
            <el-select :model-value="createForm.source_key" filterable placeholder="请选择或搜索小说" @change="v => emit('pick-source', v)">
              <el-option-group v-if="localBooks.length" :label="`本地已上传小说（${localBooks.length} 本）`">
                <el-option v-for="b in localBooks" :key="`local:${b.id}`" :value="`local:${b.id}`" :label="`《${b.title}》（TXT · ${new Intl.NumberFormat('zh-CN').format(b.length || 0)} 字）`" />
              </el-option-group>
              <el-option-group v-if="novels.length" :label="`在线创作书架（${novels.length} 部）`">
                <el-option v-for="n in novels" :key="`novel:${n.id}`" :value="`novel:${n.id}`" :label="`《${n.title}》（${n.genre || '小说'} · ${n.chapter_count || 0} 章）`" />
              </el-option-group>
            </el-select>
          </div>

          <div v-if="novelChapters.length" class="drama-field is-full">
            <div class="ds-field-bar">
              <label>选择导入章节（共 {{ novelChapters.length }} 章）</label>
              <div class="ds-inline-actions">
                <el-button size="small" @click="createForm.chapter_ids = novelChapters.slice(0, 1).map(c => c.id)">只选第1章</el-button>
                <el-button v-if="novelChapters.length >= 3" size="small" @click="createForm.chapter_ids = novelChapters.slice(0, 3).map(c => c.id)">选前3章</el-button>
              </div>
            </div>
            <el-select v-model="createForm.chapter_ids" multiple filterable collapse-tags collapse-tags-tooltip placeholder="搜索并选择章节">
              <el-option v-for="c in novelChapters" :key="c.id" :value="c.id" :label="`第 ${c.idx} 章 · ${c.title}${c.word_count ? `（${c.word_count}字）` : ''}`" />
            </el-select>
          </div>
        </template>

        <div class="drama-field is-full">
          <label>剧本项目名称</label>
          <el-input v-model="createForm.title" placeholder="如：重生高三 · 3D漫剧" />
        </div>

        <div v-if="createTab === 'idea'" class="drama-field is-full">
          <label>故事灵感 / 梗概</label>
          <el-input
            v-model="createForm.idea_text"
            type="textarea"
            :rows="4"
            placeholder="写下一句话创意、核心冲突、时代背景或画面氛围（下一步将据此自动推荐匹配导演风格）…"
          />
        </div>

        <!-- 底部平衡双列：画幅胶囊 + 时长快捷选择 -->
        <div class="drama-field">
          <label>目标画幅</label>
          <div class="ds-ratio-pills">
            <button
              v-for="r in aspectRatios"
              :key="r.value"
              type="button"
              class="ds-ratio-pill"
              :class="{ 'is-active': createForm.aspect_ratio === r.value }"
              @click="createForm.aspect_ratio = r.value"
            >
              {{ r.label }}
            </button>
          </div>
        </div>

        <div class="drama-field">
          <div class="ds-field-bar">
            <label>单集目标时长（秒）</label>
            <div class="ds-duration-chips">
              <button
                v-for="p in durationPresets"
                :key="String(p.value)"
                type="button"
                class="ds-mini-chip"
                :class="{ 'is-active': (createForm.target_seconds || null) === p.value }"
                @click="createForm.target_seconds = p.value"
              >
                {{ p.label }}
              </button>
            </div>
          </div>
          <el-input-number
            v-model="createForm.target_seconds"
            :min="15"
            :max="600"
            :step="15"
            :value-on-clear="null"
            placeholder="留空按剧情自然展开"
            style="width:100%"
          />
        </div>
      </div>
    </div>

    <!-- 第 2 步：看图选画风 & 规格锁 -->
    <div v-show="step === 2" class="ds-wizard-step2">
      <!-- 按第1步灵感/题材自动推荐条 -->
      <div v-if="recLoading || recResult?.candidates?.length" class="ds-wizard-rec-strip">
        <div class="ds-wizard-rec-head">
          <span><IconWand :size="14" />根据你的故事智能推荐</span>
          <small v-if="recResult">
            {{ recResult.combat ? '含打斗动作' : '偏文戏/纪实' }}
            <template v-if="recResult.routeKeyword"> · 命中「{{ recResult.routeKeyword }}」</template>
          </small>
        </div>
        <div v-if="recLoading" class="ds-muted-sub">正在匹配推荐风格…</div>
        <div v-else class="ds-wizard-rec-row">
          <button
            v-for="c in recResult.candidates"
            :key="c.id"
            type="button"
            class="ds-wizard-rec-pill"
            :class="{ 'is-active': createForm.locks.directorCardId === c.id }"
            :title="`${c.name} · ${c.base}`"
            @click="emit('select-card', c.id)"
          >
            <img v-if="cardById.get(c.id)?.previewImageUrl" :src="cardById.get(c.id).previewImageUrl" :alt="c.name" />
            <span>
              <strong>{{ c.name }}</strong>
              <small>{{ c.base }}</small>
            </span>
          </button>
        </div>
      </div>

      <!-- 77 组高清缩略图网格直选（支持搜索/筛选/生图） -->
      <DramaStyleCardGrid
        compact
        :cards="directorCards"
        :selected-id="createForm.locks.directorCardId"
        :visual-bases="visualBases"
        :preview-busy-ids="previewBusyIds"
        :batch-preview="batchPreview"
        @select="id => emit('select-card', id)"
        @generate-preview="payload => emit('generate-preview', payload)"
        @batch-generate="list => emit('batch-generate', list)"
        @stop-batch="emit('stop-batch')"
        @upload-preview="payload => emit('upload-preview', payload)"
        @preview-image="url => emit('preview-image', url)"
        @delete-custom="card => emit('delete-custom', card)"
      />

      <!-- 底部紧凑规格锁定栏 -->
      <div class="ds-wizard-locks-bar">
        <div v-if="selectedCard" class="ds-wizard-selected-summary">
          <img
            v-if="selectedCard.previewImageUrl"
            :src="selectedCard.previewImageUrl"
            :alt="selectedCard.name"
            @click="emit('preview-image', selectedCard.previewImageUrl)"
          />
          <div>
            <strong>已选：{{ selectedCard.name }}</strong>
            <small>{{ selectedCard.base }} · {{ selectedCard.phrase }}</small>
          </div>
        </div>
        <div class="ds-wizard-locks-inputs">
          <div class="drama-field">
            <label>视频模型</label>
            <el-select v-model="createForm.locks.videoModel" size="small">
              <el-option v-for="m in videoModels" :key="m.value" :value="m.value" :label="m.label" />
            </el-select>
          </div>
          <div class="drama-field">
            <label>场景方案</label>
            <el-select v-model="createForm.locks.sceneScheme" size="small">
              <el-option label="二合一方案C++" value="二合一方案C++" />
              <el-option label="双图方案C+" value="双图方案C+" />
            </el-select>
          </div>
          <div class="drama-field">
            <label>角色板式</label>
            <el-select v-model="createForm.locks.charLayout" size="small">
              <el-option v-for="c in charLayouts" :key="c" :value="c" :label="c" />
            </el-select>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="ds-wizard-footer">
        <div class="ds-wizard-footer-left">
          <el-button v-if="step === 2" @click="step = 1">
            <IconArrowLeft :size="15" />上一步
          </el-button>
          <span v-else class="ds-muted-sub">下一步可按题材看图挑导演风格，支持自动推荐</span>
        </div>
        <div class="ds-wizard-footer-right">
          <el-button @click="emit('update:modelValue', false)">取消</el-button>
          <el-button v-if="step === 1" type="primary" @click="goStep2">
            下一步：挑视觉风格<IconArrowRight :size="15" />
          </el-button>
          <el-button v-else type="primary" :loading="creating" @click="emit('submit')">
            创建并进入剧本工坊
          </el-button>
        </div>
      </div>
    </template>
  </AppDialog>
</template>
