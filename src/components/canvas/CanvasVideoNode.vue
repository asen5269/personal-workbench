<script setup>
// 视频卡：卡片里只放视频，提示词和生成参数在选中时浮在卡片下方。提示词（上游文本卡拼在前面）+ 上游第一张图片当首帧参考 → 调用视频接口，轮询进度，完成后在卡片里播放。
import { computed, inject } from 'vue'
import { useVueFlow, Position } from '@vue-flow/core'
import { ElSelect, ElOption, ElTooltip } from 'element-plus'
import CanvasNodeToolbar from './CanvasNodeToolbar.vue'
import { IconDownload, IconMovie, IconPlayerStopFilled, IconAlertTriangle, IconSparkles, IconSettings } from '@tabler/icons-vue'
import CanvasHandles from './CanvasHandles.vue'
import CanvasFloatingHead from './CanvasFloatingHead.vue'
import CanvasPromptInput from './CanvasPromptInput.vue'
import CanvasVideoDurationPicker from './CanvasVideoDurationPicker.vue'
import StudioModelPicker from '../studio/StudioModelPicker.vue'
import { videoRatioOf, videoDurationBounds, VIDEO_SIZES } from '../../state/canvas.js'
import { readStudioConfig } from '../../state/studio-config.js'
import { modelConfigRevision } from '../../state/model-config.js'

defineOptions({ inheritAttrs: false })
const props = defineProps({ id: String, data: Object, selected: Boolean })
const canvas = inject('canvas')
const { nodes, updateNodeData } = useVueFlow()

const videoIndex = computed(() => {
  const index = nodes.value.filter(n => n.type === 'video').findIndex(n => n.id === props.id)
  return index >= 0 ? index + 1 : 1
})
const defaultLabel = computed(() => `视频${videoIndex.value}`)
const run = computed(() => canvas.runs[props.id])
const running = computed(() => run.value?.status === 'running')
const item = computed(() => props.data.videoId ? canvas.videos[props.data.videoId] : null)
const ready = computed(() => item.value?.status === 'completed' && item.value.hasFile)
const durationBounds = computed(() => (modelConfigRevision.value, videoDurationBounds(readStudioConfig('video', props.data.modelId)?.model)))
const set = patch => canvas.patch(props.id, patch)
</script>

<template>
  <div class="canvas-card canvas-gen canvas-media-card" :class="{ 'is-running': running, 'is-failed': run?.status === 'failed' }">
    <CanvasFloatingHead :node-id="id" type="video" :label="data.label" :fallback="defaultLabel" :status="running ? run.text : ''" @update:label="set({ label: $event })" />

    <CanvasNodeToolbar :selected="selected" :offset="46">
      <div class="canvas-toolbar" role="toolbar" aria-label="视频卡操作">
        <a v-if="ready" :href="`/api/videos/${item.id}/file?download=1`" download><IconDownload :size="16" />下载视频</a>
        <span v-else class="canvas-toolbar-hint">视频生成要几分钟，可以离开页面，回来会接上</span>
      </div>
    </CanvasNodeToolbar>

    <div class="canvas-preview" :class="{ 'is-empty': !ready }" :style="ready ? undefined : { aspectRatio: videoRatioOf(data.size) }">
      <video v-if="ready" class="nodrag" :src="`/api/videos/${item.id}/file`" :poster="item.hasThumb ? `/api/videos/${item.id}/thumbnail` : undefined" controls preload="metadata" playsinline />
      <div v-else class="canvas-placeholder"><IconMovie :size="26" /><span>写提示词后点“生成”<br />连一张图片卡进来当首帧</span></div>
      <div v-if="running" class="canvas-overlay nodrag">
        <span class="canvas-spinner" aria-hidden="true" /><span>{{ run.text }}</span>
        <div v-if="run.progress" class="canvas-progress" role="progressbar" :aria-valuenow="run.progress" aria-valuemin="0" aria-valuemax="100"><i :style="{ width: run.progress + '%' }" /></div>
        <button type="button" @click="canvas.stop(id)"><IconPlayerStopFilled :size="12" />停止等待</button>
      </div>
    </div>

    <!-- 生成参数单独浮在卡片下方，卡片本身只放视频；只在单独选中这张卡时出现 -->
    <CanvasNodeToolbar :selected="selected" :position="Position.Bottom" :offset="12">
      <div class="canvas-params canvas-form nodrag nowheel" role="group" aria-label="视频生成参数">
        <CanvasPromptInput :model-value="data.prompt" :node-id="id" placeholder="描述视频内容、镜头和动作，输入 @ 选参考图…" aria-label="视频提示词" @update:model-value="set({ prompt: $event })" />
        <p v-if="run?.status === 'failed'" class="canvas-error" role="alert"><IconAlertTriangle :size="14" />{{ run.error }}</p>
        <div class="canvas-controls">
          <ElSelect class="canvas-select is-bare" :model-value="data.size" size="small" aria-label="分辨率" popper-class="canvas-popper" style="width: 124px" @update:model-value="set({ size: $event })"><ElOption v-for="[value, label] in VIDEO_SIZES" :key="value" :value="value" :label="label" /></ElSelect>
          <CanvasVideoDurationPicker :model-value="data.seconds" :min="durationBounds.min" :max="durationBounds.max" @update:model-value="set({ seconds: $event })" />
          <StudioModelPicker :model-value="data.modelId || ''" kind="video" @update:model-value="set({ modelId: $event })" />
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
