<script setup>
// 视频卡：单条时展示防缩放自定义播放器，多条时默认以 1×2 / 2×2 宫格同屏对比（悬停静音预览，
// 点击聚焦播放、一键拆出独立视频卡或全部拆出）；支持多批次切换。
import { computed, inject, watch } from 'vue'
import { useVueFlow, Position } from '@vue-flow/core'
import { ElSelect, ElOption, ElTooltip } from 'element-plus'
import CanvasNodeToolbar from './CanvasNodeToolbar.vue'
import {
  IconDownload, IconMovie, IconTrash, IconPlayerStopFilled, IconAlertTriangle,
  IconSparkles, IconSettings, IconLayoutGrid, IconExternalLink, IconArrowsSplit2,
  IconPlayerPlayFilled, IconChevronLeft, IconChevronRight,
} from '@tabler/icons-vue'
import CanvasHandles from './CanvasHandles.vue'
import CanvasFloatingHead from './CanvasFloatingHead.vue'
import CanvasPromptInput from './CanvasPromptInput.vue'
import CanvasVideoDurationPicker from './CanvasVideoDurationPicker.vue'
import CanvasVideoPlayer from './CanvasVideoPlayer.vue'
import StudioModelPicker from '../studio/StudioModelPicker.vue'
import {
  videoRatioOf, videoModelSpec, VIDEO_RESOLUTION_META,
  parseVideoSize, composeVideoSize, clampVideoSeconds,
  videoResultsOf, currentVideoId, groupResultBatches,
} from '../../state/canvas.js'
import { readStudioConfig } from '../../state/studio-config.js'
import { modelConfigRevision } from '../../state/model-config.js'

defineOptions({ inheritAttrs: false })
const props = defineProps({ id: String, data: Object, selected: Boolean })
const canvas = inject('canvas')
const { nodes } = useVueFlow()

const videoIndex = computed(() => {
  const index = nodes.value.filter(n => n.type === 'video').findIndex(n => n.id === props.id)
  return index >= 0 ? index + 1 : 1
})
const defaultLabel = computed(() => `视频${videoIndex.value}`)
const run = computed(() => canvas.runs[props.id])
const running = computed(() => run.value?.status === 'running')

const videoIds = computed(() => videoResultsOf(props.data))
const activeIndex = computed(() => Math.min(Math.max(0, props.data.active || 0), Math.max(0, videoIds.value.length - 1)))
const activeId = computed(() => currentVideoId(props.data))
const item = computed(() => activeId.value ? canvas.videos[activeId.value] : null)
const ready = computed(() => item.value?.status === 'completed' && item.value.hasFile)

const batchState = computed(() => {
  const map = props.data.batches || {}
  return groupResultBatches(videoIds.value, activeIndex.value, vid => map[vid] || '')
})
const batches = computed(() => batchState.value.batches)
const activeBatchIndex = computed(() => batchState.value.activeBatchIndex)
const batchItems = computed(() => batchState.value.activeBatch.items)

const effectiveView = computed(() => {
  if (batchItems.value.length <= 1) return 'single'
  return props.data.view === 'single' ? 'single' : 'grid'
})
const isGrid = computed(() => effectiveView.value === 'grid' && batchItems.value.length > 1)
watch(isGrid, grid => { canvas.setNodeWidth?.(props.id, grid ? 480 : 320) }, { immediate: true })

const selectedVideoModel = computed(() => (modelConfigRevision.value, readStudioConfig('video', props.data.modelId)?.model || ''))
const videoSpec = computed(() => videoModelSpec(selectedVideoModel.value))
const durationBounds = computed(() => ({ min: videoSpec.value.minSeconds, max: videoSpec.value.maxSeconds }))
const parsedSize = computed(() => parseVideoSize(props.data.size, selectedVideoModel.value))
const ratioOptions = computed(() => videoSpec.value.ratios)
const resolutionOptions = computed(() =>
  videoSpec.value.resolutions.map(res => ({
    value: res,
    label: VIDEO_RESOLUTION_META[res]?.label || res.toUpperCase(),
  })),
)
const set = patch => canvas.patch(props.id, patch)

function setVideoRatio(ratio) {
  set({ size: composeVideoSize(ratio, parsedSize.value.resolution, selectedVideoModel.value) })
}
function setVideoResolution(res) {
  set({ size: composeVideoSize(parsedSize.value.ratio, res, selectedVideoModel.value) })
}
function setVideoModel(modelId) {
  const nextModel = readStudioConfig('video', modelId)?.model || ''
  const nextSize = composeVideoSize(parsedSize.value.ratio, parsedSize.value.resolution, nextModel)
  const nextSeconds = clampVideoSeconds(props.data.seconds, nextModel, 8)
  set({ modelId, size: nextSize, seconds: nextSeconds })
}

function toggleView() {
  set({ view: isGrid.value ? 'single' : 'grid' })
}

function switchBatch(delta) {
  const next = activeBatchIndex.value + delta
  if (next < 0 || next >= batches.value.length) return
  const firstItem = batches.value[next]?.items?.[0]
  if (firstItem) set({ active: firstItem.index, videoId: firstItem.item })
}

function focusVideo(globalIdx) {
  const vid = videoIds.value[globalIdx] || ''
  set({ active: globalIdx, videoId: vid, view: 'single' })
}

function removeAt(idx) {
  const next = videoIds.value.filter((_, index) => index !== idx)
  const nextActive = Math.min(activeIndex.value > idx ? activeIndex.value - 1 : activeIndex.value, Math.max(0, next.length - 1))
  set({ results: next, active: nextActive, videoId: next[nextActive] || '' })
}

function removeCurrent() {
  removeAt(activeIndex.value)
}

function isTileReady(vid) {
  const v = canvas.videos[vid]
  return v?.status === 'completed' && v.hasFile
}
function tileStatusText(vid) {
  const v = canvas.videos[vid]
  if (!v) return '等待加载…'
  if (v.status === 'failed') return v.error || '生成失败'
  if (v.status === 'queued') return '排队中'
  if (v.status === 'downloading') return '保存中…'
  return v.progress ? `生成中 ${v.progress}%` : '生成中…'
}
function hoverPlay(event) {
  const video = event.currentTarget?.querySelector?.('video')
  if (video) video.play?.().catch(() => {})
}
function hoverStop(event) {
  const video = event.currentTarget?.querySelector?.('video')
  if (video) { video.pause?.(); video.currentTime = 0 }
}
</script>

<template>
  <div class="canvas-card canvas-gen canvas-media-card" :class="{ 'is-running': running, 'is-failed': run?.status === 'failed', 'is-grid-mode': isGrid }">
    <CanvasFloatingHead :node-id="id" type="video" :label="data.label" :fallback="defaultLabel" :status="running ? run.text : ''" @update:label="set({ label: $event })" />

    <CanvasNodeToolbar :selected="selected" :offset="46">
      <div class="canvas-toolbar" role="toolbar" aria-label="视频卡操作">
        <template v-if="batchItems.length > 1">
          <button type="button" @click="toggleView">
            <component :is="isGrid ? IconMovie : IconLayoutGrid" :size="16" />{{ isGrid ? '单视频' : '宫格' }}
          </button>
          <button type="button" @click="canvas.explodeVideos(id, batchItems.map(e => e.index))">
            <IconArrowsSplit2 :size="16" />全部拆出
          </button>
        </template>
        <template v-if="ready">
          <a :href="`/api/videos/${item.id}/file?download=1`" download><IconDownload :size="16" />下载视频</a>
          <button type="button" class="is-danger" aria-label="从卡片里移除当前视频" @click="removeCurrent"><IconTrash :size="16" /></button>
        </template>
        <span v-else-if="batchItems.length <= 1" class="canvas-toolbar-hint">视频生成要几分钟，可以离开页面，回来会接上</span>
      </div>
    </CanvasNodeToolbar>

    <!-- 多视频宫格对比（悬停静音预览，点击聚焦播放，支持单条拆出） -->
    <div v-if="isGrid" class="canvas-preview canvas-grid-preview">
      <div class="canvas-media-grid" :data-count="batchItems.length">
        <div
          v-for="(entry, localIdx) in batchItems"
          :key="entry.item + ':' + entry.index"
          class="canvas-grid-tile is-video"
          :class="{ 'is-active': entry.index === activeIndex }"
          :style="{ aspectRatio: videoRatioOf(data.size) }"
          @click="set({ active: entry.index, videoId: entry.item })"
          @dblclick.stop="focusVideo(entry.index)"
          @pointerenter="hoverPlay"
          @pointerleave="hoverStop"
        >
          <video
            v-if="isTileReady(entry.item)"
            :src="`/api/videos/${entry.item}/file`"
            :poster="canvas.videos[entry.item]?.hasThumb ? `/api/videos/${entry.item}/thumbnail` : undefined"
            muted
            loop
            playsinline
            preload="metadata"
          />
          <div v-else class="canvas-tile-pending" :class="{ 'is-failed': canvas.videos[entry.item]?.status === 'failed' }">
            <IconAlertTriangle v-if="canvas.videos[entry.item]?.status === 'failed'" :size="18" />
            <span v-else class="canvas-spinner" aria-hidden="true" />
            <span>{{ tileStatusText(entry.item) }}</span>
          </div>

          <span class="canvas-tile-badge" :class="{ 'is-output': entry.index === activeIndex }">
            #{{ localIdx + 1 }}<template v-if="canvas.videos[entry.item]?.seconds"> · {{ canvas.videos[entry.item].seconds }}s</template>
          </span>

          <div class="canvas-tile-ops nodrag nopan" @pointerdown.stop>
            <button v-if="isTileReady(entry.item)" type="button" title="单屏播放" aria-label="单屏播放" @click.stop="focusVideo(entry.index)"><IconPlayerPlayFilled :size="12" class="cvp-icon-filled" /></button>
            <button type="button" title="拆出为独立视频卡" aria-label="拆出为独立视频卡" @click.stop="canvas.extractVideo(id, entry.index)"><IconExternalLink :size="13" /></button>
            <a v-if="isTileReady(entry.item)" :href="`/api/videos/${entry.item}/file?download=1`" download title="下载" aria-label="下载" @click.stop><IconDownload :size="13" /></a>
            <button type="button" class="is-danger" title="移除这条" aria-label="移除这条" @click.stop="removeAt(entry.index)"><IconTrash :size="13" /></button>
          </div>
        </div>
      </div>
      <div v-if="running && batchItems.every(e => !isTileReady(e.item))" class="canvas-overlay nodrag">
        <span class="canvas-spinner" aria-hidden="true" /><span>{{ run.text }}</span>
        <div v-if="run.progress" class="canvas-progress" role="progressbar" :aria-valuenow="run.progress" aria-valuemin="0" aria-valuemax="100"><i :style="{ width: run.progress + '%' }" /></div>
        <button type="button" @click="canvas.stop(id)"><IconPlayerStopFilled :size="12" />停止等待</button>
      </div>
    </div>

    <!-- 单视频播放器 / 空态 -->
    <div v-else class="canvas-preview" :class="{ 'is-empty': !ready }" :style="ready ? undefined : { aspectRatio: videoRatioOf(data.size) }">
      <CanvasVideoPlayer v-if="ready" :src="`/api/videos/${item.id}/file`" :poster="item.hasThumb ? `/api/videos/${item.id}/thumbnail` : undefined" />
      <div v-else class="canvas-placeholder"><IconMovie :size="26" /><span>写提示词后点“生成”<br />连一张图片卡进来当首帧</span></div>
      <div v-if="running" class="canvas-overlay nodrag">
        <span class="canvas-spinner" aria-hidden="true" /><span>{{ run.text }}</span>
        <div v-if="run.progress" class="canvas-progress" role="progressbar" :aria-valuenow="run.progress" aria-valuemin="0" aria-valuemax="100"><i :style="{ width: run.progress + '%' }" /></div>
        <button type="button" @click="canvas.stop(id)"><IconPlayerStopFilled :size="12" />停止等待</button>
      </div>
    </div>

    <!-- 轻量批次切换栏（仅在存在多个生成批次时显示） -->
    <div v-if="batches.length > 1" class="canvas-batch-bar nodrag nopan" @pointerdown.stop>
      <button type="button" class="canvas-batch-btn" :disabled="activeBatchIndex <= 0" aria-label="更新一批" @click="switchBatch(-1)">
        <IconChevronLeft :size="13" />
      </button>
      <span class="canvas-batch-label">
        {{ activeBatchIndex === 0 ? '最新批次' : `历史批次 ${batches.length - activeBatchIndex}` }}
        <em>{{ activeBatchIndex + 1 }}/{{ batches.length }} · {{ batchItems.length }} 条</em>
      </span>
      <button type="button" class="canvas-batch-btn" :disabled="activeBatchIndex >= batches.length - 1" aria-label="更早一批" @click="switchBatch(1)">
        <IconChevronRight :size="13" />
      </button>
    </div>

    <!-- 生成参数单独浮在卡片下方，卡片本身只放视频；只在单独选中这张卡时出现 -->
    <CanvasNodeToolbar :selected="selected" :position="Position.Bottom" :offset="12">
      <div class="canvas-params canvas-form nodrag nowheel" role="group" aria-label="视频生成参数">
        <CanvasPromptInput :model-value="data.prompt" :node-id="id" placeholder="描述视频内容、镜头和动作，输入 @ 选参考图…" aria-label="视频提示词" @update:model-value="set({ prompt: $event })" />
        <p v-if="run?.status === 'failed'" class="canvas-error" role="alert"><IconAlertTriangle :size="14" />{{ run.error }}</p>
        <div class="canvas-controls">
          <ElSelect class="canvas-select is-bare" :model-value="parsedSize.ratio" size="small" aria-label="画幅比例" popper-class="canvas-popper" style="width: 74px" @update:model-value="setVideoRatio"><ElOption v-for="r in ratioOptions" :key="r" :value="r" :label="r" /></ElSelect>
          <ElSelect class="canvas-select is-bare" :model-value="parsedSize.resolution" size="small" aria-label="清晰度" popper-class="canvas-popper" style="width: 76px" @update:model-value="setVideoResolution"><ElOption v-for="opt in resolutionOptions" :key="opt.value" :value="opt.value" :label="opt.label" /></ElSelect>
          <CanvasVideoDurationPicker :model-value="data.seconds" :min="durationBounds.min" :max="durationBounds.max" :n="data.n || 1" @update:model-value="set({ seconds: $event })" @update:n="set({ n: $event })" />
          <StudioModelPicker :model-value="data.modelId || ''" kind="video" @update:model-value="setVideoModel" />
          <ElTooltip :content="canvas.configured('video') ? (ready ? '重新生成' : '生成') : '配置接口'">
            <button type="button" class="canvas-run" :disabled="running" :aria-label="canvas.configured('video') ? (ready ? '重新生成' : '生成') : '配置接口'" @click="canvas.run(id)">
              <IconSettings v-if="!canvas.configured('video')" :size="16" />
              <IconSparkles v-else :size="16" />
            </button>
          </ElTooltip>
        </div>
      </div>
    </CanvasNodeToolbar>

    <CanvasHandles :output="false" />
  </div>
</template>
