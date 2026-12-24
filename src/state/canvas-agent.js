// 无限画布「Agent 创作模式」前端纯逻辑与接口层：
// - 会话、画风记忆、方案状态 CRUD 与短剧项目资产/画风导入辅助
// - SSE 流式读取器（支持 AbortController 取消透传）+ rAF 60fps 合帧器
// - buildCanvasContext：大画布三层上下文预算裁剪（热区 ≤20 + 温区 ≤30 + 冷区概览，总字符严格 ≤ maxChars）
// - layoutAgentActions：最长路径拓扑分层 + AABB 矩形碰撞避让无重叠排布纯函数
import { api, post, NODE_TYPES, currentResult, videoResultsOf, imageUrl } from './canvas.js'

const put = body => ({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const patch = body => ({ method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

export const COLUMN_STRIDE = 400
export const ROW_GAP = 48
export const ANCHOR_GAP_X = 120
export const COLLISION_PAD = 24
export const DEFAULT_CONTEXT_BUDGET = 12000

// ───── REST 接口封装 ─────

export function getAgentState(canvasId, sessionId = '') {
  const qs = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''
  return api(`/api/canvases/${encodeURIComponent(canvasId)}/agent/state${qs}`)
}

export function saveAgentMemory(canvasId, content, extra = {}) {
  const payload = { content }
  if (extra.assets !== undefined) payload.assets = extra.assets
  if (extra.palette !== undefined) payload.palette = extra.palette
  return api(`/api/canvases/${encodeURIComponent(canvasId)}/agent/memory`, put(payload))
}

export function createAgentSession(canvasId, payload = {}) {
  return api(`/api/canvases/${encodeURIComponent(canvasId)}/agent/sessions`, post(payload)).then(r => r.session)
}

export function updateAgentSession(canvasId, sessionId, payload = {}) {
  return api(
    `/api/canvases/${encodeURIComponent(canvasId)}/agent/sessions/${encodeURIComponent(sessionId)}`,
    put(payload),
  ).then(r => r.session)
}

export function deleteAgentSession(canvasId, sessionId) {
  return api(
    `/api/canvases/${encodeURIComponent(canvasId)}/agent/sessions/${encodeURIComponent(sessionId)}`,
    { method: 'DELETE' },
  )
}

export function listAgentMessages(canvasId, sessionId) {
  return api(`/api/canvases/${encodeURIComponent(canvasId)}/agent/sessions/${encodeURIComponent(sessionId)}/messages`)
}

export function saveAgentPlanState(canvasId, messageId, state) {
  return api(
    `/api/canvases/${encodeURIComponent(canvasId)}/agent/messages/${encodeURIComponent(messageId)}/plan-state`,
    patch(state),
  )
}

export function saveAgentChoiceState(canvasId, messageId, state) {
  return api(
    `/api/canvases/${encodeURIComponent(canvasId)}/agent/messages/${encodeURIComponent(messageId)}/choice-state`,
    patch(state),
  )
}

export function compactAgentSession(canvasId, sessionId, payload) {
  return api(
    `/api/canvases/${encodeURIComponent(canvasId)}/agent/sessions/${encodeURIComponent(sessionId)}/compact`,
    post(payload),
  )
}

export function saveAgentSessionSummary(canvasId, sessionId, payload) {
  return api(
    `/api/canvases/${encodeURIComponent(canvasId)}/agent/sessions/${encodeURIComponent(sessionId)}/summary`,
    put(payload),
  )
}

export function extractAgentMemory(canvasId, sessionId, payload) {
  return api(
    `/api/canvases/${encodeURIComponent(canvasId)}/agent/sessions/${encodeURIComponent(sessionId)}/extract-memory`,
    post(payload),
  )
}

export async function listDramaProjects() {
  const res = await api('/api/drama/projects')
  return Array.isArray(res) ? res : (Array.isArray(res?.items) ? res.items : [])
}

export function loadDramaProjectDetail(projectId) {
  return api(`/api/drama/projects/${encodeURIComponent(projectId)}`)
}

/** 把短剧资产或镜头中的本地图片 URL 解析为画布卡片可识别的 { source, ref } */
export function extractDramaImageRef(url) {
  const s = String(url || '').trim()
  if (!s) return null
  const ai = s.match(/^\/api\/images\/([\w-]+)\/file(?:\?.*)?$/i)
  if (ai) return { source: 'ai', ref: ai[1] }
  const lib = s.match(/^\/api\/ai-assets\/([\w-]+)\/file(?:\?.*)?$/i)
  if (lib) return { source: 'library', ref: lib[1] }
  const asset = s.match(/^\/api\/canvases\/assets\/([0-9a-f-]{36}\.(?:png|jpg|webp))(?:\?.*)?$/i)
  if (asset) return { source: 'asset', ref: asset[1] }
  return null
}

/** 把短剧项目的 style_bible 与全局锁格式化为画布级画风记忆文本 */
export function formatStyleBibleToMemory(project, assets = []) {
  if (!project || typeof project !== 'object') return ''
  const sb = project.style_bible || {}
  const lk = project.locks || {}
  const chars = (Array.isArray(assets) ? assets : [])
    .filter(a => a?.kind === 'character' && a?.name)
    .slice(0, 12)
    .map(a => {
      const desc = [a.extra?.ageAnchor, a.extra?.identityTriplet || a.appearance, a.lock_phrase].filter(Boolean).join('；')
      return `- ${a.name}${desc ? `：${desc.slice(0, 140)}` : ''}`
    })
  return [
    `【来源项目】${project.title || '短剧项目'}（画幅 ${project.aspect_ratio || '16:9'} · 影像基底 ${lk.visualBase || project.visual_form || '未指定'}）`,
    sb.era ? `【时代背景】${sb.era}` : '',
    sb.artDirection ? `【画风与质感】${sb.artDirection}` : '',
    sb.lighting ? `【光影基调】${sb.lighting}` : '',
    sb.palette ? `【色板方案】${sb.palette}` : '',
    sb.cameraRules ? `【镜头与景深】${sb.cameraRules}` : '',
    sb.fixedRules ? `【固定项 / 禁用项】${sb.fixedRules}` : '',
    chars.length ? `【角色外观锁】\n${chars.join('\n')}` : '',
  ].filter(Boolean).join('\n')
}

// ───── rAF 流式合帧与 SSE 读取器 ─────

/** 每帧最多触发一次回调，避免高频 SSE token 引发逐 token DOM 重排 */
export function createRafBatcher(onFlush) {
  let pending = ''
  let frameId = null
  const schedule = typeof requestAnimationFrame === 'function'
    ? cb => requestAnimationFrame(cb)
    : cb => setTimeout(cb, 16)
  const cancel = typeof cancelAnimationFrame === 'function'
    ? id => cancelAnimationFrame(id)
    : id => clearTimeout(id)

  function flushNow() {
    if (frameId !== null) {
      cancel(frameId)
      frameId = null
    }
    if (!pending) return
    const chunk = pending
    pending = ''
    onFlush(chunk)
  }

  return {
    push(text) {
      if (!text) return
      pending += text
      if (frameId === null) {
        frameId = schedule(() => {
          frameId = null
          if (!pending) return
          const chunk = pending
          pending = ''
          onFlush(chunk)
        })
      }
    },
    flushNow,
    cancel() {
      if (frameId !== null) {
        cancel(frameId)
        frameId = null
      }
      pending = ''
    },
  }
}

export function parseSseEventBlock(rawBlock) {
  const lines = String(rawBlock || '').split('\n')
  let event = 'message'
  const dataLines = []
  for (const raw of lines) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (!line || line.startsWith(':')) continue
    if (line.startsWith('event:')) {
      event = line.slice(6).trim() || 'message'
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart())
    }
  }
  if (!dataLines.length) return null
  const payload = dataLines.join('\n')
  let data = payload
  try { data = JSON.parse(payload) } catch {}
  return { event, data }
}

/** 发起 SSE 流式对话请求，支持 AbortController 全链路取消 */
export async function streamAgentChat(canvasId, body, {
  signal,
  onMeta,
  onDelta,
  onStatus,
  onNotice,
  onPlan,
  onChoices,
  onContext,
  onDone,
  onError,
  fetchImpl = fetch,
} = {}) {
  const response = await fetchImpl(`/api/canvases/${encodeURIComponent(canvasId)}/agent/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  if (!response.ok) {
    const errData = await response.json().catch(() => ({}))
    throw Object.assign(Error(errData.error || `请求失败（${response.status}）`), { status: response.status })
  }
  if (!response.body) throw Error('浏览器不支持流式读取响应')

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  const dispatchBlock = block => {
    const parsed = parseSseEventBlock(block)
    if (!parsed) return
    const { event, data } = parsed
    if (event === 'meta') onMeta?.(data)
    else if (event === 'delta') onDelta?.(typeof data?.text === 'string' ? data.text : '')
    else if (event === 'status') onStatus?.(data)
    else if (event === 'notice') onNotice?.(data)
    else if (event === 'plan') onPlan?.(data)
    else if (event === 'choices') onChoices?.(data)
    else if (event === 'context') onContext?.(data)
    else if (event === 'done') onDone?.(data)
    else if (event === 'error') onError?.(new Error(data?.error || '对话流中断'))
  }

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
      let boundary
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        if (block.trim()) dispatchBlock(block)
      }
    }
    buffer += decoder.decode().replace(/\r\n/g, '\n')
    if (buffer.trim()) dispatchBlock(buffer)
  } finally {
    reader.releaseLock?.()
  }
}

// ───── 节点展示与引用提取工具 ─────

export function resolveNodeLabel(node) {
  if (!node || typeof node !== 'object') return '卡片'
  const custom = typeof node.data?.label === 'string' ? node.data.label.trim() : ''
  if (custom) return custom
  if (node.type === 'note') return (node.data?.title || '').trim() || '笔记'
  if (node.type === 'image') {
    const res = currentResult(node.data || {})
    if (res?.name) return res.name
    const p = (node.data?.prompt || '').trim()
    return p ? p.slice(0, 18) : '图片卡'
  }
  if (node.type === 'video') {
    const p = (node.data?.prompt || '').trim()
    return p ? p.slice(0, 18) : '视频卡'
  }
  const t = (node.data?.text || '').trim()
  return t ? t.slice(0, 18) : (NODE_TYPES[node.type]?.label || '文本卡')
}

export function extractNodeSnippet(node, maxLen = 80) {
  if (!node?.data) return ''
  const raw = node.type === 'text'
    ? node.data.text
    : node.type === 'note'
      ? node.data.title
      : node.data.prompt
  return String(raw || '').replace(/\s+/g, ' ').trim().slice(0, maxLen)
}

export function nodeHasResult(node) {
  if (!node?.data) return false
  if (node.type === 'image') return Boolean(currentResult(node.data))
  if (node.type === 'video') return videoResultsOf(node.data).length > 0
  if (node.type === 'text') return Boolean((node.data.text || '').trim())
  if (node.type === 'note') return Boolean(node.data.noteId)
  return false
}

/** 把画布节点转换为发给后端的轻量引用（绝不转 Base64，仅传本地 imageRef） */
export function buildNodeAgentRef(node) {
  if (!node) return null
  const label = resolveNodeLabel(node)
  const snippet = extractNodeSnippet(node, 240)
  const res = node.type === 'image' ? currentResult(node.data || {}) : null
  const imageRef = res?.ref && ['ai', 'asset', 'library'].includes(res.source)
    ? { source: res.source, ref: res.ref }
    : undefined
  return {
    kind: 'node',
    nodeId: node.id,
    type: node.type,
    label,
    ...(snippet ? { snippet } : {}),
    ...(imageRef ? { imageRef, thumbUrl: imageUrl(res) } : {}),
  }
}

export function estimateNodeSize(nodeOrType) {
  const type = typeof nodeOrType === 'string' ? nodeOrType : nodeOrType?.type
  const defaultW = NODE_TYPES[type]?.width || 320
  const defaultH = type === 'text' || type === 'note' ? 200 : 360
  if (!nodeOrType || typeof nodeOrType === 'string') return { width: defaultW, height: defaultH }
  const width = Number(nodeOrType.dimensions?.width) || Number(nodeOrType.width) || defaultW
  const height = Number(nodeOrType.dimensions?.height) || Number(nodeOrType.height) || defaultH
  return { width, height }
}

/** 由 Vue-Flow viewport ({ x, y, zoom }) 与容器像素宽高推算画布坐标系可见矩形 */
export function computeViewportFlowRect(viewport, boardWidth = 1280, boardHeight = 800) {
  const zoom = Number(viewport?.zoom) > 0 ? Number(viewport.zoom) : 1
  const vx = Number(viewport?.x) || 0
  const vy = Number(viewport?.y) || 0
  return {
    x: -vx / zoom,
    y: -vy / zoom,
    width: Math.max(100, boardWidth) / zoom,
    height: Math.max(100, boardHeight) / zoom,
  }
}

// ───── 大画布三层上下文预算裁剪（buildCanvasContext） ─────

/**
 * 构建大画布三层上下文（总字符预算严格 ≤ maxChars，默认 12,000 chars）：
 * 1. hot（上限 20）：选中节点 + @引用节点 + 1 跳上下游邻居（含完整详情、参数与连线关系）
 * 2. warm（上限 30）：视口矩形内其余可见节点（仅 id, type, label, ≤80字 snippet, hasResult）
 * 3. cold：全局统计 + 最近 15 个非热/温区节点的轻量索引
 */
export function buildCanvasContext({
  nodes = [],
  edges = [],
  selectedIds = [],
  mentionedNodeIds = [],
  viewportRect = null,
  maxChars = DEFAULT_CONTEXT_BUDGET,
} = {}) {
  const budget = Math.max(1200, Number(maxChars) || DEFAULT_CONTEXT_BUDGET)
  const byId = new Map()
  const counts = { text: 0, image: 0, video: 0, note: 0 }
  for (const n of nodes) {
    if (!n?.id) continue
    byId.set(n.id, n)
    if (counts[n.type] !== undefined) counts[n.type]++
  }

  const inMap = new Map()
  const outMap = new Map()
  for (const e of edges) {
    if (!e?.source || !e?.target || !byId.has(e.source) || !byId.has(e.target)) continue
    let outs = outMap.get(e.source)
    if (!outs) { outs = []; outMap.set(e.source, outs) }
    outs.push(e.target)
    let ins = inMap.get(e.target)
    if (!ins) { ins = []; inMap.set(e.target, ins) }
    ins.push(e.source)
  }

  // 1. 热区：核心锚点 + 1 跳邻居（上限 20）
  const hotIds = []
  const hotSet = new Set()
  const pushHot = id => {
    if (hotIds.length >= 20 || !id || hotSet.has(id) || !byId.has(id)) return
    hotSet.add(id)
    hotIds.push(id)
  }
  const anchors = [...(selectedIds || []), ...(mentionedNodeIds || [])]
  for (const id of anchors) pushHot(id)
  for (const id of [...hotIds]) {
    for (const up of inMap.get(id) || []) pushHot(up)
    for (const down of outMap.get(id) || []) pushHot(down)
  }

  const perHotDetailCap = Math.max(160, Math.min(900, Math.floor((budget * 0.55) / Math.max(1, hotIds.length))))
  const hot = hotIds.map(id => {
    const n = byId.get(id)
    const d = n.data || {}
    const label = resolveNodeLabel(n)
    const rawDetail = n.type === 'text'
      ? d.text
      : n.type === 'note'
        ? d.title
        : d.prompt
    const detail = String(rawDetail || '').trim().slice(0, perHotDetailCap)
    const metaParts = []
    if (n.type === 'image') {
      const resCount = Array.isArray(d.results) ? d.results.length : 0
      metaParts.push(`ratio=${d.ratio || 'auto'}`, `tier=${d.tier || '1k'}`, `n=${d.n || 1}`, `结果=${resCount}张`)
      if (d.editSelf) metaParts.push('editSelf=true')
    } else if (n.type === 'video') {
      const resCount = videoResultsOf(d).length
      metaParts.push(`size=${d.size || '1280x720'}`, `seconds=${d.seconds || '8'}s`, `n=${d.n || 1}`, `结果=${resCount}条`)
    }
    const ins = (inMap.get(id) || []).slice(0, 6)
    const outs = (outMap.get(id) || []).slice(0, 6)
    if (ins.length) metaParts.push(`上游=[${ins.join(',')}]`)
    if (outs.length) metaParts.push(`下游=[${outs.join(',')}]`)
    return {
      id,
      type: n.type,
      label: label.slice(0, 60),
      detail,
      meta: metaParts.join(', '),
    }
  })

  // 2. 温区：视口可见节点（上限 30）
  const warm = []
  const warmSet = new Set()
  if (viewportRect && Number.isFinite(viewportRect.x) && Number.isFinite(viewportRect.y)) {
    const vx2 = viewportRect.x + (Number(viewportRect.width) || 1280)
    const vy2 = viewportRect.y + (Number(viewportRect.height) || 800)
    for (const n of nodes) {
      if (warm.length >= 30) break
      if (!n?.id || hotSet.has(n.id)) continue
      const px = Number(n.position?.x) || 0
      const py = Number(n.position?.y) || 0
      const { width, height } = estimateNodeSize(n)
      if (px + width >= viewportRect.x && px <= vx2 && py + height >= viewportRect.y && py <= vy2) {
        warmSet.add(n.id)
        warm.push({
          id: n.id,
          type: n.type,
          label: resolveNodeLabel(n).slice(0, 48),
          snippet: extractNodeSnippet(n, 80),
          hasResult: nodeHasResult(n),
        })
      }
    }
  }

  // 3. 冷区：全局概览 + 最近 15 个其余节点
  const recent = []
  for (let i = nodes.length - 1; i >= 0 && recent.length < 15; i--) {
    const n = nodes[i]
    if (!n?.id || hotSet.has(n.id) || warmSet.has(n.id)) continue
    recent.push({
      id: n.id,
      type: n.type,
      label: resolveNodeLabel(n).slice(0, 36),
    })
  }

  const result = {
    hot,
    warm,
    cold: {
      totalNodes: byId.size,
      totalEdges: edges.length,
      counts,
      recent,
    },
  }

  // 严格字符预算守卫：逐级裁剪冷区索引 → 温区列表 → 热区长文本，确保序列化长度 ≤ budget
  const measure = () => JSON.stringify(result).length
  while (measure() > budget && result.cold.recent.length > 0) {
    result.cold.recent.pop()
  }
  while (measure() > budget && result.warm.length > 0) {
    result.warm.pop()
  }
  if (measure() > budget && result.hot.length > 0) {
    let cap = 320
    while (measure() > budget && cap >= 20) {
      for (const item of result.hot) {
        if (item.detail.length > cap) item.detail = item.detail.slice(0, cap)
      }
      cap = Math.floor(cap / 2)
    }
    while (measure() > budget && result.hot.length > 1) {
      result.hot.pop()
    }
  }
  return result
}

/** 提取发给后端 sanitizeCanvasPlan 做图合法性校验的轻量拓扑快照（不注入 LLM Prompt） */
export function buildCanvasGraphSnapshot(nodes = [], edges = []) {
  const existingNodeIds = []
  const existingNodeTypes = {}
  for (const n of nodes) {
    if (!n?.id || !n?.type) continue
    existingNodeIds.push(n.id)
    existingNodeTypes[n.id] = n.type
  }
  const existingEdges = edges
    .filter(e => e?.source && e?.target)
    .map(e => ({ source: e.source, target: e.target }))
  return { existingNodeIds, existingNodeTypes, existingEdges }
}

// ───── 无重叠拓扑自动排布算法（layoutAgentActions） ─────

export function boxesOverlap(a, b, pad = COLLISION_PAD) {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  )
}

function snapVal(value, snap) {
  return snap ? Math.round(value / 20) * 20 : Math.round(value)
}

/**
 * 为本批 add_node 动作一次性计算无重叠拓扑坐标。
 * 兼容两种调用形式：
 * 1) layoutAgentActions(actions, existingNodes, existingEdges, viewportCenter, selectedNodes, snapToGrid)
 * 2) layoutAgentActions(actions, existingNodes, existingEdges, { viewportCenter, selectedNodes, snapToGrid })
 *
 * 返回 Map<tempId, { x, y, width, height, column }>
 */
export function layoutAgentActions(
  actions = [],
  existingNodes = [],
  existingEdges = [],
  arg4 = null,
  arg5 = [],
  arg6 = false,
) {
  let viewportCenter = { x: 480, y: 320 }
  let selectedNodes = []
  let snapToGrid = false

  if (arg4 && typeof arg4 === 'object' && ('viewportCenter' in arg4 || 'selectedNodes' in arg4 || 'snapToGrid' in arg4)) {
    if (arg4.viewportCenter && Number.isFinite(arg4.viewportCenter.x) && Number.isFinite(arg4.viewportCenter.y)) {
      viewportCenter = arg4.viewportCenter
    }
    selectedNodes = Array.isArray(arg4.selectedNodes) ? arg4.selectedNodes : []
    snapToGrid = Boolean(arg4.snapToGrid)
  } else {
    if (arg4 && Number.isFinite(arg4.x) && Number.isFinite(arg4.y)) viewportCenter = arg4
    selectedNodes = Array.isArray(arg5) ? arg5 : []
    snapToGrid = Boolean(arg6)
  }

  const addActions = (Array.isArray(actions) ? actions : []).filter(a => a?.op === 'add_node' && a.tempId)
  const placements = new Map()
  if (!addActions.length) return placements

  const connectActions = (Array.isArray(actions) ? actions : []).filter(a => a?.op === 'connect' && a.source && a.target)
  const newById = new Map(addActions.map(a => [a.tempId, a]))
  const existingById = new Map((existingNodes || []).filter(n => n?.id).map(n => [n.id, n]))

  // 1. 计算新建节点内部 DAG 的最长路径层级（Longest-Path Depth）
  const incomingNew = new Map()
  for (const a of addActions) incomingNew.set(a.tempId, [])
  for (const c of connectActions) {
    if (newById.has(c.source) && newById.has(c.target) && c.source !== c.target) {
      incomingNew.get(c.target).push(c.source)
    }
  }

  const depthMemo = new Map()
  const computeDepth = (id, visiting = new Set()) => {
    if (depthMemo.has(id)) return depthMemo.get(id)
    if (visiting.has(id)) return 0
    visiting.add(id)
    const parents = incomingNew.get(id) || []
    let d = 0
    for (const p of parents) {
      d = Math.max(d, computeDepth(p, new Set(visiting)) + 1)
    }
    depthMemo.set(id, d)
    return d
  }

  // 若整批无内部连线但同时包含不同语义层卡片（如 text/参考图 + image + video），按语义列归位
  const hasInternalEdges = connectActions.some(c => newById.has(c.source) && newById.has(c.target))
  const distinctTypes = new Set(addActions.map(a => a.type))
  const semanticColOf = act => {
    if (act.type === 'text' || act.type === 'note') return 0
    if (act.type === 'image' && Array.isArray(act.data?.results) && act.data.results.length && !act.autoRun) return 0
    if (act.type === 'image') return 1
    if (act.type === 'video') return 2
    return 0
  }

  const rawColById = new Map()
  for (const act of addActions) {
    const col = hasInternalEdges
      ? computeDepth(act.tempId)
      : (distinctTypes.size > 1 ? semanticColOf(act) : 0)
    rawColById.set(act.tempId, col)
  }

  // 压缩空列，使列序号严格连续 0..K-1
  const sortedUniqueCols = [...new Set(rawColById.values())].sort((a, b) => a - b)
  const colIndexMap = new Map(sortedUniqueCols.map((c, idx) => [c, idx]))
  const columns = Array.from({ length: sortedUniqueCols.length }, () => [])
  for (const act of addActions) {
    const col = colIndexMap.get(rawColById.get(act.tempId)) || 0
    columns[col].push(act)
  }

  // 2. 选择起始锚点坐标
  const existingBoxes = (existingNodes || []).filter(n => n?.id && n?.position).map(n => {
    const { width, height } = estimateNodeSize(n)
    return {
      id: n.id,
      x: Number(n.position.x) || 0,
      y: Number(n.position.y) || 0,
      width,
      height,
      right: (Number(n.position.x) || 0) + width,
      bottom: (Number(n.position.y) || 0) + height,
    }
  })
  const boxById = new Map(existingBoxes.map(b => [b.id, b]))

  const referencedAnchorIds = []
  const pushAnchor = id => {
    if (id && boxById.has(id) && !referencedAnchorIds.includes(id)) referencedAnchorIds.push(id)
  }
  for (const c of connectActions) {
    if (boxById.has(c.source) && newById.has(c.target)) pushAnchor(c.source)
    if (newById.has(c.source) && boxById.has(c.target)) pushAnchor(c.target)
  }
  for (const act of actions || []) {
    if ((act?.op === 'update_node' || act?.op === 'run_node') && boxById.has(act.nodeId)) pushAnchor(act.nodeId)
  }
  for (const sel of selectedNodes) {
    const id = typeof sel === 'string' ? sel : sel?.id
    pushAnchor(id)
  }

  const colCount = columns.length
  const totalWidth = Math.max(320, (colCount - 1) * COLUMN_STRIDE + 320)
  const firstColHeight = columns[0].reduce((sum, act, idx) => sum + estimateNodeSize(act.type).height + (idx > 0 ? ROW_GAP : 0), 0)

  let startX
  let startY
  if (referencedAnchorIds.length > 0) {
    const anchorBoxes = referencedAnchorIds.map(id => boxById.get(id)).filter(Boolean)
    startX = Math.max(...anchorBoxes.map(b => b.right)) + ANCHOR_GAP_X
    startY = anchorBoxes[0].y
  } else if (existingBoxes.length > 0) {
    startX = Math.max(...existingBoxes.map(b => b.right)) + ANCHOR_GAP_X
    startY = Math.min(...existingBoxes.map(b => b.y))
  } else {
    startX = viewportCenter.x - Math.round(totalWidth / 2)
    startY = viewportCenter.y - Math.round(firstColHeight / 2)
  }
  startX = snapVal(startX, snapToGrid)
  startY = snapVal(startY, snapToGrid)

  // 3. 按列生成初步坐标
  const tentativeBoxes = []
  columns.forEach((colItems, colIdx) => {
    const colX = snapVal(startX + colIdx * COLUMN_STRIDE, snapToGrid)
    let cursorY = startY
    for (const act of colItems) {
      const { width, height } = estimateNodeSize(act.type)
      const y = snapVal(cursorY, snapToGrid)
      tentativeBoxes.push({
        tempId: act.tempId,
        column: colIdx,
        x: colX,
        y,
        width,
        height,
      })
      cursorY = y + height + ROW_GAP
    }
  })

  // 4. AABB 碰撞检测兜底：若与任何已有节点重叠，整体向下平移至完全无碰撞的空槽
  if (existingBoxes.length > 0) {
    let shiftY = 0
    for (let guard = 0; guard < 120; guard++) {
      let maxJump = 0
      for (const nb of tentativeBoxes) {
        const shifted = { x: nb.x, y: nb.y + shiftY, width: nb.width, height: nb.height }
        for (const eb of existingBoxes) {
          if (boxesOverlap(shifted, eb, COLLISION_PAD)) {
            const needed = (eb.y + eb.height + ROW_GAP) - nb.y
            if (needed > maxJump) maxJump = needed
          }
        }
      }
      if (maxJump <= shiftY) break
      shiftY = snapVal(Math.ceil(maxJump / 20) * 20, snapToGrid) || (shiftY + 40)
    }
    if (shiftY > 0) {
      for (const nb of tentativeBoxes) {
        nb.y = snapVal(nb.y + shiftY, snapToGrid)
      }
    }
  }

  for (const nb of tentativeBoxes) {
    placements.set(nb.tempId, {
      x: nb.x,
      y: nb.y,
      width: nb.width,
      height: nb.height,
      column: nb.column,
    })
  }
  return placements
}

// ───── 付费动作判断 & 安全轻量 Markdown 渲染 ─────

/** 判断方案中是否包含任何会触发扣费的生图 / 生视频动作 */
export function planHasPaidGeneration(plan) {
  const actions = Array.isArray(plan?.actions) ? plan.actions : []
  return actions.some(a =>
    (a?.op === 'add_node' && a.autoRun && (a.type === 'image' || a.type === 'video'))
    || (a?.op === 'update_node' && a.autoRun)
    || a?.op === 'run_node',
  )
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderInlineMarkdown(escapedLine) {
  // 先保护行内代码，再替换 **加粗**，避免代码里的星号被误解析
  const codeSlots = []
  const withCodeTokens = escapedLine.replace(/`([^`\n]+)`/g, (_, code) => {
    const idx = codeSlots.push(`<code>${code}</code>`) - 1
    return `\u0000CODE${idx}\u0000`
  })
  const withBold = withCodeTokens.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
  return withBold.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeSlots[Number(idx)] || '')
}

/**
 * 面向 Agent 助手气泡的零依赖 XSS 安全 Markdown 渲染器：
 * - 先对全部文本执行 HTML 转义，仅输出受控白名单标签
 * - 支持 **加粗**、`行内代码`、普通代码块、标题、无序/有序列表与段落换行
 */
export function renderSafeAgentMarkdown(text) {
  const raw = String(text || '').replace(/\r\n?/g, '\n')
  if (!raw.trim()) return ''

  const lines = raw.split('\n')
  const out = []
  let para = []
  let listType = '' // 'ul' | 'ol'
  let listItems = []
  let inCode = false
  let codeLines = []

  const flushPara = () => {
    if (!para.length) return
    out.push(`<p>${para.join('<br />')}</p>`)
    para = []
  }
  const flushList = () => {
    if (!listItems.length) return
    const tag = listType === 'ol' ? 'ol' : 'ul'
    const cls = listType === 'ol' ? 'cag-md-olist' : 'cag-md-list'
    out.push(`<${tag} class="${cls}">${listItems.map(item => `<li>${item}</li>`).join('')}</${tag}>`)
    listItems = []
    listType = ''
  }
  const flushCode = () => {
    if (!codeLines.length) return
    out.push(`<pre class="cag-md-pre"><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`)
    codeLines = []
  }

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      if (inCode) {
        flushCode()
        inCode = false
      } else {
        flushPara()
        flushList()
        inCode = true
      }
      continue
    }
    if (inCode) {
      codeLines.push(line)
      continue
    }

    const trimmed = line.trim()
    if (!trimmed) {
      flushPara()
      flushList()
      continue
    }

    const headingMatch = trimmed.match(/^#{1,3}\s+(.+)$/)
    if (headingMatch) {
      flushPara()
      flushList()
      out.push(`<div class="cag-md-h">${renderInlineMarkdown(escapeHtml(headingMatch[1]))}</div>`)
      continue
    }

    const ulMatch = line.match(/^\s*[-*•]\s+(.+)$/)
    if (ulMatch) {
      flushPara()
      if (listType && listType !== 'ul') flushList()
      listType = 'ul'
      listItems.push(renderInlineMarkdown(escapeHtml(ulMatch[1])))
      continue
    }

    const olMatch = line.match(/^\s*\d+[.、)]\s+(.+)$/)
    if (olMatch) {
      flushPara()
      if (listType && listType !== 'ol') flushList()
      listType = 'ol'
      listItems.push(renderInlineMarkdown(escapeHtml(olMatch[1])))
      continue
    }

    flushList()
    para.push(renderInlineMarkdown(escapeHtml(line)))
  }

  if (inCode) flushCode()
  flushPara()
  flushList()
  return out.join('')
}
