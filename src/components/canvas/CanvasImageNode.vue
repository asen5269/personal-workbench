<script setup>
// 图片卡：卡片里只放图片，提示词和生成参数在选中时浮在卡片下方。写提示词（上游的文本卡会拼在前面，上游的图片卡当参考图）→ 生成；也可以直接上传一张图。
// 每次生成的结果都留在卡片里，可以在缩略图里切换，当前这张图会被下游的卡片使用。
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue'
import { useVueFlow, Position } from '@vue-flow/core'
import CanvasNodeToolbar from './CanvasNodeToolbar.vue'
import { ElMessage, ElTooltip } from 'element-plus'
import { IconZoomIn, IconDownload, IconPhotoPlus, IconMovie, IconTrash, IconPlayerStopFilled, IconUpload, IconPhoto, IconAlertTriangle, IconSparkles, IconSettings, IconWand, IconLoader2 } from '@tabler/icons-vue'
import CanvasHandles from './CanvasHandles.vue'
import CanvasFloatingHead from './CanvasFloatingHead.vue'
import CanvasImageSizePicker from './CanvasImageSizePicker.vue'
import StudioModelPicker from '../studio/StudioModelPicker.vue'
import CanvasPromptInput from './CanvasPromptInput.vue'
import { api, imageUrl, currentResult, ratioOf, uploadAsset, readFileAsDataUrl } from '../../state/canvas.js'
import { readAiConfig, aiConfigured } from '../../state/ai-config.js'
import { openSettings } from '../../state/ui.js'
import { imageSize } from '../../utils/image-size.js'

defineOptions({ inheritAttrs: false })
const props = defineProps({ id: String, data: Object, selected: Boolean })
const canvas = inject('canvas')
const { updateNodeData } = useVueFlow()
const fileInput = ref(null)

const result = computed(() => currentResult(props.data))
const defaultLabel = computed(() => result.value?.name || result.value?.ref || '图片')
const run = computed(() => canvas.runs[props.id])
const running = computed(() => run.value?.status === 'running')
const missing = ref(false)
watch(result, () => { missing.value = false })
const set = patch => canvas.patch(props.id, patch)

async function upload(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return ElMessage.error('请选择 PNG、JPG 或 WebP 图片')
  if (file.size > 10 * 1024 * 1024) return ElMessage.error('图片不能超过 10MB')
  try {
    const { name } = await uploadAsset(await readFileAsDataUrl(file))
    set({ results: [{ source: 'asset', ref: name, ...(file.name ? { name: file.name } : {}) }, ...props.data.results].slice(0, 30), active: 0 })
  } catch (error) { ElMessage.error('上传失败：' + error.message) }
}
function removeCurrent() {
  const results = props.data.results.filter((_, index) => index !== (props.data.active || 0))
  set({ results, active: 0 })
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
  <div class="canvas-card canvas-gen canvas-media-card" :class="{ 'is-running': running, 'is-failed': run?.status === 'failed' }">
    <CanvasFloatingHead :node-id="id" type="image" :label="data.label" :fallback="defaultLabel" :status="running ? run.text : ''" @update:label="set({ label: $event })" />

    <CanvasNodeToolbar :selected="selected" :offset="46">
      <div class="canvas-toolbar" role="toolbar" aria-label="图片卡操作">
        <template v-if="result">
          <button type="button" @click="canvas.preview(imageUrl(result))"><IconZoomIn :size="16" />放大</button>
          <a :href="imageUrl(result) + '?download=1'" download><IconDownload :size="16" />下载</a>
          <button type="button" @click="canvas.spawn(id, 'image')"><IconPhotoPlus :size="16" />以此再生成</button>
          <button type="button" @click="canvas.spawn(id, 'video')"><IconMovie :size="16" />做成视频</button>
          <button type="button" class="is-danger" aria-label="从卡片里移除这张图" @click="removeCurrent"><IconTrash :size="16" /></button>
        </template>
        <button type="button" @click="fileInput.click()"><IconUpload :size="16" />上传图片</button>
      </div>
    </CanvasNodeToolbar>

    <div class="canvas-preview" :class="{ 'is-empty': !result }" :style="result ? undefined : { aspectRatio: ratioOf(data.ratio) }">
      <img v-if="result && !missing" :src="imageUrl(result)" alt="生成的图片" draggable="false" @error="missing = true" />
      <div v-else-if="result" class="canvas-placeholder"><IconAlertTriangle :size="22" /><span>图片文件已经不存在</span></div>
      <div v-else class="canvas-placeholder"><IconPhoto :size="26" /><span>写提示词后点“生成”<br />或上传一张图片</span></div>
      <div v-if="running" class="canvas-overlay nodrag"><span class="canvas-spinner" aria-hidden="true" /><span>{{ run.text }}</span><button type="button" @click="canvas.stop(id)"><IconPlayerStopFilled :size="12" />取消</button></div>
    </div>

    <div v-if="data.results.length > 1" class="canvas-thumbs nodrag" role="listbox" aria-label="这张卡片里生成过的图片">
      <button v-for="(item, index) in data.results" :key="item.ref" type="button" role="option" :aria-selected="index === (data.active || 0)" :class="{ active: index === (data.active || 0) }" @click="set({ active: index })"><img :src="imageUrl(item)" alt="" loading="lazy" draggable="false" /></button>
    </div>

    <!-- 生成参数单独浮在卡片下方，卡片本身只放图片；只在单独选中这张卡时出现 -->
    <CanvasNodeToolbar :selected="selected" :position="Position.Bottom" :offset="12">
      <div class="canvas-params canvas-form nodrag nowheel" role="group" aria-label="图片生成参数">
        <CanvasPromptInput :model-value="data.prompt" :node-id="id" placeholder="描述想要的画面，输入 @ 选参考图…" aria-label="图片提示词" @update:model-value="set({ prompt: $event })" />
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
