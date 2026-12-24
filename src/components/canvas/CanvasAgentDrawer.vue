<script setup>
// 无限画布「Agent 创作模式」右侧抽屉：
// - 全面对齐画布原生组件体系：TipTap 内联原子引用标签（CanvasAgentPromptEditor + CanvasAgentMentionChip）、
//   .canvas-ref-dock 参考素材缩略图托盘、StudioSegmented 分段滑块与 ElSelect(canvas-select is-bare)
// - 点击上方缩略图或输入 @ 选择画布节点/AI 资产库/短剧资产，均以「缩略图 + 短标签」原子胶囊插入编辑器（退格整体删除、悬停预览大图）
import { ref, shallowRef, computed, watch, nextTick, onBeforeUnmount } from 'vue'
import { ElMessage, ElTooltip } from 'element-plus'
import {
  IconSparkles, IconPlus, IconTrash, IconBook2, IconStack2, IconWand, IconX, IconAt, IconEye,
  IconEyeOff, IconArrowUp, IconPlayerStopFilled, IconLoader2, IconSettings,
  IconTypography, IconPhoto, IconPhotoPlus, IconMovie, IconNotebook,
  IconAlignLeft, IconChevronRight,
} from '@tabler/icons-vue'
import CanvasAgentPlanCard from './CanvasAgentPlanCard.vue'
import CanvasAgentChoiceCard from './CanvasAgentChoiceCard.vue'
import CanvasAgentPromptEditor from './CanvasAgentPromptEditor.vue'
import {
  getAgentState, saveAgentMemory, createAgentSession,
  deleteAgentSession, listAgentMessages, saveAgentChoiceState,
  compactAgentSession, saveAgentSessionSummary, extractAgentMemory,
  listDramaProjects, loadDramaProjectDetail,
  extractDramaImageRef, formatStyleBibleToMemory, createRafBatcher, streamAgentChat,
  buildCanvasContext, buildCanvasGraphSnapshot, computeViewportFlowRect,
  buildNodeAgentRef, extractNodeSnippet, planHasPaidGeneration, renderSafeAgentMarkdown,
} from '../../state/canvas-agent.js'
import { currentResult, videoResultsOf, imageUrl, uploadAsset, readFileAsDataUrl } from '../../state/canvas.js'
import { aiAssets, loadAiAssets, categoryLabel } from '../../state/ai-assets.js'
import { readAiConfig, aiConfigured } from '../../state/ai-config.js'
import { listEnabledModels, modelConfigRevision } from '../../state/model-config.js'
import { openSettings } from '../../state/ui.js'

const WIDTH_KEY = 'workbench-canvas-agent-width'
const VISION_KEY = 'workbench-canvas-agent-vision'
const MIN_WIDTH = 320
const MAX_WIDTH = 560
const DEFAULT_WIDTH = 380
const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp']

const props = defineProps({
  open: { type: Boolean, default: false },
  canvasId: { type: String, default: '' },
  nodes: { type: Array, default: () => [] },
  edges: { type: Array, default: () => [] },
  selectedNodes: { type: Array, default: () => [] },
  viewport: { type: Object, default: () => ({ x: 0, y: 0, zoom: 1 }) },
  runs: { type: Object, default: () => ({}) },
  focusRequest: { type: Object, default: null },
  getBoardSize: { type: Function, default: null },
})

const emit = defineEmits(['close', 'apply-plan', 'run-placed', 'focus-node', 'streaming-change'])

const drawerRef = ref(null)
const listRef = ref(null)
const editorRef = ref(null)
const fileInputRef = ref(null)

function readInitialWidth() {
  try {
    const raw = Number(localStorage.getItem(WIDTH_KEY))
    if (Number.isFinite(raw) && raw >= MIN_WIDTH && raw <= MAX_WIDTH) return Math.round(raw)
  } catch {}
  return DEFAULT_WIDTH
}

const drawerWidth = ref(readInitialWidth())
const isResizing = ref(false)
let activeDragWidth = drawerWidth.value

function startResize(event) {
  if (event.button !== 0 && event.pointerType === 'mouse') return
  event.preventDefault()
  isResizing.value = true
  const startX = event.clientX
  const startW = activeDragWidth
  const el = drawerRef.value
  const parentEl = el?.parentElement

  const onMove = e => {
    const delta = startX - e.clientX
    const next = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(startW + delta)))
    activeDragWidth = next
    el?.style.setProperty('--agent-drawer-w', `${next}px`)
    parentEl?.style.setProperty('--agent-drawer-w', `${next}px`)
  }
  const onUp = () => {
    isResizing.value = false
    drawerWidth.value = activeDragWidth
    try { localStorage.setItem(WIDTH_KEY, String(activeDragWidth)) } catch {}
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onUp)
}

// ───── 模型配置响应态 ─────
const chatConfig = computed(() => (modelConfigRevision.value, readAiConfig()))
const chatConfigured = computed(() => aiConfigured(chatConfig.value))
const enabledImageModels = computed(() => (modelConfigRevision.value, listEnabledModels('image')))
const enabledVideoModels = computed(() => (modelConfigRevision.value, listEnabledModels('video')))
const imageConfigured = computed(() => enabledImageModels.value.length > 0)
const videoConfigured = computed(() => enabledVideoModels.value.length > 0)

// ───── 会话、消息与画风记忆状态 ─────
const sessions = ref([])
const activeSessionId = ref('')
const messages = ref([])
const memory = ref('')
const memoryAssets = ref([])
const memoryPalette = ref([])
const memoryDraft = ref('')
const memoryAssetsDraft = ref([])
const memoryPaletteDraft = ref([])
const memoryOpen = ref(false)
const savingMemory = ref(false)
const extractingMemory = ref(false)
const memoryExtractChanges = ref([])
const importDramaId = ref('')
const memoryFileInputRef = ref(null)
const newSwatchHex = ref('#C83E2B')
const newSwatchName = ref('')

// ───── L2 会话压缩与上下文预算状态 ─────
const contextStats = ref(null)
const contextOpen = ref(false)
const summaryDraft = ref('')
const compacting = ref(false)
const savingSummary = ref(false)

const streaming = ref(false)
let streamController = null
let activeBatcher = null
const statusText = ref('')
const noticeText = ref('')
const latestSuggestions = ref([])
const applyingPlanId = ref('')
const inputText = ref('')
const uploadingImages = ref(false)
const draggingFiles = ref(false)
const hoveredRef = ref(null)
const previewStyle = ref({})

const visionEnabled = ref((() => {
  try { return localStorage.getItem(VISION_KEY) !== '0' } catch { return true }
})())

function toggleVision() {
  visionEnabled.value = !visionEnabled.value
  try { localStorage.setItem(VISION_KEY, visionEnabled.value ? '1' : '0') } catch {}
}

// ───── 短剧项目与资产缓存 ─────
const dramaProjects = shallowRef([])
const dramaProjectsLoaded = ref(false)
const selectedDramaProjectId = ref('')
const dramaAssetsByProject = ref({})
const loadingDrama = ref(false)

async function ensureDramaProjects() {
  if (dramaProjectsLoaded.value) return dramaProjects.value
  loadingDrama.value = true
  try {
    const list = await listDramaProjects()
    dramaProjects.value = list
    dramaProjectsLoaded.value = true
    if (!selectedDramaProjectId.value && list[0]?.id) {
      selectedDramaProjectId.value = list[0].id
    }
    return list
  } catch {
    return []
  } finally {
    loadingDrama.value = false
  }
}

async function ensureDramaAssets(projectId) {
  if (!projectId) return null
  if (dramaAssetsByProject.value[projectId]) return dramaAssetsByProject.value[projectId]
  loadingDrama.value = true
  try {
    const detail = await loadDramaProjectDetail(projectId)
    const entry = {
      project: detail.project || null,
      assets: Array.isArray(detail.assets) ? detail.assets : [],
    }
    dramaAssetsByProject.value = { ...dramaAssetsByProject.value, [projectId]: entry }
    return entry
  } catch (error) {
    ElMessage.error('读取短剧项目失败：' + error.message)
    return null
  } finally {
    loadingDrama.value = false
  }
}

// ───── 加载画布 Agent 状态 ─────
let loadedForCanvas = ''
async function loadStateForCanvas(canvasId) {
  if (!canvasId) return
  stopStream()
  loadedForCanvas = canvasId
  noticeText.value = ''
  latestSuggestions.value = []
  try {
    const state = await getAgentState(canvasId)
    if (loadedForCanvas !== canvasId) return
    memory.value = state.memory || ''
    memoryAssets.value = Array.isArray(state.memoryAssets) ? state.memoryAssets : []
    memoryPalette.value = Array.isArray(state.memoryPalette) ? state.memoryPalette : []
    memoryDraft.value = memory.value
    memoryAssetsDraft.value = memoryAssets.value.map(a => ({ ...a }))
    memoryPaletteDraft.value = memoryPalette.value.map(c => ({ ...c }))
    sessions.value = Array.isArray(state.sessions) ? state.sessions : []
    activeSessionId.value = state.activeSessionId || sessions.value[0]?.id || ''
    messages.value = Array.isArray(state.messages) ? state.messages : []
    contextStats.value = state.contextStats || null
    summaryDraft.value = state.contextStats?.summary || ''
    scrollToBottom(false)
  } catch (error) {
    ElMessage.error('读取 Agent 对话状态失败：' + error.message)
  }
}

watch(() => [props.canvasId, props.open], ([cid, isOpen]) => {
  if (isOpen && cid && loadedForCanvas !== cid) {
    loadStateForCanvas(cid)
  }
  if (isOpen) {
    nextTick(() => {
      drawerRef.value?.style.setProperty('--agent-drawer-w', `${drawerWidth.value}px`)
      drawerRef.value?.parentElement?.style.setProperty('--agent-drawer-w', `${drawerWidth.value}px`)
    })
  } else {
    hoveredRef.value = null
    drawerRef.value?.parentElement?.style.removeProperty('--agent-drawer-w')
  }
}, { immediate: true })

async function switchSession(sessionId) {
  if (!sessionId || sessionId === activeSessionId.value || !props.canvasId) return
  stopStream()
  activeSessionId.value = sessionId
  latestSuggestions.value = []
  try {
    const res = await listAgentMessages(props.canvasId, sessionId)
    messages.value = Array.isArray(res.items) ? res.items : []
    contextStats.value = res.contextStats || null
    summaryDraft.value = res.contextStats?.summary || ''
    scrollToBottom(false)
  } catch (error) {
    ElMessage.error('切换对话失败：' + error.message)
  }
}

async function onNewSession() {
  if (!props.canvasId) return
  stopStream()
  try {
    const created = await createAgentSession(props.canvasId, { title: '新对话', mode: 'auto' })
    sessions.value = [created, ...sessions.value.filter(s => s.id !== created.id)]
    activeSessionId.value = created.id
    messages.value = []
    latestSuggestions.value = []
    contextStats.value = { totalMessages: 0, compactedCount: 0, activeCount: 0, activeChars: 0, summaryChars: 0, estimatedTokens: 0, highWaterCount: 14, highWaterChars: 10000, usagePercent: 0, nearThreshold: false, summary: '', compactedAt: 0 }
    summaryDraft.value = ''
    editorRef.value?.focus()
  } catch (error) {
    ElMessage.error('新建对话失败：' + error.message)
  }
}

async function onDeleteSession() {
  if (!props.canvasId || !activeSessionId.value) return
  stopStream()
  const targetId = activeSessionId.value
  try {
    await deleteAgentSession(props.canvasId, targetId)
    sessions.value = sessions.value.filter(s => s.id !== targetId)
    const next = sessions.value[0] || null
    activeSessionId.value = next?.id || ''
    messages.value = []
    latestSuggestions.value = []
    contextStats.value = null
    summaryDraft.value = ''
    if (next) {
      const res = await listAgentMessages(props.canvasId, next.id)
      messages.value = Array.isArray(res.items) ? res.items : []
      contextStats.value = res.contextStats || null
      summaryDraft.value = res.contextStats?.summary || ''
      scrollToBottom(false)
    }
  } catch (error) {
    ElMessage.error('删除对话失败：' + error.message)
  }
}

// ───── 画风记忆（Memory） & 会话压缩（Compaction） ─────
function toggleMemoryPanel() {
  memoryOpen.value = !memoryOpen.value
  if (memoryOpen.value) {
    contextOpen.value = false
    memoryDraft.value = memory.value
    memoryAssetsDraft.value = memoryAssets.value.map(a => ({ ...a }))
    memoryPaletteDraft.value = memoryPalette.value.map(c => ({ ...c }))
    memoryExtractChanges.value = []
    ensureDramaProjects()
  }
}

async function onUploadMemoryAsset(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  if (memoryAssetsDraft.value.length >= 3) {
    ElMessage.info('视觉画风记忆最多绑定 3 张参考图')
    return
  }
  if (!IMAGE_MIMES.includes(file.type)) return ElMessage.warning('请选择 PNG、JPG 或 WebP 图片')
  if (file.size > 10 * 1024 * 1024) return ElMessage.warning('图片不能超过 10MB')
  try {
    const { name } = await uploadAsset(await readFileAsDataUrl(file))
    const label = (file.name || '').replace(/\.[^.]+$/, '').slice(0, 20) || `画风参考${memoryAssetsDraft.value.length + 1}`
    memoryAssetsDraft.value = [...memoryAssetsDraft.value, { source: 'asset', ref: name, name: label, role: 'style' }]
  } catch (error) {
    ElMessage.error('上传风格参考图失败：' + error.message)
  }
}

function bindSelectedImageToMemory() {
  if (memoryAssetsDraft.value.length >= 3) {
    ElMessage.info('视觉画风记忆最多绑定 3 张参考图')
    return
  }
  const picked = props.selectedNodes.find(n => n.type === 'image' && currentResult(n.data || {}))
  if (!picked) {
    ElMessage.info('请先在画布中选中一张已有图片的图片卡')
    return
  }
  const res = currentResult(picked.data || {})
  if (memoryAssetsDraft.value.some(a => a.source === res.source && a.ref === res.ref)) {
    ElMessage.info('该参考图已在画风记忆中')
    return
  }
  const label = conciseNodeChipName(picked, memoryAssetsDraft.value.length + 1)
  memoryAssetsDraft.value = [...memoryAssetsDraft.value, { source: res.source, ref: res.ref, name: label, role: 'style' }]
}

function cycleMemoryAssetRole(idx) {
  const order = ['style', 'character', 'scene']
  const cur = memoryAssetsDraft.value[idx]
  if (!cur) return
  const nextRole = order[(order.indexOf(cur.role || 'style') + 1) % order.length]
  memoryAssetsDraft.value = memoryAssetsDraft.value.map((a, i) => (i === idx ? { ...a, role: nextRole } : a))
}

function removeMemoryAsset(idx) {
  memoryAssetsDraft.value = memoryAssetsDraft.value.filter((_, i) => i !== idx)
}

function addPaletteSwatch() {
  if (memoryPaletteDraft.value.length >= 6) {
    ElMessage.info('主色板最多锁定 6 个颜色')
    return
  }
  const hex = String(newSwatchHex.value || '').trim().toUpperCase()
  if (!/^#[0-9A-F]{6}$/.test(hex)) return
  if (memoryPaletteDraft.value.some(c => c.hex === hex)) return
  const name = newSwatchName.value.trim().slice(0, 12)
  memoryPaletteDraft.value = [...memoryPaletteDraft.value, { hex, ...(name ? { name } : {}) }]
  newSwatchName.value = ''
}

function removePaletteSwatch(idx) {
  memoryPaletteDraft.value = memoryPaletteDraft.value.filter((_, i) => i !== idx)
}

function toggleContextPanel() {
  contextOpen.value = !contextOpen.value
  if (contextOpen.value) {
    memoryOpen.value = false
    summaryDraft.value = contextStats.value?.summary || ''
  }
}

function formatTokenShort(tokens) {
  const n = Number(tokens) || 0
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

async function onCompactSession() {
  if (!props.canvasId || !activeSessionId.value || compacting.value || streaming.value) return
  if (!chatConfigured.value) {
    ElMessage.warning('请先在“设置 → 模型配置”里启用一个语言模型')
    openSettings('models', 'chat')
    return
  }
  compacting.value = true
  try {
    const res = await compactAgentSession(props.canvasId, activeSessionId.value, {
      config: chatConfig.value,
      keepRecent: 4,
    })
    if (res?.contextStats) {
      contextStats.value = res.contextStats
      summaryDraft.value = res.contextStats.summary || ''
    }
    if (res?.session) {
      sessions.value = sessions.value.map(s => (s.id === res.session.id ? res.session : s))
    }
    if (res?.compacted) {
      ElMessage.success(`已将 ${res.compactedAdded} 条早期对话压缩为锚定记忆，保留最近原文`)
    } else {
      ElMessage.info('当前未压缩消息较少，暂无需压缩')
    }
  } catch (error) {
    ElMessage.error(error.message || '压缩对话失败')
  } finally {
    compacting.value = false
  }
}

async function onSaveSummary(reset = false) {
  if (!props.canvasId || !activeSessionId.value || savingSummary.value) return
  savingSummary.value = true
  try {
    const res = await saveAgentSessionSummary(
      props.canvasId,
      activeSessionId.value,
      reset ? { reset: true } : { summary: summaryDraft.value },
    )
    if (res?.contextStats) {
      contextStats.value = res.contextStats
      summaryDraft.value = res.contextStats.summary || ''
    }
    if (res?.session) {
      sessions.value = sessions.value.map(s => (s.id === res.session.id ? res.session : s))
    }
    ElMessage.success(reset ? '已清空本会话压缩摘要' : '会话压缩记忆已更新')
  } catch (error) {
    ElMessage.error('保存摘要失败：' + error.message)
  } finally {
    savingSummary.value = false
  }
}

async function onExtractMemoryFromSession() {
  if (!props.canvasId || !activeSessionId.value || extractingMemory.value || streaming.value) return
  if (!chatConfigured.value) {
    ElMessage.warning('请先在“设置 → 模型配置”里启用一个语言模型')
    openSettings('models', 'chat')
    return
  }
  extractingMemory.value = true
  try {
    const res = await extractAgentMemory(props.canvasId, activeSessionId.value, {
      config: chatConfig.value,
    })
    contextOpen.value = false
    memoryOpen.value = true
    ensureDramaProjects()
    memoryDraft.value = res?.mergedMemory || memory.value
    memoryExtractChanges.value = Array.isArray(res?.changes) ? res.changes : []
    if (memoryExtractChanges.value.length) {
      ElMessage.success('已从本对话提炼画风记忆并完成冲突合并，请核对后点“保存记忆”')
    } else {
      ElMessage.info('本对话暂未识别到新的长期画风设定')
    }
  } catch (error) {
    ElMessage.error(error.message || '提炼画风记忆失败')
  } finally {
    extractingMemory.value = false
  }
}

async function onImportDramaStyle(projectId) {
  importDramaId.value = ''
  if (!projectId) return
  const detail = await ensureDramaAssets(projectId)
  if (!detail?.project) return
  const text = formatStyleBibleToMemory(detail.project, detail.assets)
  if (!text) {
    ElMessage.info('该短剧项目尚未填写画风圣经（style_bible）')
    return
  }
  memoryDraft.value = memoryDraft.value.trim()
    ? `${memoryDraft.value.trim()}\n\n${text}`
    : text
  ElMessage.success(`已导入「${detail.project.title}」画风设定，点“保存记忆”生效`)
}

async function onSaveMemory() {
  if (!props.canvasId || savingMemory.value) return
  savingMemory.value = true
  try {
    const res = await saveAgentMemory(props.canvasId, memoryDraft.value, {
      assets: memoryAssetsDraft.value,
      palette: memoryPaletteDraft.value,
    })
    memory.value = res.memory || ''
    memoryAssets.value = Array.isArray(res.memoryAssets) ? res.memoryAssets : []
    memoryPalette.value = Array.isArray(res.memoryPalette) ? res.memoryPalette : []
    memoryDraft.value = memory.value
    memoryAssetsDraft.value = memoryAssets.value.map(a => ({ ...a }))
    memoryPaletteDraft.value = memoryPalette.value.map(c => ({ ...c }))
    memoryExtractChanges.value = []
    memoryOpen.value = false
    ElMessage.success((memory.value || memoryAssets.value.length || memoryPalette.value.length) ? '视觉画风记忆已保存，本画布所有对话将自动遵循' : '已清空画风记忆')
  } catch (error) {
    ElMessage.error('保存画风记忆失败：' + error.message)
  } finally {
    savingMemory.value = false
  }
}

// ───── 选区自动挂载 + 本地图片上传/粘贴/拖入 + @ 内联标签名称规范 ─────
// 对齐画布 CanvasPage.vue referenceOptions 命名规范：
// 用户手动命名的卡片或资产用其名称（如「项云峰」），未命名的画布图片卡按顺序简称「图1」「图2」，绝不把整段长提示词塞进标签！
function conciseNodeChipName(node, fallbackIndex = 1) {
  const custom = typeof node?.data?.label === 'string' ? node.data.label.trim() : ''
  if (custom) return custom.slice(0, 24)
  if (node?.type === 'image') {
    const res = currentResult(node.data || {})
    if (res?.name) return res.name.replace(/\.[^.]+$/, '').slice(0, 24)
    return `图${fallbackIndex}`
  }
  if (node?.type === 'note') return (node.data?.title || '').trim().slice(0, 24) || `笔记${fallbackIndex}`
  if (node?.type === 'video') return `视频${fallbackIndex}`
  return `文本${fallbackIndex}`
}

const dismissedSelectedIds = ref(new Set())
const manualRefs = ref([])

const refKeyOf = r => `${r.kind}:${r.nodeId || r.imageRef?.ref || r.label}`

watch(() => (props.open ? props.selectedNodes.map(n => n.id).join(',') : ''), (now, prev) => {
  if (!props.open) return
  const prevSet = new Set(prev ? prev.split(',').filter(Boolean) : [])
  const nextDismissed = new Set(dismissedSelectedIds.value)
  for (const id of now ? now.split(',').filter(Boolean) : []) {
    if (!prevSet.has(id)) nextDismissed.delete(id)
  }
  dismissedSelectedIds.value = nextDismissed
})

watch(() => props.focusRequest, req => {
  if (!req?.nodeId) return
  const target = props.nodes.find(n => n.id === req.nodeId)
  if (target) {
    const nextDismissed = new Set(dismissedSelectedIds.value)
    nextDismissed.delete(target.id)
    dismissedSelectedIds.value = nextDismissed
    const base = buildNodeAgentRef(target)
    if (base) {
      const chipName = conciseNodeChipName(target, manualRefs.value.length + 1)
      const incomingMarks = Array.isArray(req.marks) && req.marks.length ? req.marks : null
      const refObj = {
        ...base,
        label: chipName,
        ...(incomingMarks ? { marks: incomingMarks } : {}),
      }
      const existingIdx = manualRefs.value.findIndex(r => r.kind === 'node' && r.nodeId === target.id)
      if (existingIdx >= 0) {
        const nextList = [...manualRefs.value]
        nextList[existingIdx] = { ...nextList[existingIdx], ...refObj }
        manualRefs.value = nextList
      } else {
        manualRefs.value = [...manualRefs.value, refObj]
      }
      if (incomingMarks) {
        const circled = ['①', '②', '③', '④', '⑤', '⑥']
        const markLabels = incomingMarks.map(m => circled[m.index - 1] || `#${m.index}`).join('、')
        nextTick(() => {
          editorRef.value?.insertMentionChip({
            refKey: refKeyOf(refObj),
            label: chipName,
            thumbUrl: refObj.thumbUrl || (refObj.imageRef ? imageUrl(refObj.imageRef) : ''),
            nodeType: refObj.type || 'image',
          })
          ElMessage.success(`已带入 ${incomingMarks.length} 处图片标记（${markLabels}），直接说出修改要求即可`)
        })
      }
    }
  }
  editorRef.value?.focus()
}, { immediate: true })

const activeRefs = computed(() => {
  const map = new Map()
  let seq = 1
  for (const n of props.selectedNodes) {
    if (dismissedSelectedIds.value.has(n.id)) continue
    const r = buildNodeAgentRef(n)
    if (r) {
      const label = conciseNodeChipName(n, seq++)
      map.set(refKeyOf(r), { ...r, label, fromSelection: true })
    }
  }
  for (const r of manualRefs.value) {
    const key = refKeyOf(r)
    if (map.has(key)) {
      if (r.marks?.length) map.set(key, { ...map.get(key), marks: r.marks })
    } else {
      map.set(key, { ...r, fromSelection: false })
    }
  }
  return [...map.values()].map((item, idx) => ({ ...item, index: idx + 1 }))
})

const displayedRefs = computed(() => activeRefs.value.slice(0, 8))
const overflowRefCount = computed(() => Math.max(0, activeRefs.value.length - 8))

// 点击上方参考托盘里的任意缩略图（与画布 CanvasPromptInput 完全一致）：在编辑器光标处插入内联原子标签芯片！
function insertTrayRefChip(r) {
  hoveredRef.value = null
  editorRef.value?.insertMentionChip({
    refKey: refKeyOf(r),
    label: r.label || `图${r.index || 1}`,
    thumbUrl: r.thumbUrl || (r.imageRef ? imageUrl(r.imageRef) : ''),
    nodeType: r.type || 'image',
  })
}

function removeActiveRef(r) {
  hoveredRef.value = null
  if (r.kind === 'node' && r.nodeId) {
    const next = new Set(dismissedSelectedIds.value)
    next.add(r.nodeId)
    dismissedSelectedIds.value = next
  }
  const key = refKeyOf(r)
  manualRefs.value = manualRefs.value.filter(item => refKeyOf(item) !== key)
}

async function uploadLocalImages(files) {
  const valid = [...(files || [])].filter(Boolean)
  if (!valid.length || uploadingImages.value) return
  const picked = []
  for (const file of valid) {
    if (!IMAGE_MIMES.includes(file.type)) {
      ElMessage.warning(`${file.name || '图片'} 不是 PNG、JPG 或 WebP 格式`)
      continue
    }
    if (file.size > 10 * 1024 * 1024) {
      ElMessage.warning(`${file.name || '图片'} 超过 10MB 上限`)
      continue
    }
    picked.push(file)
  }
  if (!picked.length) return

  uploadingImages.value = true
  let added = 0
  try {
    for (const file of picked.slice(0, 6)) {
      const dataUrl = await readFileAsDataUrl(file)
      const { name, url } = await uploadAsset(dataUrl)
      const rawBase = (file.name || '').replace(/\.[^.]+$/, '').trim()
      const cleanName = (!rawBase || /^image$|^clipboard|^screenshot/i.test(rawBase))
        ? `图${activeRefs.value.length + added + 1}`
        : rawBase.slice(0, 20)
      const item = {
        kind: 'upload',
        type: 'image',
        label: cleanName,
        snippet: `用户上传的参考图（${file.name || name}）`,
        imageRef: { source: 'asset', ref: name, name: cleanName },
        thumbUrl: url,
      }
      manualRefs.value = [...manualRefs.value, item]
      added++
    }
    if (added > 0) editorRef.value?.focus()
  } catch (error) {
    ElMessage.error('上传参考图失败：' + error.message)
  } finally {
    uploadingImages.value = false
  }
}

function onPickFiles(event) {
  const files = [...(event.target.files || [])]
  event.target.value = ''
  uploadLocalImages(files)
}

function onDrawerDragOver(event) {
  if (![...(event.dataTransfer?.types || [])].includes('Files')) return
  event.preventDefault()
  event.stopPropagation()
  draggingFiles.value = true
}

function onDrawerDragLeave(event) {
  if (event.currentTarget && !event.currentTarget.contains(event.relatedTarget)) {
    draggingFiles.value = false
  }
}

function onDrawerDrop(event) {
  const hasFiles = [...(event.dataTransfer?.types || [])].includes('Files')
  draggingFiles.value = false
  if (!hasFiles) return
  event.preventDefault()
  event.stopPropagation()
  uploadLocalImages([...(event.dataTransfer?.files || [])])
}

function onRefThumbEnter(r, event) {
  const url = r?.thumbUrl || (r?.imageRef ? imageUrl(r.imageRef) : '')
  if (!url) return
  const rect = event.currentTarget?.getBoundingClientRect?.()
  if (!rect) return
  const width = 220
  const left = Math.max(12, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 12))
  previewStyle.value = {
    left: `${left}px`,
    bottom: `${window.innerHeight - rect.top + 8}px`,
    width: `${width}px`,
  }
  hoveredRef.value = { url, name: r.label }
}

function onRefThumbLeave() {
  hoveredRef.value = null
}

// ───── @ 联想三级面板（画布节点 / AI 资产库 / 短剧资产） ─────
const mentionOpen = ref(false)
const mentionTab = ref('node')
const mentionQuery = ref('')
const mentionHighlight = ref(0)

function openMentionPanel(tab = mentionTab.value) {
  mentionTab.value = tab
  mentionOpen.value = true
  mentionHighlight.value = 0
  if (tab === 'library') loadAiAssets().catch(() => {})
  if (tab === 'drama') {
    ensureDramaProjects().then(() => {
      if (selectedDramaProjectId.value) ensureDramaAssets(selectedDramaProjectId.value)
    })
  }
}

function onEditorMentionChange({ open, query }) {
  mentionQuery.value = query || ''
  if (open) {
    if (!mentionOpen.value) openMentionPanel(mentionTab.value)
    else mentionHighlight.value = 0
  } else {
    mentionOpen.value = false
  }
}

function onEditorMentionKey(action) {
  const list = mentionCandidates.value
  if (action === 'escape') {
    mentionOpen.value = false
    return
  }
  if (!list.length) return
  if (action === 'down') {
    mentionHighlight.value = (mentionHighlight.value + 1) % list.length
  } else if (action === 'up') {
    mentionHighlight.value = (mentionHighlight.value - 1 + list.length) % list.length
  } else if (action === 'enter') {
    pickMentionCandidate(list[mentionHighlight.value])
  }
}

watch(selectedDramaProjectId, pid => {
  if (mentionOpen.value && mentionTab.value === 'drama' && pid) {
    ensureDramaAssets(pid)
  }
})

const mentionCandidates = computed(() => {
  if (!mentionOpen.value) return []
  const q = mentionQuery.value.trim().toLowerCase()
  if (mentionTab.value === 'node') {
    let imgIdx = 0, txtIdx = 0, vidIdx = 0, noteIdx = 0
    return props.nodes
      .map(n => {
        const nextIdx = n.type === 'image' ? ++imgIdx : n.type === 'video' ? ++vidIdx : n.type === 'note' ? ++noteIdx : ++txtIdx
        const chipLabel = conciseNodeChipName(n, nextIdx)
        const snippet = extractNodeSnippet(n, 64)
        const res = n.type === 'image' ? currentResult(n.data || {}) : null
        const baseRef = buildNodeAgentRef(n)
        return {
          key: `node:${n.id}`,
          kind: 'node',
          nodeId: n.id,
          type: n.type,
          label: chipLabel,
          subtitle: snippet || ({ text: '文本卡', image: '图片卡', video: '视频卡', note: '笔记卡' }[n.type] || '画布卡片'),
          thumbUrl: res ? imageUrl(res) : '',
          refPayload: baseRef ? { ...baseRef, label: chipLabel } : null,
        }
      })
      .filter(item => item.refPayload && (!q || item.label.toLowerCase().includes(q) || item.subtitle.toLowerCase().includes(q)))
      .slice(0, 30)
  }

  if (mentionTab.value === 'library') {
    return (aiAssets.value || [])
      .filter(a => !q || a.name.toLowerCase().includes(q) || (a.tags || '').toLowerCase().includes(q))
      .slice(0, 30)
      .map(a => ({
        key: `lib:${a.id}`,
        kind: 'library',
        type: 'image',
        label: a.name,
        subtitle: `AI 资产库 · ${categoryLabel(a.category)}${a.tags ? ` · ${a.tags}` : ''}`,
        thumbUrl: a.url || `/api/ai-assets/${a.id}/file`,
        refPayload: {
          kind: 'library',
          type: 'image',
          label: a.name,
          snippet: `${categoryLabel(a.category)}参考图${a.tags ? `（${a.tags}）` : ''}`,
          imageRef: { source: 'library', ref: a.id, name: a.name },
          thumbUrl: a.url || `/api/ai-assets/${a.id}/file`,
        },
      }))
  }

  const detail = dramaAssetsByProject.value[selectedDramaProjectId.value]
  const list = detail?.assets || []
  const kindMap = { character: '角色', scene: '场景', prop: '道具' }
  return list
    .filter(a => !q || (a.name || '').toLowerCase().includes(q) || (a.appearance || '').toLowerCase().includes(q))
    .slice(0, 40)
    .map(a => {
      const parsedRef = extractDramaImageRef(a.image_url)
      const kLabel = kindMap[a.kind] || '资产'
      const desc = [a.appearance, a.lock_phrase, a.image_prompt].filter(Boolean).join('；').slice(0, 180)
      return {
        key: `drama:${a.id}`,
        kind: 'drama',
        type: 'image',
        label: a.name,
        subtitle: `${kLabel}${parsedRef ? ' · 已有设定图' : ' · 仅文字设定'}${desc ? ` · ${desc}` : ''}`,
        thumbUrl: parsedRef ? imageUrl(parsedRef) : '',
        refPayload: {
          kind: 'drama',
          type: 'image',
          label: a.name,
          snippet: `短剧${kLabel}「${a.name}」${desc ? `：${desc}` : ''}`,
          ...(parsedRef ? { imageRef: { ...parsedRef, name: a.name }, thumbUrl: imageUrl(parsedRef) } : {}),
        },
      }
    })
})

watch(mentionCandidates, list => {
  if (mentionHighlight.value >= list.length) mentionHighlight.value = Math.max(0, list.length - 1)
})

function pickMentionCandidate(candidate) {
  if (!candidate?.refPayload) return
  const payload = candidate.refPayload
  const key = refKeyOf(payload)
  if (!manualRefs.value.some(item => refKeyOf(item) === key)) {
    manualRefs.value = [...manualRefs.value, payload]
  }
  if (payload.kind === 'node' && payload.nodeId) {
    const next = new Set(dismissedSelectedIds.value)
    next.delete(payload.nodeId)
    dismissedSelectedIds.value = next
  }
  mentionOpen.value = false
  mentionQuery.value = ''
  // 插入内联原子标签芯片（而非纯文本字符串）
  editorRef.value?.insertMentionChip({
    refKey: key,
    label: candidate.label,
    thumbUrl: candidate.thumbUrl || '',
    nodeType: candidate.type || 'image',
  })
}

// 把已发送消息气泡里的 @标签 同样还原为内联 .canvas-mention-chip 标签展示
function splitMessageSegments(content, refs) {
  const text = String(content || '')
  if (!text || !Array.isArray(refs) || !refs.length) return [{ type: 'text', value: text }]
  const byLabel = new Map()
  for (const r of refs) {
    if (r?.label && !byLabel.has(r.label)) byLabel.set(r.label, r)
  }
  if (!byLabel.size) return [{ type: 'text', value: text }]
  const escaped = [...byLabel.keys()]
    .sort((a, b) => b.length - a.length)
    .map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const re = new RegExp(`[@＠](${escaped.join('|')})`, 'g')
  const segments = []
  let last = 0
  let m
  while ((m = re.exec(text))) {
    if (m.index > last) segments.push({ type: 'text', value: text.slice(last, m.index) })
    const matchedRef = byLabel.get(m[1])
    segments.push({ type: 'chip', ref: matchedRef, label: m[1] })
    last = m.index + m[0].length
  }
  if (last < text.length) segments.push({ type: 'text', value: text.slice(last) })
  return segments.length ? segments : [{ type: 'text', value: text }]
}

// ───── 发送消息、SSE 流式消费与全链路取消 ─────
function setStreamingState(val) {
  streaming.value = val
  emit('streaming-change', val)
}

function stopStream() {
  activeBatcher?.flushNow()
  if (streamController) {
    streamController.abort()
    streamController = null
  }
  if (streaming.value) {
    setStreamingState(false)
    statusText.value = ''
  }
}

function scrollToBottom(smooth = true) {
  nextTick(() => {
    const el = listRef.value
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
  })
}

function planStateKey(msg) {
  const choiceSig = msg?.choices
    ? `c:${msg.choices.answered ? 1 : 0}:${JSON.stringify(msg.choices.answers || {})}:${msg.choices.customNote || ''}`
    : ''
  const plan = msg?.plan
  if (!plan) return choiceSig
  const applied = Boolean(plan.applied || plan.state?.applied)
  const appliedMode = plan.appliedMode || plan.state?.mode || ''
  const map = plan.nodeMap || plan.state?.nodeMap || {}
  const entries = Object.entries(map)
  if (!entries.length) return `${choiceSig}|${applied ? 1 : 0}:${appliedMode}:0:${applyingPlanId.value === msg.id ? 1 : 0}`
  const byId = new Map(props.nodes.map(n => [n.id, n]))
  const sig = entries.map(([, realId]) => {
    const r = props.runs?.[realId]
    if (r) return `${realId}:${r.status}:${r.progress || 0}:${r.text || ''}`
    const n = byId.get(realId)
    if (!n) return `${realId}:gone`
    const hasOut = n.type === 'image'
      ? (currentResult(n.data || {})?.ref || '')
      : n.type === 'video'
        ? (videoResultsOf(n.data || {})[0] || '')
        : 'ok'
    return `${realId}:${hasOut}`
  }).join('|')
  return `${choiceSig}|${applied ? 1 : 0}:${appliedMode}:${applyingPlanId.value === msg.id ? 1 : 0}:${imageConfigured.value ? 1 : 0}:${videoConfigured.value ? 1 : 0}:${sig}`
}

const canSubmit = computed(() => Boolean(inputText.value.trim() || activeRefs.value.some(r => r.imageRef)) && !uploadingImages.value)

async function sendPrompt(overridePrompt = '') {
  const rawInput = typeof overridePrompt === 'string' && overridePrompt ? overridePrompt : inputText.value
  const hasAttachedImage = activeRefs.value.some(r => r.imageRef)
  const text = rawInput.trim() || (hasAttachedImage ? '请审视所附参考图片，给出构图光影分析与下一步画布创作方案' : '')
  if (!text || streaming.value || uploadingImages.value || !props.canvasId) return
  if (!chatConfigured.value) {
    ElMessage.warning('请先在“设置 → 模型配置”里启用一个语言模型')
    openSettings('models', 'chat')
    return
  }

  hoveredRef.value = null
  mentionOpen.value = false
  noticeText.value = ''
  latestSuggestions.value = []

  const refsForTurn = activeRefs.value.slice(0, 12).map(({ kind, nodeId, type, label, snippet, imageRef, thumbUrl, marks }) => ({
    kind,
    ...(nodeId ? { nodeId } : {}),
    type,
    label,
    ...(snippet ? { snippet } : {}),
    ...(imageRef ? { imageRef } : {}),
    ...(thumbUrl ? { thumbUrl } : {}),
    ...(marks?.length ? { marks } : {}),
  }))

  const mentionedNodeIds = refsForTurn.filter(r => r.kind === 'node' && r.nodeId).map(r => r.nodeId)
  const selectedIds = props.selectedNodes.map(n => n.id)
  const boardSize = props.getBoardSize?.() || { width: 1280, height: 800 }
  const viewportRect = computeViewportFlowRect(props.viewport, boardSize.width, boardSize.height)
  const canvasContext = buildCanvasContext({
    nodes: props.nodes,
    edges: props.edges,
    selectedIds,
    mentionedNodeIds,
    viewportRect,
  })
  const canvasGraph = buildCanvasGraphSnapshot(props.nodes, props.edges)

  const availableModels = {
    image: enabledImageModels.value.map(m => ({ id: m.id, label: m.label || m.model, model: m.effective.model, isDefault: m.isDefault })),
    video: enabledVideoModels.value.map(m => ({ id: m.id, label: m.label || m.model, model: m.effective.model, isDefault: m.isDefault })),
  }

  if (!overridePrompt) editorRef.value?.clear()
  manualRefs.value = []
  dismissedSelectedIds.value = new Set()

  const tempUserId = `u_${Date.now()}`
  const tempAssistantId = `a_${Date.now()}`
  messages.value.push({
    id: tempUserId,
    role: 'user',
    content: text,
    refs: refsForTurn,
    plan: null,
    choices: null,
    aborted: false,
    createdAt: Date.now(),
  })
  messages.value.push({
    id: tempAssistantId,
    role: 'assistant',
    content: '',
    refs: [],
    plan: null,
    choices: null,
    aborted: false,
    createdAt: Date.now(),
  })
  const assistantIndex = messages.value.length - 1
  scrollToBottom()

  setStreamingState(true)
  statusText.value = '正在思考…'
  const controller = new AbortController()
  streamController = controller

  const batcher = createRafBatcher(chunk => {
    const target = messages.value[assistantIndex]
    if (!target) return
    target.content += chunk
    scrollToBottom(false)
  })
  activeBatcher = batcher

  let receivedPlan = null

  try {
    await streamAgentChat(
      props.canvasId,
      {
        config: chatConfig.value,
        sessionId: activeSessionId.value,
        mode: 'auto',
        prompt: text,
        vision: visionEnabled.value,
        refs: refsForTurn.map(({ thumbUrl, ...rest }) => rest),
        canvasContext,
        canvasGraph,
        availableModels,
      },
      {
        signal: controller.signal,
        onMeta(meta) {
          if (meta?.userMessageId && messages.value[assistantIndex - 1]) {
            messages.value[assistantIndex - 1].id = meta.userMessageId
          }
          if (meta?.sessionId) {
            activeSessionId.value = meta.sessionId
            const exists = sessions.value.some(s => s.id === meta.sessionId)
            if (!exists) {
              sessions.value = [{
                id: meta.sessionId,
                canvasId: props.canvasId,
                title: meta.sessionTitle || text.slice(0, 24),
                mode: meta.mode || 'auto',
                createdAt: Date.now(),
                updatedAt: Date.now(),
              }, ...sessions.value]
            } else if (meta.sessionTitle) {
              sessions.value = sessions.value.map(s => (s.id === meta.sessionId ? { ...s, title: meta.sessionTitle, updatedAt: Date.now() } : s))
            }
          }
        },
        onDelta(deltaText) {
          if (!deltaText) return
          statusText.value = ''
          batcher.push(deltaText)
        },
        onStatus(st) {
          batcher.flushNow()
          statusText.value = st?.text || '正在处理…'
        },
        onNotice(nt) {
          if (nt?.text) noticeText.value = nt.text
        },
        onPlan(payload) {
          batcher.flushNow()
          statusText.value = ''
          if (payload?.plan) {
            receivedPlan = payload.plan
            const target = messages.value[assistantIndex]
            if (target) {
              if (payload.messageId) target.id = payload.messageId
              target.plan = payload.plan
            }
            scrollToBottom()
          }
        },
        onChoices(payload) {
          batcher.flushNow()
          statusText.value = ''
          if (payload?.choices) {
            const target = messages.value[assistantIndex]
            if (target) {
              if (payload.messageId) target.id = payload.messageId
              if (typeof payload.replaceContent === 'string') target.content = payload.replaceContent
              target.choices = payload.choices
            }
            scrollToBottom()
          }
        },
        onContext(payload) {
          if (payload?.contextStats) {
            contextStats.value = payload.contextStats
            if (!savingSummary.value) summaryDraft.value = payload.contextStats.summary || ''
          }
        },
        onDone(done) {
          batcher.flushNow()
          statusText.value = ''
          const target = messages.value[assistantIndex]
          if (target && done?.messageId) target.id = done.messageId
          if (done?.contextStats) {
            contextStats.value = done.contextStats
            if (!savingSummary.value) summaryDraft.value = done.contextStats.summary || ''
          }
          if (Array.isArray(done?.suggestions)) latestSuggestions.value = done.suggestions
          // 前端双保险防误扣费硬锁（配合服务端 sanitizeCanvasPlan）：
          // 只要方案包含任何付费生图/生视频动作，绝不自动开跑，必须由用户在方案卡点击「确认铺卡并生成」后才执行；
          // 仅纯零成本画布编排（纯文本卡/参考图卡/不运行的编辑）在 autoExecute=true 时允许自动落卡。
          const hasPaidRun = planHasPaidGeneration(receivedPlan)
          if (receivedPlan?.autoExecute && !hasPaidRun && target?.plan && !target.plan.applied) {
            handleApplyPlan(target, { run: false, duplicate: false })
          }
          scrollToBottom()
        },
        onError(err) {
          batcher.flushNow()
          statusText.value = ''
          const target = messages.value[assistantIndex]
          if (target && !target.content) {
            target.content = `请求中断：${err.message}`
            target.aborted = true
          } else {
            ElMessage.error(err.message)
          }
        },
      },
    )
  } catch (error) {
    batcher.flushNow()
    const target = messages.value[assistantIndex]
    if (error?.name === 'AbortError' || controller.signal.aborted) {
      if (target) {
        if (!target.content.trim() && !target.plan) {
          messages.value.splice(assistantIndex, 1)
        } else {
          target.aborted = true
        }
      }
    } else {
      if (target && !target.content.trim()) {
        messages.value.splice(assistantIndex, 1)
      }
      ElMessage.error(error.message || 'Agent 对话失败')
    }
  } finally {
    if (streamController === controller) streamController = null
    activeBatcher = null
    statusText.value = ''
    setStreamingState(false)
  }
}

function handleSubmitChoices(msg, { answers, customNote, promptText }) {
  if (!msg?.choices || !promptText || streaming.value) return
  msg.choices = {
    ...msg.choices,
    answered: true,
    answers,
    ...(customNote ? { customNote } : {}),
  }
  if (props.canvasId && msg.id && !String(msg.id).startsWith('a_')) {
    saveAgentChoiceState(props.canvasId, msg.id, { answers, customNote }).catch(() => {})
  }
  sendPrompt(promptText)
}

function handleApplyPlan(msg, { run = false, duplicate = false, batchGuarded = false, editedPlan = null } = {}) {
  if (!msg?.plan || applyingPlanId.value) return
  const planToUse = editedPlan || msg.plan
  if (editedPlan && !duplicate) {
    msg.plan = { ...msg.plan, actions: editedPlan.actions }
  }
  applyingPlanId.value = msg.id
  emit('apply-plan', {
    plan: planToUse,
    run,
    duplicate,
    batchGuarded,
    messageId: duplicate ? '' : msg.id,
    onApplied(res) {
      applyingPlanId.value = ''
      if (!res || duplicate) return
      msg.plan = {
        ...planToUse,
        applied: true,
        appliedMode: run ? 'run' : 'place',
        nodeMap: res.nodeMap || {},
        state: { applied: true, mode: run ? 'run' : 'place', nodeMap: res.nodeMap || {} },
      }
    },
  })
}

// P0-3：出图完成后在方案卡内一键触发「审图找问题 / 多视角衍生 / 转 8s 视频」闭环
function handlePlanQuickFollowUp({ nodeId, label, action } = {}) {
  if (!nodeId || streaming.value) return
  const targetNode = props.nodes.find(n => n.id === nodeId)
  if (targetNode) {
    const baseRef = buildNodeAgentRef(targetNode)
    if (baseRef) {
      const refItem = { ...baseRef, label: label || baseRef.label }
      const key = refKeyOf(refItem)
      if (!manualRefs.value.some(item => refKeyOf(item) === key)) {
        manualRefs.value = [...manualRefs.value, refItem]
      }
      const next = new Set(dismissedSelectedIds.value)
      next.delete(nodeId)
      dismissedSelectedIds.value = next
    }
  }
  const tag = label ? `@${label}` : '这张刚生成的图'
  if (action === 'review') {
    sendPrompt(`请仔细审视 ${tag}，指出构图、光影、色彩和细节上的优缺点，并用选择框给我 3~4 个具体的优化迭代方向。`)
  } else if (action === 'angles') {
    sendPrompt(`请以 ${tag} 作为视觉锚点，保持画风与主体一致，帮我编排 3 张不同景别/机位（全景建立、中景互动、特写细节）的多视角衍生图片方案，等我确认后生成。`)
  } else if (action === 'video') {
    sendPrompt(`请以 ${tag} 作为首帧，帮我设计一段 8 秒电影感运镜视频方案卡（连线到新视频卡），先给我预览运镜提示词等我确认。`)
  }
}

// P0-4：内置高频创作技能菜单（Workflow Skills）
const skillsOpen = ref(false)
const WORKFLOW_SKILLS = [
  {
    id: 'multi-ratio',
    title: '多比例延展',
    desc: '基于当前图或主题，一次铺出 16:9 + 9:16 + 3:4 多平台适配方案',
    needsRef: false,
    prompt: '请帮我设计一套「多比例延展」方案，保持画风与核心构图一致，同时编排 16:9 横版、9:16 竖版、3:4 封面三张独立图片生成卡（如果已有参考图请连线为参考）。',
  },
  {
    id: 'turnaround',
    title: '角色三视图 / 多视角',
    desc: '基于参考图铺出正/侧/背或特写/中景/全景连线方案',
    needsRef: true,
    prompt: '请以当前附带的参考图为核心锚点，帮我编排一套「多视角延展」画布方案（含正面主视、侧面半身、特写/环境远景三张连线图片卡），严格锁定外貌与光影一致。',
  },
  {
    id: 'storyboard',
    title: '四镜头故事板（图→视频）',
    desc: '先共创确认故事节奏，再编排 4 镜图片卡连线视频卡',
    needsRef: false,
    prompt: '我想做一套四镜头连续故事板（每镜包含图片卡并连线到下游视频卡），请先用逐步选择框和我敲定题材风格、画幅与镜头节奏。',
  },
  {
    id: 'reverse-restyle',
    title: '反推提示词并换风格',
    desc: '审视参考图拆解构图与镜头语言，弹选择框选新画风重绘',
    needsRef: true,
    prompt: '请深度解析当前参考图的构图、景别、光影和主体结构，拆出可复用的核心提示词，然后用选择框推荐 4 种截然不同的美术风格供我点选重绘。',
  },
  {
    id: 'ab-models',
    title: '多模型 AB 盲测对比',
    desc: '同一提示词用 2~3 个已启用生图模型并排铺卡对比效果',
    needsRef: false,
    prompt: '我想做「多模型 AB 对比测试」：请先确认画面提示词（或使用当前画布内容），然后用 1 张共享文本卡连线到 2~3 张分别指定不同图片模型（modelId）的图片卡并排对比。',
  },
  {
    id: 'local-polish',
    title: '参考图局部精修',
    desc: '结合标点或文字反馈，输出保持其余区域不变的精准改图方案',
    needsRef: true,
    prompt: '请审视当前参考图（及上面的标点标记），针对局部细节给出精准的保留原图结构的精修修改方案（editSelf 或连线参考改图）。',
  },
]

function onPickSkill(skill) {
  skillsOpen.value = false
  if (skill.needsRef && !activeRefs.value.length) {
    ElMessage.info(`请先点选一张画布图片卡或上传参考图，再运行「${skill.title}」`)
    return
  }
  sendPrompt(skill.prompt)
}

function handleRunPlaced(msg, nodeIds) {
  if (!msg?.plan || !nodeIds?.length) return
  const nodeMap = msg.plan.nodeMap || msg.plan.state?.nodeMap || {}
  emit('run-placed', {
    nodeIds,
    messageId: msg.id,
    nodeMap,
    onStarted() {
      msg.plan = {
        ...msg.plan,
        applied: true,
        appliedMode: 'run',
        nodeMap,
        state: { applied: true, mode: 'run', nodeMap },
      }
    },
  })
}

const STARTER_PROMPTS = [
  '帮我构思一组电影感三镜头分镜方案（设定 → 画面 → 视频）',
  '审视当前选中的参考图，给出构图、光影和提示词迭代建议',
  '搭一条双角色对峙剧照 + 镜头缓推 8 秒视频的画布工作流',
]

const TYPE_ICONS = {
  text: IconTypography,
  image: IconPhoto,
  video: IconMovie,
  note: IconNotebook,
}

onBeforeUnmount(() => {
  stopStream()
  drawerRef.value?.parentElement?.style.removeProperty('--agent-drawer-w')
})
</script>

<template>
  <aside
    ref="drawerRef"
    class="canvas-agent-drawer nopan nodrag nowheel"
    :class="{ 'is-resizing': isResizing, 'is-dragging': draggingFiles }"
    :style="{ '--agent-drawer-w': `${drawerWidth}px` }"
    aria-label="画布 Agent 创作搭档"
    @dragover="onDrawerDragOver"
    @dragleave="onDrawerDragLeave"
    @drop="onDrawerDrop"
  >
    <div
      class="canvas-agent-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="拖拽调整 Agent 抽屉宽度"
      @pointerdown="startResize"
    />

    <header class="cag-header">
      <el-select
        :model-value="activeSessionId"
        class="canvas-select is-bare cag-session-select"
        popper-class="canvas-popper"
        placeholder="新对话"
        aria-label="切换 Agent 对话"
        @change="switchSession"
      >
        <el-option v-if="!sessions.length" value="" label="新对话" />
        <el-option v-for="s in sessions" :key="s.id" :value="s.id" :label="s.title" />
      </el-select>

      <ElTooltip content="新建对话">
        <button type="button" class="cag-icon-btn" aria-label="新建对话" @click="onNewSession">
          <IconPlus :size="16" />
        </button>
      </ElTooltip>

      <ElTooltip content="删除当前对话">
        <button
          type="button"
          class="cag-icon-btn is-danger"
          aria-label="删除当前对话"
          :disabled="!activeSessionId"
          @click="onDeleteSession"
        >
          <IconTrash :size="15" />
        </button>
      </ElTooltip>

      <ElTooltip :content="contextStats?.compactedCount ? `会话记忆与压缩（已压缩 ${contextStats.compactedCount} 条，活跃 ${contextStats.activeCount} 条）` : '会话记忆与压缩（查看摘要 / 手动压缩 / 提炼记忆）'">
        <button
          type="button"
          class="cag-icon-btn"
          :class="{ 'is-active': contextOpen }"
          aria-label="会话记忆与压缩"
          :aria-expanded="contextOpen"
          :disabled="!activeSessionId && !messages.length"
          @click="toggleContextPanel"
        >
          <IconStack2 :size="16" />
          <span
            v-if="contextStats?.nearThreshold || contextStats?.summary"
            class="cag-dot-badge"
            :class="{ 'is-warn': contextStats?.nearThreshold }"
            aria-hidden="true"
          />
        </button>
      </ElTooltip>

      <ElTooltip content="画风记忆（时代 / 画风 / 色板 / 角色锁）">
        <button
          type="button"
          class="cag-icon-btn"
          :class="{ 'is-active': memoryOpen }"
          aria-label="画风记忆"
          :aria-expanded="memoryOpen"
          @click="toggleMemoryPanel"
        >
          <IconBook2 :size="16" />
          <span v-if="memory.trim() || memoryAssets.length || memoryPalette.length" class="cag-dot-badge" aria-hidden="true" />
        </button>
      </ElTooltip>

      <ElTooltip content="收起 Agent (⌘J)">
        <button type="button" class="cag-icon-btn" aria-label="收起 Agent 抽屉" @click="$emit('close')">
          <IconX :size="16" />
        </button>
      </ElTooltip>
    </header>

    <!-- L2 会话压缩与上下文记忆面板 -->
    <section v-if="contextOpen" class="cag-memory-panel" aria-label="会话上下文与压缩记忆">
      <div class="cag-memory-head">
        <strong>会话上下文与压缩</strong>
        <span v-if="contextStats" class="cag-context-stat-pill">
          活跃 {{ contextStats.activeCount }}/{{ contextStats.highWaterCount }} 条 · ~{{ formatTokenShort(contextStats.estimatedTokens) }} tok
        </span>
      </div>

      <div v-if="contextStats" class="cag-context-meter-wrap">
        <div class="cag-context-meter">
          <div
            class="cag-context-meter-fill"
            :class="{ 'is-warn': contextStats.nearThreshold }"
            :style="{ width: `${contextStats.usagePercent || 0}%` }"
          />
        </div>
        <span class="cag-context-meta-note">
          {{ contextStats.compactedCount ? `已压缩 ${contextStats.compactedCount} 条早期消息` : '超过 14 条或 1 万字自动增量压缩' }}
        </span>
      </div>

      <div class="cag-context-actions">
        <button
          type="button"
          class="cag-mini-btn is-accent"
          :disabled="compacting || streaming || !activeSessionId || (contextStats?.activeCount ?? messages.length) < 4"
          @click="onCompactSession"
        >
          <IconLoader2 v-if="compacting" :size="13" class="cag-spin" />
          <IconStack2 v-else :size="13" />
          {{ compacting ? '压缩中…' : '立即压缩会话' }}
        </button>
        <button
          type="button"
          class="cag-mini-btn"
          :disabled="extractingMemory || streaming || !activeSessionId || (!messages.length && !contextStats?.summary)"
          @click="onExtractMemoryFromSession"
        >
          <IconLoader2 v-if="extractingMemory" :size="13" class="cag-spin" />
          <IconWand v-else :size="13" />
          {{ extractingMemory ? '提炼中…' : '提炼到画风记忆' }}
        </button>
      </div>

      <div class="cag-memory-box">
        <textarea
          v-model="summaryDraft"
          data-bare
          class="cag-memory-textarea"
          maxlength="3200"
          placeholder="尚无会话压缩摘要。长对话触发自动压缩或点击上方「立即压缩会话」后，这里会维护锚定四节记忆（创作目标 / 已否决项 / 资产节点 ID / 当前进度），你也可以随时手动修正…"
          aria-label="本会话压缩摘要"
        />
      </div>
      <div class="cag-memory-foot">
        <span>{{ summaryDraft.length }} / 3200 字</span>
        <div class="cag-memory-actions">
          <button
            v-if="contextStats?.summary"
            type="button"
            class="cag-btn is-ghost"
            :disabled="savingSummary"
            @click="onSaveSummary(true)"
          >
            清空摘要
          </button>
          <button type="button" class="cag-btn is-ghost" @click="contextOpen = false">关闭</button>
          <button
            type="button"
            class="cag-btn is-primary"
            :disabled="savingSummary || summaryDraft === (contextStats?.summary || '')"
            @click="onSaveSummary(false)"
          >
            保存摘要
          </button>
        </div>
      </div>
    </section>

    <section v-if="memoryOpen" class="cag-memory-panel" aria-label="画布全局画风记忆">
      <div class="cag-memory-head">
        <strong>画风记忆（Memory）</strong>
        <div class="cag-memory-head-tools">
          <ElTooltip content="从当前对话自动提炼长期画风/色板/禁用项，并与现有记忆冲突合并">
            <button
              type="button"
              class="cag-mini-btn"
              :disabled="extractingMemory || streaming || !activeSessionId || (!messages.length && !contextStats?.summary)"
              @click="onExtractMemoryFromSession"
            >
              <IconLoader2 v-if="extractingMemory" :size="12" class="cag-spin" />
              <IconWand v-else :size="12" />
              {{ extractingMemory ? '提炼中…' : '从对话提炼' }}
            </button>
          </ElTooltip>
          <el-select
            :model-value="importDramaId"
            class="canvas-select is-bare cag-memory-select"
            popper-class="canvas-popper"
            size="small"
            placeholder="导入短剧画风…"
            aria-label="从短剧项目导入 style_bible"
            @change="onImportDramaStyle"
          >
            <el-option v-for="p in dramaProjects" :key="p.id" :value="p.id" :label="p.title" />
          </el-select>
        </div>
      </div>
      <div v-if="memoryExtractChanges.length" class="cag-memory-changes">
        <div class="cag-memory-changes-title">已提炼并合并以下变更（核对后点“保存记忆”生效）：</div>
        <ul>
          <li v-for="(chg, idx) in memoryExtractChanges" :key="idx">{{ chg }}</li>
        </ul>
      </div>

      <!-- P1-5 视觉化风格资产（最多 3 张全局参考图 + 最多 6 色主色板） -->
      <div class="cag-style-kit">
        <div class="cag-style-kit-row">
          <span class="cag-style-kit-label">全局参考图 ({{ memoryAssetsDraft.length }}/3)</span>
          <div class="cag-style-kit-btns">
            <button type="button" class="cag-mini-btn" :disabled="memoryAssetsDraft.length >= 3" @click="bindSelectedImageToMemory">选中图加入</button>
            <button type="button" class="cag-mini-btn" :disabled="memoryAssetsDraft.length >= 3" @click="memoryFileInputRef?.click()">上传图</button>
          </div>
          <input ref="memoryFileInputRef" hidden type="file" accept="image/png,image/jpeg,image/webp" @change="onUploadMemoryAsset" />
        </div>
        <div v-if="memoryAssetsDraft.length" class="cag-style-assets">
          <div v-for="(asset, idx) in memoryAssetsDraft" :key="`${asset.source}:${asset.ref}`" class="cag-style-asset-card">
            <img :src="imageUrl(asset)" :alt="asset.name || '参考图'" />
            <button type="button" class="cag-style-role" title="点击切换用途（风格 / 角色 / 场景）" @click="cycleMemoryAssetRole(idx)">
              {{ asset.role === 'character' ? '角色' : asset.role === 'scene' ? '场景' : '风格' }}
            </button>
            <button type="button" class="cag-style-asset-x" aria-label="移除参考图" @click="removeMemoryAsset(idx)">
              <IconX :size="10" />
            </button>
          </div>
        </div>

        <div class="cag-style-kit-row">
          <span class="cag-style-kit-label">主色板 ({{ memoryPaletteDraft.length }}/6)</span>
          <div class="cag-palette-add">
            <input v-model="newSwatchHex" data-bare type="color" class="cag-color-input" aria-label="选择主色" />
            <input
              v-model="newSwatchName"
              data-bare
              type="text"
              class="cag-color-name"
              placeholder="色名如朱红"
              maxlength="12"
              @keydown.enter.prevent="addPaletteSwatch"
            />
            <button type="button" class="cag-mini-btn" :disabled="memoryPaletteDraft.length >= 6" @click="addPaletteSwatch">加色</button>
          </div>
        </div>
        <div v-if="memoryPaletteDraft.length" class="cag-palette-list">
          <button
            v-for="(sw, idx) in memoryPaletteDraft"
            :key="sw.hex"
            type="button"
            class="cag-swatch-chip"
            title="点击移除该色卡"
            @click="removePaletteSwatch(idx)"
          >
            <i class="cag-swatch-dot" :style="{ background: sw.hex }" />
            <span>{{ sw.name || sw.hex }}</span>
            <IconX :size="10" />
          </button>
        </div>
      </div>

      <div class="cag-memory-box">
        <textarea
          v-model="memoryDraft"
          data-bare
          class="cag-memory-textarea"
          maxlength="8000"
          placeholder="填写本画布全局遵循的设定：如时代背景、画风质感（胶片/3D CG/国漫）、主色板、固定角色外观锁、画面禁用项…"
          aria-label="画风记忆内容"
        />
      </div>
      <div class="cag-memory-foot">
        <span>{{ memoryDraft.length }} / 8000 字</span>
        <div class="cag-memory-actions">
          <button type="button" class="cag-btn is-ghost" @click="memoryOpen = false">取消</button>
          <button type="button" class="cag-btn is-primary" :disabled="savingMemory" @click="onSaveMemory">保存记忆</button>
        </div>
      </div>
    </section>

    <div v-if="noticeText" class="cag-notice-bar" role="status">
      <span>{{ noticeText }}</span>
      <button type="button" class="cag-ref-chip-x" aria-label="关闭提示" @click="noticeText = ''">
        <IconX :size="12" />
      </button>
    </div>

    <!-- 对话消息流 -->
    <div ref="listRef" class="cag-messages" role="log" aria-live="polite">
      <div v-if="!messages.length" class="cag-welcome">
        <span class="cag-welcome-badge"><IconSparkles :size="13" />Agent 创作搭档</span>
        <h3>先聊清楚想法，确认后再出图</h3>
        <p>先告诉我大概方向、粘贴/拖入参考图或输入 <code>@</code> 引用素材；我会先给风格建议、与你敲定画面，并在你点击确认按钮后才开始生成。</p>
        <div class="cag-starter-list">
          <button
            v-for="item in STARTER_PROMPTS"
            :key="item"
            type="button"
            class="cag-starter-btn"
            @click="sendPrompt(item)"
          >
            <span>{{ item }}</span>
            <IconChevronRight :size="14" />
          </button>
        </div>
      </div>

      <div
        v-for="msg in messages"
        :key="msg.id"
        v-memo="[msg.id, msg.content, planStateKey(msg), msg.aborted, Boolean(msg.choices && !msg.choices.answered && streaming)]"
        class="cag-msg"
        :class="`is-${msg.role}`"
      >
        <div v-if="msg.refs?.length" class="cag-msg-refs">
          <button
            v-for="(r, idx) in msg.refs"
            :key="idx"
            type="button"
            class="canvas-mention-chip"
            style="cursor: pointer;"
            :title="r.nodeId ? '点击在画布中定位该卡片' : r.label"
            @click="r.nodeId && $emit('focus-node', r.nodeId)"
          >
            <img v-if="r.thumbUrl || r.imageRef" :src="r.thumbUrl || imageUrl(r.imageRef)" alt="" loading="lazy" />
            <component :is="TYPE_ICONS[r.type] || IconPhoto" v-else :size="13" />
            <span class="canvas-mention-chip-label">{{ r.label }}</span>
          </button>
        </div>

        <div v-if="msg.content" class="cag-msg-bubble" :class="{ 'is-md': msg.role === 'assistant' }">
          <template v-if="msg.role === 'user'">
            <template v-if="msg.refs?.length">
              <template v-for="(seg, sIdx) in splitMessageSegments(msg.content, msg.refs)" :key="sIdx">
                <span
                  v-if="seg.type === 'chip'"
                  class="canvas-mention-chip"
                  @click="seg.ref?.nodeId && $emit('focus-node', seg.ref.nodeId)"
                >
                  <img v-if="seg.ref?.thumbUrl || seg.ref?.imageRef" :src="seg.ref.thumbUrl || imageUrl(seg.ref.imageRef)" alt="" />
                  <component :is="TYPE_ICONS[seg.ref?.type] || IconPhoto" v-else :size="13" />
                  <span class="canvas-mention-chip-label">{{ seg.label }}</span>
                </span>
                <template v-else>{{ seg.value }}</template>
              </template>
            </template>
            <template v-else>{{ msg.content }}</template>
          </template>
          <div v-else class="cag-md" v-html="renderSafeAgentMarkdown(msg.content)" />
        </div>

        <CanvasAgentChoiceCard
          v-if="msg.choices"
          :choices="msg.choices"
          :disabled="streaming"
          @submit="handleSubmitChoices(msg, $event)"
        />

        <CanvasAgentPlanCard
          v-if="msg.plan"
          :plan="msg.plan"
          :nodes="nodes"
          :runs="runs"
          :image-configured="imageConfigured"
          :video-configured="videoConfigured"
          :image-models="enabledImageModels"
          :video-models="enabledVideoModels"
          :applying="applyingPlanId === msg.id"
          :streaming="streaming"
          @apply="handleApplyPlan(msg, $event)"
          @run-placed="handleRunPlaced(msg, $event)"
          @focus-node="$emit('focus-node', $event)"
          @open-config="openSettings('models', $event)"
          @quick-follow-up="handlePlanQuickFollowUp"
        />

        <span v-if="msg.aborted" class="cag-msg-aborted">已停止生成</span>
      </div>

      <div v-if="streaming && statusText" class="cag-status-pill" role="status">
        <IconLoader2 :size="14" class="cag-spin" />
        <span>{{ statusText }}</span>
      </div>

      <div v-if="!streaming && latestSuggestions.length" class="cag-suggestions" aria-label="快捷追问建议">
        <button
          v-for="sug in latestSuggestions"
          :key="sug"
          type="button"
          class="cag-suggest-chip"
          @click="sendPrompt(sug)"
        >
          {{ sug }}
        </button>
      </div>
    </div>

    <!-- 底部输入区：参考托盘 + TipTap 内联原子标签编辑器 + 工具栏 -->
    <form class="cag-composer-wrap" @submit.prevent="sendPrompt()">
      <!-- @ 联想面板 -->
      <Transition name="canvas-pop">
        <div v-if="mentionOpen" class="cag-mention-pop" role="listbox" aria-label="引用画布节点或资产">
          <div class="cag-mention-tabs">
            <button
              type="button"
              :class="{ 'is-active': mentionTab === 'node' }"
              @mousedown.prevent
              @click="openMentionPanel('node')"
            >
              画布 ({{ nodes.length }})
            </button>
            <button
              type="button"
              :class="{ 'is-active': mentionTab === 'library' }"
              @mousedown.prevent
              @click="openMentionPanel('library')"
            >
              资产库
            </button>
            <button
              type="button"
              :class="{ 'is-active': mentionTab === 'drama' }"
              @mousedown.prevent
              @click="openMentionPanel('drama')"
            >
              短剧资产
            </button>
            <el-select
              v-if="mentionTab === 'drama' && dramaProjects.length"
              v-model="selectedDramaProjectId"
              class="canvas-select is-bare cag-mention-drama-select"
              popper-class="canvas-popper"
              size="small"
              aria-label="选择短剧项目"
            >
              <el-option v-for="p in dramaProjects" :key="p.id" :value="p.id" :label="p.title" />
            </el-select>
          </div>

          <ul v-if="mentionCandidates.length" class="cag-mention-list">
            <li v-for="(cand, idx) in mentionCandidates" :key="cand.key">
              <button
                type="button"
                class="cag-mention-item"
                :class="{ 'is-highlighted': idx === mentionHighlight }"
                @mousedown.prevent
                @mouseenter="mentionHighlight = idx"
                @click="pickMentionCandidate(cand)"
              >
                <img v-if="cand.thumbUrl" :src="cand.thumbUrl" alt="" loading="lazy" />
                <span v-else class="cag-plan-node-icon" :data-type="cand.type">
                  <component :is="TYPE_ICONS[cand.type] || IconPhoto" :size="15" />
                </span>
                <span class="cag-mention-item-info">
                  <strong>{{ cand.label }}</strong>
                  <span>{{ cand.subtitle }}</span>
                </span>
              </button>
            </li>
          </ul>
          <div v-else class="cag-mention-empty">
            {{ loadingDrama ? '读取资产中…' : '没有匹配的节点或资产' }}
          </div>
        </div>
      </Transition>

      <!-- 快捷创作技能面板（P0-4 Workflow Skills） -->
      <Transition name="canvas-pop">
        <div v-if="skillsOpen" class="cag-skills-pop" role="menu" aria-label="快捷创作技能">
          <div class="cag-skills-head">
            <strong>快捷创作技能</strong>
            <button type="button" class="cag-ref-chip-x" aria-label="关闭技能面板" @click="skillsOpen = false">
              <IconX :size="12" />
            </button>
          </div>
          <div class="cag-skills-grid">
            <button
              v-for="sk in WORKFLOW_SKILLS"
              :key="sk.id"
              type="button"
              class="cag-skill-item"
              :disabled="streaming"
              @click="onPickSkill(sk)"
            >
              <strong>{{ sk.title }}</strong>
              <span>{{ sk.desc }}</span>
            </button>
          </div>
        </div>
      </Transition>

      <div class="cag-composer-card">
        <!-- 参考素材缩略图托盘：点击缩略图即向编辑器插入内联标签芯片（与画布卡片交互完全一致） -->
        <div v-if="displayedRefs.length || uploadingImages" class="canvas-ref-dock cag-ref-dock" role="group" aria-label="本轮附带参考素材">
          <div
            v-for="(r, idx) in displayedRefs"
            :key="`${r.kind}:${r.nodeId || r.imageRef?.ref || r.label}`"
            class="canvas-ref-item"
            :class="{ 'is-text': !r.thumbUrl && !r.imageRef }"
          >
            <button
              v-if="r.thumbUrl || r.imageRef"
              type="button"
              class="canvas-ref-thumb"
              :title="`点击插入标签「${r.label}」`"
              @mouseenter="onRefThumbEnter(r, $event)"
              @mouseleave="onRefThumbLeave"
              @click="insertTrayRefChip(r)"
            >
              <img :src="r.thumbUrl || imageUrl(r.imageRef)" :alt="r.label" loading="lazy" draggable="false" />
              <span class="canvas-ref-badge">{{ idx + 1 }}</span>
              <span v-if="r.marks?.length" class="cag-ref-mark-tag" :title="`已标记 ${r.marks.length} 处局部位置`">标{{ r.marks.length }}</span>
            </button>
            <ElTooltip v-else :content="`点击插入标签「${r.label}」`">
              <button
                type="button"
                class="canvas-ref-thumb"
                :aria-label="`插入标签 ${r.label}`"
                @click="insertTrayRefChip(r)"
              >
                <span class="canvas-ref-text-tile"><IconAlignLeft :size="16" /></span>
              </button>
            </ElTooltip>

            <button
              type="button"
              class="canvas-ref-remove"
              :aria-label="`移除引用 ${r.label}`"
              @click.stop="removeActiveRef(r)"
            >
              <IconX :size="10" />
            </button>
          </div>

          <span v-if="overflowRefCount > 0" class="cag-tray-more">+{{ overflowRefCount }}</span>

          <ElTooltip content="继续上传本地参考图片（也可粘贴或拖入）">
            <button
              type="button"
              class="canvas-ref-add"
              :disabled="uploadingImages"
              aria-label="上传参考图"
              @click="fileInputRef?.click()"
            >
              <IconLoader2 v-if="uploadingImages" class="canvas-spin-icon" :size="15" />
              <IconPlus v-else :size="16" />
            </button>
          </ElTooltip>
        </div>

        <input
          ref="fileInputRef"
          hidden
          type="file"
          accept="image/png,image/jpeg,image/webp"
          multiple
          @change="onPickFiles"
        />

        <!-- TipTap 富文本内联标签编辑器（与画布 CanvasPromptEditor 同架构） -->
        <CanvasAgentPromptEditor
          ref="editorRef"
          v-model="inputText"
          placeholder="聊聊画面想法、审图优化，或点缩略图 / 输入 @ 引用素材…"
          @submit="sendPrompt()"
          @paste-files="uploadLocalImages"
          @mention-change="onEditorMentionChange"
          @mention-key="onEditorMentionKey"
        />

        <div class="cag-toolbar">
          <div class="cag-toolbar-left">
            <ElTooltip content="上传本地参考图片（PNG / JPG / WebP，也支持 Ctrl/⌘+V 粘贴或拖入）">
              <button
                type="button"
                class="cag-tool-btn"
                :disabled="uploadingImages"
                aria-label="上传本地参考图片"
                @click="fileInputRef?.click()"
              >
                <IconLoader2 v-if="uploadingImages" :size="14" class="cag-spin" />
                <IconPhotoPlus v-else :size="15" />
                <span>图片</span>
              </button>
            </ElTooltip>

            <ElTooltip content="插入内联素材标签 (@)">
              <button
                type="button"
                class="cag-tool-btn"
                aria-label="插入 @ 引用标签"
                @mousedown.prevent
                @click="editorRef?.triggerAt()"
              >
                <IconAt :size="14" />
                <span>引用</span>
              </button>
            </ElTooltip>

            <ElTooltip content="快捷创作技能（多比例延展 / 三视图 / 四镜故事板 / 多模型 AB 对比）">
              <button
                type="button"
                class="cag-tool-btn"
                :class="{ 'is-on': skillsOpen }"
                aria-label="快捷创作技能"
                @mousedown.prevent
                @click="skillsOpen = !skillsOpen; if (skillsOpen) mentionOpen = false"
              >
                <IconWand :size="14" />
                <span>技能</span>
              </button>
            </ElTooltip>

            <ElTooltip :content="visionEnabled ? '识图已开启：自动将最多 4 张参考图发给视觉模型审片' : '识图已关闭：仅发送文字描述以省 Token 或适配纯文本模型'">
              <button
                type="button"
                class="cag-tool-btn"
                :class="{ 'is-on': visionEnabled }"
                :aria-pressed="visionEnabled"
                aria-label="识图开关"
                @click="toggleVision"
              >
                <component :is="visionEnabled ? IconEye : IconEyeOff" :size="14" />
                <span>识图</span>
              </button>
            </ElTooltip>
          </div>

          <div class="cag-toolbar-right">
            <ElTooltip v-if="streaming" content="停止生成">
              <button
                type="button"
                class="cag-submit-circle is-stop"
                aria-label="停止生成"
                @click="stopStream"
              >
                <IconPlayerStopFilled :size="14" />
              </button>
            </ElTooltip>
            <button
              v-else-if="!chatConfigured"
              type="button"
              class="cag-config-pill"
              @click="openSettings('models', 'chat')"
            >
              <IconSettings :size="13" />配置模型
            </button>
            <ElTooltip v-else content="发送 (Enter 发送，Shift+Enter 换行)">
              <button
                type="submit"
                class="cag-submit-circle"
                :disabled="!canSubmit"
                aria-label="发送消息"
              >
                <IconArrowUp :size="17" />
              </button>
            </ElTooltip>
          </div>
        </div>
      </div>
    </form>

    <Teleport to="body">
      <Transition name="canvas-pop">
        <div v-if="hoveredRef?.url" class="canvas-chip-preview" :style="previewStyle" role="tooltip">
          <img :src="hoveredRef.url" :alt="hoveredRef.name" />
        </div>
      </Transition>
    </Teleport>
  </aside>
</template>
