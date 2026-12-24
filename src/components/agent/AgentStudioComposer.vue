<script setup>
// 独立「Agent 创作」统一输入与多模式工具栏组件（对标即梦 Agent / 图片生成 / 视频生成）：
// - 左下角「创作类型」切换：Agent 模式 / 图片生成 / 视频生成
// - Agent 模式：创作设置（视频/图片双栏：模型列表 + 2×5 可视化比例网格 + 清晰度分段）、技能菜单（搜索 + Goal + 官方/自定义技能 + 新建/管理）、/ 快捷斜杠菜单、@ 三级主体联想
// - 图片生成 / 视频生成直出模式：底部直接露出模型、全能参考、比例·清晰度、数量、时长胶囊并支持点开对应浮层
// - 使用 TipTap 内联标签编辑器 CanvasAgentPromptEditor，并针对 macOS Tauri WKWebView 做同步聚焦与光标可见性校准
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { ElTooltip, ElMessage } from 'element-plus'
import {
  IconSparkles, IconPlus, IconAdjustmentsHorizontal, IconWand, IconAt,
  IconEye, IconEyeOff, IconArrowUp, IconPlayerStopFilled, IconLoader2, IconSettings,
  IconChevronDown, IconChevronUp, IconChevronRight, IconCheck, IconSearch, IconTargetArrow,
  IconPhoto, IconMovie, IconCube, IconStack2, IconClock, IconX, IconTrash, IconEdit,
  IconListDetails, IconFocus2,
} from '@tabler/icons-vue'
import AppDialog from '../AppDialog.vue'
import CanvasAgentPromptEditor from '../canvas/CanvasAgentPromptEditor.vue'
import { ratioShape } from '../../utils/image-size.js'
import {
  STUDIO_RATIO_OPTIONS, BUILTIN_STUDIO_SKILLS,
  loadCustomSkills, saveCustomSkills, resolveVideoSizeFromRatioAndQuality, imageUrl,
} from '../../state/agent-studio.js'
import {
  videoModelSpec, VIDEO_RESOLUTION_META,
  composeVideoSize, parseVideoSize, clampVideoSeconds,
} from '../../state/canvas.js'
import { openSettings } from '../../state/ui.js'

const props = defineProps({
  hero: { type: Boolean, default: false },
  modelValue: { type: String, default: '' },
  creationType: { type: String, default: 'agent' }, // 'agent' | 'image' | 'video'
  mode: { type: String, default: 'confirm' }, // 'confirm' | 'auto'
  visionEnabled: { type: Boolean, default: true },
  settings: { type: Object, required: true },
  attachedRefs: { type: Array, default: () => [] },
  enabledImageModels: { type: Array, default: () => [] },
  enabledVideoModels: { type: Array, default: () => [] },
  chatConfigured: { type: Boolean, default: false },
  streaming: { type: Boolean, default: false },
  uploadingImages: { type: Boolean, default: false },
  canSubmit: { type: Boolean, default: false },
  // @ 主体数据
  sessionGeneratedImages: { type: Array, default: () => [] },
  aiAssets: { type: Array, default: () => [] },
  categoryLabel: { type: Function, default: c => c },
  dramaProjects: { type: Array, default: () => [] },
  selectedDramaId: { type: String, default: '' },
  dramaAssetsMap: { type: Object, default: () => ({}) },
  extractDramaImageRef: { type: Function, required: true },
})

const emit = defineEmits([
  'update:modelValue',
  'update:creationType',
  'update:mode',
  'update:selectedDramaId',
  'toggle-vision',
  'pick-files',
  'paste-files',
  'remove-ref',
  'pick-mention',
  'load-library',
  'load-drama',
  'submit',
  'stop',
  'pick-skill',
])

const shellRef = ref(null)
const editorRef = ref(null)
const uploadStackRef = ref(null)

// 参考图悬停大图预览浮窗（Teleport 到 body，避免被裁切或挡住点击）
const hoveredRefPreview = ref(null) // { url, label, index, style }
let previewTimer = 0

function openRefPreview(r, idx) {
  clearTimeout(previewTimer)
  const url = r?.thumbUrl || (r?.imageRef ? imageUrl(r.imageRef) : '')
  if (!url || !uploadStackRef.value) {
    hoveredRefPreview.value = null
    return
  }
  const rect = uploadStackRef.value.getBoundingClientRect()
  const cardW = props.hero ? 46 : 40
  const gap = 8
  const centerX = rect.left + idx * (cardW + gap) + cardW / 2
  const popW = 224
  const left = Math.max(rect.left - 6, Math.min(centerX - popW / 2, window.innerWidth - popW - 12))
  const showBelow = rect.top < 270
  const style = showBelow
    ? { left: `${left}px`, top: `${rect.bottom + 12}px`, width: `${popW}px` }
    : { left: `${left}px`, bottom: `${window.innerHeight - rect.top + 12}px`, width: `${popW}px` }
  previewTimer = setTimeout(() => {
    hoveredRefPreview.value = { url, label: r.label || `参考图 ${idx + 1}`, index: idx + 1, style }
  }, 80)
}

function closeRefPreview() {
  clearTimeout(previewTimer)
  hoveredRefPreview.value = null
}

function onRemoveStackedRef(idx) {
  closeRefPreview()
  emit('remove-ref', idx)
}

// 统一的互斥弹层状态：
// '' | 'type' | 'settings' | 'skills' | 'slash' | 'mention'
// | 'img-model' | 'img-ratio' | 'img-count'
// | 'vid-model' | 'vid-ref' | 'vid-ratio' | 'vid-count' | 'vid-duration'
const activePopover = ref('')
const settingsTab = ref('video') // 'video' | 'image'
const styleMemoryExpanded = ref(false)

// 技能：官方 + 本地自定义
const customSkills = ref(loadCustomSkills())
const skillSearch = ref('')
const slashQuery = ref('')
const slashHighlight = ref(0)

// 新建 / 管理技能弹窗
const skillEditorOpen = ref(false)
const skillManagerOpen = ref(false)
const editingSkillId = ref('')
const skillDraft = ref({ title: '', desc: '', prompt: '' })

// @ 主体弹层
const mentionTab = ref('library') // 'generated' | 'library' | 'drama'
const mentionQuery = ref('')
const mentionHighlight = ref(0)

const allSkills = computed(() => [...customSkills.value, ...BUILTIN_STUDIO_SKILLS])

const filteredSkills = computed(() => {
  const q = (activePopover.value === 'slash' ? slashQuery.value : skillSearch.value).trim().toLowerCase()
  if (!q) return allSkills.value
  return allSkills.value.filter(s =>
    s.title.toLowerCase().includes(q) || (s.desc || '').toLowerCase().includes(q),
  )
})

const currentImageModel = computed(() =>
  props.enabledImageModels.find(m => m.id === props.settings.imageModelId) || null,
)
const currentVideoModel = computed(() =>
  props.enabledVideoModels.find(m => m.id === props.settings.videoModelId) || null,
)
const effectiveVideoModel = computed(() =>
  currentVideoModel.value
  || props.enabledVideoModels.find(m => m.isDefault)
  || props.enabledVideoModels[0]
  || null,
)

const imageModelLabel = computed(() =>
  currentImageModel.value
    ? (currentImageModel.value.label || currentImageModel.value.effective?.model || currentImageModel.value.model)
    : (props.enabledImageModels.find(m => m.isDefault)?.label || props.enabledImageModels[0]?.label || '模型 · 智能'),
)
const videoModelLabel = computed(() =>
  currentVideoModel.value
    ? (currentVideoModel.value.label || currentVideoModel.value.effective?.model || currentVideoModel.value.model)
    : (props.enabledVideoModels.find(m => m.isDefault)?.label || props.enabledVideoModels[0]?.label || '模型 · 智能'),
)

const imageRatioTierSummary = computed(() => {
  if (!props.settings.ratio || props.settings.ratio === 'auto') return '智能比例'
  const t = props.settings.tier && props.settings.tier !== 'auto' ? String(props.settings.tier).toUpperCase() : '2K'
  return `${props.settings.ratio} · ${t}`
})

const effectiveVideoModelName = computed(() =>
  effectiveVideoModel.value?.effective?.model || effectiveVideoModel.value?.model || '',
)
const videoSpec = computed(() => videoModelSpec(effectiveVideoModelName.value))
const videoRatioOptions = computed(() => ['auto', ...videoSpec.value.ratios])
const videoResolutionOptions = computed(() =>
  videoSpec.value.resolutions.map(r => ({
    value: r,
    ...(VIDEO_RESOLUTION_META[r] || { label: r.toUpperCase(), premium: false }),
  })),
)
const videoDurationOptions = computed(() => videoSpec.value.durations.map(String))
const videoRatioDisplay = computed(() =>
  props.settings.videoRatio && props.settings.videoRatio !== 'auto' ? props.settings.videoRatio : '比例',
)
const videoQualityDisplay = computed(() => {
  const q = props.settings.videoQuality
  if (!q || q === 'auto') {
    const def = videoSpec.value.defaultResolution
    return VIDEO_RESOLUTION_META[def]?.label || '720P'
  }
  return VIDEO_RESOLUTION_META[q]?.label || String(q).toUpperCase()
})
const videoQualityIsPremium = computed(() => {
  const q = props.settings.videoQuality && props.settings.videoQuality !== 'auto'
    ? props.settings.videoQuality
    : videoSpec.value.defaultResolution
  return Boolean(VIDEO_RESOLUTION_META[q]?.premium)
})

const activePlaceholder = computed(() => {
  if (props.creationType === 'image') return '上传参考图、输入文字或 @ 主体，描述你想生成的图片…'
  if (props.creationType === 'video') return '上传参考素材、输入文字或 @ 参考内容，自由组合图、文描述你想生成的视频…'
  return props.hero
    ? '输入想法、剧本或上传参考，支持 / 使用技能，@ 添加主体，和 Agent 一起创作'
    : '继续微调参数、输入模型名、/ 使用技能或 @ 引用主体…'
})

const creationTypeMeta = computed(() => {
  if (props.creationType === 'image') return { label: '图片生成', icon: IconPhoto }
  if (props.creationType === 'video') return { label: '视频生成', icon: IconMovie }
  return { label: 'Agent 模式', icon: IconSparkles }
})

const needModelConfig = computed(() => {
  if (props.creationType === 'agent') return !props.chatConfigured
  if (props.creationType === 'image') return !props.enabledImageModels.length
  return !props.enabledVideoModels.length
})

const needModelKind = computed(() => (props.creationType === 'agent' ? 'chat' : props.creationType))

// ───── 工具方法：比例缩略框几何尺寸 ─────
function ratioBoxStyle(r) {
  if (!r || r === 'auto') return { width: '14px', height: '14px' }
  const s = ratioShape(r)
  const scale = 15 / 22
  return {
    width: `${Math.max(6, Math.round(s.width * scale))}px`,
    height: `${Math.max(6, Math.round(s.height * scale))}px`,
  }
}

function togglePopover(name) {
  if (activePopover.value === name) {
    activePopover.value = ''
    return
  }
  activePopover.value = name
  if (name === 'skills') {
    skillSearch.value = ''
  } else if (name === 'mention') {
    openMentionTab(props.sessionGeneratedImages.length ? 'generated' : 'library')
  }
}

function closePopovers() {
  activePopover.value = ''
}

function selectCreationType(type) {
  emit('update:creationType', type)
  activePopover.value = ''
  nextTick(() => focus())
}

// 同步视频比例 / 清晰度到 settings.videoSize（按模型精准映射并自动夹紧非法项）
function setVideoRatio(r) {
  props.settings.videoRatio = r
  props.settings.videoSize = resolveVideoSizeFromRatioAndQuality(r, props.settings.videoQuality, effectiveVideoModelName.value)
}
function setVideoQuality(q) {
  props.settings.videoQuality = q
  props.settings.videoSize = resolveVideoSizeFromRatioAndQuality(props.settings.videoRatio, q, effectiveVideoModelName.value)
}
watch(effectiveVideoModelName, modelName => {
  const spec = videoModelSpec(modelName)
  const curRatio = props.settings.videoRatio || 'auto'
  const curQuality = props.settings.videoQuality || 'auto'
  const nextSize = composeVideoSize(curRatio, curQuality, modelName)
  const clamped = parseVideoSize(nextSize, modelName)
  if (curRatio !== 'auto' && !spec.ratios.includes(curRatio)) {
    props.settings.videoRatio = clamped.ratio
  }
  if (curQuality !== 'auto' && !spec.resolutions.includes(curQuality)) {
    props.settings.videoQuality = clamped.resolution
  }
  props.settings.videoSize = resolveVideoSizeFromRatioAndQuality(
    props.settings.videoRatio || 'auto',
    props.settings.videoQuality || 'auto',
    modelName,
  )
  props.settings.videoSeconds = clampVideoSeconds(props.settings.videoSeconds, modelName, 8)
}, { immediate: true })
function setImageRatio(r) {
  props.settings.ratio = r
}
function setImageTier(t) {
  props.settings.tier = t
}

// ───── @ 主体联想列表 ─────
function openMentionTab(tab) {
  mentionTab.value = tab
  mentionHighlight.value = 0
  if (tab === 'library') emit('load-library')
  if (tab === 'drama') emit('load-drama')
}

const mentionCandidates = computed(() => {
  if (activePopover.value !== 'mention') return []
  const q = mentionQuery.value.trim().toLowerCase()
  if (mentionTab.value === 'generated') {
    return props.sessionGeneratedImages.filter(x => !q || x.label.toLowerCase().includes(q)).slice(0, 24)
  }
  if (mentionTab.value === 'library') {
    return (props.aiAssets || [])
      .filter(a => !q || a.name.toLowerCase().includes(q) || (a.tags || '').toLowerCase().includes(q))
      .slice(0, 30)
      .map(a => ({
        key: `lib:${a.id}`,
        label: a.name,
        subtitle: `资产库 · ${props.categoryLabel(a.category)}`,
        thumbUrl: a.url || `/api/ai-assets/${a.id}/file`,
        payload: {
          kind: 'library',
          label: a.name,
          snippet: `${props.categoryLabel(a.category)}主体参考`,
          imageRef: { source: 'library', ref: a.id, name: a.name },
          thumbUrl: a.url || `/api/ai-assets/${a.id}/file`,
        },
      }))
  }
  const list = props.dramaAssetsMap[props.selectedDramaId] || []
  const kindMap = { character: '角色', scene: '场景', prop: '道具' }
  return list
    .filter(a => !q || (a.name || '').toLowerCase().includes(q) || (a.appearance || '').toLowerCase().includes(q))
    .slice(0, 30)
    .map(a => {
      const refObj = props.extractDramaImageRef(a.image_url)
      const desc = [a.appearance, a.lock_phrase].filter(Boolean).join('；').slice(0, 140)
      return {
        key: `drama:${a.id}`,
        label: a.name,
        subtitle: `${kindMap[a.kind] || '短剧资产'}${refObj ? ' · 已有设定图' : ' · 文字设定'}`,
        thumbUrl: refObj ? imageUrl(refObj) : '',
        payload: {
          kind: 'drama',
          label: a.name,
          snippet: `短剧${kindMap[a.kind] || '主体'}「${a.name}」${desc ? `：${desc}` : ''}`,
          ...(refObj ? { imageRef: { ...refObj, name: a.name }, thumbUrl: imageUrl(refObj) } : {}),
        },
      }
    })
})

const refKeyOf = r => `${r.kind}:${r.imageRef?.source || ''}:${r.imageRef?.ref || r.label}`

// ───── TipTap 富文本内联标签编辑器联动（对齐画布 CanvasPromptEditor） ─────
function focus() {
  if (editorRef.value) editorRef.value.focus()
  else nextTick(() => editorRef.value?.focus())
}

function clear() {
  editorRef.value?.clear()
  emit('update:modelValue', '')
  closePopovers()
}

function insertMentionChip(r) {
  if (!r) return
  editorRef.value?.insertMentionChip({
    refKey: refKeyOf(r),
    label: r.label || '引用',
    thumbUrl: r.thumbUrl || (r.imageRef ? imageUrl(r.imageRef) : ''),
    nodeType: r.nodeType || 'image',
  })
}

function insertGoalTemplate() {
  const fromSlash = activePopover.value === 'slash'
  closePopovers()
  if (fromSlash) {
    editorRef.value?.replaceSlash('Goal 目标：')
  } else {
    const cur = props.modelValue || ''
    if (!cur.startsWith('Goal 目标：')) {
      emit('update:modelValue', `Goal 目标：${cur}`)
    }
    focus()
  }
}

function onPickSkillItem(sk) {
  if (!sk) return
  const fromSlash = activePopover.value === 'slash'
  closePopovers()
  if (fromSlash) {
    const rest = (editorRef.value?.replaceSlash('') || '').trim()
    emit('pick-skill', { ...sk, extraContext: rest })
  } else {
    emit('pick-skill', sk)
  }
}

function onPickMentionCandidate(cand) {
  if (!cand?.payload) return
  closePopovers()
  emit('pick-mention', cand.payload)
  insertMentionChip(cand.payload)
}

function onEditorMentionChange({ open, query }) {
  mentionQuery.value = query || ''
  if (open) {
    if (activePopover.value !== 'mention') {
      activePopover.value = 'mention'
      openMentionTab(props.sessionGeneratedImages.length ? 'generated' : 'library')
    } else {
      mentionHighlight.value = 0
    }
  } else if (activePopover.value === 'mention') {
    activePopover.value = ''
  }
}

function onEditorMentionKey(action) {
  const list = mentionCandidates.value
  if (action === 'escape') { closePopovers(); return }
  if (!list.length) return
  if (action === 'down') mentionHighlight.value = (mentionHighlight.value + 1) % list.length
  else if (action === 'up') mentionHighlight.value = (mentionHighlight.value - 1 + list.length) % list.length
  else if (action === 'enter') onPickMentionCandidate(list[mentionHighlight.value])
}

function onEditorSlashChange({ open, query }) {
  slashQuery.value = query || ''
  if (open && props.creationType === 'agent') {
    slashHighlight.value = 0
    activePopover.value = 'slash'
  } else if (activePopover.value === 'slash') {
    activePopover.value = ''
  }
}

function onEditorSlashKey(action) {
  const total = filteredSkills.value.length + 1
  if (action === 'escape') { closePopovers(); return }
  if (action === 'down') slashHighlight.value = (slashHighlight.value + 1) % total
  else if (action === 'up') slashHighlight.value = (slashHighlight.value - 1 + total) % total
  else if (action === 'enter') {
    if (slashHighlight.value === 0) insertGoalTemplate()
    else onPickSkillItem(filteredSkills.value[slashHighlight.value - 1])
  }
}

function onEditorFocus() {
  if (activePopover.value && activePopover.value !== 'mention' && activePopover.value !== 'slash') {
    closePopovers()
  }
}

function onComposerCardMouseDown(event) {
  if (event.button !== 0) return
  if (event.target?.closest?.('button, input, textarea, select, .el-select, .ags-composer-bar, .canvas-ref-dock, .ags-upload-stack, .ags-anchor-pop, .cag-editor-shell, .ProseMirror')) return
  event.preventDefault()
  editorRef.value?.focus()
}

// ───── 新建 / 管理自定义技能 ─────
function openCreateSkill() {
  closePopovers()
  editingSkillId.value = ''
  skillDraft.value = { title: '', desc: '', prompt: '' }
  skillEditorOpen.value = true
}

function openEditSkill(sk) {
  editingSkillId.value = sk.id
  skillDraft.value = { title: sk.title, desc: sk.desc || '', prompt: sk.prompt }
  skillManagerOpen.value = false
  skillEditorOpen.value = true
}

function saveSkillDraft() {
  const title = skillDraft.value.title.trim()
  const prompt = skillDraft.value.prompt.trim()
  if (!title || !prompt) {
    ElMessage.warning('请填写技能名称和执行指令')
    return
  }
  const desc = skillDraft.value.desc.trim() || prompt.slice(0, 48)
  if (editingSkillId.value) {
    customSkills.value = customSkills.value.map(s => (s.id === editingSkillId.value ? { ...s, title, desc, prompt } : s))
  } else {
    customSkills.value = [{ id: `custom_${Date.now()}`, title, desc, prompt, custom: true }, ...customSkills.value]
  }
  saveCustomSkills(customSkills.value)
  skillEditorOpen.value = false
  ElMessage.success(editingSkillId.value ? '技能已更新' : '已新建技能')
}

function deleteCustomSkill(id) {
  customSkills.value = customSkills.value.filter(s => s.id !== id)
  saveCustomSkills(customSkills.value)
  ElMessage.success('已删除技能')
}

// 点击当前弹层和触发按钮之外（包括点击输入框、卡片空白区或页面别处）立即收起弹层
function onDocPointerDown(event) {
  if (!activePopover.value) return
  if (event.target?.closest?.('.ags-anchor-pop, .ags-anchor, .el-popper, .el-dialog, .el-overlay')) return
  closePopovers()
}

function onDocKeyDown(event) {
  if (event.key === 'Escape' && activePopover.value) {
    event.preventDefault()
    closePopovers()
  }
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocPointerDown, true)
  document.addEventListener('keydown', onDocKeyDown, true)
})
onBeforeUnmount(() => {
  clearTimeout(previewTimer)
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  document.removeEventListener('keydown', onDocKeyDown, true)
})

defineExpose({ focus, clear, insertMentionChip, closePopovers })
</script>

<template>
  <div ref="shellRef" class="ags-composer-shell" :class="{ 'is-hero': hero }">
    <form class="ags-composer-form" @submit.prevent="emit('submit')">
      <div class="ags-composer-card" @mousedown="onComposerCardMouseDown">
        <div class="ags-composer-main">
          <!-- 左侧上传参考图区域：无图时显示倾斜 + 卡片；有图时图折叠叠放在上传按钮处，悬停横向展开，悬停单张浮窗预览大图 -->
          <div class="ags-left-upload">
            <div
              ref="uploadStackRef"
              class="ags-upload-stack"
              :class="{ 'is-compact': !hero, 'has-refs': attachedRefs.length > 0, 'is-multi': attachedRefs.length > 1 }"
              :style="{ '--n': attachedRefs.length }"
              @mouseleave="closeRefPreview"
            >
              <div class="ags-upload-backdrop" aria-hidden="true" />
              <div
                v-for="(r, idx) in attachedRefs"
                :key="refKeyOf(r)"
                class="ags-stack-item"
                :class="{ 'is-front': idx === 0, 'is-hidden-fold': idx >= 3 }"
                :style="{ '--i': idx, '--z': attachedRefs.length - idx }"
                @mouseenter="openRefPreview(r, idx)"
                @mouseleave="closeRefPreview"
              >
                <button type="button" class="ags-stack-thumb" :aria-label="`插入标签 @${r.label}`" @click="insertMentionChip(r)">
                  <img v-if="r.thumbUrl || r.imageRef" :src="r.thumbUrl || imageUrl(r.imageRef)" :alt="r.label" draggable="false" />
                  <span class="canvas-ref-badge">{{ idx + 1 }}</span>
                  <span v-if="r.marks?.length" class="cag-ref-mark-tag">标{{ r.marks.length }}</span>
                </button>
                <button type="button" class="canvas-ref-remove" aria-label="移除参考图" @click.stop="onRemoveStackedRef(idx)"><IconX :size="10" /></button>
              </div>
              <span v-if="attachedRefs.length > 1" class="ags-stack-count" aria-hidden="true">{{ attachedRefs.length }}</span>
              <ElTooltip content="上传参考图（支持多选、Ctrl/⌘+V 粘贴或拖入）">
                <button
                  type="button"
                  class="ags-tilted-plus"
                  :class="{ 'is-compact': !hero, 'is-trailing': attachedRefs.length > 0 }"
                  :disabled="uploadingImages"
                  @mouseenter="closeRefPreview"
                  @click="emit('pick-files')"
                >
                  <IconLoader2 v-if="uploadingImages" :size="hero ? 18 : 16" class="cag-spin" />
                  <IconPlus v-else :size="hero ? 20 : 18" />
                </button>
              </ElTooltip>
            </div>
          </div>

          <div class="ags-editor-col">
            <CanvasAgentPromptEditor
              ref="editorRef"
              :model-value="modelValue"
              :placeholder="activePlaceholder"
              :aria-label="hero ? '向 Agent 发送创作指令' : '继续向 Agent 发送创作指令'"
              :slash-enabled="creationType === 'agent'"
              @update:model-value="emit('update:modelValue', $event)"
              @submit="emit('submit')"
              @focus="onEditorFocus"
              @paste-files="emit('paste-files', $event)"
              @mention-change="onEditorMentionChange"
              @mention-key="onEditorMentionKey"
              @slash-change="onEditorSlashChange"
              @slash-key="onEditorSlashKey"
            />
          </div>
        </div>

        <!-- 底部参数与模式控制条 -->
        <div class="ags-composer-bar">
          <div class="ags-bar-left">
            <!-- 1. 左下角「创作类型」切换按钮（Agent 模式 / 图片生成 / 视频生成） -->
            <div class="ags-anchor">
              <button
                type="button"
                class="ags-type-btn"
                :class="{ 'is-open': activePopover === 'type' }"
                @click="togglePopover('type')"
              >
                <component :is="creationTypeMeta.icon" :size="15" />
                <span>{{ creationTypeMeta.label }}</span>
                <component :is="activePopover === 'type' ? IconChevronUp : IconChevronDown" :size="13" />
              </button>

              <Transition name="canvas-pop">
                <div v-if="activePopover === 'type'" class="ags-anchor-pop ags-pop-type">
                  <div class="ags-pop-caption">创作类型</div>
                  <button type="button" class="ags-menu-row" :class="{ 'is-active': creationType === 'agent' }" @click="selectCreationType('agent')">
                    <IconSparkles :size="16" /><span>Agent 模式</span><IconCheck v-if="creationType === 'agent'" :size="15" class="ags-row-check" />
                  </button>
                  <button type="button" class="ags-menu-row" :class="{ 'is-active': creationType === 'image' }" @click="selectCreationType('image')">
                    <IconPhoto :size="16" /><span>图片生成</span><IconCheck v-if="creationType === 'image'" :size="15" class="ags-row-check" />
                  </button>
                  <button type="button" class="ags-menu-row" :class="{ 'is-active': creationType === 'video' }" @click="selectCreationType('video')">
                    <IconMovie :size="16" /><span>视频生成</span><IconCheck v-if="creationType === 'video'" :size="15" class="ags-row-check" />
                  </button>
                </div>
              </Transition>
            </div>

            <!-- ═══ A. Agent 模式底部工具条（创作设置 / 技能 / @） ═══ -->
            <template v-if="creationType === 'agent'">
              <!-- 创作设置（双栏：视频/图片 Tab + 模型列表 + 2×5 比例网格 + 清晰度分段） -->
              <div class="ags-anchor">
                <button
                  type="button"
                  class="ags-bar-pill"
                  :class="{ 'is-open': activePopover === 'settings' }"
                  @click="togglePopover('settings')"
                >
                  <IconAdjustmentsHorizontal :size="15" />
                  <span>创作设置</span>
                </button>

                <Transition name="canvas-pop">
                  <div v-if="activePopover === 'settings'" class="ags-anchor-pop ags-pop-settings">
                    <div class="ags-settings-tabs" role="tablist">
                      <button type="button" :class="{ 'is-active': settingsTab === 'video' }" @click="settingsTab = 'video'">视频</button>
                      <button type="button" :class="{ 'is-active': settingsTab === 'image' }" @click="settingsTab = 'image'">图片</button>
                      <button type="button" class="ags-settings-style-link" :class="{ 'is-active': styleMemoryExpanded }" @click="styleMemoryExpanded = !styleMemoryExpanded">
                        画风记忆{{ settings.styleMemory?.trim() ? ' · 已设' : '' }}
                      </button>
                    </div>

                    <!-- 视频设置双栏 -->
                    <div v-if="settingsTab === 'video'" class="ags-settings-cols">
                      <div class="ags-settings-models">
                        <button type="button" class="ags-model-row" :class="{ 'is-active': !settings.videoModelId }" @click="settings.videoModelId = ''">
                          <IconCube :size="15" class="ags-model-ico" />
                          <span class="ags-model-name">模型 · 智能</span>
                          <IconCheck v-if="!settings.videoModelId" :size="15" class="ags-row-check" />
                        </button>
                        <button
                          v-for="m in enabledVideoModels"
                          :key="m.id"
                          type="button"
                          class="ags-model-row"
                          :class="{ 'is-active': settings.videoModelId === m.id }"
                          @click="settings.videoModelId = m.id"
                        >
                          <IconCube :size="15" class="ags-model-ico" />
                          <span class="ags-model-name">{{ m.label || m.effective?.model || m.model }}</span>
                          <span class="ags-star" aria-hidden="true">✦</span>
                          <IconCheck v-if="settings.videoModelId === m.id" :size="15" class="ags-row-check" />
                        </button>
                        <button v-if="!enabledVideoModels.length" type="button" class="ags-model-empty" @click="openSettings('models', 'video')">
                          暂未启用视频模型，点此配置 →
                        </button>
                      </div>

                      <div class="ags-settings-params">
                        <div class="ags-param-label">比例（{{ videoSpec.label }} · {{ videoSpec.ratios.length }} 种）</div>
                        <div class="ags-ratio-grid">
                          <button
                            v-for="r in videoRatioOptions"
                            :key="r"
                            type="button"
                            class="ags-ratio-tile"
                            :class="{ 'is-active': (settings.videoRatio || 'auto') === r }"
                            @click="setVideoRatio(r)"
                          >
                            <span class="ags-ratio-ico">
                              <IconFocus2 v-if="r === 'auto'" :size="14" />
                              <span v-else class="ags-ratio-box" :style="ratioBoxStyle(r)" />
                            </span>
                            <span>{{ r === 'auto' ? '智能' : r }}</span>
                          </button>
                        </div>

                        <div class="ags-param-label">清晰度</div>
                        <div class="ags-seg-bar">
                          <button type="button" :class="{ 'is-active': (settings.videoQuality || 'auto') === 'auto' }" @click="setVideoQuality('auto')">智能</button>
                          <button
                            v-for="opt in videoResolutionOptions"
                            :key="opt.value"
                            type="button"
                            :class="{ 'is-active': settings.videoQuality === opt.value }"
                            @click="setVideoQuality(opt.value)"
                          >
                            {{ opt.label }} <span v-if="opt.premium" class="ags-star">✦</span>
                          </button>
                        </div>
                      </div>
                    </div>

                    <!-- 图片设置双栏 -->
                    <div v-else class="ags-settings-cols">
                      <div class="ags-settings-models">
                        <button type="button" class="ags-model-row" :class="{ 'is-active': !settings.imageModelId }" @click="settings.imageModelId = ''">
                          <IconCube :size="15" class="ags-model-ico" />
                          <span class="ags-model-name">模型 · 智能</span>
                          <IconCheck v-if="!settings.imageModelId" :size="15" class="ags-row-check" />
                        </button>
                        <button
                          v-for="m in enabledImageModels"
                          :key="m.id"
                          type="button"
                          class="ags-model-row"
                          :class="{ 'is-active': settings.imageModelId === m.id }"
                          @click="settings.imageModelId = m.id"
                        >
                          <IconCube :size="15" class="ags-model-ico" />
                          <span class="ags-model-name">{{ m.label || m.effective?.model || m.model }}</span>
                          <span class="ags-star" aria-hidden="true">✦</span>
                          <IconCheck v-if="settings.imageModelId === m.id" :size="15" class="ags-row-check" />
                        </button>
                        <button v-if="!enabledImageModels.length" type="button" class="ags-model-empty" @click="openSettings('models', 'image')">
                          暂未启用图片模型，点此配置 →
                        </button>
                      </div>

                      <div class="ags-settings-params">
                        <div class="ags-param-label">比例</div>
                        <div class="ags-ratio-grid">
                          <button
                            v-for="r in STUDIO_RATIO_OPTIONS"
                            :key="r"
                            type="button"
                            class="ags-ratio-tile"
                            :class="{ 'is-active': (settings.ratio || 'auto') === r }"
                            @click="setImageRatio(r)"
                          >
                            <span class="ags-ratio-ico">
                              <IconFocus2 v-if="r === 'auto'" :size="14" />
                              <span v-else class="ags-ratio-box" :style="ratioBoxStyle(r)" />
                            </span>
                            <span>{{ r === 'auto' ? '智能' : r }}</span>
                          </button>
                        </div>

                        <div class="ags-param-label">清晰度{{ !settings.ratio || settings.ratio === 'auto' ? '（选具体比例后生效）' : '' }}</div>
                        <div class="ags-seg-bar">
                          <button type="button" :class="{ 'is-active': (settings.tier || 'auto') === 'auto' }" @click="setImageTier('auto')">智能</button>
                          <button type="button" :class="{ 'is-active': settings.tier === '1k' }" @click="setImageTier('1k')">1K</button>
                          <button type="button" :class="{ 'is-active': settings.tier === '2k' }" @click="setImageTier('2k')">2K <span class="ags-star">✦</span></button>
                          <button type="button" :class="{ 'is-active': settings.tier === '4k' }" @click="setImageTier('4k')">4K <span class="ags-star">✦</span></button>
                        </div>
                      </div>
                    </div>

                    <div v-if="styleMemoryExpanded" class="ags-settings-memory">
                      <textarea
                        v-model="settings.styleMemory"
                        data-bare
                        rows="2"
                        class="ags-memory-input"
                        placeholder="全局画风偏好（如电影实拍质感、禁用低饱和、固定主角穿着特征…）"
                      />
                    </div>
                  </div>
                </Transition>
              </div>

              <!-- 技能菜单（搜索 + Goal + 官方/自定义列表 + 新建/管理；同时承载 / 快捷菜单） -->
              <div class="ags-anchor">
                <button
                  type="button"
                  class="ags-bar-pill"
                  :class="{ 'is-open': activePopover === 'skills' || activePopover === 'slash' }"
                  @click="togglePopover('skills')"
                >
                  <IconWand :size="15" />
                  <span>技能</span>
                </button>

                <Transition name="canvas-pop">
                  <div v-if="activePopover === 'skills' || activePopover === 'slash'" class="ags-anchor-pop ags-pop-skills">
                    <div v-if="activePopover === 'skills'" class="ags-skill-search-bar">
                      <IconSearch :size="15" class="ags-skill-search-ico" />
                      <input
                        v-model="skillSearch"
                        data-bare
                        type="text"
                        class="ags-skill-search-input"
                        placeholder="搜索技能"
                      />
                      <button type="button" class="ags-skill-more-btn" @click="closePopovers(); skillManagerOpen = true">
                        更多技能 <IconChevronRight :size="13" />
                      </button>
                    </div>

                    <button
                      type="button"
                      class="ags-skill-goal"
                      :class="{ 'is-highlighted': activePopover === 'slash' && slashHighlight === 0 }"
                      @mousedown.prevent
                      @mouseenter="slashHighlight = 0"
                      @click="insertGoalTemplate"
                    >
                      <IconTargetArrow :size="16" class="ags-skill-ico" />
                      <strong>Goal</strong>
                      <span>描述你的目标</span>
                    </button>

                    <div class="ags-skill-list">
                      <button
                        v-for="(sk, idx) in filteredSkills"
                        :key="sk.id"
                        type="button"
                        class="ags-skill-row"
                        :class="{ 'is-highlighted': activePopover === 'slash' && slashHighlight === idx + 1 }"
                        :disabled="streaming"
                        @mousedown.prevent
                        @mouseenter="slashHighlight = idx + 1"
                        @click="onPickSkillItem(sk)"
                      >
                        <IconWand :size="15" class="ags-skill-ico" />
                        <div class="ags-skill-row-body">
                          <div class="ags-skill-row-head">
                            <strong>{{ sk.title }}</strong>
                            <span v-if="sk.official" class="ags-skill-badge">官方</span>
                            <span v-else-if="sk.custom" class="ags-skill-badge is-custom">自定义</span>
                          </div>
                          <p>{{ sk.desc }}</p>
                        </div>
                      </button>
                      <div v-if="!filteredSkills.length" class="cag-mention-empty">没有匹配的技能</div>
                    </div>

                    <div v-if="activePopover === 'skills'" class="ags-skill-footer">
                      <button type="button" class="ags-skill-foot-btn" @click="openCreateSkill">
                        <IconPlus :size="15" /><span>新建技能</span><IconChevronRight :size="14" class="ags-row-check" />
                      </button>
                      <button type="button" class="ags-skill-foot-btn" @click="closePopovers(); skillManagerOpen = true">
                        <IconListDetails :size="15" /><span>管理技能</span>
                      </button>
                    </div>
                  </div>
                </Transition>
              </div>
            </template>

            <!-- ═══ B. 图片生成直出模式底部参数胶囊（对标截图 5） ═══ -->
            <template v-else-if="creationType === 'image'">
              <!-- 图片模型选择 -->
              <div class="ags-anchor">
                <button type="button" class="ags-bar-pill" :class="{ 'is-open': activePopover === 'img-model' }" @click="togglePopover('img-model')">
                  <IconCube :size="15" />
                  <span class="ags-pill-truncate">{{ imageModelLabel }}</span>
                </button>
                <Transition name="canvas-pop">
                  <div v-if="activePopover === 'img-model'" class="ags-anchor-pop ags-pop-mini-list">
                    <div class="ags-pop-caption">图片模型</div>
                    <button type="button" class="ags-model-row" :class="{ 'is-active': !settings.imageModelId }" @click="settings.imageModelId = ''; activePopover = ''">
                      <IconCube :size="15" class="ags-model-ico" /><span class="ags-model-name">模型 · 智能</span><IconCheck v-if="!settings.imageModelId" :size="14" class="ags-row-check" />
                    </button>
                    <button v-for="m in enabledImageModels" :key="m.id" type="button" class="ags-model-row" :class="{ 'is-active': settings.imageModelId === m.id }" @click="settings.imageModelId = m.id; activePopover = ''">
                      <IconCube :size="15" class="ags-model-ico" /><span class="ags-model-name">{{ m.label || m.effective?.model || m.model }}</span><span class="ags-star">✦</span><IconCheck v-if="settings.imageModelId === m.id" :size="14" class="ags-row-check" />
                    </button>
                  </div>
                </Transition>
              </div>

              <!-- 比例 · 清晰度 -->
              <div class="ags-anchor">
                <button type="button" class="ags-bar-pill" :class="{ 'is-open': activePopover === 'img-ratio' }" @click="togglePopover('img-ratio')">
                  <span class="ags-ratio-box is-inline" :style="ratioBoxStyle(settings.ratio)" />
                  <span>{{ imageRatioTierSummary }}</span>
                </button>
                <Transition name="canvas-pop">
                  <div v-if="activePopover === 'img-ratio'" class="ags-anchor-pop ags-pop-ratio">
                    <div class="ags-param-label">比例</div>
                    <div class="ags-ratio-grid">
                      <button v-for="r in STUDIO_RATIO_OPTIONS" :key="r" type="button" class="ags-ratio-tile" :class="{ 'is-active': (settings.ratio || 'auto') === r }" @click="setImageRatio(r)">
                        <span class="ags-ratio-ico">
                          <IconFocus2 v-if="r === 'auto'" :size="14" />
                          <span v-else class="ags-ratio-box" :style="ratioBoxStyle(r)" />
                        </span>
                        <span>{{ r === 'auto' ? '智能' : r }}</span>
                      </button>
                    </div>
                    <div class="ags-param-label">清晰度{{ !settings.ratio || settings.ratio === 'auto' ? '（选具体比例后生效）' : '' }}</div>
                    <div class="ags-seg-bar">
                      <button type="button" :class="{ 'is-active': (settings.tier || 'auto') === 'auto' }" @click="setImageTier('auto')">智能</button>
                      <button type="button" :class="{ 'is-active': settings.tier === '1k' }" @click="setImageTier('1k')">1K</button>
                      <button type="button" :class="{ 'is-active': settings.tier === '2k' }" @click="setImageTier('2k')">2K <span class="ags-star">✦</span></button>
                      <button type="button" :class="{ 'is-active': settings.tier === '4k' }" @click="setImageTier('4k')">4K <span class="ags-star">✦</span></button>
                    </div>
                  </div>
                </Transition>
              </div>

              <!-- 出图张数 -->
              <div class="ags-anchor">
                <button type="button" class="ags-bar-pill" :class="{ 'is-open': activePopover === 'img-count' }" @click="togglePopover('img-count')">
                  <IconStack2 :size="15" />
                  <span>{{ settings.imageCount || 1 }}张</span>
                </button>
                <Transition name="canvas-pop">
                  <div v-if="activePopover === 'img-count'" class="ags-anchor-pop ags-pop-compact">
                    <button v-for="cnt in [1, 2, 3, 4]" :key="cnt" type="button" class="ags-menu-row" :class="{ 'is-active': (settings.imageCount || 1) === cnt }" @click="settings.imageCount = cnt; activePopover = ''">
                      <span>{{ cnt }} 张</span><IconCheck v-if="(settings.imageCount || 1) === cnt" :size="14" class="ags-row-check" />
                    </button>
                  </div>
                </Transition>
              </div>
            </template>

            <!-- ═══ C. 视频生成直出模式底部参数胶囊（对标截图 6） ═══ -->
            <template v-else>
              <!-- 视频模型 -->
              <div class="ags-anchor">
                <button type="button" class="ags-bar-pill" :class="{ 'is-open': activePopover === 'vid-model' }" @click="togglePopover('vid-model')">
                  <IconCube :size="15" />
                  <span class="ags-pill-truncate">{{ videoModelLabel }}</span>
                  <span class="ags-star">✦</span>
                </button>
                <Transition name="canvas-pop">
                  <div v-if="activePopover === 'vid-model'" class="ags-anchor-pop ags-pop-mini-list">
                    <div class="ags-pop-caption">视频模型</div>
                    <button type="button" class="ags-model-row" :class="{ 'is-active': !settings.videoModelId }" @click="settings.videoModelId = ''; activePopover = ''">
                      <IconCube :size="15" class="ags-model-ico" /><span class="ags-model-name">模型 · 智能</span><IconCheck v-if="!settings.videoModelId" :size="14" class="ags-row-check" />
                    </button>
                    <button v-for="m in enabledVideoModels" :key="m.id" type="button" class="ags-model-row" :class="{ 'is-active': settings.videoModelId === m.id }" @click="settings.videoModelId = m.id; activePopover = ''">
                      <IconCube :size="15" class="ags-model-ico" /><span class="ags-model-name">{{ m.label || m.effective?.model || m.model }}</span><span class="ags-star">✦</span><IconCheck v-if="settings.videoModelId === m.id" :size="14" class="ags-row-check" />
                    </button>
                  </div>
                </Transition>
              </div>

              <!-- 全能参考 / 首帧参考 -->
              <div class="ags-anchor">
                <button type="button" class="ags-bar-pill" :class="{ 'is-open': activePopover === 'vid-ref' }" @click="togglePopover('vid-ref')">
                  <IconSparkles :size="15" />
                  <span>{{ settings.videoRefMode === 'first' ? '首帧参考' : '全能参考' }}</span>
                </button>
                <Transition name="canvas-pop">
                  <div v-if="activePopover === 'vid-ref'" class="ags-anchor-pop ags-pop-compact">
                    <button type="button" class="ags-menu-row" :class="{ 'is-active': (settings.videoRefMode || 'all') === 'all' }" @click="settings.videoRefMode = 'all'; activePopover = ''">
                      <span>全能参考</span><IconCheck v-if="(settings.videoRefMode || 'all') === 'all'" :size="14" class="ags-row-check" />
                    </button>
                    <button type="button" class="ags-menu-row" :class="{ 'is-active': settings.videoRefMode === 'first' }" @click="settings.videoRefMode = 'first'; activePopover = ''">
                      <span>首帧参考</span><IconCheck v-if="settings.videoRefMode === 'first'" :size="14" class="ags-row-check" />
                    </button>
                  </div>
                </Transition>
              </div>

              <!-- 比例（独立选择器） -->
              <div class="ags-anchor">
                <button type="button" class="ags-bar-pill" :class="{ 'is-open': activePopover === 'vid-ratio' }" @click="togglePopover('vid-ratio')">
                  <span class="ags-ratio-box is-inline" :style="ratioBoxStyle(settings.videoRatio)" />
                  <span>{{ videoRatioDisplay }}</span>
                </button>
                <Transition name="canvas-pop">
                  <div v-if="activePopover === 'vid-ratio'" class="ags-anchor-pop ags-pop-ratio">
                    <div class="ags-param-label">比例（{{ videoSpec.label }} · {{ videoSpec.ratios.length }} 种）</div>
                    <div class="ags-ratio-grid">
                      <button v-for="r in videoRatioOptions" :key="r" type="button" class="ags-ratio-tile" :class="{ 'is-active': (settings.videoRatio || 'auto') === r }" @click="setVideoRatio(r); activePopover = ''">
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

              <!-- 清晰度（独立选择器） -->
              <div class="ags-anchor">
                <button type="button" class="ags-bar-pill" :class="{ 'is-open': activePopover === 'vid-quality' }" @click="togglePopover('vid-quality')">
                  <span>{{ videoQualityDisplay }}</span>
                  <span v-if="videoQualityIsPremium" class="ags-star">✦</span>
                </button>
                <Transition name="canvas-pop">
                  <div v-if="activePopover === 'vid-quality'" class="ags-anchor-pop ags-pop-compact">
                    <div class="ags-pop-caption">清晰度</div>
                    <button type="button" class="ags-menu-row" :class="{ 'is-active': (settings.videoQuality || 'auto') === 'auto' }" @click="setVideoQuality('auto'); activePopover = ''">
                      <span>智能（{{ VIDEO_RESOLUTION_META[videoSpec.defaultResolution]?.label || '720P' }}）</span>
                      <IconCheck v-if="(settings.videoQuality || 'auto') === 'auto'" :size="14" class="ags-row-check" />
                    </button>
                    <button v-for="opt in videoResolutionOptions" :key="opt.value" type="button" class="ags-menu-row" :class="{ 'is-active': settings.videoQuality === opt.value }" @click="setVideoQuality(opt.value); activePopover = ''">
                      <span>{{ opt.label }} <span v-if="opt.premium" class="ags-star">✦</span></span>
                      <IconCheck v-if="settings.videoQuality === opt.value" :size="14" class="ags-row-check" />
                    </button>
                  </div>
                </Transition>
              </div>

              <!-- 数量 -->
              <div class="ags-anchor">
                <button type="button" class="ags-bar-pill" :class="{ 'is-open': activePopover === 'vid-count' }" @click="togglePopover('vid-count')">
                  <IconStack2 :size="15" />
                  <span>{{ settings.videoCount || 1 }}个</span>
                </button>
                <Transition name="canvas-pop">
                  <div v-if="activePopover === 'vid-count'" class="ags-anchor-pop ags-pop-compact">
                    <button v-for="cnt in [1, 2]" :key="cnt" type="button" class="ags-menu-row" :class="{ 'is-active': (settings.videoCount || 1) === cnt }" @click="settings.videoCount = cnt; activePopover = ''">
                      <span>{{ cnt }} 个</span><IconCheck v-if="(settings.videoCount || 1) === cnt" :size="14" class="ags-row-check" />
                    </button>
                  </div>
                </Transition>
              </div>

              <!-- 时长 -->
              <div class="ags-anchor">
                <button type="button" class="ags-bar-pill" :class="{ 'is-open': activePopover === 'vid-duration' }" @click="togglePopover('vid-duration')">
                  <IconClock :size="15" />
                  <span>{{ settings.videoSeconds || '8' }}s</span>
                </button>
                <Transition name="canvas-pop">
                  <div v-if="activePopover === 'vid-duration'" class="ags-anchor-pop ags-pop-compact">
                    <button v-for="sec in videoDurationOptions" :key="sec" type="button" class="ags-menu-row" :class="{ 'is-active': String(settings.videoSeconds || '8') === sec }" @click="settings.videoSeconds = sec; activePopover = ''">
                      <span>{{ sec }}s</span><IconCheck v-if="String(settings.videoSeconds || '8') === sec" :size="14" class="ags-row-check" />
                    </button>
                  </div>
                </Transition>
              </div>
            </template>

            <!-- 通用 @ 添加主体按钮（与截图 1/2 保持一致的简洁 @ 图标） -->
            <div class="ags-anchor">
              <ElTooltip content="添加主体参考（本对话作品 / AI 资产库 / 短剧资产）">
                <button
                  type="button"
                  class="ags-bar-pill is-icon"
                  :class="{ 'is-open': activePopover === 'mention' }"
                  aria-label="添加主体"
                  @mousedown.prevent
                  @click="togglePopover('mention')"
                >
                  <IconAt :size="16" />
                </button>
              </ElTooltip>

              <Transition name="canvas-pop">
                <div v-if="activePopover === 'mention'" class="ags-anchor-pop ags-pop-mention">
                  <div class="cag-mention-tabs">
                    <button type="button" :class="{ 'is-active': mentionTab === 'generated' }" @mousedown.prevent @click="openMentionTab('generated')">本对话 ({{ sessionGeneratedImages.length }})</button>
                    <button type="button" :class="{ 'is-active': mentionTab === 'library' }" @mousedown.prevent @click="openMentionTab('library')">资产库</button>
                    <button type="button" :class="{ 'is-active': mentionTab === 'drama' }" @mousedown.prevent @click="openMentionTab('drama')">短剧主体</button>
                    <el-select
                      v-if="mentionTab === 'drama' && dramaProjects.length"
                      :model-value="selectedDramaId"
                      class="canvas-select is-bare cag-mention-drama-select"
                      popper-class="canvas-popper"
                      size="small"
                      @update:model-value="emit('update:selectedDramaId', $event)"
                    >
                      <el-option v-for="p in dramaProjects" :key="p.id" :value="p.id" :label="p.title" />
                    </el-select>
                  </div>
                  <ul v-if="mentionCandidates.length" class="cag-mention-list">
                    <li v-for="(c, idx) in mentionCandidates" :key="c.key">
                      <button
                        type="button"
                        class="cag-mention-item"
                        :class="{ 'is-highlighted': idx === mentionHighlight }"
                        @mousedown.prevent
                        @mouseenter="mentionHighlight = idx"
                        @click="onPickMentionCandidate(c)"
                      >
                        <img v-if="c.thumbUrl" :src="c.thumbUrl" alt="" loading="lazy" />
                        <span v-else class="cag-plan-node-icon" data-type="image"><IconPhoto :size="15" /></span>
                        <span class="cag-mention-item-info"><strong>{{ c.label }}</strong><span>{{ c.subtitle }}</span></span>
                      </button>
                    </li>
                  </ul>
                  <div v-else class="cag-mention-empty">没有匹配的主体或资产</div>
                </div>
              </Transition>
            </div>
          </div>

          <div class="ags-bar-right">
            <ElTooltip v-if="creationType === 'agent'" :content="visionEnabled ? '识图已开启：自动让 Agent 审视参考图' : '识图已关闭：仅发文本以省 Token'">
              <button
                type="button"
                class="ags-bar-pill is-icon"
                :class="{ 'is-accent-soft': visionEnabled }"
                :aria-pressed="visionEnabled"
                aria-label="识图开关"
                @click="emit('toggle-vision')"
              >
                <component :is="visionEnabled ? IconEye : IconEyeOff" :size="15" />
              </button>
            </ElTooltip>

            <el-select
              v-if="creationType === 'agent'"
              :model-value="mode"
              class="canvas-select is-bare ags-mode-select"
              popper-class="canvas-popper"
              size="small"
              aria-label="生成执行策略"
              @update:model-value="emit('update:mode', $event)"
            >
              <el-option value="confirm" label="确认模式" />
              <el-option value="auto" label="自动模式" />
            </el-select>

            <button v-if="streaming && creationType === 'agent'" type="button" class="cag-submit-circle is-stop" aria-label="停止" @click="emit('stop')">
              <IconPlayerStopFilled :size="14" />
            </button>
            <button v-else-if="needModelConfig" type="button" class="cag-config-pill" @click="openSettings('models', needModelKind)">
              <IconSettings :size="13" />配置模型
            </button>
            <button v-else type="submit" class="cag-submit-circle" :disabled="!canSubmit" aria-label="发送">
              <IconArrowUp :size="17" />
            </button>
          </div>
        </div>
      </div>
    </form>

    <!-- 参考图悬停大图预览浮窗 -->
    <Teleport to="body">
      <Transition name="canvas-pop">
        <div v-if="hoveredRefPreview" class="ags-stack-preview-pop" :style="hoveredRefPreview.style" role="tooltip">
          <img :src="hoveredRefPreview.url" :alt="hoveredRefPreview.label" draggable="false" />
          <div class="ags-stack-preview-label">
            <span>图{{ hoveredRefPreview.index }} · {{ hoveredRefPreview.label }}</span>
            <em>点击插入标签</em>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- 新建 / 编辑自定义技能弹窗 -->
    <AppDialog v-model="skillEditorOpen" :title="editingSkillId ? '编辑技能' : '新建技能'" :width="500">
      <div class="ags-skill-form">
        <label>
          <span>技能名称</span>
          <input v-model="skillDraft.title" type="text" maxlength="40" placeholder="例如：国风古建筑分镜导演" />
        </label>
        <label>
          <span>简短说明</span>
          <input v-model="skillDraft.desc" type="text" maxlength="120" placeholder="一句话说明这个技能会输出什么效果" />
        </label>
        <label>
          <span>技能执行指令（选中后自动发给 Agent）</span>
          <textarea v-model="skillDraft.prompt" rows="5" placeholder="描述角色定位、工作流步骤、固定风格与输出格式…" />
        </label>
        <div class="ags-skill-form-foot">
          <el-button @click="skillEditorOpen = false">取消</el-button>
          <el-button type="primary" @click="saveSkillDraft">保存技能</el-button>
        </div>
      </div>
    </AppDialog>

    <!-- 管理技能弹窗 -->
    <AppDialog v-model="skillManagerOpen" title="管理技能" :width="560">
      <div class="ags-skill-mgr">
        <div class="ags-skill-mgr-head">
          <span>我的自定义技能（{{ customSkills.length }}）</span>
          <el-button type="primary" size="small" @click="skillManagerOpen = false; openCreateSkill()">
            <IconPlus :size="14" />新建技能
          </el-button>
        </div>
        <div v-if="customSkills.length" class="ags-skill-mgr-list">
          <div v-for="sk in customSkills" :key="sk.id" class="ags-skill-mgr-item">
            <div class="ags-skill-mgr-info">
              <strong>{{ sk.title }}</strong>
              <p>{{ sk.desc }}</p>
            </div>
            <div class="ags-skill-mgr-ops">
              <button type="button" class="cag-icon-btn" title="编辑" @click="openEditSkill(sk)"><IconEdit :size="14" /></button>
              <button type="button" class="cag-icon-btn is-danger" title="删除" @click="deleteCustomSkill(sk.id)"><IconTrash :size="14" /></button>
            </div>
          </div>
        </div>
        <p v-else class="ags-skill-mgr-empty">还没有自定义技能，点右上角「新建技能」可沉淀自己的常用提示词工作流。</p>

        <div class="ags-skill-mgr-head" style="margin-top: 12px;">
          <span>内置技能（{{ BUILTIN_STUDIO_SKILLS.length }}）</span>
        </div>
        <div class="ags-skill-mgr-list">
          <div v-for="sk in BUILTIN_STUDIO_SKILLS" :key="sk.id" class="ags-skill-mgr-item">
            <div class="ags-skill-mgr-info">
              <strong>{{ sk.title }} <em v-if="sk.official" class="ags-skill-badge">官方</em></strong>
              <p>{{ sk.desc }}</p>
            </div>
            <button type="button" class="ags-action-btn" @click="skillManagerOpen = false; onPickSkillItem(sk)">使用</button>
          </div>
        </div>
      </div>
    </AppDialog>
  </div>
</template>
