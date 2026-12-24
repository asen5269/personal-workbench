<script setup>
// 视频生成工作台：写提示词（可附一张参考图）→ 调用 OpenAI 协议（Sora）的视频接口 → 完成后视频和封面存在本机。
// 视频要生成几分钟：创建后由这个页面每隔几秒向后端“同步”一次进度，后端不保存 API Key，所以刷新页面接着查即可，不会丢任务；
// 关着页面时不会推进，下次打开会接上。
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { ElMessage, ElMessageBox, ElProgress, ElTooltip } from 'element-plus'
import { IconVideo, IconSparkles, IconSettings, IconPhotoPlus, IconX, IconDownload, IconCopy, IconTrash, IconInfoCircle, IconRefresh, IconAlertTriangle } from '@tabler/icons-vue'
import StudioPromptEditor from '../components/studio/StudioPromptEditor.vue'
import StudioModelPicker from '../components/studio/StudioModelPicker.vue'
import { assetToDataUrl } from '../state/ai-assets.js'
import { videoReference, restoreVideoAssetRef } from '../state/studio-refs.js'
import { refreshServerJobs } from '../state/island-server-jobs.js'
import { openSettings } from '../state/ui.js'
import { modelConfigRevision } from '../state/model-config.js'
import { readStudioConfig, studioConfigured, fileToDataUrl, MAX_REFERENCE_BYTES, REFERENCE_TYPES, formatTime } from '../state/studio-config.js'
import {
  videoModelSpec, VIDEO_RATIO_META, VIDEO_RESOLUTION_META,
  parseVideoSize, composeVideoSize, clampVideoSeconds,
} from '../state/canvas.js'

const FORM_KEY = 'workbench-video-studio'
const MAX_PROMPT = 32000, POLL_MS = 5000
const statusText = { queued: '排队中', in_progress: '生成中', downloading: '保存到本机', completed: '已完成', failed: '失败' }
const ACTIVE = new Set(['queued', 'in_progress', 'downloading'])

const restore = () => { try { return JSON.parse(localStorage.getItem(FORM_KEY)) || {} } catch { return {} } }
const saved = restore()
const form = reactive({ modelId: typeof saved.modelId === 'string' ? saved.modelId : '', prompt: saved.prompt || '', size: saved.size || '1280x720', seconds: saved.seconds || '8' })
watch(form, value => { try { localStorage.setItem(FORM_KEY, JSON.stringify(value)) } catch {} }, { deep: true })

const config = computed(() => (modelConfigRevision.value, readStudioConfig('video', form.modelId))) // 在“设置 → 模型配置”或页面下拉里切换，这里马上更新
const videoSpec = computed(() => videoModelSpec(config.value?.model))
const parsedSize = computed(() => parseVideoSize(form.size, config.value?.model))
const ratioOptions = computed(() =>
  videoSpec.value.ratios.map(r => ({ value: r, label: `${r} ${VIDEO_RATIO_META[r]?.desc || ''}`.trim() })),
)
const resolutionOptions = computed(() =>
  videoSpec.value.resolutions.map(res => {
    const px = composeVideoSize(parsedSize.value.ratio, res, config.value?.model)
    return { value: res, label: `${VIDEO_RESOLUTION_META[res]?.label || res.toUpperCase()} (${px.replace('x', '×')})` }
  }),
)
const selectedRatio = computed({
  get: () => parsedSize.value.ratio,
  set: r => { form.size = composeVideoSize(r, parsedSize.value.resolution, config.value?.model) },
})
const selectedResolution = computed({
  get: () => parsedSize.value.resolution,
  set: res => { form.size = composeVideoSize(parsedSize.value.ratio, res, config.value?.model) },
})

watch(() => config.value?.model, model => {
  const nextParsed = parseVideoSize(form.size, model)
  form.size = composeVideoSize(nextParsed.ratio, nextParsed.resolution, model)
  form.seconds = clampVideoSeconds(form.seconds, model, 8)
}, { immediate: true })

const minSeconds = computed(() => videoSpec.value.minSeconds)
const maxSeconds = computed(() => videoSpec.value.maxSeconds)
const durationNumber = computed({
  get: () => {
    const n = Number.parseInt(form.seconds, 10)
    return Number.isFinite(n) ? Math.min(maxSeconds.value, Math.max(minSeconds.value, n)) : minSeconds.value
  },
  set: value => {
    if (value === null || value === undefined || value === '') return
    const n = Number.parseInt(value, 10)
    if (!Number.isFinite(n)) return
    form.seconds = clampVideoSeconds(n, config.value?.model, minSeconds.value)
  },
})
const durationSlider = computed({
  get: () => durationNumber.value,
  set: value => { durationNumber.value = value },
})
const configured = computed(() => studioConfigured(config.value))
const reference = videoReference // { name, dataUrl, assetId? }，跨页面切换保留
const items = ref([])
const errors = reactive({}) // 某条任务最近一次查询失败的原因（临时的，下一轮自动重试）
const loading = ref(true), submitting = ref(false), dragging = ref(false)
const fileInput = ref(null)
let timer = 0, ticking = false, gone = false

async function api(url, options) {
  const response = await fetch(url, options)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Object.assign(Error(data.error || '操作失败'), { item: data.item, status: response.status })
  return data
}
const active = item => ACTIVE.has(item.status)
// 各处说明都收在小图标或按钮的悬停提示里
const refNote = '参考图作为视频的第一帧。OpenAI 要求图片尺寸和所选分辨率一致，否则服务商会拒绝。单张 ≤ 20MB，PNG / JPG / WebP，也可以把图片拖进来。'
const settingsNote = '不同模型支持的分辨率和时长不同，选了不支持的值服务商会报错；视频生成通常按秒计费，请留意额度。'
const historyNote = '最多保留最近 50 条。视频保存在数据目录的 generated/videos 里，不包含在数据备份中。生成中的任务要开着这个页面（或下次打开时）才会推进。'
const configTip = computed(() => configured.value ? '模型配置（设置里修改）'
  : '还没有配置视频接口。点这里填写 OpenAI 协议（Sora）的接口地址、API Key 和模型名称（如 sora-2），Key 只保存在这台设备的浏览器里。')
const submitTip = computed(() => !configured.value ? '还没有配置视频接口，先点“设置”右边的“配置接口”。' : 'Ctrl / ⌘ + Enter 也可以提交')
const canSubmit = computed(() => form.prompt.trim() && form.prompt.length <= MAX_PROMPT && !submitting.value)
const replace = next => { const i = items.value.findIndex(item => item.id === next.id); if (i >= 0) items.value[i] = next }

// ───── 参考图 ─────
async function setReference(file) {
  if (!file) return
  if (!REFERENCE_TYPES.includes(file.type)) { ElMessage.warning('参考图只支持 PNG、JPG、WebP'); return }
  if (file.size > MAX_REFERENCE_BYTES) { ElMessage.warning('参考图不能超过 20MB'); return }
  try { reference.value = { name: file.name, dataUrl: await fileToDataUrl(file) } } catch (e) { ElMessage.error(e.message) }
}
function pick(event) { setReference(event.target.files[0]); event.target.value = '' }
function drop(event) { dragging.value = false; setReference(event.dataTransfer.files[0]) }
const videoRefs = computed(() => (reference.value ? [reference.value] : []))
async function attachAssetRef(asset) {
  if (reference.value?.assetId === asset.id) return 1
  try {
    const dataUrl = await assetToDataUrl(asset)
    reference.value = { name: asset.name, dataUrl, assetId: asset.id }
    return 1
  } catch (e) {
    ElMessage.error(e.message)
    return 0
  }
}
const plainPrompt = text => String(text || '').replace(/[@＠](图\d+)/g, '$1')

// ───── 进度同步 ─────
function schedule() {
  clearTimeout(timer)
  if (gone || !items.value.some(active) || !configured.value) return
  timer = setTimeout(tick, POLL_MS)
}
async function tick() {
  if (ticking) return
  ticking = true
  try {
    for (const item of items.value.filter(active)) {
      if (gone) return
      try {
        const next = await api(`/api/videos/${item.id}/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ config: config.value }) })
        delete errors[item.id]
        const before = item.status
        replace(next)
        if (before !== 'completed' && next.status === 'completed') ElMessage.success('视频已生成并保存到本机')
        if (before !== 'failed' && next.status === 'failed') ElMessage.error(next.error || '视频生成失败')
      } catch (e) {
        errors[item.id] = e.message
        if (e.item) replace(e.item)
      }
    }
  } finally { ticking = false; schedule() }
}

async function loadHistory() {
  try { items.value = (await api('/api/videos')).items; if (items.value.some(active)) tick() } catch (e) { ElMessage.error(e.message) } finally { loading.value = false }
}

async function submit() {
  if (!configured.value) { openSettings('models', 'video'); return }
  if (!canSubmit.value) return
  submitting.value = true
  try {
    const item = await api('/api/videos/generate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config: config.value, prompt: plainPrompt(form.prompt), size: form.size, seconds: form.seconds, reference: reference.value?.dataUrl }),
    })
    items.value.unshift(item)
    ElMessage.success('已提交，视频需要几分钟，可以先做别的')
    refreshServerJobs()
    schedule()
  } catch (e) { ElMessage.error(e.message) } finally { submitting.value = false }
}

// ───── 历史 ─────
async function remove(item) {
  const running = active(item)
  try { await ElMessageBox.confirm(running ? '这个任务还在生成。删除只会清掉本机记录，服务商那边已经开始的任务不会取消，可能仍会计费。继续删除？' : '删除这条记录？本机上的视频文件也会一起删除。', '删除视频', { confirmButtonText: '删除', cancelButtonText: '取消', type: running ? 'warning' : undefined }) } catch { return }
  try { await api('/api/videos/' + item.id, { method: 'DELETE' }); items.value = items.value.filter(i => i.id !== item.id); delete errors[item.id] } catch (e) { ElMessage.error(e.message) }
}
async function copy(text) { try { await navigator.clipboard.writeText(text); ElMessage.success('已复制提示词') } catch { ElMessage.error('复制失败') } }
function reuse(item) {
  form.prompt = item.prompt
  if (item.size) form.size = item.size
  if (item.seconds) form.seconds = item.seconds
  ElMessage.success('提示词和参数已填回左侧')
}
const metaOf = item => [item.model, item.size, item.seconds ? `${item.seconds} 秒` : '', item.hasReference ? '带参考图' : '', item.bytes ? `${(item.bytes / 1024 / 1024).toFixed(1)} MB` : ''].filter(Boolean).join(' · ')

onMounted(() => { restoreVideoAssetRef(); loadHistory() })
onBeforeUnmount(() => { gone = true; clearTimeout(timer) })
watch(configured, schedule)
</script>

<template>
  <section class="studio-page" aria-label="视频生成工作台">
    <div class="studio-layout">
      <aside class="studio-panel" aria-label="生成设置">
        <section class="studio-group">
          <div class="studio-group-head"><h2>提示词</h2><small :class="{ 'is-over': form.prompt.length > MAX_PROMPT }">{{ form.prompt.length }} / {{ MAX_PROMPT }}</small></div>
          <div class="studio-box">
            <StudioPromptEditor
              v-model="form.prompt"
              :references="videoRefs"
              :attach-asset="attachAssetRef"
              aria-label="提示词"
              placeholder="描述镜头里发生什么：主体、动作、场景、光线、镜头运动，输入 @ 可引用资产库素材"
              @submit="submit"
            />
          </div>
        </section>

        <section class="studio-group">
          <div class="studio-group-head">
            <h2>参考图
              <el-tooltip :content="refNote" placement="top" popper-class="studio-tip" :show-after="80">
                <button type="button" class="studio-info" aria-label="参考图说明"><IconInfoCircle :size="16" aria-hidden="true" /></button>
              </el-tooltip>
            </h2><small>可选</small>
          </div>
          <div class="studio-box studio-refs" :class="{ 'is-dragging': dragging }" @dragover.prevent="dragging = true" @dragleave="dragging = false" @drop.prevent="drop">
            <div v-if="reference" class="studio-ref">
              <img :src="reference.dataUrl" :alt="reference.name" />
              <button type="button" class="studio-ref-remove" aria-label="移除参考图" @click="reference = null"><IconX :size="12" aria-hidden="true" /></button>
            </div>
            <button v-else type="button" class="studio-ref-add" aria-label="添加参考图" @click="fileInput.click()"><IconPhotoPlus :size="22" aria-hidden="true" /></button>
            <input ref="fileInput" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="pick" />
          </div>
        </section>

        <section class="studio-group">
          <div class="studio-group-head">
            <h2>设置
              <el-tooltip :content="settingsNote" placement="top" popper-class="studio-tip" :show-after="80">
                <button type="button" class="studio-info" aria-label="设置说明"><IconInfoCircle :size="16" aria-hidden="true" /></button>
              </el-tooltip>
            </h2>
            <!-- 模型选择放在“设置”标题右边；支持在多个已启用视频模型间切换 -->
            <StudioModelPicker v-model="form.modelId" kind="video" :tip="configTip" />
          </div>
          <div class="studio-list">
            <div class="studio-row studio-row--stack">
              <div class="studio-duration-head">
                <span class="studio-row-label">时长</span>
                <div class="studio-duration-input">
                  <el-input-number
                    v-model="durationNumber"
                    :min="minSeconds"
                    :max="maxSeconds"
                    :disabled="minSeconds === maxSeconds"
                    :step="1"
                    :precision="0"
                    :controls="false"
                    :value-on-clear="minSeconds"
                    size="small"
                    aria-label="时长（秒）"
                  />
                  <span class="studio-duration-unit">秒</span>
                </div>
              </div>
              <el-slider
                v-model="durationSlider"
                :min="minSeconds"
                :max="maxSeconds === minSeconds ? maxSeconds + 1 : maxSeconds"
                :disabled="minSeconds === maxSeconds"
                :step="1"
                :show-tooltip="false"
                class="studio-duration-slider"
                aria-label="滑动调整视频时长"
              />
            </div>
            <div class="studio-row">
              <span class="studio-row-label">画幅比例</span>
              <el-select v-model="selectedRatio" aria-label="画幅比例" popper-class="studio-popper" class="studio-select is-bare">
                <el-option v-for="r in ratioOptions" :key="r.value" :label="r.label" :value="r.value" />
              </el-select>
            </div>
            <div class="studio-row">
              <span class="studio-row-label">清晰度</span>
              <el-select v-model="selectedResolution" aria-label="清晰度" popper-class="studio-popper" class="studio-select is-bare">
                <el-option v-for="res in resolutionOptions" :key="res.value" :label="res.label" :value="res.value" />
              </el-select>
            </div>
          </div>
        </section>

        <!-- 按钮禁用时收不到鼠标事件，提示挂在外面包一层的 span 上 -->
        <el-tooltip :content="submitTip" placement="top" popper-class="studio-tip" :show-after="300">
          <span class="studio-submit-wrap">
            <el-button type="primary" class="studio-submit" :loading="submitting" :disabled="!canSubmit" @click="submit">
              <IconSparkles v-if="!submitting" :size="18" aria-hidden="true" />开始生成
            </el-button>
          </span>
        </el-tooltip>
      </aside>

      <section class="studio-stage" aria-label="生成结果">
        <div v-if="items.length" class="studio-group-head">
          <h2>最近生成
              <el-tooltip :content="historyNote" placement="top" popper-class="studio-tip" :show-after="80">
                <button type="button" class="studio-info" aria-label="最近生成说明"><IconInfoCircle :size="16" aria-hidden="true" /></button>
              </el-tooltip>
            </h2><small>{{ items.length }} 条</small>
        </div>
        <div class="studio-videos">
          <article v-for="item in items" :key="item.id" class="studio-video" :class="{ 'is-failed': item.status === 'failed' }">
            <div class="studio-video-media">
              <video v-if="item.hasFile" :src="`/api/videos/${item.id}/file`" :poster="item.hasThumb ? `/api/videos/${item.id}/thumbnail` : undefined" controls preload="metadata" playsinline></video>
              <div v-else-if="item.status === 'failed'" class="studio-video-state"><IconAlertTriangle :size="26" aria-hidden="true" /><strong>生成失败</strong><span>{{ item.error || '服务商没有给出原因' }}</span></div>
              <div v-else class="studio-video-state" role="status">
                <span class="studio-spinner" aria-hidden="true"></span>
                <strong>{{ statusText[item.status] }}<template v-if="item.status !== 'downloading'"> {{ item.progress }}%</template></strong>
                <el-progress :percentage="item.status === 'downloading' ? 100 : item.progress" :show-text="false" :stroke-width="4" :indeterminate="item.status === 'queued'" :duration="2" />
                <span v-if="errors[item.id]" class="studio-video-warn">查询失败，稍后自动重试：{{ errors[item.id] }}</span>
              </div>
            </div>
            <div class="studio-video-info">
              <p class="studio-video-prompt" :title="item.prompt">{{ item.prompt }}</p>
              <p class="studio-video-meta">{{ formatTime(item.created) }} · {{ metaOf(item) }}</p>
              <div class="studio-actions">
                <el-button v-if="item.hasFile" class="studio-tint is-solid" tag="a" :href="`/api/videos/${item.id}/file?download=1`" download><IconDownload :size="15" aria-hidden="true" />下载</el-button>
                <el-button class="studio-tint" @click="reuse(item)"><IconRefresh :size="15" aria-hidden="true" />复用</el-button>
                <el-button class="studio-tint" @click="copy(item.prompt)"><IconCopy :size="15" aria-hidden="true" />复制</el-button>
                <el-button class="studio-tint is-danger" :aria-label="`删除：${item.prompt.slice(0, 20)}`" @click="remove(item)"><IconTrash :size="15" aria-hidden="true" />删除</el-button>
              </div>
            </div>
          </article>
        </div>

        <div v-if="!loading && !items.length" class="studio-empty">
          <span class="studio-empty-icon"><IconVideo :size="30" aria-hidden="true" /></span>
          <strong>还没有生成过视频</strong>
          <span>在左边写下想要的镜头，提交后几分钟内完成，视频会保存在本机。</span>
        </div>
      </section>
    </div>
  </section>
</template>
