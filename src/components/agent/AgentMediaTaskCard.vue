<script setup>
// 对话流内联媒体生成任务卡（极致确认与原位变形体验，对标即梦 / Lovart / 可灵 / Cursor 确认卡）：
// - pending / failed：零模式切换行内参数胶囊（模型 / 2×5 比例画框 / 清晰度 / 张数或时长）+ 点击正文原地编辑提示词（绝不腰斩文字、支持展开全文与一键复制、⌘↵ 立即生成）+ 首帧/参考图显性核验与一键补挂 + 变更感知（已微调·还原）
// - running：原位无缝变形为只读摘要 + 实时进度条 + 取消生成
// - done：内联展示成图宫格或可播放视频 + 快捷操作条（重新生成 / 引用继续改 / 标点改图 / 发送到画布 / 存资产库 / 下载）
import { ref, computed, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { ElMessage } from 'element-plus'
import {
  IconPhoto, IconMovie, IconPlayerPlay, IconPlayerStopFilled, IconPencil,
  IconRefresh, IconQuote, IconDownload, IconExternalLink, IconFolderPlus,
  IconFocus2, IconX, IconLoader2, IconAlertTriangle, IconCheck, IconCube,
  IconStack2, IconClock, IconChevronDown, IconChevronUp, IconCopy, IconPlus,
  IconUpload, IconArrowBackUp, IconSparkles,
} from '@tabler/icons-vue'
import {
  imageUrl, IMAGE_TIERS,
  videoModelSpec, VIDEO_RESOLUTION_META,
  parseVideoSize, composeVideoSize, clampVideoSeconds,
  uploadAsset, readFileAsDataUrl,
} from '../../state/canvas.js'
import { STUDIO_RATIO_OPTIONS } from '../../state/agent-studio.js'
import { ratioShape } from '../../utils/image-size.js'

const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp']

const props = defineProps({
  task: { type: Object, required: true },
  imageModels: { type: Array, default: () => [] },
  videoModels: { type: Array, default: () => [] },
  sessionImages: { type: Array, default: () => [] },
  disabled: { type: Boolean, default: false },
})

const emit = defineEmits([
  'run', 'cancel-task', 'stop-task', 'update-task',
  'quote', 'mark-image', 'preview-image', 'send-canvas', 'save-asset',
])

const cardRef = ref(null)
const promptTextareaRef = ref(null)
const refFileInputRef = ref(null)

// 捕获初始快照用于「已微调 / 还原」变更感知
function snapshotOf(t) {
  const ratio = t?.ratio || '16:9'
  return JSON.stringify({
    prompt: t?.prompt || '',
    ratio,
    tier: ratio === 'auto' ? '' : (t?.tier || '2k'),
    size: t?.size || '1280x720',
    seconds: String(t?.seconds || '8'),
    n: Number(t?.n) || 1,
    modelId: t?.modelId || '',
    reference: t?.reference?.ref || '',
    references: (Array.isArray(t?.references) ? t.references : []).map(r => r?.ref || ''),
  })
}
const initialState = ref({
  prompt: props.task.prompt || '',
  ratio: props.task.ratio || '16:9',
  tier: props.task.tier || '2k',
  size: props.task.size || '1280x720',
  seconds: String(props.task.seconds || '8'),
  n: Number(props.task.n) || 1,
  modelId: props.task.modelId || '',
  reference: props.task.reference || null,
  references: Array.isArray(props.task.references) ? props.task.references.map(r => ({ ...r })) : [],
})
const initialSnap = ref(snapshotOf(props.task))

const editingPrompt = ref(false)
const promptExpanded = ref(false)
const donePromptOpen = ref(false)
const copied = ref(false)
const uploadingRef = ref(false)

// 当前卡片内展开的参数浮层：'' | 'model' | 'ratio' | 'tier' | 'count' | 'size' | 'seconds' | 'refs'
const openPop = ref('')
const popDown = ref(false)

const isEditable = computed(() => ['pending', 'failed', 'canceled'].includes(props.task.status || 'pending'))
const isModified = computed(() => isEditable.value && snapshotOf(props.task) !== initialSnap.value)

const imageModelObj = computed(() =>
  (props.imageModels || []).find(x => x.id === props.task.modelId)
  || (props.imageModels || []).find(x => x.isDefault)
  || (props.imageModels || [])[0]
  || null,
)
const imageModelName = computed(() => {
  const m = (props.imageModels || []).find(x => x.id === props.task.modelId)
  return m ? (m.label || m.effective?.model || m.model) : (imageModelObj.value ? (imageModelObj.value.label || imageModelObj.value.model) : '模型 · 智能')
})

const videoModelObj = computed(() =>
  (props.videoModels || []).find(x => x.id === props.task.modelId)
  || (props.videoModels || []).find(x => x.isDefault)
  || (props.videoModels || [])[0]
  || null,
)
const videoModelName = computed(() => {
  const m = (props.videoModels || []).find(x => x.id === props.task.modelId)
  return m ? (m.label || m.effective?.model || m.model) : (videoModelObj.value ? (videoModelObj.value.label || videoModelObj.value.model) : '模型 · 智能')
})

const videoModelRealName = computed(() =>
  videoModelObj.value?.effective?.model || videoModelObj.value?.model || '',
)
const videoSpec = computed(() => videoModelSpec(videoModelRealName.value))
const durationOptions = computed(() => videoSpec.value.durations.map(String))
const parsedVideoSize = computed(() => parseVideoSize(props.task.size || '1280x720', videoModelRealName.value))
const videoRatioCurrent = computed(() => parsedVideoSize.value.ratio)
const videoResCurrent = computed(() => parsedVideoSize.value.resolution)
const videoResLabel = computed(() => VIDEO_RESOLUTION_META[videoResCurrent.value]?.label || videoResCurrent.value.toUpperCase())
const videoResolutionOptions = computed(() =>
  videoSpec.value.resolutions.map(r => ({
    value: r,
    ...(VIDEO_RESOLUTION_META[r] || { label: r.toUpperCase(), premium: false }),
    size: composeVideoSize(videoRatioCurrent.value, r, videoModelRealName.value),
  })),
)

const specLabel = computed(() => {
  if (props.task.kind === 'video') {
    return `${videoModelName.value} · ${videoRatioCurrent.value} · ${videoResLabel.value} · ${props.task.seconds || '8'}s${props.task.n > 1 ? ` · ${props.task.n}个` : ''}`
  }
  const isAuto = props.task.ratio === 'auto'
  const r = isAuto ? '智能比例' : (props.task.ratio || '16:9')
  const tierPart = isAuto ? '' : ` · ${(props.task.tier || '2k').toUpperCase()}`
  return `${imageModelName.value} · ${r}${tierPart}${props.task.n > 1 ? ` · ${props.task.n}张` : ''}`
})

const promptText = computed(() => String(props.task.prompt || '').trim())
const canExpandPrompt = computed(() => promptText.value.length > 118 || promptText.value.split('\n').length > 3)

const attachedList = computed(() => {
  if (props.task.kind === 'video') return props.task.reference ? [props.task.reference] : []
  return Array.isArray(props.task.references) ? props.task.references : []
})

// 智能首帧/参考图核验提示（防忘带首帧白跑）
const missingRefHint = computed(() => {
  if (!isEditable.value || attachedList.value.length > 0) return ''
  if (props.task.kind === 'video') {
    return /首帧|参考|图|原图|保持/.test(promptText.value)
      ? '提示词提及首帧/参考图，当前尚未挂载，建议补挂后再生成'
      : '当前为纯文生视频（未挂载首帧参考）'
  }
  if (/参考图|原图|@图|首帧|保持.*一致|在此基础上/.test(promptText.value)) {
    return '提示词提及参考图，但当前未挂载图片'
  }
  return ''
})

const latestSessionImage = computed(() => props.sessionImages?.[0] || null)

const primaryActionLabel = computed(() => {
  const unit = props.task.kind === 'video'
    ? `${props.task.seconds || '8'}s`
    : `${props.task.n || 1}张`
  if (props.task.status === 'failed') return isModified.value ? `按新参数重试 · ${unit}` : `重试生成 · ${unit}`
  if (props.task.status === 'canceled') return `恢复并生成 · ${unit}`
  return isModified.value ? `按修改后参数生成 · ${unit}` : `确认生成 · ${unit}`
})

const activeResult = computed(() => {
  const list = Array.isArray(props.task.results) ? props.task.results : []
  return list[props.task.active || 0] || list[0] || null
})
const activeVideoId = computed(() => {
  const list = Array.isArray(props.task.videoIds) ? props.task.videoIds : []
  return list[props.task.active || 0] || list[0] || ''
})
const downloadHref = computed(() => {
  if (props.task.kind === 'video' && activeVideoId.value) return `/api/videos/${activeVideoId.value}/file?download=1`
  if (activeResult.value) return `${imageUrl(activeResult.value)}?download=1`
  return ''
})

function ratioBoxStyle(r) {
  if (!r || r === 'auto') return { width: '13px', height: '13px' }
  const s = ratioShape(r)
  const scale = 14 / 22
  return {
    width: `${Math.max(6, Math.round(s.width * scale))}px`,
    height: `${Math.max(6, Math.round(s.height * scale))}px`,
  }
}

function patch(fields) {
  emit('update-task', { ...props.task, ...fields })
}

function selectModel(modelId) {
  if (props.task.kind === 'video') {
    const nextObj = (props.videoModels || []).find(x => x.id === modelId)
      || (props.videoModels || []).find(x => x.isDefault)
      || (props.videoModels || [])[0]
      || null
    const nextModelName = nextObj?.effective?.model || nextObj?.model || ''
    const nextSize = composeVideoSize(videoRatioCurrent.value, videoResCurrent.value, nextModelName)
    const nextSeconds = clampVideoSeconds(props.task.seconds, nextModelName, 8)
    patch({ modelId, size: nextSize, seconds: nextSeconds })
  } else {
    patch({ modelId })
  }
  openPop.value = ''
}

function selectVideoRatio(ratio) {
  patch({ size: composeVideoSize(ratio, videoResCurrent.value, videoModelRealName.value) })
  openPop.value = ''
}

function selectVideoResolution(resolution) {
  patch({ size: composeVideoSize(videoRatioCurrent.value, resolution, videoModelRealName.value) })
  openPop.value = ''
}

function resetModifications() {
  const s = initialState.value
  patch({
    prompt: s.prompt,
    ratio: s.ratio,
    tier: s.tier,
    size: s.size,
    seconds: s.seconds,
    n: s.n,
    modelId: s.modelId,
    reference: s.reference,
    references: s.references.map(r => ({ ...r })),
  })
  editingPrompt.value = false
  openPop.value = ''
}

function togglePop(name, event) {
  if (openPop.value === name) {
    openPop.value = ''
    return
  }
  const rect = event?.currentTarget?.getBoundingClientRect?.()
  popDown.value = Boolean(rect && rect.top < 280)
  openPop.value = name
}

function startEditPrompt() {
  if (!isEditable.value || props.disabled) return
  openPop.value = ''
  editingPrompt.value = true
  nextTick(() => {
    const el = promptTextareaRef.value
    if (!el) return
    el.focus()
    autoResizePrompt(el)
  })
}

function autoResizePrompt(el = promptTextareaRef.value) {
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(Math.max(el.scrollHeight, 88), 260)}px`
}

function onPromptKeyDown(e) {
  if (e.key === 'Escape') {
    e.preventDefault()
    editingPrompt.value = false
    return
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault()
    editingPrompt.value = false
    openPop.value = ''
    if (!props.disabled) emit('run')
  }
}

async function copyPrompt() {
  if (!promptText.value) return
  try {
    await navigator.clipboard.writeText(promptText.value)
    copied.value = true
    setTimeout(() => { copied.value = false }, 1500)
  } catch {
    ElMessage.warning('复制失败，请手动选中复制')
  }
}

// ───── 参考图 / 首帧增删与补挂 ─────
function attachMediaRef(refObj) {
  if (!refObj?.ref) return
  if (props.task.kind === 'video') {
    patch({ reference: { ...refObj } })
  } else {
    const cur = Array.isArray(props.task.references) ? props.task.references : []
    if (cur.some(r => r.source === refObj.source && r.ref === refObj.ref)) {
      openPop.value = ''
      return
    }
    patch({ references: [...cur, { ...refObj }].slice(0, 5) })
  }
  openPop.value = ''
}

function removeMediaRef(idx) {
  if (props.task.kind === 'video') {
    patch({ reference: null })
  } else {
    const cur = Array.isArray(props.task.references) ? props.task.references : []
    patch({ references: cur.filter((_, i) => i !== idx) })
  }
}

async function onUploadRefFile(e) {
  const file = e.target.files?.[0]
  e.target.value = ''
  if (!file) return
  if (!IMAGE_MIMES.includes(file.type)) { ElMessage.warning('仅支持 PNG / JPG / WebP 图片'); return }
  if (file.size > 10 * 1024 * 1024) { ElMessage.warning('图片不能超过 10MB'); return }
  uploadingRef.value = true
  try {
    const { name } = await uploadAsset(await readFileAsDataUrl(file))
    const label = (file.name || '').replace(/\.[^.]+$/, '').trim().slice(0, 24) || '参考图'
    attachMediaRef({ source: 'asset', ref: name, name: label })
  } catch (error) {
    ElMessage.error('上传参考图失败：' + error.message)
  } finally {
    uploadingRef.value = false
  }
}

function onTriggerRun() {
  editingPrompt.value = false
  openPop.value = ''
  emit('run')
}

function onDocPointerDown(e) {
  if (!openPop.value) return
  if (cardRef.value?.contains(e.target) && e.target?.closest?.('.ags-card-anchor')) return
  openPop.value = ''
}
function onDocKeyDown(e) {
  if (e.key === 'Escape' && openPop.value) openPop.value = ''
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocPointerDown, true)
  document.addEventListener('keydown', onDocKeyDown, true)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  document.removeEventListener('keydown', onDocKeyDown, true)
})
</script>

<template>
  <div ref="cardRef" class="ags-task-card" :class="[`is-${task.status || 'pending'}`, { 'is-modified': isModified }]">
    <!-- 1. 顶部精简标题与状态区 -->
    <div class="ags-task-head">
      <div class="ags-task-title-wrap">
        <span class="ags-task-kind-icon" :data-kind="task.kind">
          <IconMovie v-if="task.kind === 'video'" :size="15" />
          <IconPhoto v-else :size="15" />
        </span>
        <div class="ags-task-title-col">
          <strong>{{ task.title || (task.kind === 'video' ? '视频生成' : '图片生成') }}</strong>
          <span v-if="!isEditable" class="ags-task-spec">{{ specLabel }}</span>
        </div>
      </div>

      <div class="ags-task-head-right">
        <button
          v-if="isModified"
          type="button"
          class="ags-modified-pill"
          title="点击还原为 Agent 原始方案"
          @click="resetModifications"
        >
          <span>已微调</span>
          <IconArrowBackUp :size="12" />
          <em>还原</em>
        </button>

        <span v-if="task.status === 'done'" class="ags-task-pill is-done"><IconCheck :size="11" />已生成</span>
        <span v-else-if="task.status === 'running'" class="ags-task-pill is-running"><IconLoader2 :size="11" class="cag-spin" />{{ task.progress || 0 }}%</span>
        <span v-else-if="task.status === 'canceled'" class="ags-task-pill is-muted">已撤下</span>
        <span v-else-if="task.status === 'failed'" class="ags-task-pill is-failed">失败</span>
        <span v-else class="ags-task-pill is-pending">待确认</span>
      </div>
    </div>

    <!-- 2. 首帧 / 参考图显性核验槽（有图展示可移除；缺失时防呆提示 + 一键补挂） -->
    <div v-if="attachedList.length || missingRefHint" class="ags-ref-strip" :class="{ 'is-warn': !attachedList.length && missingRefHint }">
      <span class="ags-ref-strip-label">{{ task.kind === 'video' ? '首帧参考' : '参考图' }}</span>

      <template v-if="attachedList.length">
        <div class="ags-ref-thumbs">
          <div v-for="(r, i) in attachedList" :key="`${r.source}:${r.ref}:${i}`" class="ags-ref-chip">
            <img :src="imageUrl(r)" :alt="r.name || `参考${i + 1}`" :title="r.name || `参考${i + 1}`" />
            <span v-if="attachedList.length > 1" class="ags-ref-num">{{ i + 1 }}</span>
            <button
              v-if="isEditable"
              type="button"
              class="ags-ref-del"
              title="移除该参考图"
              @click="removeMediaRef(i)"
            >
              <IconX :size="10" />
            </button>
          </div>

          <div v-if="isEditable && (task.kind === 'video' || attachedList.length < 5)" class="ags-card-anchor">
            <button
              type="button"
              class="ags-ref-add-btn"
              :title="task.kind === 'video' ? '更换首帧参考' : '添加更多参考图'"
              @click="togglePop('refs', $event)"
            >
              <IconLoader2 v-if="uploadingRef" :size="13" class="cag-spin" />
              <IconPlus v-else :size="13" />
              <span>{{ task.kind === 'video' ? '换首帧' : '补图' }}</span>
            </button>

            <Transition name="canvas-pop">
              <div v-if="openPop === 'refs'" class="ags-card-pop ags-card-pop-refs" :class="{ 'is-down': popDown }">
                <div class="ags-pop-caption">选择{{ task.kind === 'video' ? '首帧参考' : '参考图' }}</div>
                <div v-if="sessionImages.length" class="ags-ref-picker-grid">
                  <button
                    v-for="item in sessionImages.slice(0, 8)"
                    :key="item.key"
                    type="button"
                    class="ags-ref-picker-tile"
                    :title="item.label"
                    @click="attachMediaRef(item.payload.imageRef)"
                  >
                    <img :src="item.thumbUrl" :alt="item.label" loading="lazy" />
                    <span>{{ item.label }}</span>
                  </button>
                </div>
                <button type="button" class="ags-menu-row" @click="refFileInputRef?.click()">
                  <IconUpload :size="14" /><span>从本机上传图片…</span>
                </button>
              </div>
            </Transition>
          </div>
        </div>
      </template>

      <template v-else>
        <span class="ags-ref-warn-text">{{ missingRefHint }}</span>
        <div class="ags-ref-warn-ops">
          <button
            v-if="latestSessionImage"
            type="button"
            class="ags-ref-quick-btn is-accent"
            @click="attachMediaRef(latestSessionImage.payload.imageRef)"
          >
            <IconSparkles :size="12" />挂上最新成品图
          </button>
          <div class="ags-card-anchor">
            <button type="button" class="ags-ref-quick-btn" @click="togglePop('refs', $event)">
              <IconPlus :size="12" />选图 / 上传
            </button>
            <Transition name="canvas-pop">
              <div v-if="openPop === 'refs'" class="ags-card-pop ags-card-pop-refs is-right" :class="{ 'is-down': popDown }">
                <div class="ags-pop-caption">选择{{ task.kind === 'video' ? '首帧参考' : '参考图' }}</div>
                <div v-if="sessionImages.length" class="ags-ref-picker-grid">
                  <button
                    v-for="item in sessionImages.slice(0, 8)"
                    :key="item.key"
                    type="button"
                    class="ags-ref-picker-tile"
                    :title="item.label"
                    @click="attachMediaRef(item.payload.imageRef)"
                  >
                    <img :src="item.thumbUrl" :alt="item.label" loading="lazy" />
                    <span>{{ item.label }}</span>
                  </button>
                </div>
                <button type="button" class="ags-menu-row" @click="refFileInputRef?.click()">
                  <IconUpload :size="14" /><span>从本机上传图片…</span>
                </button>
              </div>
            </Transition>
          </div>
        </div>
      </template>
    </div>

    <!-- 3. 提示词核对与原位编辑区（padding 在外层、line-clamp 在内层，彻底消灭第 4 行腰斩） -->
    <div v-if="isEditable && (promptText || editingPrompt)" class="ags-prompt-box" :class="{ 'is-editing': editingPrompt }">
      <template v-if="editingPrompt">
        <textarea
          ref="promptTextareaRef"
          data-bare
          class="ags-prompt-textarea"
          :value="task.prompt || ''"
          rows="4"
          placeholder="输入或修改提示词（⌘↵ 立即确认生成，Esc 退出编辑）…"
          @input="patch({ prompt: $event.target.value }); autoResizePrompt($event.target)"
          @keydown="onPromptKeyDown"
        />
        <div class="ags-prompt-foot">
          <span class="ags-prompt-hint">{{ promptText.length }} 字 · 按 ⌘↵ 立即生成</span>
          <div class="ags-prompt-tools">
            <button type="button" class="ags-prompt-tool" @click="copyPrompt">
              <IconCheck v-if="copied" :size="12" />
              <IconCopy v-else :size="12" />
              <span>{{ copied ? '已复制' : '复制' }}</span>
            </button>
            <button type="button" class="ags-prompt-tool is-done-edit" @click="editingPrompt = false">完成编辑</button>
          </div>
        </div>
      </template>

      <template v-else>
        <div
          class="ags-prompt-read"
          title="点击直接修改提示词"
          @click="startEditPrompt"
        >
          <p class="ags-prompt-text" :class="{ 'is-clamped': !promptExpanded }">{{ promptText }}</p>
        </div>
        <div class="ags-prompt-foot">
          <span class="ags-prompt-hint">点击正文即可修改</span>
          <div class="ags-prompt-tools">
            <button
              v-if="canExpandPrompt"
              type="button"
              class="ags-prompt-tool"
              @click="promptExpanded = !promptExpanded"
            >
              <component :is="promptExpanded ? IconChevronUp : IconChevronDown" :size="12" />
              <span>{{ promptExpanded ? '收起' : '展开全文' }}</span>
            </button>
            <button type="button" class="ags-prompt-tool" @click="startEditPrompt">
              <IconPencil :size="12" /><span>编辑</span>
            </button>
            <button type="button" class="ags-prompt-tool" @click="copyPrompt">
              <IconCheck v-if="copied" :size="12" />
              <IconCopy v-else :size="12" />
              <span>{{ copied ? '已复制' : '复制' }}</span>
            </button>
          </div>
        </div>
      </template>
    </div>

    <!-- 4. 零模式切换：行内可点选参数胶囊条（直接复用输入器同款交互与 2×5 比例网格） -->
    <div v-if="isEditable" class="ags-param-pills">
      <!-- 模型选择胶囊 -->
      <div class="ags-card-anchor">
        <button type="button" class="ags-param-pill" :class="{ 'is-open': openPop === 'model' }" @click="togglePop('model', $event)">
          <IconCube :size="13" />
          <span class="ags-param-truncate">{{ task.kind === 'video' ? videoModelName : imageModelName }}</span>
          <IconChevronDown :size="12" class="ags-param-caret" />
        </button>
        <Transition name="canvas-pop">
          <div v-if="openPop === 'model'" class="ags-card-pop ags-pop-mini-list" :class="{ 'is-down': popDown }">
            <div class="ags-pop-caption">{{ task.kind === 'video' ? '视频模型' : '图片模型' }}</div>
            <button type="button" class="ags-model-row" :class="{ 'is-active': !task.modelId }" @click="selectModel('')">
              <IconCube :size="14" class="ags-model-ico" /><span class="ags-model-name">模型 · 智能</span><IconCheck v-if="!task.modelId" :size="14" class="ags-row-check" />
            </button>
            <button
              v-for="m in (task.kind === 'video' ? videoModels : imageModels)"
              :key="m.id"
              type="button"
              class="ags-model-row"
              :class="{ 'is-active': task.modelId === m.id }"
              @click="selectModel(m.id)"
            >
              <IconCube :size="14" class="ags-model-ico" />
              <span class="ags-model-name">{{ m.label || m.effective?.model || m.model }}</span>
              <span class="ags-star">✦</span>
              <IconCheck v-if="task.modelId === m.id" :size="14" class="ags-row-check" />
            </button>
          </div>
        </Transition>
      </div>

      <!-- 图片参数胶囊：比例（2×5 网格） + 清晰度 + 张数 -->
      <template v-if="task.kind === 'image'">
        <div class="ags-card-anchor">
          <button type="button" class="ags-param-pill" :class="{ 'is-open': openPop === 'ratio' }" @click="togglePop('ratio', $event)">
            <span class="ags-ratio-box is-inline" :style="ratioBoxStyle(task.ratio || '16:9')" />
            <span>{{ task.ratio === 'auto' ? '智能比例' : (task.ratio || '16:9') }}</span>
            <IconChevronDown :size="12" class="ags-param-caret" />
          </button>
          <Transition name="canvas-pop">
            <div v-if="openPop === 'ratio'" class="ags-card-pop ags-pop-ratio" :class="{ 'is-down': popDown }">
              <div class="ags-param-label">比例</div>
              <div class="ags-ratio-grid">
                <button
                  v-for="r in STUDIO_RATIO_OPTIONS"
                  :key="r"
                  type="button"
                  class="ags-ratio-tile"
                  :class="{ 'is-active': (task.ratio || '16:9') === r }"
                  @click="patch({ ratio: r }); openPop = ''"
                >
                  <span class="ags-ratio-ico">
                    <IconFocus2 v-if="r === 'auto'" :size="14" />
                    <span v-else class="ags-ratio-box" :style="ratioBoxStyle(r)" />
                  </span>
                  <span>{{ r === 'auto' ? '智能' : r }}</span>
                </button>
              </div>
            </div>
          </Transition>
        </div>

        <div class="ags-card-anchor">
          <button
            type="button"
            class="ags-param-pill"
            :class="{ 'is-open': openPop === 'tier', 'is-muted': task.ratio === 'auto' }"
            :disabled="task.ratio === 'auto'"
            :title="task.ratio === 'auto' ? '智能比例由模型决定尺寸，切换具体比例（如 16:9 / 1:1）后可选 1K/2K/4K' : '选择清晰度档位'"
            @click="togglePop('tier', $event)"
          >
            <span>{{ task.ratio === 'auto' ? '默认尺寸' : (task.tier || '2k').toUpperCase() }}</span>
            <IconChevronDown v-if="task.ratio !== 'auto'" :size="12" class="ags-param-caret" />
          </button>
          <Transition name="canvas-pop">
            <div v-if="openPop === 'tier'" class="ags-card-pop ags-pop-compact" :class="{ 'is-down': popDown }">
              <button
                v-for="[v, l] in IMAGE_TIERS"
                :key="v"
                type="button"
                class="ags-menu-row"
                :class="{ 'is-active': (task.tier || '2k') === v }"
                @click="patch({ tier: v }); openPop = ''"
              >
                <span>{{ l }}</span><IconCheck v-if="(task.tier || '2k') === v" :size="14" class="ags-row-check" />
              </button>
            </div>
          </Transition>
        </div>

        <div class="ags-card-anchor">
          <button type="button" class="ags-param-pill" :class="{ 'is-open': openPop === 'count' }" @click="togglePop('count', $event)">
            <IconStack2 :size="13" />
            <span>{{ task.n || 1 }}张</span>
            <IconChevronDown :size="12" class="ags-param-caret" />
          </button>
          <Transition name="canvas-pop">
            <div v-if="openPop === 'count'" class="ags-card-pop ags-pop-compact" :class="{ 'is-down': popDown }">
              <button
                v-for="c in [1, 2, 3, 4]"
                :key="c"
                type="button"
                class="ags-menu-row"
                :class="{ 'is-active': (task.n || 1) === c }"
                @click="patch({ n: c }); openPop = ''"
              >
                <span>{{ c }} 张</span><IconCheck v-if="(task.n || 1) === c" :size="14" class="ags-row-check" />
              </button>
            </div>
          </Transition>
        </div>
      </template>

      <!-- 视频参数胶囊：比例（独立） + 清晰度（独立） + 时长 + 数量 -->
      <template v-else>
        <div class="ags-card-anchor">
          <button type="button" class="ags-param-pill" :class="{ 'is-open': openPop === 'ratio' }" @click="togglePop('ratio', $event)">
            <span class="ags-ratio-box is-inline" :style="ratioBoxStyle(videoRatioCurrent)" />
            <span>{{ videoRatioCurrent }}</span>
            <IconChevronDown :size="12" class="ags-param-caret" />
          </button>
          <Transition name="canvas-pop">
            <div v-if="openPop === 'ratio'" class="ags-card-pop ags-pop-ratio" :class="{ 'is-down': popDown }">
              <div class="ags-param-label">比例（{{ videoSpec.label }} · {{ videoSpec.ratios.length }} 种）</div>
              <div class="ags-ratio-grid">
                <button
                  v-for="r in videoSpec.ratios"
                  :key="r"
                  type="button"
                  class="ags-ratio-tile"
                  :class="{ 'is-active': videoRatioCurrent === r }"
                  @click="selectVideoRatio(r)"
                >
                  <span class="ags-ratio-ico">
                    <span class="ags-ratio-box" :style="ratioBoxStyle(r)" />
                  </span>
                  <span>{{ r }}</span>
                </button>
              </div>
            </div>
          </Transition>
        </div>

        <div class="ags-card-anchor">
          <button type="button" class="ags-param-pill" :class="{ 'is-open': openPop === 'resolution' }" @click="togglePop('resolution', $event)">
            <span>{{ videoResLabel }}</span>
            <IconChevronDown :size="12" class="ags-param-caret" />
          </button>
          <Transition name="canvas-pop">
            <div v-if="openPop === 'resolution'" class="ags-card-pop ags-pop-compact" :class="{ 'is-down': popDown }" style="min-width: 156px;">
              <div class="ags-pop-caption">清晰度</div>
              <button
                v-for="opt in videoResolutionOptions"
                :key="opt.value"
                type="button"
                class="ags-menu-row"
                :class="{ 'is-active': videoResCurrent === opt.value }"
                @click="selectVideoResolution(opt.value)"
              >
                <span>{{ opt.label }} <small style="opacity: .55; font-size: 11px; margin-left: 4px;">{{ opt.size.replace('x', '×') }}</small></span>
                <IconCheck v-if="videoResCurrent === opt.value" :size="14" class="ags-row-check" />
              </button>
            </div>
          </Transition>
        </div>

        <div class="ags-card-anchor">
          <button type="button" class="ags-param-pill" :class="{ 'is-open': openPop === 'seconds' }" @click="togglePop('seconds', $event)">
            <IconClock :size="13" />
            <span>{{ task.seconds || '8' }}s</span>
            <IconChevronDown :size="12" class="ags-param-caret" />
          </button>
          <Transition name="canvas-pop">
            <div v-if="openPop === 'seconds'" class="ags-card-pop ags-pop-compact" :class="{ 'is-down': popDown }">
              <button
                v-for="sec in durationOptions"
                :key="sec"
                type="button"
                class="ags-menu-row"
                :class="{ 'is-active': String(task.seconds || '8') === sec }"
                @click="patch({ seconds: sec }); openPop = ''"
              >
                <span>{{ sec }}s</span><IconCheck v-if="String(task.seconds || '8') === sec" :size="14" class="ags-row-check" />
              </button>
            </div>
          </Transition>
        </div>

        <div class="ags-card-anchor">
          <button type="button" class="ags-param-pill" :class="{ 'is-open': openPop === 'count' }" @click="togglePop('count', $event)">
            <IconStack2 :size="13" />
            <span>{{ task.n || 1 }}个</span>
            <IconChevronDown :size="12" class="ags-param-caret" />
          </button>
          <Transition name="canvas-pop">
            <div v-if="openPop === 'count'" class="ags-card-pop ags-pop-compact" :class="{ 'is-down': popDown }">
              <button
                v-for="c in [1, 2]"
                :key="c"
                type="button"
                class="ags-menu-row"
                :class="{ 'is-active': (task.n || 1) === c }"
                @click="patch({ n: c }); openPop = ''"
              >
                <span>{{ c }} 个</span><IconCheck v-if="(task.n || 1) === c" :size="14" class="ags-row-check" />
              </button>
            </div>
          </Transition>
        </div>
      </template>

      <!-- 若图片任务尚无参考图且未触发警告，也提供一个轻量「+ 参考图」入口 -->
      <div v-if="task.kind === 'image' && !attachedList.length && !missingRefHint" class="ags-card-anchor">
        <button type="button" class="ags-param-pill is-dashed" :class="{ 'is-open': openPop === 'refs' }" @click="togglePop('refs', $event)">
          <IconPlus :size="12" /><span>参考图</span>
        </button>
        <Transition name="canvas-pop">
          <div v-if="openPop === 'refs'" class="ags-card-pop ags-card-pop-refs" :class="{ 'is-down': popDown }">
            <div class="ags-pop-caption">添加参考图</div>
            <div v-if="sessionImages.length" class="ags-ref-picker-grid">
              <button
                v-for="item in sessionImages.slice(0, 8)"
                :key="item.key"
                type="button"
                class="ags-ref-picker-tile"
                :title="item.label"
                @click="attachMediaRef(item.payload.imageRef)"
              >
                <img :src="item.thumbUrl" :alt="item.label" loading="lazy" />
                <span>{{ item.label }}</span>
              </button>
            </div>
            <button type="button" class="ags-menu-row" @click="refFileInputRef?.click()">
              <IconUpload :size="14" /><span>从本机上传图片…</span>
            </button>
          </div>
        </Transition>
      </div>
    </div>

    <!-- 5. 生成中骨架与实时进度条 -->
    <div v-if="task.status === 'running'" class="ags-task-running">
      <div class="ags-progress-bar">
        <div class="ags-progress-fill" :style="{ width: `${Math.max(8, task.progress || 12)}%` }" />
      </div>
      <div class="ags-task-running-foot">
        <span><IconLoader2 :size="13" class="cag-spin" /> {{ task.statusText || '正在生成中，请稍候…' }}</span>
        <button type="button" class="ags-action-btn is-danger" @click="$emit('stop-task')">
          <IconPlayerStopFilled :size="12" />取消生成
        </button>
      </div>
    </div>

    <!-- 6. 已完成：直接内联渲染成图宫格或可播放视频 -->
    <div v-if="task.status === 'done'" class="ags-task-media">
      <template v-if="task.kind === 'video' && activeVideoId">
        <div class="ags-video-shell">
          <video
            :key="activeVideoId"
            class="ags-inline-video"
            controls
            playsinline
            preload="metadata"
            :poster="`/api/videos/${activeVideoId}/thumbnail`"
            :src="`/api/videos/${activeVideoId}/file`"
          />
          <div v-if="(task.videoIds || []).length > 1" class="ags-version-tabs">
            <button
              v-for="(vid, idx) in task.videoIds"
              :key="vid"
              type="button"
              :class="{ 'is-active': idx === (task.active || 0) }"
              @click="patch({ active: idx })"
            >
              版本 {{ idx + 1 }}
            </button>
          </div>
        </div>
      </template>

      <template v-else-if="task.kind === 'image' && task.results?.length">
        <div class="ags-image-grid" :class="{ 'is-single': task.results.length === 1 }">
          <button
            v-for="(res, idx) in task.results"
            :key="`${res.source}:${res.ref}:${idx}`"
            type="button"
            class="ags-image-tile"
            :class="{ 'is-active': idx === (task.active || 0) && task.results.length > 1 }"
            @click="patch({ active: idx }); $emit('preview-image', { task, index: idx, markMode: false })"
          >
            <img :src="imageUrl(res)" :alt="res.name || task.title" loading="lazy" />
            <span v-if="task.results.length > 1" class="ags-image-idx">{{ idx + 1 }}</span>
          </button>
        </div>
      </template>

      <div v-if="promptText" class="ags-done-prompt-bar">
        <button type="button" class="ags-prompt-tool" @click="donePromptOpen = !donePromptOpen">
          <component :is="donePromptOpen ? IconChevronUp : IconChevronDown" :size="12" />
          <span>{{ donePromptOpen ? '收起提示词' : '查看提示词' }}</span>
        </button>
        <button type="button" class="ags-prompt-tool" @click="copyPrompt">
          <IconCheck v-if="copied" :size="12" />
          <IconCopy v-else :size="12" />
          <span>{{ copied ? '已复制' : '复制' }}</span>
        </button>
      </div>
      <p v-if="donePromptOpen && promptText" class="ags-done-prompt-body">{{ promptText }}</p>
    </div>

    <!-- 7. 失败提示 -->
    <div v-if="task.status === 'failed'" class="ags-task-error">
      <IconAlertTriangle :size="14" />
      <span>{{ task.error || '生成失败，请检查模型配置或稍后重试' }}</span>
    </div>

    <!-- 8. 底部操作栏（左轻右重，确认按钮紧凑克制不再拉成 80% 表单长条） -->
    <div v-if="task.status !== 'running'" class="ags-task-footer" :class="{ 'is-done': task.status === 'done' }">
      <template v-if="isEditable">
        <div class="ags-task-footer-left">
          <button
            v-if="task.status !== 'canceled'"
            type="button"
            class="ags-ghost-btn"
            :disabled="disabled"
            title="静默撤下该任务，不扣费也不打断对话"
            @click="$emit('cancel-task')"
          >
            <IconX :size="13" />撤下
          </button>
          <button
            type="button"
            class="ags-ghost-btn"
            :disabled="disabled"
            title="将此提示词与参数发送到无限画布继续编排"
            @click="$emit('send-canvas', task)"
          >
            <IconExternalLink :size="13" />发到画布
          </button>
        </div>

        <button
          type="button"
          class="ags-primary-run-btn"
          :disabled="disabled || !promptText"
          @click="onTriggerRun"
        >
          <IconRefresh v-if="task.status === 'failed' || task.status === 'canceled'" :size="14" />
          <IconPlayerPlay v-else :size="14" />
          <span>{{ primaryActionLabel }}</span>
        </button>
      </template>

      <template v-else-if="task.status === 'done'">
        <div class="ags-task-actions">
          <button type="button" class="ags-action-btn" :disabled="disabled" title="按相同参数再生成一版" @click="$emit('run')">
            <IconRefresh :size="13" />重新生成
          </button>
          <button v-if="task.kind === 'image' && activeResult" type="button" class="ags-action-btn" title="带入输入框作为参考继续修改或转视频" @click="$emit('quote', { task, result: activeResult })">
            <IconQuote :size="13" />引用继续改
          </button>
          <button v-if="task.kind === 'image' && activeResult" type="button" class="ags-action-btn" title="在图上打点或框选发给 Agent 局部改图" @click="$emit('preview-image', { task, index: task.active || 0, markMode: true })">
            <IconFocus2 :size="13" />标点改图
          </button>
          <button type="button" class="ags-action-btn" title="将此作品和提示词发送到无限画布继续编排" @click="$emit('send-canvas', task)">
            <IconExternalLink :size="13" />发送到画布
          </button>
          <button v-if="task.kind === 'image' && activeResult" type="button" class="ags-action-btn" title="保存到 AI 资产库" @click="$emit('save-asset', { task, result: activeResult })">
            <IconFolderPlus :size="13" />存资产库
          </button>
          <a v-if="downloadHref" class="ags-action-btn" :href="downloadHref" download>
            <IconDownload :size="13" />下载
          </a>
        </div>
      </template>
    </div>

    <input ref="refFileInputRef" hidden type="file" accept="image/png,image/jpeg,image/webp" @change="onUploadRefFile" />
  </div>
</template>
