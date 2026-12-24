<script setup>
// 图片卡：支持单图与多图宫格同屏对比（1×2 / 2×2），每张图支持点选设为下游输出、双击灯箱对比、
// 悬停一键拆出为独立卡片或直接以此生成视频；顶部栏支持宫格/单图切换与「全部拆出」。
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue'
import { useVueFlow, Position } from '@vue-flow/core'
import CanvasNodeToolbar from './CanvasNodeToolbar.vue'
import { ElMessage, ElTooltip } from 'element-plus'
import {
  IconZoomIn, IconDownload, IconPhotoPlus, IconMovie, IconTrash, IconPlayerStopFilled,
  IconUpload, IconPhoto, IconAlertTriangle, IconSparkles, IconSettings, IconWand,
  IconLoader2, IconLayoutGrid, IconExternalLink, IconArrowsSplit2, IconChevronLeft, IconChevronRight,
  IconFocus2,
} from '@tabler/icons-vue'
import CanvasHandles from './CanvasHandles.vue'
import CanvasFloatingHead from './CanvasFloatingHead.vue'
import CanvasImageSizePicker from './CanvasImageSizePicker.vue'
import StudioModelPicker from '../studio/StudioModelPicker.vue'
import CanvasPromptInput from './CanvasPromptInput.vue'
import { api, imageUrl, currentResult, groupResultBatches, ratioOf, uploadAsset, readFileAsDataUrl } from '../../state/canvas.js'
import { readAiConfig, aiConfigured } from '../../state/ai-config.js'
import { openSettings } from '../../state/ui.js'
import { imageSize } from '../../utils/image-size.js'

defineOptions({ inheritAttrs: false })
const props = defineProps({ id: String, data: Object, selected: Boolean })
const canvas = inject('canvas')
useVueFlow()
const fileInput = ref(null)

const results = computed(() => Array.isArray(props.data.results) ? props.data.results : [])
const activeIndex = computed(() => Math.min(Math.max(0, props.data.active || 0), Math.max(0, results.value.length - 1)))
const result = computed(() => currentResult(props.data))
const batchState = computed(() => groupResultBatches(results.value, activeIndex.value))
const batches = computed(() => batchState.value.batches)
const activeBatchIndex = computed(() => batchState.value.activeBatchIndex)
const batchItems = computed(() => batchState.value.activeBatch.items)

// 当前批次有多张图时默认进入宫格直览；也可在顶部工具栏手动切换「单图 / 宫格」
const effectiveView = computed(() => {
  if (batchItems.value.length <= 1) return 'single'
  return props.data.view === 'single' ? 'single' : 'grid'
})
const isGrid = computed(() => effectiveView.value === 'grid' && batchItems.value.length > 1)
watch(isGrid, grid => { canvas.setNodeWidth?.(props.id, grid ? 480 : 320) }, { immediate: true })

const defaultLabel = computed(() => result.value?.name || result.value?.ref || '图片')
const run = computed(() => canvas.runs[props.id])
const running = computed(() => run.value?.status === 'running')
const missing = ref(false)
watch(result, () => { missing.value = false })
const set = patch => canvas.patch(props.id, patch)

function toggleView() {
  set({ view: isGrid.value ? 'single' : 'grid' })
}

function switchBatch(delta) {
  const next = activeBatchIndex.value + delta
  if (next < 0 || next >= batches.value.length) return
  const firstItem = batches.value[next]?.items?.[0]
  if (firstItem) set({ active: firstItem.index })
}

function openGallery(atGlobalIndex, opts = {}) {
  const list = batchItems.value.map(entry => ({
    url: imageUrl(entry.item),
    index: entry.index,
    label: entry.item.name || `第 ${entry.index + 1} 张`,
  }))
  const localIdx = Math.max(0, list.findIndex(x => x.index === atGlobalIndex))
  if (canvas.previewGallery) canvas.previewGallery(list, localIdx, props.id, opts)
  else if (list[localIdx]) canvas.preview(list[localIdx].url)
}

async function upload(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return ElMessage.error('请选择 PNG、JPG 或 WebP 图片')
  if (file.size > 10 * 1024 * 1024) return ElMessage.error('图片不能超过 10MB')
  try {
    const { name } = await uploadAsset(await readFileAsDataUrl(file))
    const batch = `u-${Date.now().toString(36)}`
    set({
      results: [{ source: 'asset', ref: name, batch, ...(file.name ? { name: file.name } : {}) }, ...results.value].slice(0, 30),
      active: 0,
      view: 'single',
    })
  } catch (error) { ElMessage.error('上传失败：' + error.message) }
}

function removeAt(idx) {
  const next = results.value.filter((_, index) => index !== idx)
  const nextActive = Math.min(activeIndex.value > idx ? activeIndex.value - 1 : activeIndex.value, Math.max(0, next.length - 1))
  set({ results: next, active: nextActive })
}

function removeCurrent() {
  removeAt(activeIndex.value)
}

// 优化提示词（复用图片生成页的 /api/images/optimize-prompt）
const optimizing = ref(false)
let optimizeAbort = null
const optimizeTip = computed(() => optimizing.value ? '正在优化…' : !(props.data.prompt || '').trim() ? '先写下想法，再点这里优化提示词' : '优化提示词：用对话模型把想法改写得更具体')
async function optimize() {
  const prompt = (props.data.prompt || '').trim()
  if (!prompt || optimizing.value) return
  const chat = readAiConfig()
  if (!aiConfigured(chat)) {
    ElMessage.warning('优化提示词要用对话模型，请先在“设置 → 模型配置”里填写接口地址、API Key 和模型名称')
    openSettings('models', 'chat')
    return
  }
  optimizing.value = true
  optimizeAbort = new AbortController()
  const edit = canvas.references(props.id).some(r => r.linked)
  try {
    const res = await api('/api/images/optimize-prompt', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: optimizeAbort.signal,
      body: JSON.stringify({ config: chat, prompt, size: imageSize(props.data.ratio || 'auto', props.data.tier || '1k'), edit }),
    })
    set({ prompt: res.prompt })
    ElMessage.success('已优化提示词')
  } catch (error) {
    if (error.name !== 'AbortError') ElMessage.error(error.message)
  } finally {
    optimizing.value = false
  }
}
onBeforeUnmount(() => { optimizeAbort?.abort() })
</script>

<template>
  <div class="canvas-card canvas-gen canvas-media-card" :class="{ 'is-running': running, 'is-failed': run?.status === 'failed', 'is-grid-mode': isGrid }">
    <CanvasFloatingHead :node-id="id" type="image" :label="data.label" :fallback="defaultLabel" :status="running ? run.text : ''" @update:label="set({ label: $event })" />

    <CanvasNodeToolbar :selected="selected" :offset="46">
      <div class="canvas-toolbar" role="toolbar" aria-label="图片卡操作">
        <template v-if="result">
          <button v-if="batchItems.length > 1" type="button" @click="toggleView">
            <component :is="isGrid ? IconPhoto : IconLayoutGrid" :size="16" />{{ isGrid ? '单图' : '宫格' }}
          </button>
          <button v-if="batchItems.length > 1" type="button" @click="canvas.explodeImages(id, batchItems.map(e => e.index))">
            <IconArrowsSplit2 :size="16" />全部拆出
          </button>
          <button type="button" @click="openGallery(activeIndex)"><IconZoomIn :size="16" />放大</button>
          <button type="button" title="在图片上打点或框选局部区域发给 Agent 精修" @click="openGallery(activeIndex, { markMode: true })"><IconFocus2 :size="16" />标点改图</button>
          <button v-if="canvas.openImageEdit" type="button" title="涂抹重绘 / 智能抠图 / 扩图 / 2× 高清放大" @click="canvas.openImageEdit(id)"><IconWand :size="16" />精修/抠图</button>
          <a :href="imageUrl(result) + '?download=1'" download><IconDownload :size="16" />下载</a>
          <button type="button" @click="canvas.spawn(id, 'image')"><IconPhotoPlus :size="16" />以此再生成</button>
          <button type="button" @click="canvas.spawn(id, 'video')"><IconMovie :size="16" />做成视频</button>
          <button type="button" class="is-danger" aria-label="从卡片里移除当前图片" @click="removeCurrent"><IconTrash :size="16" /></button>
        </template>
        <button type="button" @click="fileInput.click()"><IconUpload :size="16" />上传图片</button>
      </div>
    </CanvasNodeToolbar>

    <!-- 多图宫格直览（2 张 1×2，3~4 张 2×2） -->
    <div v-if="isGrid" class="canvas-preview canvas-grid-preview">
      <div class="canvas-media-grid" :class="`cols-${batchItems.length === 2 ? 2 : 2}`" :data-count="batchItems.length">
        <div
          v-for="(entry, localIdx) in batchItems"
          :key="entry.item.ref + ':' + entry.index"
          class="canvas-grid-tile"
          :class="{ 'is-active': entry.index === activeIndex }"
          :style="{ aspectRatio: ratioOf(data.ratio === 'auto' ? '1:1' : data.ratio) }"
          @click="set({ active: entry.index })"
          @dblclick.stop="openGallery(entry.index)"
        >
          <img :src="imageUrl(entry.item)" :alt="`生成图片 ${localIdx + 1}`" loading="lazy" draggable="false" />
          <span class="canvas-tile-badge" :class="{ 'is-output': entry.index === activeIndex }">
            {{ entry.index === activeIndex ? `${localIdx + 1} · 输出` : localIdx + 1 }}
          </span>
          <div class="canvas-tile-ops nodrag nopan" @pointerdown.stop>
            <button type="button" title="放大对比" aria-label="放大对比" @click.stop="openGallery(entry.index)"><IconZoomIn :size="13" /></button>
            <button type="button" title="拆出为独立卡片" aria-label="拆出为独立卡片" @click.stop="canvas.extractImage(id, entry.index)"><IconExternalLink :size="13" /></button>
            <button type="button" title="以此改图（图生图）" aria-label="以此改图" @click.stop="canvas.spawnImageFromImage(id, entry.index)"><IconPhotoPlus :size="13" /></button>
            <button type="button" title="以此生成视频" aria-label="以此生成视频" @click.stop="canvas.spawnVideoFromImage(id, entry.index)"><IconMovie :size="13" /></button>
            <button type="button" class="is-danger" title="移除这张" aria-label="移除这张" @click.stop="removeAt(entry.index)"><IconTrash :size="13" /></button>
          </div>
        </div>
      </div>
      <div v-if="running" class="canvas-overlay nodrag"><span class="canvas-spinner" aria-hidden="true" /><span>{{ run.text }}</span><button type="button" @click="canvas.stop(id)"><IconPlayerStopFilled :size="12" />取消</button></div>
    </div>

    <!-- 单图视图 / 空态 -->
    <div v-else class="canvas-preview" :class="{ 'is-empty': !result }" :style="result ? undefined : { aspectRatio: ratioOf(data.ratio) }">
      <img v-if="result && !missing" :src="imageUrl(result)" alt="生成的图片" draggable="false" @dblclick.stop="openGallery(activeIndex)" @error="missing = true" />
      <div v-else-if="result" class="canvas-placeholder"><IconAlertTriangle :size="22" /><span>图片文件已经不存在</span></div>
      <div v-else class="canvas-placeholder"><IconPhoto :size="26" /><span>写提示词后点“生成”<br />或上传一张图片</span></div>
      <div v-if="running" class="canvas-overlay nodrag"><span class="canvas-spinner" aria-hidden="true" /><span>{{ run.text }}</span><button type="button" @click="canvas.stop(id)"><IconPlayerStopFilled :size="12" />取消</button></div>
    </div>

    <!-- 轻量批次切换栏（仅在重抽产生多批次时出现，替代旧的 42px 扁平缩略图条） -->
    <div v-if="batches.length > 1" class="canvas-batch-bar nodrag nopan" @pointerdown.stop>
      <button type="button" class="canvas-batch-btn" :disabled="activeBatchIndex <= 0" aria-label="更新一批" @click="switchBatch(-1)">
        <IconChevronLeft :size="13" />
      </button>
      <span class="canvas-batch-label">
        {{ activeBatchIndex === 0 ? '最新批次' : `历史批次 ${batches.length - activeBatchIndex}` }}
        <em>{{ activeBatchIndex + 1 }}/{{ batches.length }} · {{ batchItems.length }} 张</em>
      </span>
      <button type="button" class="canvas-batch-btn" :disabled="activeBatchIndex >= batches.length - 1" aria-label="更早一批" @click="switchBatch(1)">
        <IconChevronRight :size="13" />
      </button>
    </div>

    <!-- 生成参数单独浮在卡片下方，卡片本身只放图片；只在单独选中这张卡时出现 -->
    <CanvasNodeToolbar :selected="selected" :position="Position.Bottom" :offset="12">
      <div class="canvas-params canvas-form nodrag nowheel" role="group" aria-label="图片生成参数">
        <CanvasPromptInput :model-value="data.prompt" :node-id="id" :can-edit-self="Boolean(result) && !data.editSelf" placeholder="描述想要的画面，输入 @ 选参考图…" aria-label="图片提示词" @update:model-value="set({ prompt: $event })" @enable-edit-self="set({ editSelf: true })" />
        <p v-if="run?.status === 'failed'" class="canvas-error" role="alert"><IconAlertTriangle :size="14" />{{ run.error }}</p>
        <div class="canvas-controls">
          <CanvasImageSizePicker :ratio="data.ratio" :tier="data.tier" :n="data.n || 1" @update:ratio="set({ ratio: $event })" @update:tier="set({ tier: $event })" @update:n="set({ n: $event })" />
          <StudioModelPicker :model-value="data.modelId || ''" kind="image" @update:model-value="set({ modelId: $event })" />
          <div class="canvas-controls-right">
            <ElTooltip :content="optimizeTip">
              <span class="canvas-action-wrap">
                <button type="button" class="canvas-action-icon is-accent" :class="{ 'is-loading': optimizing }" :disabled="!(data.prompt || '').trim() || optimizing || running" aria-label="优化提示词" :aria-busy="optimizing" @click="optimize">
                  <IconLoader2 v-if="optimizing" class="canvas-spin-icon" :size="16" aria-hidden="true" />
                  <IconWand v-else :size="16" />
                </button>
              </span>
            </ElTooltip>
            <ElTooltip :content="canvas.configured('image') ? (result ? '重新生成' : '生成') : '配置接口'">
              <button type="button" class="canvas-run" :disabled="running || optimizing" :aria-label="canvas.configured('image') ? (result ? '重新生成' : '生成') : '配置接口'" @click="canvas.run(id)">
                <IconSettings v-if="!canvas.configured('image')" :size="16" />
                <IconSparkles v-else :size="16" />
              </button>
            </ElTooltip>
          </div>
        </div>
      </div>
    </CanvasNodeToolbar>

    <CanvasHandles />
    <input ref="fileInput" hidden type="file" accept="image/png,image/jpeg,image/webp" @change="upload" />
  </div>
</template>
