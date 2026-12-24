<script setup>
// 独立「Agent 创作」页面（/ai/agent）：
// - 参考即梦 Agent 模式：居中大输入框启动 + 对话流内联直接生图/生视频，完全独立不干扰无限画布与其他页面
// - 左侧可折叠创作历史栏；支持 `/` 技能、`@` 添加主体（本对话作品 / AI 资产库 / 短剧资产）、创作设置、确认模式 / 自动模式
// - 复用逐步选择框（CanvasAgentChoiceCard）、TipTap 内联原子引用标签（CanvasAgentPromptEditor）、Mark 标点改图与 L2 会话增量压缩
import { ref, shallowRef, reactive, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElTooltip } from 'element-plus'
import {
  IconSparkles, IconPlus, IconTrash, IconLoader2,
  IconChevronRight, IconChevronDown, IconLayoutSidebarLeftCollapse, IconLayoutSidebarLeftExpand,
  IconStack2, IconX, IconFocus2, IconEraser, IconDownload, IconExternalLink,
  IconChevronLeft,
} from '@tabler/icons-vue'
import AppDialog from '../components/AppDialog.vue'
import CanvasAgentChoiceCard from '../components/canvas/CanvasAgentChoiceCard.vue'
import AgentMediaTaskCard from '../components/agent/AgentMediaTaskCard.vue'
import AgentStudioComposer from '../components/agent/AgentStudioComposer.vue'
import '../css/canvas-agent.css'
import '../css/agent-studio.css'
import {
  loadStudioSettings, saveStudioSettings,
  listStudioSessions, deleteStudioSession,
  listStudioMessages, saveStudioTasks, saveStudioChoiceState,
  compactStudioSession, saveStudioSummary, streamStudioChat,
  createDirectTurn, resolveVideoSizeFromRatioAndQuality,
  executeStudioImageTask, executeStudioVideoTask,
  exportTaskToNewCanvas, saveResultToAiAssets, imageUrl,
} from '../state/agent-studio.js'
import {
  createRafBatcher, renderSafeAgentMarkdown,
  listDramaProjects, loadDramaProjectDetail, extractDramaImageRef,
} from '../state/canvas-agent.js'
import {
  uploadAsset, readFileAsDataUrl,
  parseVideoSize, VIDEO_RESOLUTION_META, clampVideoSeconds,
} from '../state/canvas.js'
import { aiAssets, loadAiAssets, categoryLabel } from '../state/ai-assets.js'
import { readAiConfig, aiConfigured } from '../state/ai-config.js'
import { listEnabledModels, modelConfigRevision } from '../state/model-config.js'
import { openSettings } from '../state/ui.js'

const router = useRouter()
const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp']
const MODE_KEY = 'workbench-agent-studio-mode'
const VISION_KEY = 'workbench-agent-studio-vision'
const TYPE_KEY = 'workbench-agent-studio-creation-type'

// ───── 模型与创作设置 ─────
const chatConfig = computed(() => (modelConfigRevision.value, readAiConfig()))
const chatConfigured = computed(() => aiConfigured(chatConfig.value))
const enabledImageModels = computed(() => (modelConfigRevision.value, listEnabledModels('image')))
const enabledVideoModels = computed(() => (modelConfigRevision.value, listEnabledModels('video')))

const settings = reactive(loadStudioSettings())
watch(settings, val => saveStudioSettings(val), { deep: true })

const creationType = ref((() => {
  try {
    const v = localStorage.getItem(TYPE_KEY)
    return ['agent', 'image', 'video'].includes(v) ? v : 'agent'
  } catch { return 'agent' }
})())
watch(creationType, v => { try { localStorage.setItem(TYPE_KEY, v) } catch {} })

const mode = ref((() => {
  try { return localStorage.getItem(MODE_KEY) === 'auto' ? 'auto' : 'confirm' } catch { return 'confirm' }
})())
watch(mode, v => { try { localStorage.setItem(MODE_KEY, v) } catch {} })

const visionEnabled = ref((() => {
  try { return localStorage.getItem(VISION_KEY) !== '0' } catch { return true }
})())
function toggleVision() {
  visionEnabled.value = !visionEnabled.value
  try { localStorage.setItem(VISION_KEY, visionEnabled.value ? '1' : '0') } catch {}
}

// ───── 侧边栏会话与消息状态 ─────
const sidebarOpen = ref(true)
const sessions = ref([])
const activeSessionId = ref('')
const messages = ref([])
const contextStats = ref(null)
const contextOpen = ref(false)
const summaryDraft = ref('')
const compacting = ref(false)
const savingSummary = ref(false)

const isEmptyLanding = computed(() => messages.value.length === 0)

const streaming = ref(false)
const statusText = ref('')
const noticeText = ref('')
const latestSuggestions = ref([])
const expandedThinking = ref(new Set())
let streamController = null
let activeBatcher = null
const taskAbortMap = new Map() // taskKey -> AbortController

const feedRef = ref(null)
const composerRef = ref(null)
const fileInputRef = ref(null)
const inputText = ref('')
const attachedRefs = ref([])
const uploadingImages = ref(false)
const draggingFiles = ref(false)

// ───── 短剧 & 资产库缓存 ─────
const dramaProjects = shallowRef([])
const dramaLoaded = ref(false)
const selectedDramaId = ref('')
const dramaAssetsMap = ref({})

async function ensureDramaProjects() {
  if (dramaLoaded.value) return
  try {
    const list = await listDramaProjects()
    dramaProjects.value = list
    dramaLoaded.value = true
    if (!selectedDramaId.value && list[0]?.id) selectedDramaId.value = list[0].id
  } catch {}
}
async function ensureDramaAssets(pid) {
  if (!pid || dramaAssetsMap.value[pid]) return
  try {
    const detail = await loadDramaProjectDetail(pid)
    dramaAssetsMap.value = { ...dramaAssetsMap.value, [pid]: Array.isArray(detail?.assets) ? detail.assets : [] }
  } catch {}
}

// ───── 生命周期与会话管理 ─────
async function refreshSessions({ selectFirst = false } = {}) {
  try {
    const list = await listStudioSessions()
    sessions.value = list
    if (selectFirst && !activeSessionId.value && list[0]?.id) {
      // 默认进入居中新建态，方便像即梦一样打开即创作；历史记录在左侧随时点开
    }
  } catch {}
}

function focusComposer() {
  nextTick(() => composerRef.value?.focus())
}

function clearComposer() {
  composerRef.value?.clear()
  inputText.value = ''
}

onMounted(() => {
  refreshSessions()
  focusComposer()
})

async function openSession(sessionId) {
  if (!sessionId || sessionId === activeSessionId.value) return
  stopStream()
  activeSessionId.value = sessionId
  latestSuggestions.value = []
  noticeText.value = ''
  contextOpen.value = false
  try {
    const res = await listStudioMessages(sessionId)
    messages.value = Array.isArray(res.items) ? res.items : []
    contextStats.value = res.contextStats || null
    summaryDraft.value = res.contextStats?.summary || ''
    if (res.session?.mode) mode.value = res.session.mode
    scrollToBottom(false)
  } catch (error) {
    ElMessage.error('读取创作记录失败：' + error.message)
  }
}

function startNewCreation() {
  stopStream()
  activeSessionId.value = ''
  messages.value = []
  contextStats.value = null
  summaryDraft.value = ''
  contextOpen.value = false
  latestSuggestions.value = []
  noticeText.value = ''
  attachedRefs.value = []
  clearComposer()
  focusComposer()
}

async function onDeleteSession(sessionId) {
  try {
    await deleteStudioSession(sessionId)
    sessions.value = sessions.value.filter(s => s.id !== sessionId)
    if (activeSessionId.value === sessionId) startNewCreation()
  } catch (error) {
    ElMessage.error('删除失败：' + error.message)
  }
}

function toggleThinking(msgId) {
  const next = new Set(expandedThinking.value)
  if (next.has(msgId)) next.delete(msgId)
  else next.add(msgId)
  expandedThinking.value = next
}

// ───── L2 会话压缩 ─────
function formatTokenShort(n) {
  const num = Number(n) || 0
  return num >= 1000 ? `${(num / 1000).toFixed(1)}k` : String(num)
}

async function onCompactSession() {
  if (!activeSessionId.value || compacting.value || streaming.value) return
  if (!chatConfigured.value) {
    ElMessage.warning('请先配置语言模型')
    openSettings('models', 'chat')
    return
  }
  compacting.value = true
  try {
    const res = await compactStudioSession(activeSessionId.value, { config: chatConfig.value, keepRecent: 4 })
    if (res?.contextStats) {
      contextStats.value = res.contextStats
      summaryDraft.value = res.contextStats.summary || ''
    }
    ElMessage[res?.compacted ? 'success' : 'info'](res?.compacted ? `已将 ${res.compactedAdded} 条早期对话压缩为锚定记忆` : '当前未压缩消息较少，暂无需压缩')
  } catch (error) {
    ElMessage.error(error.message || '压缩失败')
  } finally {
    compacting.value = false
  }
}

async function onSaveSummary(reset = false) {
  if (!activeSessionId.value || savingSummary.value) return
  savingSummary.value = true
  try {
    const res = await saveStudioSummary(activeSessionId.value, reset ? { reset: true } : { summary: summaryDraft.value })
    if (res?.contextStats) {
      contextStats.value = res.contextStats
      summaryDraft.value = res.contextStats.summary || ''
    }
    ElMessage.success(reset ? '已清空压缩摘要' : '摘要已保存')
  } catch (error) {
    ElMessage.error('保存摘要失败：' + error.message)
  } finally {
    savingSummary.value = false
  }
}

// ───── 图片上传 / 粘贴 / 拖入 ─────
const refKeyOf = r => `${r.kind}:${r.imageRef?.source || ''}:${r.imageRef?.ref || r.label}`

async function uploadLocalImages(files) {
  const valid = [...(files || [])].filter(Boolean)
  if (!valid.length || uploadingImages.value) return
  const picked = valid.filter(f => {
    if (!IMAGE_MIMES.includes(f.type)) { ElMessage.warning(`${f.name || '图片'} 仅支持 PNG / JPG / WebP`); return false }
    if (f.size > 10 * 1024 * 1024) { ElMessage.warning(`${f.name || '图片'} 超过 10MB`); return false }
    return true
  })
  if (!picked.length) return
  uploadingImages.value = true
  try {
    for (const file of picked.slice(0, 6)) {
      const { name, url } = await uploadAsset(await readFileAsDataUrl(file))
      const rawBase = (file.name || '').replace(/\.[^.]+$/, '').trim()
      const label = (!rawBase || /^image$|^clipboard|^screenshot/i.test(rawBase)) ? `图${attachedRefs.value.length + 1}` : rawBase.slice(0, 20)
      attachedRefs.value = [...attachedRefs.value, {
        kind: 'upload',
        label,
        snippet: `用户上传参考图（${file.name || name}）`,
        imageRef: { source: 'asset', ref: name, name: label },
        thumbUrl: url,
      }]
    }
    focusComposer()
  } catch (error) {
    ElMessage.error('上传图片失败：' + error.message)
  } finally {
    uploadingImages.value = false
  }
}

function onPickFiles(e) {
  const files = [...(e.target.files || [])]
  e.target.value = ''
  uploadLocalImages(files)
}
function onDragOver(e) {
  if (![...(e.dataTransfer?.types || [])].includes('Files')) return
  e.preventDefault()
  draggingFiles.value = true
}
function onDragLeave(e) {
  if (e.currentTarget && !e.currentTarget.contains(e.relatedTarget)) draggingFiles.value = false
}
function onDrop(e) {
  const hasFiles = [...(e.dataTransfer?.types || [])].includes('Files')
  draggingFiles.value = false
  if (!hasFiles) return
  e.preventDefault()
  uploadLocalImages([...(e.dataTransfer?.files || [])])
}

function removeRef(idx) {
  attachedRefs.value = attachedRefs.value.filter((_, i) => i !== idx)
}
function insertRefChip(r) {
  composerRef.value?.insertMentionChip(r)
}
function onPickMentionPayload(payload) {
  if (!payload) return
  const key = refKeyOf(payload)
  if (!attachedRefs.value.some(r => refKeyOf(r) === key)) {
    attachedRefs.value = [...attachedRefs.value, payload]
  }
}

watch(selectedDramaId, pid => {
  if (pid) ensureDramaAssets(pid)
})

const STARTERS = [
  '生成一段 15 秒电影感古风雪夜追逐短片，先和我敲定画幅和镜头节奏',
  '帮我设计一张中式古寺雪景 16:9 横版底图，画面要有留白方便加标题',
  '把参考图反推提示词并换 3 种美术风格重绘对比',
]

// 收集本对话已经生成过的所有图片，方便 @ 添加主体随时复用
const sessionGeneratedImages = computed(() => {
  const out = []
  let seq = 1
  for (const m of messages.value) {
    for (const t of (Array.isArray(m.tasks) ? m.tasks : [])) {
      if (t.kind === 'image' && Array.isArray(t.results)) {
        for (const r of t.results) {
          if (!r?.ref) continue
          out.push({
            key: `gen:${r.source}:${r.ref}`,
            label: r.name || `${t.title || '生成图'}${seq}`,
            subtitle: `本对话生成 · ${t.ratio || '16:9'}`,
            thumbUrl: imageUrl(r),
            payload: { kind: 'generated', label: r.name || `图${seq}`, snippet: `本对话已生成图片（${t.title || ''}）`, imageRef: r, thumbUrl: imageUrl(r) },
          })
          seq++
        }
      }
    }
  }
  return out.reverse()
})

function onPickSkill(sk) {
  if (!sk?.prompt) return
  creationType.value = 'agent'
  const extra = (sk.extraContext || '').trim()
  const full = extra ? `${sk.prompt}\n\n补充需求：${extra}` : sk.prompt
  sendPrompt(full)
}

function splitMessageSegments(content, refs) {
  const text = String(content || '')
  if (!text || !Array.isArray(refs) || !refs.length) return [{ type: 'text', value: text }]
  const byLabel = new Map()
  for (const r of refs) if (r?.label && !byLabel.has(r.label)) byLabel.set(r.label, r)
  if (!byLabel.size) return [{ type: 'text', value: text }]
  const escaped = [...byLabel.keys()].sort((a, b) => b.length - a.length).map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const re = new RegExp(`[@＠](${escaped.join('|')})`, 'g')
  const segs = []
  let last = 0, m
  while ((m = re.exec(text))) {
    if (m.index > last) segs.push({ type: 'text', value: text.slice(last, m.index) })
    segs.push({ type: 'chip', ref: byLabel.get(m[1]), label: m[1] })
    last = m.index + m[0].length
  }
  if (last < text.length) segs.push({ type: 'text', value: text.slice(last) })
  return segs
}

// ───── 发送对话 & SSE 流式消费 ─────
function stopStream() {
  activeBatcher?.flushNow()
  if (streamController) {
    streamController.abort()
    streamController = null
  }
  streaming.value = false
  statusText.value = ''
}

function scrollToBottom(smooth = true) {
  nextTick(() => {
    const el = feedRef.value
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
  })
}

const canSubmit = computed(() => Boolean(inputText.value.trim() || attachedRefs.value.some(r => r.imageRef)) && !uploadingImages.value)

async function sendDirectGeneration(kind) {
  const text = inputText.value.trim()
  if (!text || uploadingImages.value) return
  if (kind === 'image' && !enabledImageModels.value.length) {
    ElMessage.warning('请先在“设置 → 模型配置”中启用一个图片生成模型')
    openSettings('models', 'image')
    return
  }
  if (kind === 'video' && !enabledVideoModels.value.length) {
    ElMessage.warning('请先在“设置 → 模型配置”中启用一个视频生成模型')
    openSettings('models', 'video')
    return
  }

  composerRef.value?.closePopovers()
  noticeText.value = ''
  latestSuggestions.value = []

  const refsForTurn = attachedRefs.value.slice(0, 10).map(({ kind: rk, label, snippet, imageRef, thumbUrl, marks }) => ({
    kind: rk,
    label,
    ...(snippet ? { snippet } : {}),
    ...(imageRef ? { imageRef } : {}),
    ...(thumbUrl ? { thumbUrl } : {}),
    ...(marks?.length ? { marks } : {}),
  }))
  const mediaRefs = refsForTurn.map(r => r.imageRef).filter(Boolean)
  const resolvedTier = settings.tier && settings.tier !== 'auto' ? settings.tier : '2k'
  const selectedVideoObj = enabledVideoModels.value.find(m => m.id === settings.videoModelId)
    || enabledVideoModels.value.find(m => m.isDefault)
    || enabledVideoModels.value[0]
  const selectedVideoModelName = selectedVideoObj?.effective?.model || selectedVideoObj?.model || ''
  const resolvedVideoSize = resolveVideoSizeFromRatioAndQuality(
    settings.videoRatio || 'auto',
    settings.videoQuality || 'auto',
    selectedVideoModelName,
  )
  const resolvedVideoSeconds = clampVideoSeconds(settings.videoSeconds || '8', selectedVideoModelName, 8)
  const resolvedVideoParsed = parseVideoSize(resolvedVideoSize, selectedVideoModelName)
  const resolvedVideoResLabel = VIDEO_RESOLUTION_META[resolvedVideoParsed.resolution]?.label || resolvedVideoParsed.resolution.toUpperCase()
  const taskPayload = kind === 'video'
    ? {
      kind: 'video',
      title: text.slice(0, 24) || '视频生成',
      prompt: text,
      size: resolvedVideoSize,
      seconds: resolvedVideoSeconds,
      n: Math.max(1, Math.min(2, Number(settings.videoCount) || 1)),
      modelId: settings.videoModelId || '',
      reference: mediaRefs[0] || null,
      references: mediaRefs.slice(0, 5),
    }
    : {
      kind: 'image',
      title: text.slice(0, 24) || '图片生成',
      prompt: text,
      ratio: settings.ratio || 'auto',
      tier: resolvedTier,
      n: Math.max(1, Math.min(4, Number(settings.imageCount) || 1)),
      modelId: settings.imageModelId || '',
      references: mediaRefs.slice(0, 5),
    }

  clearComposer()
  attachedRefs.value = []

  try {
    const res = await createDirectTurn(activeSessionId.value || 'new', {
      prompt: text,
      refs: refsForTurn.map(({ thumbUrl, ...rest }) => rest),
      task: taskPayload,
      mode: mode.value,
      settings: { ...settings },
      assistantContent: kind === 'video'
        ? `已按当前设置直接提交视频生成（${resolvedVideoParsed.ratio} · ${resolvedVideoResLabel} · ${resolvedVideoSeconds}s）：`
        : settings.ratio === 'auto'
          ? `已按当前设置直接提交图片生成（智能比例 · ${taskPayload.n}张）：`
          : `已按当前设置直接提交图片生成（${settings.ratio} · ${resolvedTier.toUpperCase()} · ${taskPayload.n}张）：`,
    })
    if (res?.session?.id) activeSessionId.value = res.session.id
    if (res?.userMessage) messages.value.push(res.userMessage)
    if (res?.assistantMessage) {
      messages.value.push(res.assistantMessage)
      const targetMsg = messages.value[messages.value.length - 1]
      const taskId = targetMsg?.tasks?.[0]?.id
      refreshSessions()
      scrollToBottom()
      if (taskId) runInlineTask(targetMsg, taskId)
    }
  } catch (error) {
    ElMessage.error(error.message || '创建生成任务失败')
  }
}

async function sendPrompt(overridePrompt = '') {
  const hasOverride = typeof overridePrompt === 'string' && Boolean(overridePrompt)
  if (!hasOverride && creationType.value !== 'agent') {
    await sendDirectGeneration(creationType.value)
    return
  }
  const rawInput = hasOverride ? overridePrompt : inputText.value
  const text = rawInput.trim() || (attachedRefs.value.some(r => r.imageRef) ? '请审视我附带的参考图，给创作建议或生成方案' : '')
  if (!text || streaming.value || uploadingImages.value) return
  if (!chatConfigured.value) {
    ElMessage.warning('请先在“设置 → 模型配置”里启用一个语言模型')
    openSettings('models', 'chat')
    return
  }

  composerRef.value?.closePopovers()
  noticeText.value = ''
  latestSuggestions.value = []

  const refsForTurn = attachedRefs.value.slice(0, 10).map(({ kind, label, snippet, imageRef, thumbUrl, marks }) => ({
    kind,
    label,
    ...(snippet ? { snippet } : {}),
    ...(imageRef ? { imageRef } : {}),
    ...(thumbUrl ? { thumbUrl } : {}),
    ...(marks?.length ? { marks } : {}),
  }))
  const availableModels = {
    image: enabledImageModels.value.map(m => ({ id: m.id, label: m.label || m.model, model: m.effective.model, isDefault: m.isDefault })),
    video: enabledVideoModels.value.map(m => ({ id: m.id, label: m.label || m.model, model: m.effective.model, isDefault: m.isDefault })),
  }

  if (!overridePrompt) clearComposer()
  attachedRefs.value = []

  const tempUserId = `u_${Date.now()}`
  const tempAssistantId = `a_${Date.now()}`
  messages.value.push({ id: tempUserId, role: 'user', content: text, refs: refsForTurn, tasks: [], choices: null, thinking: '', aborted: false, createdAt: Date.now() })
  messages.value.push({ id: tempAssistantId, role: 'assistant', content: '', refs: [], tasks: [], choices: null, thinking: '', aborted: false, createdAt: Date.now() })
  const assistantIdx = messages.value.length - 1
  scrollToBottom()

  streaming.value = true
  statusText.value = '正在思考与规划…'
  const controller = new AbortController()
  streamController = controller
  const batcher = createRafBatcher(chunk => {
    const target = messages.value[assistantIdx]
    if (!target) return
    target.content += chunk
    scrollToBottom(false)
  })
  activeBatcher = batcher

  let pendingAutoRun = false

  try {
    await streamStudioChat(
      {
        config: chatConfig.value,
        sessionId: activeSessionId.value,
        mode: mode.value,
        prompt: text,
        vision: visionEnabled.value,
        refs: refsForTurn.map(({ thumbUrl, ...rest }) => rest),
        availableModels,
        settings: { ...settings },
      },
      {
        signal: controller.signal,
        onMeta(meta) {
          if (meta?.userMessageId && messages.value[assistantIdx - 1]) messages.value[assistantIdx - 1].id = meta.userMessageId
          if (meta?.sessionId) {
            activeSessionId.value = meta.sessionId
            refreshSessions()
          }
        },
        onThinking(chunk) {
          const target = messages.value[assistantIdx]
          if (target) target.thinking = (target.thinking || '') + chunk
        },
        onDelta(chunk) {
          if (!chunk) return
          statusText.value = ''
          batcher.push(chunk)
        },
        onStatus(st) {
          batcher.flushNow()
          statusText.value = st?.text || '处理中…'
        },
        onNotice(nt) {
          if (nt?.text) noticeText.value = nt.text
        },
        onChoices(payload) {
          batcher.flushNow()
          statusText.value = ''
          const target = messages.value[assistantIdx]
          if (target && payload?.choices) {
            if (payload.messageId) target.id = payload.messageId
            if (typeof payload.replaceContent === 'string') target.content = payload.replaceContent
            if (payload.thinking) target.thinking = payload.thinking
            target.choices = payload.choices
            scrollToBottom()
          }
        },
        onTasks(payload) {
          batcher.flushNow()
          statusText.value = ''
          const target = messages.value[assistantIdx]
          if (target && Array.isArray(payload?.tasks)) {
            if (payload.messageId) target.id = payload.messageId
            if (payload.thinking) target.thinking = payload.thinking
            target.tasks = payload.tasks
            pendingAutoRun = Boolean(payload.autoRun && mode.value === 'auto')
            scrollToBottom()
          }
        },
        onDone(done) {
          batcher.flushNow()
          statusText.value = ''
          const target = messages.value[assistantIdx]
          if (target) {
            if (done?.messageId) target.id = done.messageId
            if (done?.thinking) target.thinking = done.thinking
          }
          if (done?.contextStats) {
            contextStats.value = done.contextStats
            summaryDraft.value = done.contextStats.summary || ''
          }
          if (Array.isArray(done?.suggestions)) latestSuggestions.value = done.suggestions
          refreshSessions()
          scrollToBottom()
          // 仅在用户主动切换为「自动模式」且后端校验允许时直接开跑
          if (pendingAutoRun && target?.tasks?.length) {
            for (const t of target.tasks) {
              if (t.status === 'pending') runInlineTask(target, t.id)
            }
          }
        },
        onError(err) {
          batcher.flushNow()
          statusText.value = ''
          const target = messages.value[assistantIdx]
          if (target && !target.content) { target.content = `请求中断：${err.message}`; target.aborted = true }
          else ElMessage.error(err.message)
        },
      },
    )
  } catch (error) {
    batcher.flushNow()
    const target = messages.value[assistantIdx]
    if (error?.name === 'AbortError' || controller.signal.aborted) {
      if (target) {
        if (!target.content.trim() && !target.tasks?.length && !target.choices) messages.value.splice(assistantIdx, 1)
        else target.aborted = true
      }
    } else {
      if (target && !target.content.trim()) messages.value.splice(assistantIdx, 1)
      ElMessage.error(error.message || '对话失败')
    }
  } finally {
    if (streamController === controller) streamController = null
    activeBatcher = null
    statusText.value = ''
    streaming.value = false
  }
}

// ───── 交互式选择卡作答 ─────
function handleSubmitChoices(msg, { answers, customNote, promptText }) {
  if (!msg?.choices || !promptText || streaming.value) return
  msg.choices = { ...msg.choices, answered: true, answers, ...(customNote ? { customNote } : {}) }
  if (msg.id && !String(msg.id).startsWith('a_')) {
    saveStudioChoiceState(msg.id, { answers, customNote }).catch(() => {})
  }
  sendPrompt(promptText)
}

// ───── 对话流内联生图 / 生视频任务执行与持久化 ─────
function persistMessageTasks(msg) {
  if (!msg?.id || String(msg.id).startsWith('a_')) return
  saveStudioTasks(msg.id, msg.tasks || []).catch(() => {})
}

function updateTaskInMessage(msg, updatedTask) {
  msg.tasks = (msg.tasks || []).map(t => (t.id === updatedTask.id ? { ...t, ...updatedTask } : t))
  persistMessageTasks(msg)
}

async function runInlineTask(msg, taskId) {
  const idx = (msg.tasks || []).findIndex(t => t.id === taskId)
  if (idx < 0) return
  const task = msg.tasks[idx]
  if (task.status === 'running') return

  const key = `${msg.id}:${taskId}`
  const ctrl = new AbortController()
  taskAbortMap.set(key, ctrl)

  const patchTask = fields => {
    msg.tasks = msg.tasks.map(t => (t.id === taskId ? { ...t, ...fields } : t))
  }
  patchTask({ status: 'running', progress: 5, statusText: '准备生成…', error: '' })
  scrollToBottom()

  try {
    if (task.kind === 'video') {
      const { videoIds } = await executeStudioVideoTask(task, {
        signal: ctrl.signal,
        onProgress: p => patchTask(p),
      })
      const mergedVids = [...videoIds, ...(task.videoIds || []).filter(v => !videoIds.includes(v))].slice(0, 8)
      patchTask({ status: 'done', progress: 100, statusText: '已生成', videoIds: mergedVids, active: 0, error: '' })
      persistMessageTasks(msg)
      refreshSessions()
      ElMessage.success(`「${task.title || '视频'}」已生成完成`)
    } else {
      const { jobId, results } = await executeStudioImageTask(task, {
        signal: ctrl.signal,
        onProgress: p => patchTask(p),
      })
      const mergedRes = [...results, ...(task.results || [])].slice(0, 16)
      patchTask({ status: 'done', progress: 100, statusText: '已生成', jobId, results: mergedRes, active: 0, error: '' })
      persistMessageTasks(msg)
      refreshSessions()
      ElMessage.success(`「${task.title || '图片'}」已生成 ${results.length} 张`)
    }
  } catch (error) {
    if (error?.needConfig) openSettings('models', error.needConfig)
    if (ctrl.signal.aborted) {
      patchTask({ status: task.results?.length || task.videoIds?.length ? 'done' : 'canceled', progress: 0, statusText: '已取消', error: '' })
    } else {
      patchTask({ status: 'failed', progress: 0, statusText: '失败', error: error.message || '生成失败' })
    }
    persistMessageTasks(msg)
  } finally {
    taskAbortMap.delete(key)
  }
}

function stopInlineTask(msg, taskId) {
  const key = `${msg.id}:${taskId}`
  taskAbortMap.get(key)?.abort()
}

function cancelPendingTask(msg, taskId) {
  const task = (msg.tasks || []).find(t => t.id === taskId)
  if (!task) return
  updateTaskInMessage(msg, { ...task, status: 'canceled', error: '' })
  ElMessage.info('已撤下该任务，未消耗额度')
  focusComposer()
}

function quoteResultToComposer({ task, result }) {
  if (!result?.ref) return
  const label = result.name || task.title || `图${attachedRefs.value.length + 1}`
  const item = {
    kind: 'generated',
    label,
    snippet: `本对话生成图（${task.title || ''}）`,
    imageRef: result,
    thumbUrl: imageUrl(result),
  }
  const key = refKeyOf(item)
  if (!attachedRefs.value.some(r => refKeyOf(r) === key)) {
    attachedRefs.value = [...attachedRefs.value, item]
  }
  insertRefChip(item)
  focusComposer()
}

async function onSendTaskToCanvas(task) {
  try {
    const cid = await exportTaskToNewCanvas(task)
    ElMessage.success('已发送到新无限画布')
    router.push(`/canvas/${cid}`)
  } catch (error) {
    ElMessage.error('发送到画布失败：' + error.message)
  }
}

async function onSaveResultToAssets({ task, result }) {
  try {
    await saveResultToAiAssets(result, result.name || task.title || 'Agent 作品')
    ElMessage.success('已存入 AI 资产库')
  } catch (error) {
    ElMessage.error('存入资产库失败：' + error.message)
  }
}

// ───── 图片放大灯箱 + Mark 标点局部改图 ─────
const lightbox = reactive({ open: false, items: [], index: 0, taskTitle: '', markMode: false, marks: [], dragBox: null })
const markStageRef = ref(null)
let markDragStart = null
const currentLightboxItem = computed(() => lightbox.items[lightbox.index] || null)

function openImageLightbox({ task, index = 0, markMode = false }) {
  const list = (task?.results || []).map((r, i) => ({
    refItem: r,
    url: imageUrl(r),
    label: r.name || `${task.title || '图片'} #${i + 1}`,
  }))
  if (!list.length) return
  lightbox.items = list
  lightbox.index = Math.min(Math.max(0, index), list.length - 1)
  lightbox.taskTitle = task.title || '生成图'
  lightbox.markMode = Boolean(markMode)
  lightbox.marks = []
  lightbox.dragBox = null
  lightbox.open = true
}

function stepLightbox(delta) {
  if (lightbox.items.length <= 1) return
  lightbox.index = (lightbox.index + delta + lightbox.items.length) % lightbox.items.length
  lightbox.marks = []
}

const clamp01 = n => Math.round(Math.max(0, Math.min(1, n)) * 1000) / 1000
function stagePoint(e) {
  const rect = markStageRef.value?.getBoundingClientRect()
  if (!rect || !rect.width || !rect.height) return null
  return { x: clamp01((e.clientX - rect.left) / rect.width), y: clamp01((e.clientY - rect.top) / rect.height), px: e.clientX, py: e.clientY }
}
function onMarkDown(e) {
  if (!lightbox.markMode || e.button !== 0 || lightbox.marks.length >= 6) return
  const pt = stagePoint(e)
  if (!pt) return
  e.preventDefault()
  markDragStart = pt
  lightbox.dragBox = null
  const onMove = ev => {
    const cur = stagePoint(ev)
    if (!cur || !markDragStart) return
    if (Math.hypot(cur.px - markDragStart.px, cur.py - markDragStart.py) >= 12) {
      lightbox.dragBox = { x: Math.min(markDragStart.x, cur.x), y: Math.min(markDragStart.y, cur.y), w: clamp01(Math.abs(cur.x - markDragStart.x)), h: clamp01(Math.abs(cur.y - markDragStart.y)) }
    } else lightbox.dragBox = null
  }
  const onUp = ev => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    if (!markDragStart) return
    const cur = stagePoint(ev) || markDragStart
    const nextIdx = lightbox.marks.length + 1
    if (Math.hypot(cur.px - markDragStart.px, cur.py - markDragStart.py) >= 12 && lightbox.dragBox?.w > 0.015 && lightbox.dragBox?.h > 0.015) {
      lightbox.marks = [...lightbox.marks, { index: nextIdx, ...lightbox.dragBox }]
    } else {
      lightbox.marks = [...lightbox.marks, { index: nextIdx, x: markDragStart.x, y: markDragStart.y }]
    }
    markDragStart = null
    lightbox.dragBox = null
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
}
function removeMark(idx) {
  lightbox.marks = lightbox.marks.filter((_, i) => i !== idx).map((m, i) => ({ ...m, index: i + 1 }))
}
function applyMarksToComposer() {
  const cur = currentLightboxItem.value
  if (!cur || !lightbox.marks.length) return
  const item = {
    kind: 'generated',
    label: cur.label,
    snippet: `已标记 ${lightbox.marks.length} 处局部修改位置`,
    imageRef: cur.refItem,
    thumbUrl: cur.url,
    marks: lightbox.marks.map(m => ({ ...m })),
  }
  const key = refKeyOf(item)
  const existsIdx = attachedRefs.value.findIndex(r => refKeyOf(r) === key)
  if (existsIdx >= 0) attachedRefs.value = attachedRefs.value.map((r, i) => (i === existsIdx ? item : r))
  else attachedRefs.value = [...attachedRefs.value, item]
  lightbox.open = false
  insertRefChip(item)
  ElMessage.success(`已带入 ${item.marks.length} 处标点，直接说出局部修改要求即可`)
  focusComposer()
}

onBeforeUnmount(() => {
  stopStream()
  for (const ctrl of taskAbortMap.values()) ctrl.abort()
  taskAbortMap.clear()
})
</script>

<template>
  <section
    class="ags-page"
    :class="{ 'is-dragging': draggingFiles }"
    aria-label="Agent 创作室"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <!-- 左侧创作历史边栏 -->
    <aside v-show="sidebarOpen" class="ags-sidebar" aria-label="创作历史记录">
      <div class="ags-sidebar-head">
        <button type="button" class="ags-new-btn" @click="startNewCreation">
          <IconPlus :size="15" />新建创作
        </button>
        <ElTooltip content="收起历史栏">
          <button type="button" class="cag-icon-btn" aria-label="收起历史栏" @click="sidebarOpen = false">
            <IconLayoutSidebarLeftCollapse :size="17" />
          </button>
        </ElTooltip>
      </div>

      <div class="ags-session-list">
        <div
          v-for="s in sessions"
          :key="s.id"
          class="ags-session-item"
          :class="{ 'is-active': s.id === activeSessionId }"
          @click="openSession(s.id)"
        >
          <img v-if="s.cover" class="ags-session-thumb" :src="s.cover" alt="" loading="lazy" />
          <span v-else class="ags-session-icon"><IconSparkles :size="14" /></span>
          <div class="ags-session-meta">
            <strong>{{ s.title }}</strong>
            <span>{{ s.messageCount || 0 }} 条消息</span>
          </div>
          <button
            type="button"
            class="ags-session-del"
            title="删除该创作对话"
            aria-label="删除对话"
            @click.stop="onDeleteSession(s.id)"
          >
            <IconTrash :size="13" />
          </button>
        </div>
        <p v-if="!sessions.length" class="ags-sidebar-empty">还没有历史创作对话，在右侧开始你的第一个作品吧。</p>
      </div>
    </aside>

    <!-- 主创作舞台 -->
    <div class="ags-main">
      <!-- 顶部轻量工具条 -->
      <header class="ags-topbar">
        <div class="ags-topbar-left">
          <ElTooltip v-if="!sidebarOpen" content="展开历史栏">
            <button type="button" class="cag-icon-btn" aria-label="展开历史栏" @click="sidebarOpen = true">
              <IconLayoutSidebarLeftExpand :size="17" />
            </button>
          </ElTooltip>
          <ElTooltip v-if="!sidebarOpen" content="新建创作">
            <button type="button" class="cag-icon-btn" aria-label="新建创作" @click="startNewCreation">
              <IconPlus :size="17" />
            </button>
          </ElTooltip>
          <span v-if="!isEmptyLanding" class="ags-active-title">
            {{ sessions.find(s => s.id === activeSessionId)?.title || '新创作' }}
          </span>
        </div>

        <div class="ags-topbar-right">
          <ElTooltip v-if="!isEmptyLanding" content="会话上下文压缩与记忆摘要">
            <button
              type="button"
              class="ags-top-pill"
              :class="{ 'is-active': contextOpen }"
              @click="contextOpen = !contextOpen"
            >
              <IconStack2 :size="14" />
              <span>{{ contextStats?.compactedCount ? `已压缩 ${contextStats.compactedCount} 条` : `上下文 ${contextStats?.activeCount || messages.length} 条` }}</span>
            </button>
          </ElTooltip>
          <button v-if="!isEmptyLanding" type="button" class="ags-top-pill" @click="router.push('/canvas')">
            <IconExternalLink :size="14" />切换无限画布
          </button>
        </div>
      </header>

      <!-- L2 会话压缩下拉面板 -->
      <section v-if="contextOpen && !isEmptyLanding" class="ags-context-drawer">
        <div class="cag-memory-head">
          <strong>会话上下文与增量压缩</strong>
          <span v-if="contextStats" class="cag-context-stat-pill">
            活跃 {{ contextStats.activeCount }}/{{ contextStats.highWaterCount }} 条 · ~{{ formatTokenShort(contextStats.estimatedTokens) }} tok
          </span>
        </div>
        <div class="cag-context-actions">
          <button type="button" class="cag-mini-btn is-accent" :disabled="compacting || streaming || (contextStats?.activeCount ?? messages.length) < 4" @click="onCompactSession">
            <IconLoader2 v-if="compacting" :size="13" class="cag-spin" />
            <IconStack2 v-else :size="13" />
            {{ compacting ? '压缩中…' : '立即压缩会话' }}
          </button>
          <button v-if="contextStats?.summary" type="button" class="cag-mini-btn" :disabled="savingSummary" @click="onSaveSummary(true)">清空摘要</button>
          <button type="button" class="cag-mini-btn" style="margin-left: auto;" @click="contextOpen = false">关闭</button>
        </div>
        <div class="cag-memory-box">
          <textarea v-model="summaryDraft" data-bare class="cag-memory-textarea" style="min-height: 76px;" placeholder="长对话自动或手动压缩后，这里保留锚定四节记忆（目标 / 否决项 / 资产 / 进度）…" />
        </div>
        <div class="cag-memory-foot">
          <span>超过 14 条消息自动增量压缩，保留最近 6 条原文</span>
          <button type="button" class="cag-btn is-primary" style="flex: 0 0 auto;" :disabled="savingSummary || summaryDraft === (contextStats?.summary || '')" @click="onSaveSummary(false)">保存摘要</button>
        </div>
      </section>

      <div v-if="noticeText" class="cag-notice-bar ags-notice" role="status">
        <span>{{ noticeText }}</span>
        <button type="button" class="cag-ref-chip-x" @click="noticeText = ''"><IconX :size="12" /></button>
      </div>

      <!-- ═══ 空态：即梦同款居中启动页 ═══ -->
      <div v-if="isEmptyLanding" class="ags-hero-stage">
        <div class="ags-hero-inner">
          <h1 class="ags-hero-title">你好，今天想要创作什么？</h1>

          <div class="ags-hero-switch" role="tablist" aria-label="创作模式切换">
            <button type="button" class="is-active" role="tab" aria-selected="true">对话生成</button>
            <button type="button" role="tab" aria-selected="false" @click="router.push('/canvas')">画布</button>
          </div>

          <!-- 居中大输入框（复刻即梦 Agent / 图片生成 / 视频生成 构图） -->
          <AgentStudioComposer
            ref="composerRef"
            v-model="inputText"
            v-model:creation-type="creationType"
            v-model:mode="mode"
            v-model:selected-drama-id="selectedDramaId"
            :hero="true"
            :vision-enabled="visionEnabled"
            :settings="settings"
            :attached-refs="attachedRefs"
            :enabled-image-models="enabledImageModels"
            :enabled-video-models="enabledVideoModels"
            :chat-configured="chatConfigured"
            :streaming="streaming"
            :uploading-images="uploadingImages"
            :can-submit="canSubmit"
            :session-generated-images="sessionGeneratedImages"
            :ai-assets="aiAssets"
            :category-label="categoryLabel"
            :drama-projects="dramaProjects"
            :drama-assets-map="dramaAssetsMap"
            :extract-drama-image-ref="extractDramaImageRef"
            @toggle-vision="toggleVision"
            @pick-files="fileInputRef?.click()"
            @paste-files="uploadLocalImages"
            @remove-ref="removeRef"
            @pick-mention="onPickMentionPayload"
            @load-library="loadAiAssets().catch(() => {})"
            @load-drama="ensureDramaProjects().then(() => { if (selectedDramaId) ensureDramaAssets(selectedDramaId) })"
            @submit="sendPrompt()"
            @stop="stopStream"
            @pick-skill="onPickSkill"
          />

          <!-- 灵感快捷示例 -->
          <div class="ags-starter-row">
            <button v-for="st in STARTERS" :key="st" type="button" class="ags-starter-pill" @click="sendPrompt(st)">
              {{ st }}
            </button>
          </div>
        </div>
      </div>

      <!-- ═══ 对话态：即梦同款居中对话流 + 内联生图/生视频 ═══ -->
      <template v-else>
        <div ref="feedRef" class="ags-feed" role="log" aria-live="polite">
          <div class="ags-feed-inner">
            <div v-for="msg in messages" :key="msg.id" class="ags-turn" :class="`is-${msg.role}`">
              <!-- 用户消息 -->
              <template v-if="msg.role === 'user'">
                <div v-if="msg.refs?.length" class="cag-msg-refs">
                  <span v-for="(r, i) in msg.refs" :key="i" class="canvas-mention-chip">
                    <img v-if="r.thumbUrl || r.imageRef" :src="r.thumbUrl || imageUrl(r.imageRef)" alt="" />
                    <span class="canvas-mention-chip-label">{{ r.label }}</span>
                  </span>
                </div>
                <div class="ags-user-bubble">
                  <template v-for="(seg, sIdx) in splitMessageSegments(msg.content, msg.refs)" :key="sIdx">
                    <span v-if="seg.type === 'chip'" class="canvas-mention-chip">
                      <img v-if="seg.ref?.thumbUrl || seg.ref?.imageRef" :src="seg.ref.thumbUrl || imageUrl(seg.ref.imageRef)" alt="" />
                      <span class="canvas-mention-chip-label">{{ seg.label }}</span>
                    </span>
                    <template v-else>{{ seg.value }}</template>
                  </template>
                </div>
              </template>

              <!-- Agent 导演回复 -->
              <template v-else>
                <div class="ags-assistant-block">
                  <!-- 可折叠思考与规划状态栏（对应即梦「已完成 >」） -->
                  <button
                    v-if="msg.thinking"
                    type="button"
                    class="ags-thinking-toggle"
                    @click="toggleThinking(msg.id)"
                  >
                    <span>已完成</span>
                    <component :is="expandedThinking.has(msg.id) ? IconChevronDown : IconChevronRight" :size="14" />
                  </button>
                  <div v-if="msg.thinking && expandedThinking.has(msg.id)" class="ags-thinking-box">
                    {{ msg.thinking }}
                  </div>

                  <div v-if="msg.content" class="ags-assistant-text cag-md" v-html="renderSafeAgentMarkdown(msg.content)" />

                  <!-- 逐步向导选择框 -->
                  <CanvasAgentChoiceCard
                    v-if="msg.choices"
                    :choices="msg.choices"
                    :disabled="streaming"
                    @submit="handleSubmitChoices(msg, $event)"
                  />

                  <!-- 内联生图 / 生视频任务卡 -->
                  <div v-if="msg.tasks?.length" class="ags-tasks-stack">
                    <AgentMediaTaskCard
                      v-for="task in msg.tasks"
                      :key="task.id"
                      :task="task"
                      :image-models="enabledImageModels"
                      :video-models="enabledVideoModels"
                      :session-images="sessionGeneratedImages"
                      :disabled="streaming"
                      @run="runInlineTask(msg, task.id)"
                      @stop-task="stopInlineTask(msg, task.id)"
                      @cancel-task="cancelPendingTask(msg, task.id)"
                      @update-task="updateTaskInMessage(msg, $event)"
                      @quote="quoteResultToComposer"
                      @preview-image="openImageLightbox"
                      @send-canvas="onSendTaskToCanvas"
                      @save-asset="onSaveResultToAssets"
                    />
                  </div>

                  <span v-if="msg.aborted" class="cag-msg-aborted">已停止生成</span>
                </div>
              </template>
            </div>

            <div v-if="streaming && statusText" class="cag-status-pill" role="status">
              <IconLoader2 :size="14" class="cag-spin" />
              <span>{{ statusText }}</span>
            </div>

            <div v-if="!streaming && latestSuggestions.length" class="cag-suggestions">
              <button v-for="sug in latestSuggestions" :key="sug" type="button" class="cag-suggest-chip" @click="sendPrompt(sug)">
                {{ sug }}
              </button>
            </div>
          </div>
        </div>

        <!-- 底部固定对话输入栏 -->
        <div class="ags-bottom-composer">
          <AgentStudioComposer
            ref="composerRef"
            v-model="inputText"
            v-model:creation-type="creationType"
            v-model:mode="mode"
            v-model:selected-drama-id="selectedDramaId"
            :hero="false"
            :vision-enabled="visionEnabled"
            :settings="settings"
            :attached-refs="attachedRefs"
            :enabled-image-models="enabledImageModels"
            :enabled-video-models="enabledVideoModels"
            :chat-configured="chatConfigured"
            :streaming="streaming"
            :uploading-images="uploadingImages"
            :can-submit="canSubmit"
            :session-generated-images="sessionGeneratedImages"
            :ai-assets="aiAssets"
            :category-label="categoryLabel"
            :drama-projects="dramaProjects"
            :drama-assets-map="dramaAssetsMap"
            :extract-drama-image-ref="extractDramaImageRef"
            @toggle-vision="toggleVision"
            @pick-files="fileInputRef?.click()"
            @paste-files="uploadLocalImages"
            @remove-ref="removeRef"
            @pick-mention="onPickMentionPayload"
            @load-library="loadAiAssets().catch(() => {})"
            @load-drama="ensureDramaProjects().then(() => { if (selectedDramaId) ensureDramaAssets(selectedDramaId) })"
            @submit="sendPrompt()"
            @stop="stopStream"
            @pick-skill="onPickSkill"
          />
        </div>
      </template>

      <input ref="fileInputRef" hidden type="file" accept="image/png,image/jpeg,image/webp" multiple @change="onPickFiles" />
    </div>

    <!-- 图片灯箱 + Mark 标点局部改图 -->
    <AppDialog v-model="lightbox.open" :title="lightbox.items.length > 1 ? `${lightbox.taskTitle} (${lightbox.index + 1}/${lightbox.items.length})` : lightbox.taskTitle" :width="920">
      <div v-if="currentLightboxItem" class="canvas-lightbox">
        <div class="canvas-lightbox-stage">
          <button v-if="lightbox.items.length > 1" type="button" class="canvas-lightbox-nav is-prev" @click="stepLightbox(-1)"><IconChevronLeft :size="20" /></button>
          <div ref="markStageRef" class="canvas-mark-stage" :class="{ 'is-marking': lightbox.markMode }" @pointerdown="onMarkDown">
            <img class="canvas-preview-large" :src="currentLightboxItem.url" :alt="currentLightboxItem.label" draggable="false" />
            <div v-if="lightbox.dragBox" class="canvas-mark-box is-dragging" :style="{ left: `${lightbox.dragBox.x * 100}%`, top: `${lightbox.dragBox.y * 100}%`, width: `${lightbox.dragBox.w * 100}%`, height: `${lightbox.dragBox.h * 100}%` }" />
            <template v-for="(m, idx) in lightbox.marks" :key="m.index">
              <div v-if="m.w && m.h" class="canvas-mark-box" :style="{ left: `${m.x * 100}%`, top: `${m.y * 100}%`, width: `${m.w * 100}%`, height: `${m.h * 100}%` }">
                <button type="button" class="canvas-mark-pin is-corner" @pointerdown.stop @click.stop="removeMark(idx)">{{ m.index }}</button>
              </div>
              <button v-else type="button" class="canvas-mark-pin" :style="{ left: `${m.x * 100}%`, top: `${m.y * 100}%` }" @pointerdown.stop @click.stop="removeMark(idx)">{{ m.index }}</button>
            </template>
          </div>
          <button v-if="lightbox.items.length > 1" type="button" class="canvas-lightbox-nav is-next" @click="stepLightbox(1)"><IconChevronRight :size="20" /></button>
        </div>
        <div class="canvas-lightbox-bar">
          <span class="canvas-lightbox-caption">
            {{ lightbox.markMode ? (lightbox.marks.length ? `已标记 ${lightbox.marks.length} 处（点击红圈移除）` : '在图片上点击打点，或拖拽框选局部区域') : currentLightboxItem.label }}
          </span>
          <div class="canvas-lightbox-actions">
            <el-button :type="lightbox.markMode ? 'warning' : 'default'" @click="lightbox.markMode = !lightbox.markMode">
              <IconFocus2 :size="15" />{{ lightbox.markMode ? '退出标点' : '标点改图' }}
            </el-button>
            <el-button v-if="lightbox.marks.length" @click="lightbox.marks = []"><IconEraser :size="15" />清空</el-button>
            <el-button v-if="lightbox.marks.length" type="primary" @click="applyMarksToComposer"><IconSparkles :size="15" />发给 Agent 局部改图 ({{ lightbox.marks.length }})</el-button>
            <a class="el-button" :class="{ 'el-button--primary': !lightbox.marks.length }" :href="currentLightboxItem.url + '?download=1'" download><IconDownload :size="15" />下载原图</a>
          </div>
        </div>
      </div>
    </AppDialog>
  </section>
</template>
