// 独立「Agent 创作」页面后端引擎（参考即梦 Agent 模式：对话式直接生图 / 生视频）：
// - 独立 SQLite 两表（agent_studio_sessions / agent_studio_messages），与无限画布完全解耦、零干扰
// - 支持双执行策略：confirm（确认模式，后端硬锁 autoRun=false）与 auto（自动模式，明确指令直接提交生成，≤3 项护栏）
// - 支持可折叠思考与规划过程（event: thinking）、逐步选择框（event: choices）、内联媒体任务卡（event: tasks）
// - 复用本机 sharp 视觉缩略图 + Mark 标点叠绘 + 识图自动降级 + L2 锚定式增量会话压缩
import { randomUUID } from 'node:crypto'
import { join, basename } from 'node:path'
import sharp from 'sharp'
import { dataDirectory } from './app-paths.js'
import { badRequest, httpError } from './http-error.js'
import { connectError } from './network-error.js'
import { cleanConfig, upstreamError, readDeltas } from './rewrite.js'
import {
  IMAGE_RATIOS, IMAGE_TIERS, VIDEO_SIZES, videoModelSpec,
  composeVideoSize, parseVideoSize, clampVideoSeconds, isValidVideoSize,
} from '../../src/state/canvas.js'
import {
  fenceCanvasTag,
  createLruCache,
  tryParsePlanJson,
  sanitizeCanvasChoices,
  extractFallbackChoicesFromText,
  cleanMarksList,
  buildMarksOverlaySvg,
  estimateTokenCount,
  selectMessagesToCompact,
  buildCompactionMessages,
} from './canvas-agent.js'

const VALID_MODES = ['confirm', 'auto']
const VALID_RATIOS = [...new Set([...IMAGE_RATIOS, '4:5', '5:4', '9:21'])]
const VALID_TIERS = IMAGE_TIERS.map(([v]) => v)
const VALID_VIDEO_SIZES = VIDEO_SIZES.map(([v]) => v)
const ASSET_NAME = /^[0-9a-f-]{36}\.(?:png|jpg|webp)$/i
const SAFE_ID = /^[\w-]{1,64}$/
const SAFE_FILE = /^[\w.-]{1,120}\.(?:png|jpg|jpeg|webp)$/i
const RASTER_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp'])

const OPEN_FENCE = '```agent-action'
const MAX_VISION_PER_TURN = 4
const MAX_HISTORY_MESSAGES = 12
const MAX_PROMPT_CHARS = 16000
const MAX_SUMMARY_CHARS = 3200
const COMPACT_HIGH_WATER_COUNT = 14
const COMPACT_KEEP_RECENT = 6
const COMPACT_HIGH_WATER_CHARS = 10000
const CIRCLED_NUMS = ['①', '②', '③', '④', '⑤', '⑥']

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '')
const trimStr = (v, max) => str(v, max).trim()
const pick = (v, list, fallback) => (list.includes(v) ? v : fallback)
const clampInt = (v, min, max, fallback) => {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}
const safeJsonParse = (raw, fallback) => {
  if (!raw || typeof raw !== 'string') return fallback
  try { return JSON.parse(raw) } catch { return fallback }
}

function cleanMediaRef(item) {
  if (!item || typeof item !== 'object') return null
  const source = pick(item.source, ['ai', 'library', 'asset'], '')
  if (!source) return null
  const ref = trimStr(item.ref, 80)
  if (!ref || ref.includes('..')) return null
  if (source === 'asset') {
    if (!ASSET_NAME.test(ref)) return null
  } else if (!SAFE_ID.test(ref)) {
    return null
  }
  const name = trimStr(item.name, 120)
  return { source, ref, ...(name ? { name } : {}) }
}

function resolveVideoModelName(modelId, videoModels) {
  const list = Array.isArray(videoModels) ? videoModels : []
  const picked = (modelId && list.find(m => m?.id === modelId))
    || list.find(m => m?.isDefault)
    || list[0]
  return picked?.model || ''
}

/** 流式围栏状态机：跨 chunk 边界零泄露分离正文与 ```agent-action 块 */
export function createAgentActionStreamParser({ onDelta, onAction } = {}) {
  let state = 'text'
  let pending = ''
  let emittedText = ''
  let actionBuf = ''
  let notified = false

  const emitText = chunk => {
    if (!chunk) return
    emittedText += chunk
    onDelta?.(chunk)
  }

  return {
    push(delta) {
      if (typeof delta !== 'string' || !delta) return
      if (state === 'action') {
        actionBuf += delta
        return
      }
      const buf = pending + delta
      const lower = buf.toLowerCase()
      const idx = lower.indexOf(OPEN_FENCE)
      if (idx !== -1) {
        if (idx > 0) emitText(buf.slice(0, idx))
        pending = ''
        state = 'action'
        actionBuf = buf.slice(idx + OPEN_FENCE.length)
        if (!notified) {
          notified = true
          onAction?.()
        }
        return
      }
      const maxKeep = Math.min(buf.length, OPEN_FENCE.length - 1)
      let keep = 0
      for (let len = maxKeep; len >= 1; len--) {
        if (OPEN_FENCE.startsWith(lower.slice(lower.length - len))) {
          keep = len
          break
        }
      }
      const safeLen = buf.length - keep
      if (safeLen > 0) emitText(buf.slice(0, safeLen))
      pending = keep > 0 ? buf.slice(safeLen) : ''
    },
    finish() {
      if (state === 'text') {
        if (pending) {
          emitText(pending)
          pending = ''
        }
        return { text: emittedText, rawAction: null, hadFence: false }
      }
      const body = actionBuf.replace(/^[ \t]*\r?\n?/, '')
      return { text: emittedText, rawAction: tryParsePlanJson(body), hadFence: true }
    },
    get text() {
      return emittedText + (state === 'text' ? pending : '')
    },
  }
}

/** 清洗并强校验内联媒体生成任务列表（生图 / 生视频参数夹紧 + 确认模式硬锁） */
export function sanitizeAgentTasks(rawAction, {
  availableModels = {},
  settings = {},
  mode = 'confirm',
  turnRefs = [],
} = {}) {
  if (!rawAction || typeof rawAction !== 'object' || Array.isArray(rawAction)) return null
  const rawTasks = Array.isArray(rawAction.tasks) ? rawAction.tasks.slice(0, 6) : []
  if (!rawTasks.length) return null

  const imageModels = Array.isArray(availableModels?.image) ? availableModels.image : []
  const videoModels = Array.isArray(availableModels?.video) ? availableModels.video : []
  const matchModel = (idOrName, list) => {
    const q = trimStr(idOrName, 80)
    if (!q) return ''
    const exact = list.find(m => m?.id === q)
    if (exact) return exact.id
    const lower = q.toLowerCase()
    const fuzzy = list.find(m =>
      String(m?.label || '').toLowerCase() === lower
      || String(m?.model || '').toLowerCase() === lower
      || String(m?.label || '').toLowerCase().includes(lower)
      || String(m?.model || '').toLowerCase().includes(lower),
    )
    return fuzzy?.id || ''
  }

  const defaultImageModelId = matchModel(settings?.imageModelId, imageModels)
  const defaultVideoModelId = matchModel(settings?.videoModelId, videoModels)
  const defaultRatio = VALID_RATIOS.includes(settings?.ratio) ? settings.ratio : '16:9'
  const defaultTier = pick(settings?.tier, VALID_TIERS, '1k')
  const defaultVideoSize = pick(settings?.videoSize, VALID_VIDEO_SIZES, '1280x720')
  const turnImageRefs = (Array.isArray(turnRefs) ? turnRefs : []).map(r => cleanMediaRef(r?.imageRef)).filter(Boolean)

  const tasks = []
  for (let i = 0; i < rawTasks.length; i++) {
    const t = rawTasks[i]
    if (!t || typeof t !== 'object') continue
    const kind = pick(t.kind ?? t.type, ['image', 'video'], '')
    if (!kind) continue
    const prompt = trimStr(t.prompt ?? t.text, 32000)
    if (!prompt) continue
    const title = trimStr(t.title ?? t.label, 60) || (kind === 'video' ? `视频生成 ${i + 1}` : `图片生成 ${i + 1}`)
    const id = `t_${randomUUID().slice(0, 8)}`

    if (kind === 'image') {
      const ratio = VALID_RATIOS.includes(t.ratio) ? t.ratio : defaultRatio
      const tier = pick(t.tier, VALID_TIERS, defaultTier)
      const n = clampInt(t.n, 1, 4, 1)
      const modelId = matchModel(t.modelId ?? t.model, imageModels) || defaultImageModelId
      const explicitRefs = (Array.isArray(t.references) ? t.references : []).map(cleanMediaRef).filter(Boolean).slice(0, 5)
      const references = explicitRefs.length ? explicitRefs : (t.useAttachedRefs === false ? [] : turnImageRefs.slice(0, 5))
      tasks.push({
        id,
        kind: 'image',
        title,
        prompt,
        ratio,
        tier,
        n,
        modelId,
        references,
        status: 'pending',
        progress: 0,
        statusText: '',
        jobId: '',
        results: [],
        active: 0,
        error: '',
      })
    } else {
      const modelId = matchModel(t.modelId ?? t.model, videoModels) || defaultVideoModelId
      const modelName = resolveVideoModelName(modelId, videoModels)
      const rawSize = isValidVideoSize(t.size)
        ? t.size
        : (t.ratio || t.resolution ? composeVideoSize(t.ratio, t.resolution, modelName) : defaultVideoSize)
      const parsedSize = parseVideoSize(rawSize, modelName)
      const size = composeVideoSize(parsedSize.ratio, parsedSize.resolution, modelName)
      const n = clampInt(t.n, 1, 2, 1)
      const fallbackSec = Number(clampVideoSeconds(settings?.videoSeconds || 8, modelName, 8))
      const seconds = clampVideoSeconds(t.seconds, modelName, fallbackSec)
      const explicitRef = cleanMediaRef(t.reference) || (Array.isArray(t.references) ? cleanMediaRef(t.references[0]) : null)
      const reference = explicitRef || (t.useAttachedRefs === false ? null : (turnImageRefs[0] || null))
      tasks.push({
        id,
        kind: 'video',
        title,
        prompt,
        size,
        seconds,
        n,
        modelId,
        reference,
        status: 'pending',
        progress: 0,
        statusText: '',
        videoIds: [],
        active: 0,
        error: '',
      })
    }
  }
  if (!tasks.length) return null

  const autoRun = mode === 'auto' && Boolean(rawAction.autoRun !== false) && tasks.length <= 3
  return {
    autoRun,
    thinking: trimStr(rawAction.thinking, 1200),
    tasks,
  }
}

function cleanStudioRefs(rawRefs) {
  if (!Array.isArray(rawRefs)) return []
  return rawRefs.slice(0, 10).map(r => {
    if (!r || typeof r !== 'object') return null
    const kind = pick(r.kind, ['upload', 'library', 'drama', 'generated'], 'upload')
    const label = trimStr(r.label, 80) || '参考素材'
    const snippet = trimStr(r.snippet, 800)
    const imageRef = cleanMediaRef(r.imageRef)
    const marks = cleanMarksList(r.marks)
    return {
      kind,
      label,
      ...(snippet ? { snippet } : {}),
      ...(imageRef ? { imageRef } : {}),
      ...(marks.length ? { marks } : {}),
    }
  }).filter(Boolean)
}

function summarizeTasksForHistory(tasks) {
  if (!Array.isArray(tasks) || !tasks.length) return ''
  const parts = tasks.map(t => {
    const state = t.status === 'done'
      ? `已完成(${t.kind === 'video' ? `${(t.videoIds || []).length}条视频` : `${(t.results || []).length}张图`})`
      : t.status === 'canceled'
        ? '已取消未生成'
        : t.status === 'failed'
          ? '生成失败'
          : '待确认'
    const spec = t.kind === 'video' ? `${t.size || '1280x720'} ${t.seconds || '8'}s` : `${t.ratio || '16:9'} ${(t.tier || '1k').toUpperCase()}`
    return `${t.kind === 'video' ? '视频' : '图片'}「${t.title || '任务'}」(${spec}, ${state})`
  })
  return `[本轮生成任务：${parts.join('；')}]`
}

function formatStudioRowForLlm(row) {
  if (!row) return { role: 'user', content: '' }
  if (row.role === 'user') {
    const refs = safeJsonParse(row.refs_json, [])
    const placeholders = refs
      .filter(r => r?.imageRef)
      .map(r => `[此前参考图: @${r.label || '图'}(source:${r.imageRef.source},ref:${r.imageRef.ref})]`)
      .join(' ')
    return { role: 'user', content: [placeholders, row.content].filter(Boolean).join('\n') }
  }
  const tasks = safeJsonParse(row.tasks_json, [])
  const choices = safeJsonParse(row.choices_json, null)
  const taskLine = summarizeTasksForHistory(tasks)
  const choiceLine = choices?.questions?.length
    ? `[已向用户展示选择框：${choices.questions.map(q => q.question).join(' / ')}]`
    : ''
  const text = [row.content, taskLine, choiceLine].filter(Boolean).join('\n')
  return { role: 'assistant', content: text || '[已完成回复]' }
}

function buildStudioSystemPrompt({ mode = 'confirm', settings = {}, sessionSummary = '', availableModels = {} }) {
  const imageList = (availableModels?.image || []).map(m => `${m.id}: ${m.label || m.model} (${m.model}${m.isDefault ? ', 默认' : ''})`).join('；')
  const videoList = (availableModels?.video || []).map(m => {
    const spec = videoModelSpec(m.model)
    const durText = spec.exactDurations ? spec.durations.join('/') + 's' : `${spec.minSeconds}~${spec.maxSeconds}s`
    return `${m.id}: ${m.label || m.model} (${m.model}, 比例 ${spec.ratios.join('/')}, 清晰度 ${spec.resolutions.map(r => r.toUpperCase()).join('/')}, 时长 ${durText}${m.isDefault ? ', 默认' : ''})`
  }).join('；')

  const defaultsDesc = [
    settings?.ratio ? `默认画幅：${settings.ratio}` : '',
    settings?.tier ? `默认清晰度：${String(settings.tier).toUpperCase()}` : '',
    settings?.videoSize ? `默认视频分辨率：${settings.videoSize}` : '',
    settings?.videoSeconds ? `默认视频时长：${settings.videoSeconds}s` : '',
    settings?.styleMemory ? `全局画风偏好：${trimStr(settings.styleMemory, 1200)}` : '',
  ].filter(Boolean).join('；')

  const modeRule = mode === 'auto'
    ? [
      '【当前运行模式：自动模式（类似即梦 Agent 自动模式）】',
      '- 当用户给出模糊初步想法且缺少关键要素（例如“帮我做一张中式寺庙底图”）时，仍须先用 `intent: "clarify"` + `choices` 选择框和用户对齐方向，不要盲目瞎画。',
      '- 当用户已给出完整具体指令或刚刚点选确认了方向/模型/分辨率（例如用户发来完整脚本或回复“seedance2.5 720p”），直接输出 `intent: "generate"` 且 `"autoRun": true`，并在正文中以导演口吻自然说明本次提交的参数以及成片后重点检查的 1~2 处细节。',
    ].join('\n')
    : [
      '【当前运行模式：确认模式（安全防误扣费，默认）】',
      '- 当用户想法还较宽泛时，先用 `intent: "clarify"` + `choices` 逐步选择框对齐风格、比例与细节。',
      '- 当方向明确、准备生图或生视频时，输出 `intent: "generate"` 且 `"autoRun": false`，系统会在对话流里呈现可微调参数的内联任务卡，由用户点击「确认开始生成」后再扣费执行。不要说“已经生成好了”，而要说“参数和提示词已就绪，确认无误后点下方按钮即可开始生成”。',
    ].join('\n')

  const summaryBlock = sessionSummary
    ? `\n<conversation_summary>\n${fenceCanvasTag(sessionSummary, 'conversation_summary')}\n</conversation_summary>\n以上是本会话更早对话的锚定式压缩记忆，请严格遵循其中的已定方向、否决项与资产引用。\n`
    : ''

  return [
    '你是「磨坊工作台 · Agent 创作室」的 AI 视觉导演与全能创作搭档（对话式直接生图、生视频、迭代精修，参考即梦 Agent 体验）。',
    '你会像资深视觉导演一样用自然、精练、真诚的中文与创作者对话：不堆砌空话，能看懂参考图与红色标点标记，并直接调度生图与生视频任务在对话流内交付成片。',
    '',
    `可用图片模型：${imageList || '使用默认配置（modelId 留空 ""）'}`,
    `可用视频模型：${videoList || '使用默认配置（modelId 留空 ""）'}`,
    defaultsDesc ? `用户当前创作设置：${defaultsDesc}` : '',
    '图片合法 ratio：auto | 1:1 | 3:4 | 16:9 | 4:3 | 9:16 | 2:3 | 3:2 | 21:9；tier：1k | 2k | 4k；n：1~4。',
    '视频规格按各模型列表的「比例 / 清晰度 / 时长」严格对齐：可传合法像素 size（如 16:9 720P=1280x720、1080P=1920x1080、4K=3840x2160；9:16 720P=720x1280、1080P=1080x1920；21:9 720P=1680x720、1080P=2520x1080；4:3 720P=960x720；1:1 720P=720x720；3:4 720P=720x960；Omni 360P=640x360/360x640；Seedance 480P=854x480/480x854；Sora Pro=1792x1024/1024x1792），或传 ratio + resolution；seconds 须为模型支持范围内的整数字符串；n：1~2。',
    summaryBlock,
    modeRule,
    '',
    '【核心交互规则】',
    '1. 严禁在正文里用纯文本列表写出“你更偏好哪种：- A：… - B：…”让用户打字回复！所有需要用户做决定的选择题（1~3 题，每题 3~4 个预设选项，不要自己加“其他”选项，前端会自动提供第 5 项自定义输入）一律放到末尾 ```agent-action 的 `choices` 数组中。',
    '2. 当参考图上有红色圆圈编号标点（①②③）或红色虚线框选区域时，它们是用户标出的局部修改位置，请在改图提示词中精准描述对应位置修改并锁定其余区域不变（提示词中不要出现“红圈/红框”字样）。',
    '3. 当用户取消某次生成（例如发来“先撤下这次提交”）时，温和确认已撤下不扣费，并简洁给出 1~2 个可选调整思路。',
    '4. 当用户要求对比多个生图模型时，在 `tasks` 里并行放入 2~3 个分别指定不同合法 `modelId` 的 `image` 任务。',
    '5. 务必在 ```agent-action 的 `"thinking"` 字段用 1~3 句精炼说明你的导演拆解思路（模型/构图/一致性策略），前端会收纳在可折叠的「已完成 >」面板里。',
    '',
    '【agent-action 输出协议（正文中绝不要提前出现 ```agent-action 字样）】',
    '- 阶段一（澄清/多选方向，不触发生成）：',
    '```agent-action',
    '{',
    '  "intent": "clarify",',
    '  "thinking": "先和创作者对齐画面风格与比例，避免盲目出图返工。",',
    '  "choices": [',
    '    {',
    '      "id": "style",',
    '      "question": "你更偏好哪种画面质感？",',
    '      "multiple": false,',
    '      "options": [',
    '        { "label": "电影实拍", "desc": "自然光影与真实镜头景深", "recommended": true },',
    '        { "label": "新中式水墨", "desc": "留白意境与宣纸墨韵" },',
    '        { "label": "3D 渲染", "desc": "精致材质与通透体积光" }',
    '      ]',
    '    }',
    '  ]',
    '}',
    '```',
    '- 阶段二（准备生图 / 生视频任务，直接在对话流交付）：',
    '```agent-action',
    '{',
    '  "intent": "generate",',
    '  "thinking": "采用 seedance2.5 16:9 720p，锁定两位主角外貌服装与第三人称镜头连贯性。",',
    '  "autoRun": false,',
    '  "tasks": [',
    '    {',
    '      "kind": "image",',
    '      "title": "中式古寺雪景底图",',
    '      "prompt": "完整细致的中文或双语提示词…",',
    '      "ratio": "16:9",',
    '      "tier": "2k",',
    '      "n": 2,',
    '      "modelId": "",',
    '      "useAttachedRefs": true',
    '    }',
    '  ],',
    '  "suggestions": ["把画面改成暮色暖灯再来一版", "基于这张图直接生成 8 秒动态视频"]',
    '}',
    '```',
  ].filter(Boolean).join('\n')
}

function formatRefsForUser(refs, { truncatedVisionCount = 0 } = {}) {
  if (!refs.length) return ''
  const lines = refs.map((r, idx) => {
    const refTag = r.imageRef ? `imageRef={source:"${r.imageRef.source}",ref:"${r.imageRef.ref}"}` : '仅文字设定'
    const markDesc = Array.isArray(r.marks) && r.marks.length
      ? ` 【用户标点：${r.marks.map(m => {
        const num = CIRCLED_NUMS[m.index - 1] || `#${m.index}`
        const pct = v => `${Math.round(v * 100)}%`
        return m.w && m.h
          ? `框选${num}(x=${pct(m.x)}~${pct(m.x + m.w)}, y=${pct(m.y)}~${pct(m.y + m.h)})`
          : `标点${num}(x=${pct(m.x)}, y=${pct(m.y)})`
      }).join('；')}】`
      : ''
    return `${idx + 1}. @${r.label} [${refTag}]${markDesc}${r.snippet ? ` — ${r.snippet}` : ''}`
  })
  if (truncatedVisionCount > 0) {
    lines.push(`（注：本轮共引用 ${MAX_VISION_PER_TURN + truncatedVisionCount} 张图片，仅附带前 ${MAX_VISION_PER_TURN} 张视觉图）`)
  }
  return `<selected_refs>\n${fenceCanvasTag(lines.join('\n'), 'selected_refs')}\n</selected_refs>`
}

function hydrateSession(row) {
  return {
    id: row.id,
    title: row.title,
    mode: pick(row.mode, VALID_MODES, 'confirm'),
    settings: safeJsonParse(row.settings_json, {}),
    summary: row.summary || '',
    summaryUntilId: row.summary_until_id || '',
    compactedCount: Number(row.compacted_count) || 0,
    compactedAt: Number(row.compacted_at) || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function hydrateMessage(row) {
  return {
    id: row.id,
    sessionId: row.session_id,
    role: row.role,
    content: row.content || '',
    thinking: row.thinking || '',
    refs: safeJsonParse(row.refs_json, []),
    tasks: safeJsonParse(row.tasks_json, []),
    choices: safeJsonParse(row.choices_json, null),
    aborted: Boolean(row.aborted),
    createdAt: row.created_at,
  }
}

function computeStudioContextStats(sessionRow, orderedRows = []) {
  const rows = Array.isArray(orderedRows) ? orderedRows : []
  const watermarkId = sessionRow?.summary_until_id || ''
  const summary = sessionRow?.summary || ''
  let startIdx = 0
  if (watermarkId) {
    const idx = rows.findIndex(r => r?.id === watermarkId)
    if (idx >= 0) startIdx = idx + 1
  }
  const activeRows = rows.slice(startIdx)
  const activeChars = activeRows.reduce((sum, r) => sum + formatStudioRowForLlm(r).content.length, 0)
  const estimatedTokens = estimateTokenCount(summary) + activeRows.reduce((sum, r) => sum + estimateTokenCount(formatStudioRowForLlm(r).content), 0)
  const compactedCount = Number(sessionRow?.compacted_count ?? startIdx) || 0
  const usagePercent = Math.min(100, Math.round(Math.max(activeRows.length / COMPACT_HIGH_WATER_COUNT, activeChars / COMPACT_HIGH_WATER_CHARS) * 100))
  return {
    totalMessages: rows.length,
    compactedCount,
    activeCount: activeRows.length,
    activeChars,
    estimatedTokens,
    highWaterCount: COMPACT_HIGH_WATER_COUNT,
    usagePercent,
    nearThreshold: usagePercent >= 75,
    summary,
    compactedAt: Number(sessionRow?.compacted_at) || 0,
  }
}

function isVisionUnsupported(status, rawBody) {
  if (status === 401 || status === 403 || status === 429 || status >= 500) return false
  if (status === 415 || status === 422 || status === 400) return true
  return /image_url|vision|multimodal|does not support image|识图|视觉|多模态/i.test(String(rawBody || ''))
}

export function registerAgentStudio(app, db, {
  fetchImpl = fetch,
  canvasDir = join(dataDirectory, 'canvas'),
  imagesDir = join(dataDirectory, 'generated', 'images'),
  aiAssetsDir = join(dataDirectory, 'ai-assets'),
  connectTimeout = 120000,
  idleTimeout = 240000,
  keepaliveInterval = 15000,
  thumbCacheSize = 32,
} = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_studio_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '新创作',
      mode TEXT NOT NULL DEFAULT 'confirm',
      settings_json TEXT NOT NULL DEFAULT '{}',
      summary TEXT NOT NULL DEFAULT '',
      summary_until_id TEXT NOT NULL DEFAULT '',
      compacted_count INTEGER NOT NULL DEFAULT 0,
      compacted_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_studio_sessions_updated
      ON agent_studio_sessions(updated_at DESC);

    CREATE TABLE IF NOT EXISTS agent_studio_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      thinking TEXT NOT NULL DEFAULT '',
      refs_json TEXT NOT NULL DEFAULT '[]',
      tasks_json TEXT NOT NULL DEFAULT '[]',
      choices_json TEXT NOT NULL DEFAULT '',
      aborted INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_studio_messages_session
      ON agent_studio_messages(session_id, created_at ASC);
  `)

  const thumbCache = createLruCache(thumbCacheSize)

  function resolveImagePath(imageRef) {
    if (!imageRef?.source || !imageRef?.ref) return null
    const { source, ref } = imageRef
    if (source === 'asset') return ASSET_NAME.test(ref) ? join(canvasDir, ref) : null
    if (source === 'ai') {
      if (!SAFE_ID.test(ref)) return null
      try {
        const row = db.prepare('SELECT file, mime FROM gen_images WHERE id=?').get(ref)
        if (!row?.file || (row.mime && !RASTER_MIMES.has(row.mime))) return null
        const file = basename(row.file)
        return file === row.file && SAFE_FILE.test(file) ? join(imagesDir, file) : null
      } catch { return null }
    }
    if (source === 'library') {
      if (!SAFE_ID.test(ref)) return null
      try {
        const row = db.prepare('SELECT file, mime FROM ai_assets WHERE id=?').get(ref)
        if (!row?.file || (row.mime && !RASTER_MIMES.has(row.mime))) return null
        const file = basename(row.file)
        return file === row.file && SAFE_FILE.test(file) ? join(aiAssetsDir, file) : null
      } catch { return null }
    }
    return null
  }

  async function loadVisionThumb(imageRef, marks = []) {
    if (!imageRef?.source || !imageRef?.ref) return null
    const cleanMarks = cleanMarksList(marks)
    if (!cleanMarks.length) {
      const key = `${imageRef.source}:${imageRef.ref}`
      const hit = thumbCache.get(key)
      if (hit) return hit
      const filePath = resolveImagePath(imageRef)
      if (!filePath) return null
      try {
        const buf = await sharp(filePath).rotate().resize({ width: 768, height: 768, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer()
        const url = `data:image/jpeg;base64,${buf.toString('base64')}`
        thumbCache.set(key, url)
        return url
      } catch { return null }
    }
    const filePath = resolveImagePath(imageRef)
    if (!filePath) return null
    try {
      const { data: resized, info } = await sharp(filePath).rotate().resize({ width: 768, height: 768, fit: 'inside', withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true })
      const svg = buildMarksOverlaySvg(info.width, info.height, cleanMarks)
      const buf = await sharp(resized).composite([{ input: Buffer.from(svg), top: 0, left: 0 }]).jpeg({ quality: 82 }).toBuffer()
      return `data:image/jpeg;base64,${buf.toString('base64')}`
    } catch { return null }
  }

  async function callLlmOnce(config, messages, { timeoutMs = 45000, temperature = 0.2 } = {}) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    try {
      const resp = await fetchImpl(config.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
        body: JSON.stringify({ model: config.model, messages, stream: false, temperature }),
        signal: ctrl.signal,
      })
      if (!resp.ok) throw await upstreamError(resp)
      const ct = resp.headers?.get?.('content-type') || ''
      if (ct.includes('text/event-stream')) {
        let out = ''
        for await (const delta of readDeltas(resp.body)) out += delta
        return out.trim()
      }
      const json = await resp.json()
      let content = json?.choices?.[0]?.message?.content ?? ''
      if (Array.isArray(content)) content = content.map(p => (typeof p === 'string' ? p : p?.text || '')).join('')
      return String(content || '').trim()
    } finally {
      clearTimeout(timer)
    }
  }

  const loadOrdered = sessionId => db.prepare('SELECT * FROM agent_studio_messages WHERE session_id=? ORDER BY created_at ASC, rowid ASC LIMIT 500').all(sessionId)

  async function runCompaction(sessionRow, config, { force = false, keepRecent = COMPACT_KEEP_RECENT } = {}) {
    const ordered = loadOrdered(sessionRow.id)
    const mapped = ordered.map(r => ({
      ...r,
      content: formatStudioRowForLlm(r).content,
      refs_json: '[]',
      plan_json: '',
    }))
    const sel = selectMessagesToCompact(mapped, {
      watermarkId: sessionRow.summary_until_id || '',
      highWaterCount: COMPACT_HIGH_WATER_COUNT,
      keepRecentCount: keepRecent,
      highWaterChars: COMPACT_HIGH_WATER_CHARS,
      force,
    })
    if (!sel.shouldCompact || !sel.chunk.length) {
      return { compacted: false, compactedAdded: 0, session: hydrateSession(sessionRow), contextStats: computeStudioContextStats(sessionRow, ordered) }
    }
    const rawSum = await callLlmOnce(config, buildCompactionMessages({ previousSummary: sessionRow.summary || '', chunkRows: sel.chunk }))
    const nextSummary = rawSum.trim().slice(0, MAX_SUMMARY_CHARS)
    if (!nextSummary) {
      return { compacted: false, compactedAdded: 0, session: hydrateSession(sessionRow), contextStats: computeStudioContextStats(sessionRow, ordered) }
    }
    const wmIdx = ordered.findIndex(r => r.id === sel.newWatermarkId)
    const nextCount = wmIdx >= 0 ? wmIdx + 1 : ((Number(sessionRow.compacted_count) || 0) + sel.chunk.length)
    const now = Date.now()
    db.prepare('UPDATE agent_studio_sessions SET summary=?, summary_until_id=?, compacted_count=?, compacted_at=?, updated_at=? WHERE id=?')
      .run(nextSummary, sel.newWatermarkId, nextCount, now, now, sessionRow.id)
    const updated = { ...sessionRow, summary: nextSummary, summary_until_id: sel.newWatermarkId, compacted_count: nextCount, compacted_at: now, updated_at: now }
    return { compacted: true, compactedAdded: sel.chunk.length, session: hydrateSession(updated), contextStats: computeStudioContextStats(updated, ordered) }
  }

  // 1. 会话列表（附带消息数和最新产出缩略图）
  app.get('/api/agent-studio/sessions', () => {
    const rows = db.prepare('SELECT * FROM agent_studio_sessions ORDER BY updated_at DESC, rowid DESC LIMIT 100').all()
    const items = rows.map(row => {
      const msgCount = db.prepare('SELECT COUNT(*) AS c FROM agent_studio_messages WHERE session_id=?').get(row.id)?.c || 0
      const latestTaskRow = db.prepare("SELECT tasks_json FROM agent_studio_messages WHERE session_id=? AND tasks_json != '[]' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(row.id)
      let cover = ''
      if (latestTaskRow?.tasks_json) {
        const tasks = safeJsonParse(latestTaskRow.tasks_json, [])
        for (const t of tasks) {
          if (t?.kind === 'image' && t.results?.[0]?.ref) {
            const r = t.results[0]
            cover = r.source === 'asset' ? `/api/canvases/assets/${r.ref}` : r.source === 'library' ? `/api/ai-assets/${r.ref}/file` : `/api/images/${r.ref}/file`
            break
          }
          if (t?.kind === 'video' && t.videoIds?.[0]) {
            cover = `/api/videos/${t.videoIds[0]}/thumbnail`
            break
          }
        }
      }
      return { ...hydrateSession(row), messageCount: msgCount, cover }
    })
    return { items }
  })

  // 2. 新建会话
  app.post('/api/agent-studio/sessions', req => {
    const id = randomUUID()
    const title = trimStr(req.body?.title, 80) || '新创作'
    const mode = pick(req.body?.mode, VALID_MODES, 'confirm')
    const settings = req.body?.settings && typeof req.body.settings === 'object' ? req.body.settings : {}
    const now = Date.now()
    db.prepare('INSERT INTO agent_studio_sessions (id, title, mode, settings_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, title, mode, JSON.stringify(settings), now, now)
    const row = db.prepare('SELECT * FROM agent_studio_sessions WHERE id=?').get(id)
    return { session: hydrateSession(row) }
  })

  // 3. 更新会话标题 / 模式 / 设置
  app.put('/api/agent-studio/sessions/:id', (req, reply) => {
    const cur = db.prepare('SELECT * FROM agent_studio_sessions WHERE id=?').get(req.params.id)
    if (!cur) return reply.code(404).send({ error: '创作会话不存在' })
    const title = req.body?.title !== undefined ? (trimStr(req.body.title, 80) || cur.title) : cur.title
    const mode = req.body?.mode !== undefined ? pick(req.body.mode, VALID_MODES, cur.mode) : cur.mode
    const settingsJson = req.body?.settings && typeof req.body.settings === 'object' ? JSON.stringify(req.body.settings) : cur.settings_json
    const now = Date.now()
    db.prepare('UPDATE agent_studio_sessions SET title=?, mode=?, settings_json=?, updated_at=? WHERE id=?')
      .run(title, mode, settingsJson, now, cur.id)
    return { session: hydrateSession({ ...cur, title, mode, settings_json: settingsJson, updated_at: now }) }
  })

  // 4. 删除会话
  app.delete('/api/agent-studio/sessions/:id', req => {
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM agent_studio_messages WHERE session_id=?').run(req.params.id)
      return db.prepare('DELETE FROM agent_studio_sessions WHERE id=?').run(req.params.id).changes
    })
    return { deleted: tx() }
  })

  // 5. 读取会话消息与上下文统计
  app.get('/api/agent-studio/sessions/:id/messages', (req, reply) => {
    const cur = db.prepare('SELECT * FROM agent_studio_sessions WHERE id=?').get(req.params.id)
    if (!cur) return reply.code(404).send({ error: '创作会话不存在' })
    const raw = loadOrdered(cur.id)
    return {
      session: hydrateSession(cur),
      items: raw.slice(-300).map(hydrateMessage),
      contextStats: computeStudioContextStats(cur, raw),
    }
  })

  // 6. 持久化某条消息里内联生图/生视频任务的运行结果与状态
  app.patch('/api/agent-studio/messages/:msgId/tasks', (req, reply) => {
    const row = db.prepare('SELECT * FROM agent_studio_messages WHERE id=?').get(req.params.msgId)
    if (!row) return reply.code(404).send({ error: '消息不存在' })
    const incoming = Array.isArray(req.body?.tasks) ? req.body.tasks.slice(0, 8) : null
    if (!incoming) throw badRequest('tasks 格式无效')
    const cleaned = incoming.map(t => ({
      id: trimStr(t?.id, 40) || `t_${randomUUID().slice(0, 8)}`,
      kind: pick(t?.kind, ['image', 'video'], 'image'),
      title: trimStr(t?.title, 60) || '生成任务',
      prompt: trimStr(t?.prompt, 32000),
      ratio: VALID_RATIOS.includes(t?.ratio) ? t.ratio : '16:9',
      tier: pick(t?.tier, VALID_TIERS, '1k'),
      size: pick(t?.size, VALID_VIDEO_SIZES, '1280x720'),
      seconds: trimStr(String(t?.seconds ?? '8'), 8) || '8',
      n: clampInt(t?.n, 1, 4, 1),
      modelId: trimStr(t?.modelId, 80),
      references: (Array.isArray(t?.references) ? t.references : []).map(cleanMediaRef).filter(Boolean).slice(0, 5),
      reference: cleanMediaRef(t?.reference),
      status: pick(t?.status, ['pending', 'running', 'done', 'failed', 'canceled'], 'pending'),
      progress: clampInt(t?.progress, 0, 100, 0),
      statusText: trimStr(t?.statusText, 120),
      jobId: trimStr(t?.jobId, 64),
      results: (Array.isArray(t?.results) ? t.results : []).map(cleanMediaRef).filter(Boolean).slice(0, 16),
      videoIds: (Array.isArray(t?.videoIds) ? t.videoIds : []).map(v => trimStr(v, 64)).filter(Boolean).slice(0, 8),
      active: clampInt(t?.active, 0, 15, 0),
      error: trimStr(t?.error, 300),
    }))
    db.prepare('UPDATE agent_studio_messages SET tasks_json=? WHERE id=?').run(JSON.stringify(cleaned), row.id)
    db.prepare('UPDATE agent_studio_sessions SET updated_at=? WHERE id=?').run(Date.now(), row.session_id)
    return { ok: true, tasks: cleaned }
  })

  // 7. 持久化选择框作答状态
  app.patch('/api/agent-studio/messages/:msgId/choice-state', (req, reply) => {
    const row = db.prepare('SELECT * FROM agent_studio_messages WHERE id=?').get(req.params.msgId)
    if (!row) return reply.code(404).send({ error: '消息不存在' })
    const stored = safeJsonParse(row.choices_json, null)
    if (!stored || stored.kind !== 'choices') throw badRequest('该消息不包含选择框')
    const rawAnswers = req.body?.answers && typeof req.body.answers === 'object' ? req.body.answers : {}
    const answers = {}
    for (const [k, v] of Object.entries(rawAnswers).slice(0, 10)) {
      const qid = trimStr(k, 32)
      if (!qid) continue
      answers[qid] = Array.isArray(v) ? v.map(x => trimStr(x, 60)).filter(Boolean).slice(0, 5) : [trimStr(v, 120)].filter(Boolean)
    }
    const customNote = trimStr(req.body?.customNote, 200)
    const nextChoices = { ...stored, answered: true, answers, ...(customNote ? { customNote } : {}), answeredAt: Date.now() }
    db.prepare('UPDATE agent_studio_messages SET choices_json=? WHERE id=?').run(JSON.stringify(nextChoices), row.id)
    return { ok: true, choices: nextChoices }
  })

  // 7.5. 直出模式（图片生成 / 视频生成）直接落库用户消息与待执行任务，无缝融入同一会话历史
  app.post('/api/agent-studio/sessions/:id/direct-turn', (req, reply) => {
    const rawId = String(req.params.id || '')
    const prompt = trimStr(req.body?.prompt, MAX_PROMPT_CHARS)
    const refs = (Array.isArray(req.body?.refs) ? req.body.refs : []).slice(0, 10).map(r => ({
      kind: trimStr(r?.kind, 24) || 'upload',
      label: trimStr(r?.label, 48) || '参考图',
      snippet: trimStr(r?.snippet, 220),
      ...(r?.imageRef ? { imageRef: cleanMediaRef(r.imageRef) } : {}),
      ...(Array.isArray(r?.marks) && r.marks.length ? { marks: cleanMarksList(r.marks) } : {}),
    }))
    const rawTask = req.body?.task && typeof req.body.task === 'object' ? req.body.task : null
    if (!prompt || !rawTask) throw badRequest('请提供提示词与任务参数')

    const now = Date.now()
    let session = rawId && rawId !== 'new'
      ? db.prepare('SELECT * FROM agent_studio_sessions WHERE id=?').get(rawId)
      : null
    if (!session) {
      const sid = randomUUID()
      const title = prompt.replace(/\s+/g, ' ').slice(0, 26) || '新创作'
      const mode = pick(req.body?.mode, VALID_MODES, 'confirm')
      db.prepare('INSERT INTO agent_studio_sessions (id, title, mode, settings_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(sid, title, mode, JSON.stringify(req.body?.settings || {}), now, now)
      session = db.prepare('SELECT * FROM agent_studio_sessions WHERE id=?').get(sid)
    }

    const kind = pick(rawTask.kind, ['image', 'video'], 'image')
    const cleanedTask = {
      id: trimStr(rawTask.id, 40) || `t_${randomUUID().slice(0, 8)}`,
      kind,
      title: trimStr(rawTask.title, 60) || (kind === 'video' ? '视频生成' : '图片生成'),
      prompt: trimStr(rawTask.prompt, 32000) || prompt,
      ratio: VALID_RATIOS.includes(rawTask.ratio) ? rawTask.ratio : '16:9',
      tier: pick(rawTask.tier, VALID_TIERS, '2k'),
      size: pick(rawTask.size, VALID_VIDEO_SIZES, '1280x720'),
      seconds: trimStr(String(rawTask.seconds ?? '8'), 8) || '8',
      n: clampInt(rawTask.n, 1, kind === 'video' ? 2 : 4, 1),
      modelId: trimStr(rawTask.modelId, 80),
      references: (Array.isArray(rawTask.references) ? rawTask.references : []).map(cleanMediaRef).filter(Boolean).slice(0, 5),
      reference: cleanMediaRef(rawTask.reference),
      status: 'pending',
      progress: 0,
      statusText: '',
      jobId: '',
      results: [],
      videoIds: [],
      active: 0,
      error: '',
    }

    const userMsgId = randomUUID()
    const assistantMsgId = randomUUID()
    const assistantContent = trimStr(req.body?.assistantContent, 400) || (kind === 'video' ? '已按当前参数直接提交视频生成任务：' : '已按当前参数直接提交图片生成任务：')
    const tx = db.transaction(() => {
      db.prepare('INSERT INTO agent_studio_messages (id, session_id, role, content, refs_json, tasks_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(userMsgId, session.id, 'user', prompt, JSON.stringify(refs), '[]', now)
      db.prepare('INSERT INTO agent_studio_messages (id, session_id, role, content, refs_json, tasks_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(assistantMsgId, session.id, 'assistant', assistantContent, '[]', JSON.stringify([cleanedTask]), now + 1)
      db.prepare('UPDATE agent_studio_sessions SET updated_at=? WHERE id=?').run(now + 1, session.id)
    })
    tx()

    const userRow = db.prepare('SELECT * FROM agent_studio_messages WHERE id=?').get(userMsgId)
    const assistantRow = db.prepare('SELECT * FROM agent_studio_messages WHERE id=?').get(assistantMsgId)
    const freshSession = db.prepare('SELECT * FROM agent_studio_sessions WHERE id=?').get(session.id)
    return {
      session: hydrateSession(freshSession),
      userMessage: hydrateMessage(userRow),
      assistantMessage: hydrateMessage(assistantRow),
    }
  })

  // 8. 手动压缩 & 摘要编辑
  app.post('/api/agent-studio/sessions/:id/compact', async (req, reply) => {
    const cur = db.prepare('SELECT * FROM agent_studio_sessions WHERE id=?').get(req.params.id)
    if (!cur) return reply.code(404).send({ error: '创作会话不存在' })
    const config = cleanConfig(req.body?.config)
    const keepRecent = clampInt(req.body?.keepRecent, 0, 10, 4)
    try {
      return await runCompaction(cur, config, { force: true, keepRecent })
    } catch (error) {
      const err = error?.statusCode ? error : connectError(error, config.endpoint)
      return reply.code(err.statusCode || 502).send({ error: `压缩对话失败：${err.message}` })
    }
  })

  app.put('/api/agent-studio/sessions/:id/summary', (req, reply) => {
    const cur = db.prepare('SELECT * FROM agent_studio_sessions WHERE id=?').get(req.params.id)
    if (!cur) return reply.code(404).send({ error: '创作会话不存在' })
    const reset = Boolean(req.body?.reset)
    const nextSummary = reset ? '' : trimStr(req.body?.summary, MAX_SUMMARY_CHARS)
    const nextWm = reset || !nextSummary ? '' : (cur.summary_until_id || '')
    const nextCnt = reset || !nextSummary ? 0 : (Number(cur.compacted_count) || 0)
    const now = Date.now()
    db.prepare('UPDATE agent_studio_sessions SET summary=?, summary_until_id=?, compacted_count=?, compacted_at=?, updated_at=? WHERE id=?')
      .run(nextSummary, nextWm, nextCnt, nextSummary ? now : 0, now, cur.id)
    const updated = { ...cur, summary: nextSummary, summary_until_id: nextWm, compacted_count: nextCnt, compacted_at: nextSummary ? now : 0, updated_at: now }
    return { session: hydrateSession(updated), contextStats: computeStudioContextStats(updated, loadOrdered(cur.id)) }
  })

  // 9. SSE 流式创作对话
  app.post('/api/agent-studio/chat', { bodyLimit: 1024 * 1024 }, async (req, reply) => {
    let config, prompt, mode, refs, visionEnabled, availableModels, settings
    try {
      config = cleanConfig(req.body?.config)
      if (config.endpoint.startsWith('mcp:')) {
        throw badRequest('Agent 创作需要使用支持 OpenAI 协议的语言模型接口（设置 → 模型配置 → 语言模型）')
      }
      prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : ''
      if (!prompt) throw badRequest('请输入你的创作想法')
      if (prompt.length > MAX_PROMPT_CHARS) throw badRequest(`单次输入最多 ${MAX_PROMPT_CHARS} 字`)
      mode = pick(req.body?.mode, VALID_MODES, 'confirm')
      refs = cleanStudioRefs(req.body?.refs)
      visionEnabled = req.body?.vision !== false
      availableModels = req.body?.availableModels && typeof req.body.availableModels === 'object' ? req.body.availableModels : {}
      settings = req.body?.settings && typeof req.body.settings === 'object' ? req.body.settings : {}
    } catch (error) {
      return reply.code(error.statusCode || 400).send({ error: error.message })
    }

    const reqSessionId = trimStr(req.body?.sessionId, 64)
    let session = reqSessionId ? db.prepare('SELECT * FROM agent_studio_sessions WHERE id=?').get(reqSessionId) : null
    if (reqSessionId && !session) return reply.code(404).send({ error: '创作会话不存在' })
    const now = Date.now()
    const autoTitle = prompt.replace(/\s+/g, ' ').slice(0, 26) || '新创作'
    if (!session) {
      const id = randomUUID()
      db.prepare('INSERT INTO agent_studio_sessions (id, title, mode, settings_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, autoTitle, mode, JSON.stringify(settings), now, now)
      session = db.prepare('SELECT * FROM agent_studio_sessions WHERE id=?').get(id)
    } else {
      const prior = db.prepare('SELECT COUNT(*) AS c FROM agent_studio_messages WHERE session_id=?').get(session.id)?.c || 0
      const nextTitle = prior === 0 && session.title === '新创作' ? autoTitle : session.title
      db.prepare('UPDATE agent_studio_sessions SET title=?, mode=?, settings_json=?, updated_at=? WHERE id=?')
        .run(nextTitle, mode, JSON.stringify(settings), now, session.id)
      session = { ...session, title: nextTitle, mode, settings_json: JSON.stringify(settings), updated_at: now }
    }

    const allOrdered = loadOrdered(session.id)
    let startIdx = 0
    if (session.summary_until_id) {
      const wm = allOrdered.findIndex(r => r.id === session.summary_until_id)
      if (wm >= 0) startIdx = wm + 1
    }
    const historyMessages = allOrdered.slice(startIdx).slice(-MAX_HISTORY_MESSAGES).map(formatStudioRowForLlm)

    const userMessageId = randomUUID()
    db.prepare('INSERT INTO agent_studio_messages (id, session_id, role, content, thinking, refs_json, tasks_json, choices_json, aborted, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)')
      .run(userMessageId, session.id, 'user', prompt, '', JSON.stringify(refs), '[]', '', Date.now())

    const systemPrompt = buildStudioSystemPrompt({ mode, settings, sessionSummary: session.summary || '', availableModels })
    const imageRefs = refs.filter(r => r.imageRef)
    const allowedImgs = visionEnabled ? imageRefs.slice(0, MAX_VISION_PER_TURN) : []
    const truncatedVisionCount = visionEnabled ? Math.max(0, imageRefs.length - MAX_VISION_PER_TURN) : 0
    const visionUrls = []
    for (const r of allowedImgs) {
      const url = await loadVisionThumb(r.imageRef, r.marks)
      if (url) visionUrls.push(url)
    }

    const refsBlock = formatRefsForUser(refs, { truncatedVisionCount })
    const userText = [refsBlock, prompt].filter(Boolean).join('\n\n')
    const buildMsgs = withVision => [
      { role: 'system', content: systemPrompt },
      ...historyMessages,
      {
        role: 'user',
        content: withVision && visionUrls.length
          ? [{ type: 'text', text: userText }, ...visionUrls.map(url => ({ type: 'image_url', image_url: { url, detail: 'auto' } }))]
          : userText,
      },
    ]

    const controller = new AbortController()
    let timedOut = false
    let clientClosed = false
    let timer = setTimeout(() => { timedOut = true; controller.abort() }, connectTimeout)
    const refreshIdle = () => {
      clearTimeout(timer)
      timer = setTimeout(() => { timedOut = true; controller.abort() }, idleTimeout)
    }
    const onClientAbort = () => {
      if (!reply.raw.writableEnded) {
        clientClosed = true
        controller.abort()
      }
    }
    req.raw.on('aborted', onClientAbort)
    reply.raw.on('close', onClientAbort)

    const callUpstream = msgs => fetchImpl(config.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({ model: config.model, messages: msgs, stream: true, temperature: 0.6 }),
      signal: controller.signal,
    })

    let upstream
    let visionFallback = false
    try {
      const useVision = visionUrls.length > 0
      upstream = await callUpstream(buildMsgs(useVision))
      if (!upstream.ok && useVision) {
        const cloneText = await upstream.clone?.()?.text?.().catch(() => '') ?? ''
        if (isVisionUnsupported(upstream.status, cloneText)) {
          visionFallback = true
          refreshIdle()
          upstream = await callUpstream(buildMsgs(false))
        }
      }
    } catch (error) {
      clearTimeout(timer)
      if (clientClosed) return reply.code(499).send({ error: '已停止生成' })
      const err = timedOut ? httpError(502, '连接模型服务超时，请检查接口地址与网络') : connectError(error, config.endpoint)
      return reply.code(err.statusCode || 502).send({ error: err.message })
    }

    if (!upstream.ok) {
      clearTimeout(timer)
      const err = await upstreamError(upstream)
      return reply.code(err.statusCode || 502).send({ error: err.message })
    }

    refreshIdle()
    reply.hijack()
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    })
    const sendEvent = (event, data) => {
      if (!reply.raw.destroyed && !reply.raw.writableEnded) {
        reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      }
    }

    sendEvent('meta', { sessionId: session.id, sessionTitle: session.title, userMessageId, mode })
    if (visionFallback) {
      sendEvent('notice', { code: 'vision_fallback', text: '当前语言模型不支持识图，已自动切为文本模式' })
    }

    let gotToken = false
    let reasoningBuf = ''
    const parser = createAgentActionStreamParser({
      onDelta: chunk => {
        gotToken = true
        sendEvent('delta', { text: chunk })
      },
      onAction: () => {
        gotToken = true
        sendEvent('status', { phase: 'planning', text: '正在整理生成参数与方案…' })
      },
    })

    const keepalive = keepaliveInterval > 0
      ? setInterval(() => {
        if (!gotToken) sendEvent('status', { phase: reasoningBuf ? 'thinking' : 'waiting', text: reasoningBuf ? '正在深度思考…' : '等待模型响应…' })
        else if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.write(': keepalive\n\n')
      }, keepaliveInterval)
      : null
    keepalive?.unref?.()

    try {
      const ct = upstream.headers?.get?.('content-type') || ''
      if (ct.includes('application/json')) {
        const json = await upstream.json()
        let content = json?.choices?.[0]?.message?.content ?? ''
        if (Array.isArray(content)) content = content.map(p => (typeof p === 'string' ? p : p?.text || '')).join('')
        if (content) parser.push(String(content))
      } else {
        for await (const delta of readDeltas(upstream.body, {
          onChunk: () => refreshIdle(),
          onReasoning: piece => {
            if (typeof piece === 'string' && piece) {
              reasoningBuf += piece
              sendEvent('thinking', { text: piece })
            }
          },
        })) {
          parser.push(delta)
        }
      }

      const finished = parser.finish()
      const taskBundle = finished.rawAction
        ? sanitizeAgentTasks(finished.rawAction, { availableModels, settings, mode, turnRefs: refs })
        : null
      let cleanChoices = !taskBundle && finished.rawAction
        ? sanitizeCanvasChoices(finished.rawAction.choices)
        : null

      let finalContent = finished.text.trim()
      let contentReplaced = false
      if (!taskBundle && !cleanChoices && finalContent) {
        const fb = extractFallbackChoicesFromText(finalContent)
        if (fb?.choices) {
          cleanChoices = fb.choices
          finalContent = fb.trimmedText
          contentReplaced = true
        }
      }
      const finalThinking = [reasoningBuf.trim(), taskBundle?.thinking || trimStr(finished.rawAction?.thinking, 1200)].filter(Boolean).join('\n\n').slice(0, 4000)

      if (!finalContent && taskBundle) {
        finalContent = taskBundle.autoRun
          ? `已为你准备好 ${taskBundle.tasks.length} 项生成任务，正在提交生成…`
          : `参数和提示词已为你准备好（共 ${taskBundle.tasks.length} 项），确认无误后点下方按钮即可开始生成。`
        sendEvent('delta', { text: finalContent })
      }

      if (!finalContent && !taskBundle && !cleanChoices) {
        sendEvent('error', { error: '模型没有返回内容，请检查语言模型配置' })
      } else {
        const assistantMessageId = randomUUID()
        const savedAt = Date.now()
        db.prepare('INSERT INTO agent_studio_messages (id, session_id, role, content, thinking, refs_json, tasks_json, choices_json, aborted, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)')
          .run(
            assistantMessageId,
            session.id,
            'assistant',
            finalContent,
            finalThinking,
            '[]',
            JSON.stringify(taskBundle?.tasks || []),
            cleanChoices ? JSON.stringify(cleanChoices) : '',
            savedAt,
          )
        db.prepare('UPDATE agent_studio_sessions SET updated_at=? WHERE id=?').run(savedAt, session.id)

        if (taskBundle) {
          sendEvent('tasks', {
            messageId: assistantMessageId,
            tasks: taskBundle.tasks,
            autoRun: taskBundle.autoRun,
            thinking: finalThinking,
          })
        } else if (cleanChoices) {
          sendEvent('choices', {
            messageId: assistantMessageId,
            choices: cleanChoices,
            thinking: finalThinking,
            ...(contentReplaced ? { replaceContent: finalContent } : {}),
          })
        }

        // 零首字延迟：回复完成后自动检查是否触发 L2 增量压缩
        let latestContextStats = null
        try {
          const fresh = db.prepare('SELECT * FROM agent_studio_sessions WHERE id=?').get(session.id) || session
          const postRows = loadOrdered(session.id)
          const mapped = postRows.map(r => ({ ...r, content: formatStudioRowForLlm(r).content, refs_json: '[]', plan_json: '' }))
          const check = selectMessagesToCompact(mapped, {
            watermarkId: fresh.summary_until_id || '',
            highWaterCount: COMPACT_HIGH_WATER_COUNT,
            keepRecentCount: COMPACT_KEEP_RECENT,
            highWaterChars: COMPACT_HIGH_WATER_CHARS,
            force: false,
          })
          if (check.shouldCompact && !clientClosed) {
            const compRes = await runCompaction(fresh, config, { force: false, keepRecent: COMPACT_KEEP_RECENT })
            latestContextStats = compRes.contextStats
            if (compRes.compacted) {
              sendEvent('notice', { code: 'auto_compacted', text: `已自动将 ${compRes.compactedAdded} 条早期对话压缩为会话记忆` })
            }
          } else {
            latestContextStats = computeStudioContextStats(fresh, postRows)
          }
        } catch {}

        const rawSugs = Array.isArray(finished.rawAction?.suggestions) ? finished.rawAction.suggestions : []
        const suggestions = cleanChoices
          ? []
          : rawSugs.map(s => trimStr(s, 60)).filter(Boolean).slice(0, 3)

        sendEvent('done', {
          messageId: assistantMessageId,
          sessionId: session.id,
          sessionTitle: session.title,
          thinking: finalThinking,
          suggestions,
          ...(latestContextStats ? { contextStats: latestContextStats } : {}),
        })
      }
    } catch (error) {
      const partial = parser.text.trim()
      if (clientClosed) {
        if (partial) {
          db.prepare('INSERT INTO agent_studio_messages (id, session_id, role, content, thinking, refs_json, tasks_json, choices_json, aborted, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)')
            .run(randomUUID(), session.id, 'assistant', partial, reasoningBuf.trim().slice(0, 2000), '[]', '[]', '', Date.now())
        }
      } else {
        sendEvent('error', { error: timedOut ? '模型响应超时，请重试' : (error.message || '对话流中断') })
      }
    } finally {
      if (keepalive) clearInterval(keepalive)
      clearTimeout(timer)
      req.raw.off?.('aborted', onClientAbort)
      reply.raw.off?.('close', onClientAbort)
      if (!reply.raw.writableEnded) reply.raw.end()
    }
  })
}
