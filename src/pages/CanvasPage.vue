<script setup>
// 无限画布：一张可以无限缩放、拖动的 AI 创作白板。
// 文本、笔记、图片、视频是不同的卡片；数据从左往右沿连线流动：文本和笔记当提示词，图片当参考图或视频首帧。
// 图片卡、视频卡可以直接调用“图片生成”“视频生成”同一套接口。内容自动保存到本机（SQLite）。
import { ref, shallowRef, reactive, computed, watch, nextTick, provide, onMounted, onBeforeUnmount } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox, ElTooltip } from 'element-plus'
import { VueFlow, useVueFlow, ConnectionMode, MarkerType, updateEdge } from '@vue-flow/core'
import { Background } from '@vue-flow/background'
import { MiniMap } from '@vue-flow/minimap'
import {
  IconMinus, IconPlus, IconMaximize, IconMap2, IconTypography, IconPhoto, IconMovie,
  IconNotebook, IconUpload, IconCopy, IconCopyPlus, IconTrash, IconPlayerPlay,
  IconClipboard, IconSparkles, IconGridDots, IconLayoutAlignLeft, IconLayoutAlignTop,
  IconArrowRight, IconArrowDown, IconLayoutGrid, IconSitemap, IconShare, IconQuestionMark,
  IconFileImport, IconChevronLeft, IconChevronRight, IconDownload, IconExternalLink,
  IconFocus2, IconEraser,
} from '@tabler/icons-vue'
import '@vue-flow/core/dist/style.css'
import '@vue-flow/minimap/dist/style.css'
import '@vue-flow/node-resizer/dist/style.css'
import AppDialog from '../components/AppDialog.vue'
import CanvasTextNode from '../components/canvas/CanvasTextNode.vue'
import CanvasImageNode from '../components/canvas/CanvasImageNode.vue'
import CanvasVideoNode from '../components/canvas/CanvasVideoNode.vue'
import CanvasNoteNode from '../components/canvas/CanvasNoteNode.vue'
import CanvasGroupNode from '../components/canvas/CanvasGroupNode.vue'
import CanvasImageEditDialog from '../components/canvas/CanvasImageEditDialog.vue'
import CanvasRail from '../components/canvas/CanvasRail.vue'
import CanvasSwitcher from '../components/canvas/CanvasSwitcher.vue'
import CanvasMenu from '../components/canvas/CanvasMenu.vue'
import CanvasEdge from '../components/canvas/CanvasEdge.vue'
import CanvasAgentDrawer from '../components/canvas/CanvasAgentDrawer.vue'
import '../css/canvas-agent.css'
import { loadCanvas, saveCanvas, uploadAsset, listAiImages, listNotes, newId, readFileAsDataUrl, serialize, imageUrl, currentResult, videoResultsOf, NODE_TYPES, AUTO_HEIGHT } from '../state/canvas.js'
import { layoutAgentActions, saveAgentPlanState } from '../state/canvas-agent.js'
import { loadAiAssets } from '../state/ai-assets.js'
import { createRunner } from '../state/canvas-run.js'
import { modelConfigRevision } from '../state/model-config.js'
import { openSettings } from '../state/ui.js'

const route = useRoute(), router = useRouter()
const SNAP_KEY = 'workbench-canvas-snap'
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp']
const SAVE_DELAY = 600, HISTORY_LIMIT = 100

const { nodes, edges, setNodes, setEdges, viewport, setViewport, screenToFlowCoordinate, addEdges, onConnect, onConnectStart, onConnectEnd, onEdgeUpdateStart, onEdgeUpdateEnd, onNodesChange, onEdgesChange, onNodeDragStop, onMoveEnd, zoomIn, zoomOut, zoomTo, fitView, updateNodeData, updateNodeInternals } = useVueFlow()
const SNAP_GRID = [20, 20]
const DELETE_KEYS = ['Backspace', 'Delete']
const PAN_MIDDLE = [1]
const DEFAULT_EDGE_OPTIONS = { markerEnd: MarkerType.ArrowClosed, reconnectable: true }
const currentId = ref(''), title = ref('')
const board = ref(null), fileInput = ref(null), jsonInput = ref(null)
const status = ref('')
const loading = ref(true)
const canUndo = ref(false), canRedo = ref(false)
const mode = ref('select'), showMap = ref(false)
const snapToGrid = ref(localStorage.getItem(SNAP_KEY) === '1')
const showShortcuts = ref(false)
const isSpacePressed = ref(false)
const menu = ref(null)
const agentOpen = ref(false)
const agentMounted = ref(false)
const agentStreaming = ref(false)
const agentFocusRequest = ref(null)
const pulseTimers = new Map()

function openAgent(nodeId = '', marks = []) {
  agentMounted.value = true
  agentOpen.value = true
  if (nodeId) {
    agentFocusRequest.value = {
      nodeId,
      ...(Array.isArray(marks) && marks.length ? { marks: marks.map(m => ({ ...m })) } : {}),
      at: Date.now(),
    }
  }
}
function toggleAgent() {
  if (agentOpen.value) agentOpen.value = false
  else openAgent()
}
function getBoardSize() {
  const rect = board.value?.getBoundingClientRect()
  return rect ? { width: rect.width, height: rect.height } : { width: 1280, height: 800 }
}
// 画布区域太窄时，多选对齐栏放不进左上角画布名和右边之间，改放到画布名下面一行
const narrow = ref(false)
let boardObserver = null
const gallery = reactive({ open: false, items: [], index: 0, nodeId: '', markMode: false, marks: [], dragBox: null })
const markStageRef = ref(null)
let markDragStart = null
const currentGalleryItem = computed(() => gallery.items[gallery.index] || null)
function openPreviewUrl(url) {
  gallery.items = [{ url, index: -1, label: '' }]
  gallery.index = 0
  gallery.nodeId = ''
  gallery.markMode = false
  gallery.marks = []
  gallery.dragBox = null
  gallery.open = true
}
function openPreviewGallery(items, index = 0, nodeId = '', { markMode = false } = {}) {
  if (!items?.length) return
  gallery.items = items
  gallery.index = Math.min(Math.max(0, index), items.length - 1)
  gallery.nodeId = nodeId || ''
  gallery.markMode = Boolean(markMode)
  gallery.marks = []
  gallery.dragBox = null
  gallery.open = true
}
function stepGallery(delta) {
  if (gallery.items.length <= 1) return
  gallery.index = (gallery.index + delta + gallery.items.length) % gallery.items.length
  gallery.marks = []
  gallery.dragBox = null
}
function clampUnit(n) { return Math.round(Math.max(0, Math.min(1, n)) * 1000) / 1000 }
function stagePointOf(event) {
  const rect = markStageRef.value?.getBoundingClientRect()
  if (!rect || !rect.width || !rect.height) return null
  return {
    x: clampUnit((event.clientX - rect.left) / rect.width),
    y: clampUnit((event.clientY - rect.top) / rect.height),
    px: event.clientX,
    py: event.clientY,
  }
}
function onMarkPointerDown(event) {
  if (!gallery.markMode || event.button !== 0) return
  if (gallery.marks.length >= 6) {
    ElMessage.info('单张图片最多标记 6 处位置')
    return
  }
  const pt = stagePointOf(event)
  if (!pt) return
  event.preventDefault()
  markDragStart = pt
  gallery.dragBox = null
  const onMove = e => {
    if (!markDragStart) return
    const cur = stagePointOf(e)
    if (!cur) return
    const dist = Math.hypot(cur.px - markDragStart.px, cur.py - markDragStart.py)
    if (dist >= 12) {
      const x = Math.min(markDragStart.x, cur.x)
      const y = Math.min(markDragStart.y, cur.y)
      const w = clampUnit(Math.abs(cur.x - markDragStart.x))
      const h = clampUnit(Math.abs(cur.y - markDragStart.y))
      gallery.dragBox = { x, y, w, h }
    } else {
      gallery.dragBox = null
    }
  }
  const onUp = e => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
    if (!markDragStart) return
    const cur = stagePointOf(e) || markDragStart
    const dist = Math.hypot(cur.px - markDragStart.px, cur.py - markDragStart.py)
    const nextIdx = gallery.marks.length + 1
    if (dist >= 12 && gallery.dragBox && gallery.dragBox.w > 0.015 && gallery.dragBox.h > 0.015) {
      gallery.marks = [...gallery.marks, { index: nextIdx, ...gallery.dragBox }]
    } else {
      gallery.marks = [...gallery.marks, { index: nextIdx, x: markDragStart.x, y: markDragStart.y }]
    }
    markDragStart = null
    gallery.dragBox = null
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onUp)
}
function removeMarkAt(idx) {
  gallery.marks = gallery.marks
    .filter((_, i) => i !== idx)
    .map((m, i) => ({ ...m, index: i + 1 }))
}
function sendMarksToAgent() {
  if (!gallery.nodeId || !gallery.marks.length) return
  // 若当前对比图不是该卡当前 active 图，先切换为当前图再交给 Agent
  if (currentGalleryItem.value && currentGalleryItem.value.index >= 0) {
    patchNode(gallery.nodeId, { active: currentGalleryItem.value.index })
  }
  const marksCopy = gallery.marks.map(m => ({ ...m }))
  const targetId = gallery.nodeId
  gallery.open = false
  gallery.markMode = false
  gallery.marks = []
  openAgent(targetId, marksCopy)
}
const imageEdit = reactive({ open: false, nodeId: '', result: null, ratio: '1:1' })
function openImageEdit(nodeId) {
  const target = nodes.value.find(n => n.id === nodeId && n.type === 'image')
  const res = target ? currentResult(target.data || {}) : null
  if (!target || !res) {
    ElMessage.info('该卡片还没有可编辑的图片')
    return
  }
  imageEdit.nodeId = target.id
  imageEdit.result = res
  imageEdit.ratio = target.data?.ratio || '1:1'
  imageEdit.open = true
}
function onImageEditApplied({ nodeId, item, nextRatio } = {}) {
  const target = nodes.value.find(n => n.id === nodeId && n.type === 'image')
  if (!target || !item) return
  const prev = Array.isArray(target.data?.results) ? target.data.results : []
  const batch = `e-${Date.now().toString(36)}`
  patchNode(nodeId, {
    results: [{ ...item, batch }, ...prev].slice(0, 30),
    active: 0,
    view: 'single',
    ...(nextRatio ? { ratio: nextRatio } : {}),
  })
  commit()
}

const aiPicker = reactive({ open: false, items: [], busy: false }), notePicker = reactive({ open: false, items: [], busy: false, query: '' })
let pendingAt = null // 弹窗选择后，新卡片放在哪（右键菜单里选“笔记…”时用）

const toggleSnap = () => {
  snapToGrid.value = !snapToGrid.value
  try { localStorage.setItem(SNAP_KEY, snapToGrid.value ? '1' : '0') } catch {}
}

const edgeHandles = { sourceHandle: 'out', targetHandle: 'in', reconnectable: true }
const toFlowNode = n => ({ ...n, zIndex: n.type === 'group' ? -10 : 1 })
const toFlowEdge = e => ({ ...e, ...edgeHandles, markerEnd: MarkerType.ArrowClosed })
const snapshot = () => ({ title: title.value, ...serialize({ nodes: nodes.value, edges: edges.value, viewport: viewport.value }) })
const contentKey = s => JSON.stringify([s.nodes, s.edges])

// ---- 生成 ----
const patchNode = (id, data) => { updateNodeData(id, data); touch() }
const setNodeWidth = (id, width) => {
  const target = nodes.value.find(n => n.id === id)
  if (!target || target.width === width) return
  target.width = width
  nextTick(() => updateNodeInternals([id]))
}
const makeRunner = () => createRunner({
  getNodes: () => nodes.value, getEdges: () => edges.value,
  patch: patchNode,
  askConfig: kind => openSettings('models', kind),
})
const runner = shallowRef(makeRunner())
provide('canvas', {
  get runs() { return runner.value.runs }, get videos() { return runner.value.videos },
  run: id => runner.value.run(id), stop: id => runner.value.stop(id),
  patch: patchNode, setNodeWidth, touch: () => touch(),
  configured: kind => (modelConfigRevision.value, runner.value.configured(kind)), // 读 revision，设置里保存后卡片上的按钮跟着变
  preview: url => openPreviewUrl(url),
  previewGallery: (items, index, nodeId, opts) => openPreviewGallery(items, index, nodeId, opts),
  spawn: (id, type) => spawn(id, type),
  extractImage: (id, index) => extractImage(id, index),
  explodeImages: (id, indices) => explodeImages(id, indices),
  spawnImageFromImage: (id, index) => spawnImageFromImage(id, index),
  spawnVideoFromImage: (id, index) => spawnVideoFromImage(id, index),
  extractVideo: (id, index) => extractVideo(id, index),
  explodeVideos: (id, indices) => explodeVideos(id, indices),
  setEditSelf: (id, on) => patchNode(id, { editSelf: Boolean(on) }),
  references: id => referenceOptions(id),
  upstreamTexts: id => upstreamTexts(id),
  linkReference: (source, target, first) => linkReference(source, target, first),
  unlinkReference: (source, target) => unlinkReference(source, target),
  uploadReference: (target, files) => uploadReference(target, files),
  attachLibraryAsset: (target, asset) => attachLibraryAsset(target, asset),
  askAgent: id => openAgent(id),
  openImageEdit: id => openImageEdit(id),
  removeNode: id => {
    setNodes(nodes.value.filter(n => n.id !== id))
    commit()
  },
})

// ---- 提示词里的 @图N ----
// 一张生成卡的参考图 = 连进来的、已经有图的图片卡，按连线的先后排成 图1、图2…（和发给接口的顺序一致，见 canvas-run.js）
function linkedImages(id) {
  const byId = new Map(nodes.value.map(n => [n.id, n]))
  return edges.value.filter(e => e.target === id).map(e => byId.get(e.source)).filter(n => n?.type === 'image' && currentResult(n.data))
}
/** @ 弹窗与顶部参考托盘：包含开启「基于当前图编辑」时的自身底图 + 已连线到当前卡片且有图片的上游图片卡（与发送顺序完全一致） */
function referenceOptions(id) {
  const selfNode = nodes.value.find(n => n.id === id)
  const selfRes = selfNode?.type === 'image' && selfNode.data?.editSelf ? currentResult(selfNode.data) : null
  const list = []
  if (selfRes) {
    list.push({ id: '__self__', url: imageUrl(selfRes), linked: true, isSelf: true, index: 1, name: '当前图（底图）', libraryId: selfRes?.source === 'library' ? selfRes.ref : '' })
  }
  const offset = list.length
  for (const [i, n] of linkedImages(id).entries()) {
    const res = currentResult(n.data)
    const name = (n.data.label || '').trim() || res?.name || `图${offset + i + 1}`
    list.push({ id: n.id, url: imageUrl(res), linked: true, isSelf: false, index: offset + i + 1, name, libraryId: res?.source === 'library' ? res.ref : '' })
  }
  return list
}
/** 顶部参考托盘：已连线进来的上游文本卡 / 笔记卡 */
function upstreamTexts(id) {
  const byId = new Map(nodes.value.map(n => [n.id, n]))
  return edges.value
    .filter(e => e.target === id)
    .map(e => byId.get(e.source))
    .filter(n => n && (n.type === 'text' || n.type === 'note'))
    .map(n => ({
      id: n.id,
      type: n.type,
      label: (n.data.label || '').trim() || (n.type === 'note' ? (n.data.title || '笔记') : '文本'),
      excerpt: (n.type === 'text' ? n.data.text : n.data.title || '').trim().slice(0, 80),
    }))
}
/** 断开某张上游参考卡与当前卡片的连线（或取消「基于当前图编辑」） */
function unlinkReference(source, target) {
  if (source === '__self__') {
    patchNode(target, { editSelf: false })
    return
  }
  setEdges(edges.value.filter(e => !(e.source === source && e.target === target)))
  touch()
}
/** 从当前卡片操作栏的「+」上传参考图：在当前卡片左侧创建图片卡并自动连线进来 */
async function uploadReference(targetId, files) {
  const target = nodes.value.find(n => n.id === targetId)
  if (!target || !files?.length) return
  const existing = linkedImages(targetId).length
  const spec = NODE_TYPES.image
  let added = 0
  for (const file of files) {
    if (!IMAGE_TYPES.includes(file.type)) { ElMessage.error(`「${file.name}」不是 PNG、JPG 或 WebP 图片`); continue }
    if (file.size > 10 * 1024 * 1024) { ElMessage.error(`「${file.name}」超过 10MB`); continue }
    try {
      const { name } = await uploadAsset(await readFileAsDataUrl(file))
      const posX = target.position.x - spec.width - 90
      const posY = target.position.y + (existing + added) * 260
      const card = {
        id: newId(),
        type: 'image',
        position: { x: posX, y: posY },
        width: spec.width,
        data: { ...spec.data(), results: [{ source: 'asset', ref: name, ...(file.name ? { name: file.name } : {}) }] },
      }
      setNodes([...nodes.value, card])
      await nextTick()
      addEdges([{ id: newId(), source: card.id, target: targetId, ...edgeHandles, markerEnd: MarkerType.ArrowClosed }])
      touch()
      added++
    } catch (error) {
      ElMessage.error(`「${file.name}」上传失败：${error.message}`)
    }
  }
}
/** 在 @ 菜单里选中资产库素材：若已连线直接复用，否则在当前卡片左侧创建图片卡并自动连线进来，返回局部编号 */
async function attachLibraryAsset(targetId, asset) {
  const target = nodes.value.find(n => n.id === targetId)
  if (!target || !asset?.id) return 0
  const linked = linkedImages(targetId)
  const existingIdx = linked.findIndex(n => {
    const r = currentResult(n.data)
    return r?.source === 'library' && r.ref === asset.id
  })
  if (existingIdx >= 0) return existingIdx + 1
  const spec = NODE_TYPES.image
  const card = {
    id: newId(),
    type: 'image',
    position: { x: target.position.x - spec.width - 90, y: target.position.y + linked.length * 260 },
    width: spec.width,
    data: { ...spec.data(), label: asset.name || '', results: [{ source: 'library', ref: asset.id, name: asset.name || '' }] },
  }
  setNodes([...nodes.value, card])
  await nextTick()
  addEdges([{ id: newId(), source: card.id, target: targetId, ...edgeHandles, markerEnd: MarkerType.ArrowClosed }])
  await nextTick()
  touch()
  return linkedImages(targetId).findIndex(n => n.id === card.id) + 1
}
/** 把 source 图片卡连到 target 上当参考图（已经连着就不动），返回它的编号。first：排到第一位（视频卡只用第一张当首帧） */
async function linkReference(source, target, first) {
  let edge = edges.value.find(e => e.source === source && e.target === target)
  if (!edge) {
    if (!canConnect({ source, target })) return 0
    edge = { id: newId(), source, target, ...edgeHandles, markerEnd: MarkerType.ArrowClosed }
    setEdges(first ? [edge, ...edges.value] : [...edges.value, edge])
    touch()
  } else if (first) {
    setEdges([edge, ...edges.value.filter(e => e !== edge)])
    touch()
  }
  await nextTick()
  return linkedImages(target).findIndex(n => n.id === source) + 1
}
const isGenerator = n => n.type === 'image' || n.type === 'video'
const selectedNodes = computed(() => nodes.value.filter(n => n.selected))
const selectedGenerators = computed(() => selectedNodes.value.filter(isGenerator).length)
async function runSelected() {
  const ids = (selectedGenerators.value ? selectedNodes.value : nodes.value).filter(isGenerator).map(n => n.id)
  if (!ids.length) return ElMessage.info('画布上还没有图片卡或视频卡')
  try { await ElMessageBox.confirm(`将依次运行 ${ids.length} 个生成卡（上游先跑，同层并行）。每个都会调用图片或视频接口，可能产生费用。`, '运行生成卡', { confirmButtonText: '运行', cancelButtonText: '取消' }) } catch { return }
  const { ok, failed } = await runner.value.runMany(ids)
  if (failed) ElMessage.warning(`完成 ${ok} 个，${failed} 个失败或被跳过，失败原因在卡片上`)
  else ElMessage.success(`${ok} 个生成卡都完成了`)
}
// 正在生成的卡片，它两边的连线动起来
watch(() => Object.entries(runner.value.runs).filter(([, r]) => r.status === 'running').map(([id]) => id).join(), list => {
  const active = new Set(list ? list.split(',') : [])
  for (const e of edges.value) e.animated = active.has(e.source) || active.has(e.target)
})

// 正在生成的卡片被删掉时，把任务停掉（图片任务会通知后端取消），免得后台白跑、结果也没处放
watch(() => nodes.value.map(n => n.id).join(), (now, before) => {
  const kept = new Set(now ? now.split(',') : [])
  for (const id of before ? before.split(',') : []) if (!kept.has(id) && runner.value.runs[id]?.status === 'running') runner.value.stop(id)
})

// ---- 保存与撤销 ----
// 每次改动后等 SAVE_DELAY 毫秒没有新改动，才算一步：存盘，同时记一步撤销历史
let timer = 0, history = [], cursor = -1, savedKey = '', chain = Promise.resolve()
const touch = () => { if (loading.value) return; clearTimeout(timer); timer = setTimeout(commit, SAVE_DELAY) }
function commit() {
  clearTimeout(timer)
  if (loading.value || !currentId.value) return
  const state = snapshot(), key = contentKey(state)
  if (key !== history[cursor]) {
    history = history.slice(0, cursor + 1); history.push(key)
    if (history.length > HISTORY_LIMIT) history.shift()
    cursor = history.length - 1
    syncHistoryButtons()
  }
  const full = JSON.stringify(state)
  if (full === savedKey) return
  savedKey = full
  persist(currentId.value, state)
}
function persist(id, state) {
  status.value = 'saving'
  chain = chain.then(() => saveCanvas(id, state)).then(() => {
    status.value = 'saved'
  }).catch(error => { status.value = 'failed'; ElMessage.error('画布保存失败：' + error.message) })
}
const syncHistoryButtons = () => { canUndo.value = cursor > 0; canRedo.value = cursor < history.length - 1 }
async function travel(step) {
  commit()
  const target = cursor + step
  if (target < 0 || target >= history.length) return
  const [n, e] = JSON.parse(history[target])
  cursor = target
  loading.value = true
  setNodes(n.map(toFlowNode))
  await nextTick() // 连线要等卡片都进了画布才连得上，所以分两步设置
  setEdges(e.map(toFlowEdge))
  await nextTick()
  loading.value = false; commit(); syncHistoryButtons()
}

// ---- 打开 / 返回画布列表 ----
function syncDocTitle() {
  document.title = `${title.value || '未命名画布'} · 无限画布 · 磨坊工作台`
}
async function goList() {
  commit(); await chain
  router.push({ name: 'canvas' })
}
async function open(id) {
  commit(); await chain
  loading.value = true
  runner.value.dispose(); runner.value = makeRunner()
  try {
    const canvas = await loadCanvas(id)
    currentId.value = id; title.value = canvas.title
    setNodes(canvas.nodes.map(toFlowNode)); setEdges([])
    await nextTick()
    setEdges(canvas.edges.map(toFlowEdge))
    await nextTick(); setViewport(canvas.viewport)
    await nextTick()
    const state = snapshot()
    history = [contentKey(state)]; cursor = 0; savedKey = JSON.stringify(state); syncHistoryButtons(); status.value = ''
    syncDocTitle()
    runner.value.resume()
  } catch (error) {
    ElMessage.error('打开画布失败：' + error.message)
    router.replace({ name: 'canvas' })
  }
  finally { loading.value = false }
}

/** 平滑聚焦到指定节点并短暂脉冲高亮（不污染节点持久化数据与撤销栈） */
function focusNode(realId) {
  if (!realId || !nodes.value.some(n => n.id === realId)) {
    ElMessage.info('该卡片已不在当前画布上')
    return
  }
  fitView({ nodes: [realId], duration: 300, maxZoom: 1.1, padding: 0.35 })
  nextTick(() => {
    const safeSelector = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(realId) : realId.replace(/"/g, '\\"')
    const el = board.value?.querySelector(`.vue-flow__node[data-id="${safeSelector}"]`)
    if (!el) return
    el.classList.remove('is-agent-pulse')
    void el.offsetWidth
    el.classList.add('is-agent-pulse')
    clearTimeout(pulseTimers.get(realId))
    pulseTimers.set(realId, setTimeout(() => {
      el.classList.remove('is-agent-pulse')
      pulseTimers.delete(realId)
    }, 1400))
  })
}

/**
 * 批量落卡 + 单步原子撤销事务：
 * 1) layoutAgentActions 一次性计算无碰撞拓扑坐标
 * 2) setNodes 一次写入 + nextTick + setEdges 一次写入 + nextTick（仅 2 次渲染提交）
 * 3) commit() 记入 1 步撤销栈并保存 plan-state
 * 4) 按需调用 runner.runMany 按 DAG 分层并发执行
 */
async function applyAgentPlan({ plan, run = false, duplicate = false, batchGuarded = false, messageId = '', onApplied } = {}) {
  const actions = Array.isArray(plan?.actions) ? plan.actions : []
  if (!actions.length) {
    onApplied?.(null)
    return
  }
  if (nodes.value.length + actions.filter(a => a.op === 'add_node').length > 2000) {
    ElMessage.error('超出单张画布 2000 张卡片上限')
    onApplied?.(null)
    return
  }

  const viewportCenter = centerPoint()
  const placements = layoutAgentActions(
    actions,
    nodes.value,
    edges.value,
    viewportCenter,
    selectedNodes.value,
    snapToGrid.value,
  )

  const tempToReal = {}
  const newNodes = []
  const updatedPatchMap = new Map()
  const runIds = new Set()

  for (const act of actions) {
    if (act.op === 'add_node') {
      const spec = NODE_TYPES[act.type]
      if (!spec) continue
      const realId = newId()
      tempToReal[act.tempId] = realId
      const pos = placements.get(act.tempId) || { x: viewportCenter.x, y: viewportCenter.y }
      const rawData = act.data && typeof act.data === 'object' ? act.data : {}
      const card = {
        id: realId,
        type: act.type,
        position: { x: pos.x, y: pos.y },
        width: spec.width,
        selected: true,
        data: {
          ...spec.data(),
          ...JSON.parse(JSON.stringify(rawData)),
          ...(act.label ? { label: act.label } : {}),
        },
      }
      if (spec.height && !AUTO_HEIGHT.has(act.type)) card.height = spec.height
      newNodes.push(card)
      if (act.autoRun && isGenerator(card)) runIds.add(realId)
    } else if (act.op === 'update_node' && !duplicate) {
      if (!nodes.value.some(n => n.id === act.nodeId)) continue
      tempToReal[act.nodeId] = act.nodeId
      const prev = updatedPatchMap.get(act.nodeId) || {}
      updatedPatchMap.set(act.nodeId, { ...prev, ...(act.data || {}) })
      if (act.autoRun) runIds.add(act.nodeId)
    } else if (act.op === 'run_node' && !duplicate) {
      if (!nodes.value.some(n => n.id === act.nodeId)) continue
      tempToReal[act.nodeId] = act.nodeId
      runIds.add(act.nodeId)
    }
  }

  const mergedExisting = nodes.value.map(n => {
    const patch = updatedPatchMap.get(n.id)
    if (!patch) return n.selected ? { ...n, selected: false } : n
    return { ...n, selected: true, data: { ...n.data, ...patch } }
  })

  // P1-7：当 Agent 一次铺入 ≥2 张卡片时，自动在底层套一个区域分组框（与所有卡片合在同 1 步撤销栈里）
  let autoGroupNode = null
  if (newNodes.length >= 2) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const n of newNodes) {
      const w = Number(n.width) || 320
      const h = Number(n.height) || (n.type === 'text' || n.type === 'note' ? 200 : 380)
      minX = Math.min(minX, n.position.x)
      minY = Math.min(minY, n.position.y)
      maxX = Math.max(maxX, n.position.x + w)
      maxY = Math.max(maxY, n.position.y + h)
    }
    if (Number.isFinite(minX)) {
      const padX = 36
      const padTop = 64
      const padBottom = 36
      autoGroupNode = toFlowNode({
        id: newId(),
        type: 'group',
        position: { x: Math.round(minX - padX), y: Math.round(minY - padTop) },
        width: Math.round((maxX - minX) + padX * 2),
        height: Math.round((maxY - minY) + padTop + padBottom),
        selected: false,
        data: { title: (plan?.title || 'Agent 创作方案').slice(0, 60), color: 'blue' },
      })
    }
  }

  setNodes([...(autoGroupNode ? [autoGroupNode] : []), ...mergedExisting, ...newNodes.map(toFlowNode)])
  await nextTick()

  const existingIds = new Set([...mergedExisting.map(n => n.id), ...newNodes.map(n => n.id)])
  const existingEdgePairs = new Set(edges.value.map(e => `${e.source}->${e.target}`))
  const newEdges = []
  for (const act of actions) {
    if (act.op !== 'connect') continue
    const source = tempToReal[act.source] || (duplicate ? '' : act.source)
    const target = tempToReal[act.target] || (duplicate ? '' : act.target)
    if (!source || !target || source === target) continue
    if (!existingIds.has(source) || !existingIds.has(target)) continue
    const pairKey = `${source}->${target}`
    if (existingEdgePairs.has(pairKey)) continue
    existingEdgePairs.add(pairKey)
    newEdges.push(toFlowEdge({
      id: newId(),
      source,
      target,
      ...(act.label ? { label: act.label } : {}),
    }))
  }

  if (newEdges.length) {
    setEdges([...edges.value, ...newEdges])
    await nextTick()
  }

  // 立即记入 1 步撤销栈并持久化画布
  commit()

  if (messageId && !duplicate && currentId.value) {
    saveAgentPlanState(currentId.value, messageId, {
      applied: true,
      mode: run ? 'run' : 'place',
      nodeMap: tempToReal,
    }).catch(() => {})
  }

  onApplied?.({ nodeMap: tempToReal, addedCount: newNodes.length })

  const focusIds = [...newNodes.map(n => n.id), ...updatedPatchMap.keys()]
  if (focusIds.length) {
    fitView({ nodes: focusIds, padding: 0.28, duration: 320, maxZoom: 1.05 })
  }

  if (run && runIds.size > 0) {
    ElMessage.success(`已铺上画布并开始按拓扑顺序生成 ${runIds.size} 张卡片`)
    runner.value.runMany([...runIds]).then(({ ok, failed }) => {
      if (failed) ElMessage.warning(`Agent 方案执行完成 ${ok} 个，${failed} 个失败或被跳过`)
      else if (ok > 0) ElMessage.success(`Agent 方案中的 ${ok} 个生成卡已全部完成`)
    })
  } else if (batchGuarded && runIds.size > 0) {
    ElMessage.info(`已铺上 ${newNodes.length} 张卡片；本次待生成超过 3 张，请核对提示词后在方案卡点击「开始生成」`)
  } else if (newNodes.length || updatedPatchMap.size) {
    ElMessage.success(newNodes.length ? `已铺上 ${newNodes.length} 张卡片（⌘Z 可一键撤销）` : '已更新卡片内容')
  }
}

/** 运行此前「仅铺上画布」或触发批量防误扣费护栏后已落卡的生成节点 */
function runPlacedNodes({ nodeIds = [], messageId = '', nodeMap = {}, onStarted } = {}) {
  const validIds = nodeIds.filter(id => nodes.value.some(n => n.id === id && isGenerator(n)))
  if (!validIds.length) {
    ElMessage.info('没有可运行的已落卡生成节点')
    return
  }
  onStarted?.()
  if (messageId && currentId.value) {
    saveAgentPlanState(currentId.value, messageId, { applied: true, mode: 'run', nodeMap }).catch(() => {})
  }
  ElMessage.success(`开始按拓扑顺序生成 ${validIds.length} 张卡片`)
  runner.value.runMany(validIds).then(({ ok, failed }) => {
    if (failed) ElMessage.warning(`Agent 方案执行完成 ${ok} 个，${failed} 个失败或被跳过`)
    else if (ok > 0) ElMessage.success(`Agent 方案中的 ${ok} 个生成卡已全部完成`)
  })
}

// ---- 添加卡片 ----
const centerPoint = () => {
  const rect = board.value.getBoundingClientRect()
  return screenToFlowCoordinate({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
}
function addCard(type, data = {}, at) {
  const spec = NODE_TYPES[type], spot = at || centerPoint()
  // 没指定位置时放在视口中间；那里已经有卡片左上角压着，就往右下错开 24px，直到找到空位（最多错 12 次）
  const taken = (x, y) => nodes.value.some(n => Math.abs(n.position.x - x) < 12 && Math.abs(n.position.y - y) < 12)
  let offset = 0
  if (!at) while (offset < 12 * 24 && taken(Math.round(spot.x - spec.width / 2 + offset), Math.round(spot.y - (AUTO_HEIGHT.has(type) ? 260 : spec.height) / 2 + offset))) offset += 24
  const height = AUTO_HEIGHT.has(type) ? 260 : spec.height // 自动高度的卡片这里只是估个位置，实际高度由内容决定
  let posX = Math.round(spot.x - spec.width / 2 + offset)
  let posY = Math.round(spot.y - height / 2 + offset)
  if (snapToGrid.value) {
    posX = Math.round(posX / 20) * 20
    posY = Math.round(posY / 20) * 20
  }
  const card = { id: newId(), type, position: { x: posX, y: posY }, width: spec.width, data: { ...spec.data(), ...data } }
  if (spec.height && !AUTO_HEIGHT.has(type)) card.height = spec.height
  for (const n of nodes.value) n.selected = false
  setNodes([...nodes.value, { ...card, selected: true }])
  touch()
  return card
}
/** 从一张卡片右边接出一张新卡片，并连上线 */
async function spawn(sourceId, type) {
  const source = nodes.value.find(n => n.id === sourceId)
  if (!source) return
  const spec = NODE_TYPES[type], gap = 90
  const card = addCard(type, {}, { x: source.position.x + (source.dimensions?.width || 320) + gap + spec.width / 2, y: source.position.y + 130 })
  await nextTick() // 连线要等新卡片进了画布才连得上
  addEdges([{ id: newId(), source: sourceId, target: card.id, ...edgeHandles, markerEnd: MarkerType.ArrowClosed }])
}

/** 找到右侧不与其他卡片左上角重叠的落点 */
function findFreeSpot(baseX, baseY, stepY = 280) {
  let x = Math.round(baseX), y = Math.round(baseY)
  if (snapToGrid.value) { x = Math.round(x / 20) * 20; y = Math.round(y / 20) * 20 }
  for (let tries = 0; tries < 16; tries++) {
    const taken = nodes.value.some(n => Math.abs(n.position.x - x) < 40 && Math.abs(n.position.y - y) < 40)
    if (!taken) return { x, y }
    y += stepY
  }
  return { x, y }
}

/** 把多图卡里的单张图片拆出为画布上的独立图片卡（默认开启「基于当前图编辑」，可直接写改图指令） */
function extractImage(sourceId, resultIndex, { silent = false, editSelf = true } = {}) {
  const source = nodes.value.find(n => n.id === sourceId)
  const item = source?.data?.results?.[resultIndex]
  if (!source || !item) return null
  const spec = NODE_TYPES.image
  const sourceW = source.dimensions?.width || source.width || 480
  const spot = findFreeSpot(source.position.x + sourceW + 72, source.position.y, 260)
  const card = {
    id: newId(),
    type: 'image',
    position: spot,
    width: spec.width,
    selected: true,
    data: {
      ...spec.data(),
      prompt: '',
      ratio: source.data.ratio || '1:1',
      tier: source.data.tier || '1k',
      modelId: source.data.modelId || '',
      results: [{ source: item.source, ref: item.ref, ...(item.name ? { name: item.name } : {}) }],
      active: 0,
      view: 'single',
      editSelf,
    },
  }
  for (const n of nodes.value) n.selected = false
  setNodes([...nodes.value, card])
  touch()
  if (!silent) ElMessage.success('已拆出为独立图片卡（默认以该图为底图，可直接写改图提示词）')
  return card
}

/** 一键把当前批次多张图片平铺拆出为画布上的独立图片卡 */
function explodeImages(sourceId, indices) {
  const source = nodes.value.find(n => n.id === sourceId)
  if (!source || !indices?.length) return
  const spec = NODE_TYPES.image
  const sourceW = source.dimensions?.width || source.width || 480
  const startX = Math.round(source.position.x + sourceW + 72)
  const startY = Math.round(source.position.y)
  const cols = indices.length <= 2 ? indices.length : 2
  const gapX = spec.width + 36, gapY = 340
  const added = []
  indices.forEach((idx, i) => {
    const item = source.data?.results?.[idx]
    if (!item) return
    const col = i % cols, row = Math.floor(i / cols)
    let x = startX + col * gapX, y = startY + row * gapY
    if (snapToGrid.value) { x = Math.round(x / 20) * 20; y = Math.round(y / 20) * 20 }
    added.push({
      id: newId(),
      type: 'image',
      position: { x, y },
      width: spec.width,
      selected: true,
      data: {
        ...spec.data(),
        prompt: '',
        ratio: source.data.ratio || '1:1',
        tier: source.data.tier || '1k',
        modelId: source.data.modelId || '',
        results: [{ source: item.source, ref: item.ref, ...(item.name ? { name: item.name } : {}) }],
        active: 0,
        view: 'single',
        editSelf: true,
      },
    })
  })
  if (!added.length) return
  for (const n of nodes.value) n.selected = false
  setNodes([...nodes.value, ...added])
  touch()
  ElMessage.success(`已拆出 ${added.length} 张独立图片卡`)
}

/** 从多图卡的指定一张直接拆出并连线生成下游改图（图生图）卡片 */
async function spawnImageFromImage(sourceId, resultIndex) {
  const source = nodes.value.find(n => n.id === sourceId)
  if (!source) return
  if ((source.data?.results?.length || 0) <= 1) {
    await spawn(sourceId, 'image')
    return
  }
  const extracted = extractImage(sourceId, resultIndex, { silent: true, editSelf: false })
  if (!extracted) return
  await nextTick()
  await spawn(extracted.id, 'image')
}

/** 从多图卡的指定一张直接拆出并连线生成下游视频卡 */
async function spawnVideoFromImage(sourceId, resultIndex) {
  const source = nodes.value.find(n => n.id === sourceId)
  if (!source) return
  if ((source.data?.results?.length || 0) <= 1) {
    await spawn(sourceId, 'video')
    return
  }
  const extracted = extractImage(sourceId, resultIndex, { silent: true, editSelf: false })
  if (!extracted) return
  await nextTick()
  await spawn(extracted.id, 'video')
}

/** 把多视频卡里的单条视频拆出为独立视频卡 */
function extractVideo(sourceId, resultIndex) {
  const source = nodes.value.find(n => n.id === sourceId)
  const list = videoResultsOf(source?.data)
  const vid = list[resultIndex]
  if (!source || !vid) return null
  const spec = NODE_TYPES.video
  const sourceW = source.dimensions?.width || source.width || 480
  const spot = findFreeSpot(source.position.x + sourceW + 72, source.position.y, 240)
  const card = {
    id: newId(),
    type: 'video',
    position: spot,
    width: spec.width,
    selected: true,
    data: {
      ...spec.data(),
      prompt: source.data.prompt || '',
      size: source.data.size || '1280x720',
      seconds: source.data.seconds || '8',
      modelId: source.data.modelId || '',
      videoId: vid,
      results: [vid],
      active: 0,
      view: 'single',
    },
  }
  for (const n of nodes.value) n.selected = false
  setNodes([...nodes.value, card])
  touch()
  ElMessage.success('已拆出为独立视频卡')
  return card
}

/** 一键把当前批次多条视频平铺拆出为独立视频卡 */
function explodeVideos(sourceId, indices) {
  const source = nodes.value.find(n => n.id === sourceId)
  if (!source || !indices?.length) return
  const list = videoResultsOf(source.data)
  const spec = NODE_TYPES.video
  const sourceW = source.dimensions?.width || source.width || 480
  const startX = Math.round(source.position.x + sourceW + 72)
  const startY = Math.round(source.position.y)
  const cols = indices.length <= 2 ? indices.length : 2
  const gapX = spec.width + 36, gapY = 260
  const added = []
  indices.forEach((idx, i) => {
    const vid = list[idx]
    if (!vid) return
    const col = i % cols, row = Math.floor(i / cols)
    let x = startX + col * gapX, y = startY + row * gapY
    if (snapToGrid.value) { x = Math.round(x / 20) * 20; y = Math.round(y / 20) * 20 }
    added.push({
      id: newId(),
      type: 'video',
      position: { x, y },
      width: spec.width,
      selected: true,
      data: {
        ...spec.data(),
        prompt: source.data.prompt || '',
        size: source.data.size || '1280x720',
        seconds: source.data.seconds || '8',
        modelId: source.data.modelId || '',
        videoId: vid,
        results: [vid],
        active: 0,
        view: 'single',
      },
    })
  })
  if (!added.length) return
  for (const n of nodes.value) n.selected = false
  setNodes([...nodes.value, ...added])
  touch()
  ElMessage.success(`已拆出 ${added.length} 张独立视频卡`)
}
async function addUploads(files, at) {
  let index = 0
  for (const file of files) {
    if (!IMAGE_TYPES.includes(file.type)) { ElMessage.error(`「${file.name}」不是 PNG、JPG 或 WebP 图片`); continue }
    if (file.size > 10 * 1024 * 1024) { ElMessage.error(`「${file.name}」超过 10MB`); continue }
    try {
      const { name } = await uploadAsset(await readFileAsDataUrl(file))
      addCard('image', { results: [{ source: 'asset', ref: name, ...(file.name ? { name: file.name } : {}) }], editSelf: true }, at && { x: at.x + index * 40, y: at.y + index * 40 })
      index++
    } catch (error) { ElMessage.error(`「${file.name}」上传失败：${error.message}`) }
  }
}
// 一套示例流程：文本 → 图片 → 视频，让第一次打开的人知道卡片怎么串起来
async function addSample() {
  const at = centerPoint()
  const text = addCard('text', { text: '一只橘猫坐在窗台上看雨，柔和的室内光，电影感' }, { x: at.x - 380, y: at.y })
  const image = addCard('image', { ratio: '16:9' }, { x: at.x, y: at.y })
  const video = addCard('video', { prompt: '镜头缓缓推近，雨滴顺着玻璃滑落' }, { x: at.x + 380, y: at.y })
  await nextTick()
  addEdges([[text, image], [image, video]].map(([from, to]) => ({ id: newId(), source: from.id, target: to.id, ...edgeHandles, markerEnd: MarkerType.ArrowClosed })))
  await nextTick()
  fitView({ padding: 0.3, duration: 300 })
}
const onPick = event => { addUploads([...event.target.files], pendingAt); pendingAt = null; event.target.value = '' }
const onDrop = event => addUploads([...(event.dataTransfer?.files || [])], screenToFlowCoordinate({ x: event.clientX, y: event.clientY }))

// ---- 连线与重连 ----
const reaches = (from, to, seen = new Set()) => from === to || (!seen.has(from) && (seen.add(from), edges.value.filter(e => e.source === from).some(e => reaches(e.target, to, seen))))
// 不能连自己，不能连出环（环会让“上游先跑”永远等不到）。注意 vue-flow 载入已有连线时也会过一遍这个函数，所以这里不能写“已经连过就拒绝”
const isValidConnection = c => c.source !== c.target && !reaches(c.target, c.source)
const canConnect = c => isValidConnection(c) && !edges.value.some(e => e.source === c.source && e.target === c.target)
let connectedThisDrag = false
onConnect(params => {
  connectedThisDrag = true
  if (!canConnect(params)) return
  addEdges([{ id: newId(), source: params.source, target: params.target, ...edgeHandles, markerEnd: MarkerType.ArrowClosed }])
})

// 吸附：拖连线时不用对准小圆点。靠近锚点 40px 内自动吸上（connection-radius）；
// 松手在卡片任意位置也算连上——从输出拖出就连到这张卡的输入，从输入反向拖就连到它的输出。拖动中给能连的卡片描边提示。
let dragFrom = null, dropEl = null, reconnecting = false
// 拖已有连线的端点改连时 vue-flow 也会走 connectStart/connectEnd，那种情况交给 onEdgeReconnect，这里不另外加线
onEdgeUpdateStart(() => { reconnecting = true })
onEdgeUpdateEnd(() => { reconnecting = false })
const pointOf = event => event?.changedTouches?.[0] || event
function dropCandidate(event) {
  const point = pointOf(event)
  if (!dragFrom || point?.clientX == null) return null
  const el = document.elementsFromPoint(point.clientX, point.clientY).map(e => e.closest('.vue-flow__node')).find(Boolean)
  const id = el?.dataset.id
  if (!id || id === dragFrom.nodeId) return null
  const fromOutput = dragFrom.handleType === 'source'
  if (!el.querySelector(`.vue-flow__handle.${fromOutput ? 'target' : 'source'}`)) return null // 文本、笔记没有输入，视频没有输出
  const connection = fromOutput ? { source: dragFrom.nodeId, target: id } : { source: id, target: dragFrom.nodeId }
  return canConnect(connection) ? { el, connection } : null
}
function markDrop(el) {
  if (dropEl === el) return
  dropEl?.classList.remove('is-drop-target')
  dropEl = el
  dropEl?.classList.add('is-drop-target')
}
const onConnectMove = event => markDrop(dropCandidate(event)?.el || null)
onConnectStart(({ nodeId, handleType }) => {
  if (reconnecting) return
  dragFrom = { nodeId, handleType }
  connectedThisDrag = false
  window.addEventListener('pointermove', onConnectMove)
})
onConnectEnd(event => {
  window.removeEventListener('pointermove', onConnectMove)
  const hit = connectedThisDrag ? null : dropCandidate(event)
  if (hit) addEdges([{ id: newId(), ...hit.connection, ...edgeHandles, markerEnd: MarkerType.ArrowClosed }])
  else if (!connectedThisDrag && dragFrom) showLinkMenu(event, dragFrom)
  markDrop(null)
  dragFrom = null
})
// 拖线松手在空白处：弹出菜单，选一种卡片在松手的地方新建并连上。
// 从输出（右边圆点）拖出来的，新卡片接在下游：图片卡、视频卡；从输入（左边圆点）拖出来的，新卡片接在上游：文本卡、图片卡。
function showLinkMenu(event, from) {
  const point = event?.changedTouches?.[0] || event
  if (!point || !Number.isFinite(point.clientX)) return
  const under = document.elementsFromPoint(point.clientX, point.clientY)
  if (!under.some(el => el.classList?.contains('vue-flow__pane')) || under.some(el => el.closest?.('.vue-flow__node'))) return // 只在真正的空白处弹
  const downstream = from.handleType === 'source'
  const items = downstream
    ? [{ key: 'link:image', label: '图片卡', icon: IconPhoto }, { key: 'link:video', label: '视频卡', icon: IconMovie }]
    : [{ key: 'link:text', label: '文本卡', icon: IconTypography }, { key: 'link:image', label: '图片卡', icon: IconPhoto }]
  const rect = board.value.getBoundingClientRect()
  const at = screenToFlowCoordinate({ x: point.clientX, y: point.clientY })
  // 等这次松手引起的 click 过去再打开，免得被“点空白处关菜单”立刻关掉
  setTimeout(() => { menuOpenedAt = Date.now(); menu.value = { x: point.clientX - rect.left, y: point.clientY - rect.top, at, items, link: { ...from, downstream } } })
}
async function linkCard(type, at, link) {
  if (!nodes.value.some(n => n.id === link.nodeId)) return
  const spec = NODE_TYPES[type], half = spec.width / 2
  // 松手的点贴着新卡片的连接点：接在下游时是新卡片的左边，接在上游时是右边
  const card = addCard(type, {}, { x: at.x + (link.downstream ? half : -half), y: at.y })
  await nextTick() // 连线要等新卡片进了画布才连得上
  const connection = link.downstream ? { source: link.nodeId, target: card.id } : { source: card.id, target: link.nodeId }
  if (canConnect(connection)) addEdges([{ id: newId(), ...connection, ...edgeHandles, markerEnd: MarkerType.ArrowClosed }])
}
function onEdgeReconnect({ edge, connection }) {
  if (!isValidConnection(connection)) return
  setEdges(updateEdge(edge, connection, edges.value))
  touch()
}

// ---- 排版对齐辅助 ----
function alignSelected(direction) {
  const selected = selectedNodes.value
  if (selected.length < 2) return ElMessage.info('请至少框选 2 张卡片进行对齐')
  if (direction === 'horizontal') {
    const minX = Math.min(...selected.map(n => n.position.x))
    for (const n of selected) n.position.x = minX
  } else if (direction === 'vertical') {
    const minY = Math.min(...selected.map(n => n.position.y))
    for (const n of selected) n.position.y = minY
  } else if (direction === 'distribute') {
    // 水平自动流式排版：按 X 顺序排列，间距 60px
    const sorted = [...selected].sort((a, b) => a.position.x - b.position.x)
    let currentX = sorted[0].position.x
    const baseY = sorted[0].position.y
    for (const n of sorted) {
      n.position.x = currentX
      n.position.y = baseY
      const w = n.dimensions?.width || n.width || 320
      currentX += w + 60
    }
  } else if (direction === 'distribute-y') {
    // 纵向自动流式排版：按 Y 顺序排列，间距 48px
    const sorted = [...selected].sort((a, b) => a.position.y - b.position.y)
    const baseX = sorted[0].position.x
    let currentY = sorted[0].position.y
    for (const n of sorted) {
      n.position.x = baseX
      n.position.y = currentY
      const h = n.dimensions?.height || n.height || 240
      currentY += h + 48
    }
  } else if (direction === 'grid') {
    // 智能网格整理：按阅读顺序排成整齐多列（2~4 列）
    const sorted = [...selected].sort((a, b) => Math.abs(a.position.y - b.position.y) > 80 ? a.position.y - b.position.y : a.position.x - b.position.x)
    const cols = sorted.length <= 2 ? sorted.length : sorted.length <= 4 ? 2 : sorted.length <= 9 ? 3 : 4
    const originX = Math.min(...sorted.map(n => n.position.x))
    const originY = Math.min(...sorted.map(n => n.position.y))
    const cellW = Math.max(...sorted.map(n => n.dimensions?.width || n.width || 320)) + 48
    const rowHeights = []
    sorted.forEach((n, idx) => {
      const r = Math.floor(idx / cols)
      const h = n.dimensions?.height || n.height || 240
      rowHeights[r] = Math.max(rowHeights[r] || 0, h)
    })
    const rowTops = [originY]
    for (let r = 1; r < rowHeights.length; r++) rowTops[r] = rowTops[r - 1] + rowHeights[r - 1] + 56
    sorted.forEach((n, idx) => {
      const c = idx % cols, r = Math.floor(idx / cols)
      n.position.x = Math.round(originX + c * cellW)
      n.position.y = Math.round(rowTops[r])
    })
  }
  touch()
  ElMessage.success('已完成排版整理')
}

/** 一键全画布拓扑自动整理：上游在左、下游在右，按层级无重叠整齐铺开 */
async function autoLayoutCanvas() {
  if (nodes.value.length < 2) return ElMessage.info('画布上至少需要 2 张卡片')
  const byId = new Map(nodes.value.map(n => [n.id, n]))
  const incoming = new Map(nodes.value.map(n => [n.id, []]))
  for (const e of edges.value) {
    if (byId.has(e.source) && byId.has(e.target)) incoming.get(e.target).push(e.source)
  }
  const depth = new Map()
  const measure = (id, seen = new Set()) => {
    if (depth.has(id)) return depth.get(id)
    if (seen.has(id)) return 0
    seen.add(id)
    const parents = incoming.get(id) || []
    const d = parents.length ? Math.max(...parents.map(p => measure(p, seen))) + 1 : 0
    depth.set(id, d)
    return d
  }
  for (const n of nodes.value) measure(n.id)
  const layers = []
  for (const n of nodes.value) (layers[depth.get(n.id)] ||= []).push(n)
  let x = 80
  for (const layer of layers.filter(Boolean)) {
    layer.sort((a, b) => a.position.y - b.position.y)
    let y = 80, maxW = 320
    for (const n of layer) {
      const w = n.dimensions?.width || n.width || 320
      const h = n.dimensions?.height || n.height || 240
      n.position.x = Math.round(x)
      n.position.y = Math.round(y)
      maxW = Math.max(maxW, w)
      y += h + 64
    }
    x += maxW + 110
  }
  touch()
  await nextTick()
  fitView({ padding: 0.2, duration: 300 })
  ElMessage.success('已按连线层级自动整理画布')
}

// ---- 导出为 JSON 文件 / 导入 ----
function exportCanvasJson() {
  const data = snapshot()
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${title.value || '未命名画布'}.canvas.json`
  a.click()
  URL.revokeObjectURL(url)
  ElMessage.success('画布已导出为 JSON 文件')
}

// 导入：读一份导出的 JSON，存成一张新画布再打开（原来的画布不动）。卡片数据由后端逐项清洗，格式不对的直接拒绝。
async function importCanvasJson(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  let data
  try { data = JSON.parse(await file.text()) } catch { return ElMessage.error('这不是有效的 JSON 文件') }
  if (!data || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) return ElMessage.error('文件里没有画布数据，请选择从画布导出的 .canvas.json 文件')
  const fallback = file.name.replace(/\.canvas\.json$|\.json$/i, '') || '导入的画布'
  const id = newId()
  try {
    commit(); await chain
    await saveCanvas(id, { title: String(data.title || fallback).slice(0, 100), nodes: data.nodes, edges: data.edges, viewport: data.viewport && Number.isFinite(data.viewport.zoom) ? data.viewport : { x: 0, y: 0, zoom: 1 } })
    ElMessage.success(`已导入为新画布，共 ${data.nodes.length} 张卡片`)
    router.push({ name: 'canvas-editor', params: { id } })
  } catch (error) { ElMessage.error('导入失败：' + error.message) }
}

// ---- 复制 / 粘贴 ----
// clipText：复制卡片时同时写进系统剪贴板的文字。粘贴时剪贴板里还是这段文字，才粘贴卡片；
// 否则说明之后在别处复制过东西，按系统剪贴板的内容来（文字新建文本卡，图片新建图片卡）。
let clip = null, clipText = '', pasted = 0
function copy() {
  const picked = selectedNodes.value
  if (!picked.length) return false
  const ids = new Set(picked.map(n => n.id))
  clip = serialize({ nodes: picked, edges: edges.value.filter(e => ids.has(e.source) && ids.has(e.target)), viewport: viewport.value })
  pasted = 0
  return true
}
async function paste(at) {
  if (!clip) return false
  const ids = new Map(clip.nodes.map(n => [n.id, newId()]))
  const shift = at ? null : 40 * ++pasted
  const left = Math.min(...clip.nodes.map(n => n.position.x)), top = Math.min(...clip.nodes.map(n => n.position.y))
  for (const n of nodes.value) n.selected = false
  const added = clip.nodes.map(n => ({
    ...n, id: ids.get(n.id), selected: true,
    position: at ? { x: Math.round(at.x + n.position.x - left), y: Math.round(at.y + n.position.y - top) } : { x: n.position.x + shift, y: n.position.y + shift },
    data: JSON.parse(JSON.stringify({ ...n.data, ...(n.type === 'image' ? { jobId: '' } : {}) })),
  }))
  setNodes([...nodes.value, ...added])
  touch()
  await nextTick()
  addEdges(clip.edges.map(e => ({ id: newId(), source: ids.get(e.source), target: ids.get(e.target), ...edgeHandles, markerEnd: MarkerType.ArrowClosed })))
  return true
}
// 复制一份（Ctrl+D）：不占用剪贴板，之前复制的内容照样能粘贴
async function duplicate() {
  const saved = [clip, pasted]
  if (copy()) await paste()
  ;[clip, pasted] = saved
}
function clipSummary(list) {
  const lines = list.map(n => (n.type === 'text' ? n.data.text : n.data.prompt || n.data.title || '')?.trim()).filter(Boolean)
  return lines.length ? lines.join('\n\n') : `画布卡片 ×${list.length}`
}
function onCopy(event) {
  if (typing(event.target) || window.getSelection()?.toString()) return
  if (!copy()) return
  clipText = clipSummary(clip.nodes)
  event.clipboardData?.setData('text/plain', clipText)
  event.preventDefault()
}
// 菜单和快捷键的复制：走一遍系统复制（触发上面的 onCopy），让剪贴板里的文字和复制的卡片对上
function copyCards() { if (!document.execCommand('copy')) { copy(); clipText = '' } }
function removeSelected() {
  const ids = new Set(selectedNodes.value.map(n => n.id))
  setNodes(nodes.value.filter(n => !ids.has(n.id)))
  setEdges(edges.value.filter(e => !ids.has(e.source) && !ids.has(e.target)))
  touch()
}

// ---- 右键菜单 / 双击添加 ----
const addItems = [
  { key: 'add:text', label: '文本卡', icon: IconTypography }, { key: 'add:image', label: '图片卡', icon: IconPhoto },
  { key: 'add:video', label: '视频卡', icon: IconMovie }, { key: 'add:note', label: '笔记…', icon: IconNotebook }, { key: 'add:upload', label: '上传图片…', icon: IconUpload },
]
let menuOpenedAt = 0
function showMenu(event, kind) {
  if (event?.preventDefault) event.preventDefault()
  if (event?.stopPropagation) event.stopPropagation()
  const rect = board.value.getBoundingClientRect()
  const at = screenToFlowCoordinate({ x: event.clientX, y: event.clientY })
  const hasMultipleSelected = selectedNodes.value.length >= 2
  const items = kind === 'node'
    ? [
        { key: 'copy', label: '复制', icon: IconCopy, hint: '⌘C' },
        { key: 'duplicate', label: '创建副本', icon: IconCopyPlus, hint: '⌘D' },
        ...(hasMultipleSelected ? [
          'sep',
          { key: 'align:left', label: '左对齐', icon: IconLayoutAlignLeft },
          { key: 'align:top', label: '顶部对齐', icon: IconLayoutAlignTop },
          { key: 'align:distribute', label: '横向等间距排列', icon: IconArrowRight },
          { key: 'align:distribute-y', label: '纵向等间距排列', icon: IconArrowDown },
          { key: 'align:grid', label: '智能网格整理', icon: IconLayoutGrid }
        ] : []),
        ...(selectedGenerators.value ? ['sep', { key: 'run', label: '运行生成卡', icon: IconPlayerPlay, hint: '⌘↵' }] : []),
        'sep',
        { key: 'delete', label: '删除', icon: IconTrash, danger: true, hint: '⌫' }
      ]
    : [
        ...addItems,
        'sep',
        { key: 'sample', label: '插入示例流程', icon: IconSparkles },
        { key: 'paste', label: '粘贴', icon: IconClipboard, hint: '⌘V', disabled: !clip },
        { key: 'auto-layout', label: '自动整理画布', icon: IconSitemap, disabled: nodes.value.length < 2 },
        { key: 'export', label: '导出画布 (JSON)', icon: IconShare },
        { key: 'import', label: '导入画布 (JSON)…', icon: IconFileImport },
        { key: 'fit', label: '适应视图', icon: IconMaximize, hint: '⇧1' }
      ]
  menuOpenedAt = Date.now()
  menu.value = { x: event.clientX - rect.left, y: event.clientY - rect.top, at, items }
}
function onPaneClick(event) {
  // 忽略右键及菜单刚打开 250ms 内的合成点击（macOS 右键抬手 / 触控板双指点击可能附带触发）
  if (event && event.button === 2) return
  if (Date.now() - menuOpenedAt < 250) return
  menu.value = null
}
function onMoveStart(event) {
  // macOS 触控板双指点击右键后，手指抬起时的微小双指滚动会触发 wheel → move-start，短时间内的微动不关闭刚打开的菜单
  if (event?.event && event.event.button === 2) return
  if (Date.now() - menuOpenedAt < 350) return
  menu.value = null
}
function onNodeMenu({ event, node }) {
  if (!node.selected) { for (const n of nodes.value) n.selected = n.id === node.id }
  showMenu(event, 'node')
}
const onDblClick = event => { if (event.target.classList?.contains('vue-flow__pane')) showMenu(event, 'pane') }
function pickMenu(key) {
  const { at, link } = menu.value
  menu.value = null
  if (key.startsWith('link:')) linkCard(key.slice(5), at, link)
  else if (key.startsWith('add:')) {
    const type = key.slice(4)
    if (type === 'note') { pendingAt = at; openNotePicker() }
    else if (type === 'upload') { pendingAt = at; fileInput.value.click() }
    else addCard(type, {}, at)
  } else if (key === 'copy') copyCards()
  else if (key === 'duplicate') duplicate()
  else if (key === 'run') runSelected()
  else if (key === 'delete') removeSelected()
  else if (key === 'paste') paste(at)
  else if (key === 'sample') addSample()
  else if (key === 'auto-layout') autoLayoutCanvas()
  else if (key === 'fit') fitView({ padding: 0.2, duration: 300 })
  else if (key === 'export') exportCanvasJson()
  else if (key === 'import') jsonInput.value.click()
  else if (key === 'align:left') alignSelected('horizontal')
  else if (key === 'align:top') alignSelected('vertical')
  else if (key === 'align:distribute') alignSelected('distribute')
  else if (key === 'align:distribute-y') alignSelected('distribute-y')
  else if (key === 'align:grid') alignSelected('grid')
}

// ---- 键盘与粘贴 ----
const ADD_KEYS = { t: 'text', i: 'image', v: 'video', n: 'note' } // 不按修饰键时：T 文本卡、I 图片卡、V 视频卡、N 笔记
const typing = el => el instanceof HTMLElement && (el.matches('input, textarea, select') || el.isContentEditable)
function onPaste(event) {
  if (typing(event.target)) return
  const files = [...(event.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'))
  if (files.length) { event.preventDefault(); addUploads(files); return }
  const text = event.clipboardData?.getData('text/plain') || ''
  if (clip && (!text || text === clipText)) { event.preventDefault(); paste(); return }
  if (text.trim()) { event.preventDefault(); addCard('text', { text: text.trim().slice(0, 20000) }) }
}
function onKeydown(event) {
  if (gallery.open) {
    if (event.key === 'ArrowLeft') { event.preventDefault(); stepGallery(-1); return }
    if (event.key === 'ArrowRight') { event.preventDefault(); stepGallery(1); return }
    return
  }
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'j') {
    event.preventDefault()
    toggleAgent()
    return
  }
  if (typing(event.target)) return
  if (event.code === 'Space' && !event.repeat) {
    isSpacePressed.value = true
  }
  const mod = event.metaKey || event.ctrlKey, key = event.key.toLowerCase()
  if (!mod) {
    if (key === '?' || (event.shiftKey && key === '/')) showShortcuts.value = !showShortcuts.value
    else if (event.shiftKey && (event.code === 'Digit1' || key === '!')) { event.preventDefault(); fitView({ padding: 0.2, duration: 260 }) }
    else if (!event.altKey && !event.shiftKey && !event.repeat && !menu.value && !showShortcuts.value && !aiPicker.open && !notePicker.open) {
      if (key === 'f' && selectedNodes.value.length) { event.preventDefault(); fitView({ nodes: selectedNodes.value.map(n => n.id), padding: 0.35, duration: 260 }); return }
      const type = ADD_KEYS[key]
      if (type === 'note') { event.preventDefault(); openNotePicker() } else if (type) { event.preventDefault(); addCard(type) }
    }
    return
  }
  if (key === '0') { event.preventDefault(); zoomTo(1, { duration: 180 }) }
  else if (key === 'z') { event.preventDefault(); travel(event.shiftKey ? 1 : -1) }
  else if (key === 'c') { if (selectedNodes.value.length && !window.getSelection()?.toString()) { event.preventDefault(); copyCards() } }
  else if (key === 'd') { event.preventDefault(); duplicate() }
  else if (key === 'g') { event.preventDefault(); groupSelected() }
  else if (key === 'a') { event.preventDefault(); for (const n of nodes.value) n.selected = true }
  else if (key === 'enter') { event.preventDefault(); runSelected() }
}
function onKeyup(event) {
  if (event.code === 'Space') {
    isSpacePressed.value = false
  }
}

function groupSelected() {
  const targets = selectedNodes.value.filter(n => n.type !== 'group')
  if (targets.length < 2) {
    ElMessage.info('请先框选至少 2 张卡片再打组（⌘G）')
    return
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const n of targets) {
    const w = Number(n.width) || n.dimensions?.width || 320
    const h = Number(n.height) || n.dimensions?.height || (n.type === 'text' || n.type === 'note' ? 200 : 380)
    minX = Math.min(minX, n.position.x)
    minY = Math.min(minY, n.position.y)
    maxX = Math.max(maxX, n.position.x + w)
    maxY = Math.max(maxY, n.position.y + h)
  }
  const padX = 36, padTop = 64, padBottom = 36
  const groupNode = toFlowNode({
    id: newId(),
    type: 'group',
    position: { x: Math.round(minX - padX), y: Math.round(minY - padTop) },
    width: Math.round((maxX - minX) + padX * 2),
    height: Math.round((maxY - minY) + padTop + padBottom),
    selected: true,
    data: { title: `分组（${targets.length} 张卡）`, color: 'blue' },
  })
  setNodes([groupNode, ...nodes.value.map(n => (n.selected ? { ...n, selected: false } : n))])
  commit()
}

// ---- 素材选择器：AI 图片、笔记 ----
async function openAiPicker() {
  aiPicker.open = true; aiPicker.busy = true
  try { aiPicker.items = await listAiImages() } catch (error) { ElMessage.error('读取 AI 图片失败：' + error.message) }
  finally { aiPicker.busy = false }
}
let noteTimer = 0
async function loadNotes() {
  notePicker.busy = true
  try { notePicker.items = await listNotes(notePicker.query.trim()) } catch (error) { ElMessage.error('读取笔记失败：' + error.message) }
  finally { notePicker.busy = false }
}
function openNotePicker() { notePicker.open = true; notePicker.query = ''; loadNotes() }
watch(() => notePicker.query, () => { clearTimeout(noteTimer); noteTimer = setTimeout(loadNotes, 250) })
const pickAi = item => { aiPicker.open = false; addCard('image', { results: [{ source: 'ai', ref: item.id }], prompt: (item.prompt || '').slice(0, 2000) }, pendingAt); pendingAt = null }
const pickNote = item => { notePicker.open = false; addCard('note', { noteId: item.id, title: item.title }, pendingAt); pendingAt = null }

// ---- 生命周期 ----
// 不对 nodes/edges 做 deep watch：超过 100 个节点同时初始化测量尺寸时，deep watch 会被逐节点触发 >100 次撞上 Vue 递归更新上限。
// 改为只监听真正改变画布内容的事件（增删改、拖拽/缩放结束、连线变更、卡片 data 更新）。
onNodesChange(changes => {
  if (changes.some(c => (c.type !== 'dimensions' && c.type !== 'select') || (c.type === 'dimensions' && c.resizing === false))) touch()
})
onEdgesChange(changes => {
  if (changes.some(c => c.type !== 'select')) touch()
})
onNodeDragStop(touch)
watch(title, () => { syncDocTitle(); touch() })
watch(() => route.params.id, id => {
  const nextId = id ? String(id) : ''
  if (!nextId) router.replace({ name: 'canvas' })
  else if (nextId !== currentId.value) open(nextId)
})
onMoveEnd(touch)
onMounted(async () => {
  boardObserver = new ResizeObserver(([entry]) => { narrow.value = entry.contentRect.width < 1080 })
  if (board.value) boardObserver.observe(board.value)
  window.addEventListener('paste', onPaste)
  window.addEventListener('copy', onCopy)
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('keyup', onKeyup)
  window.addEventListener('beforeunload', commit)
  const targetId = route.params.id ? String(route.params.id) : ''
  if (!targetId) { router.replace({ name: 'canvas' }); return }
  loadAiAssets().catch(() => {})
  try {
    await open(targetId)
  } catch (error) { ElMessage.error('读取画布失败：' + error.message) }
  finally { loading.value = false }
})
onBeforeUnmount(() => {
  boardObserver?.disconnect()
  window.removeEventListener('paste', onPaste)
  window.removeEventListener('copy', onCopy)
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('keyup', onKeyup)
  window.removeEventListener('beforeunload', commit)
  window.removeEventListener('pointermove', onConnectMove)
  clearTimeout(noteTimer); runner.value.dispose(); commit()
  for (const t of pulseTimers.values()) clearTimeout(t)
  pulseTimers.clear()
  setNodes([]); setEdges([])
})
const zoomPercent = computed(() => Math.round(viewport.value.zoom * 100))

// ---- 对标专业画布（Figma / ComfyUI / Miro）的背景分级与淡出 ----
// 缩小时细网格会密集产生莫尔条纹，严重干扰卡片内容识别；
// 因此设计 2 级网格：细网格在缩小时平滑淡出，大网格保持视口定位感知。
const fineGridOpacity = computed(() => {
  const z = viewport.value.zoom
  if (z >= 0.8) return 1
  if (z <= 0.4) return 0
  return (z - 0.4) / (0.8 - 0.4)
})

const coarseGridOpacity = computed(() => {
  const z = viewport.value.zoom
  if (z >= 0.3) return 1
  if (z <= 0.12) return 0
  return (z - 0.12) / (0.3 - 0.12)
})
</script>

<template>
  <section class="canvas-page" aria-label="无限画布">
    <div ref="board" class="canvas-board" :data-mode="isSpacePressed ? 'hand' : mode" :data-zoom-out="viewport.zoom < 0.4 ? 'true' : null" :data-agent-open="agentOpen ? 'true' : null" @dragover.prevent @drop.prevent="onDrop" @dblclick="onDblClick">
      <VueFlow :min-zoom="0.1" :max-zoom="4" :connection-mode="ConnectionMode.Strict" :connection-radius="40"
        :snap-to-grid="snapToGrid" :snap-grid="SNAP_GRID"
        :is-valid-connection="isValidConnection" :delete-key-code="DELETE_KEYS" :pan-on-scroll="true" :zoom-on-scroll="false"
        :pan-on-drag="(mode === 'hand' || isSpacePressed) ? true : PAN_MIDDLE" :selection-key-code="(mode === 'select' && !isSpacePressed) ? true : null" :zoom-on-double-click="false"
        :default-edge-options="DEFAULT_EDGE_OPTIONS" :apply-default="true"
        @pane-context-menu="showMenu($event, 'pane')" @node-context-menu="onNodeMenu" @edge-update="onEdgeReconnect"
        @pane-click="onPaneClick" @move-start="onMoveStart">
        <template #node-text="p"><CanvasTextNode v-bind="p" /></template>
        <template #node-image="p"><CanvasImageNode v-bind="p" /></template>
        <template #node-video="p"><CanvasVideoNode v-bind="p" /></template>
        <template #node-note="p"><CanvasNoteNode v-bind="p" /></template>
        <template #node-group="p"><CanvasGroupNode v-bind="p" /></template>
        <template #edge-default="p"><CanvasEdge v-bind="p" /></template>
        <!-- 主网格：大间距 (120px) 线条，低对比度，用于大尺度缩放下的空间定位，不产生莫尔条纹 -->
        <Background
          id="coarse-grid"
          variant="lines"
          :gap="120"
          :line-width="1"
          color="color-mix(in srgb, var(--color-ink) 4%, transparent)"
          :style="{ opacity: coarseGridOpacity, transition: 'opacity .15s ease-out' }"
        />
        <!-- 次网格：24px 细腻微点阵，近距离编辑时提供精确对齐感知，缩小至 40% 以下自动平滑淡出隐藏 -->
        <Background
          id="fine-grid"
          variant="dots"
          :gap="24"
          :size="snapToGrid ? 1.0 : 0.8"
          :color="snapToGrid ? 'color-mix(in srgb, var(--color-ink) 12%, transparent)' : 'color-mix(in srgb, var(--color-ink) 7%, transparent)'"
          :style="{ opacity: fineGridOpacity, transition: 'opacity .15s ease-out' }"
        />
        <MiniMap v-if="showMap" pannable zoomable position="bottom-right" :width="150" :height="100" />
      </VueFlow>

      <CanvasSwitcher v-model:title="title" :status="status" @back="goList" />

      <ElTooltip :content="agentOpen ? '收起 Agent 创作搭档 (⌘J)' : '打开 Agent 创作搭档 (⌘J)'">
        <button
          type="button"
          class="canvas-agent-toggle"
          :class="{ 'is-active': agentOpen }"
          :aria-expanded="agentOpen"
          aria-label="Agent 创作模式"
          @click="toggleAgent"
        >
          <span v-if="agentStreaming" class="canvas-agent-live-dot" aria-hidden="true" />
          <IconSparkles v-else :size="16" />
          <span>Agent</span>
          <kbd>⌘J</kbd>
        </button>
      </ElTooltip>

      <CanvasAgentDrawer
        v-if="agentMounted"
        v-show="agentOpen"
        :open="agentOpen"
        :canvas-id="currentId"
        :nodes="nodes"
        :edges="edges"
        :selected-nodes="selectedNodes"
        :viewport="viewport"
        :runs="runner.runs"
        :focus-request="agentFocusRequest"
        :get-board-size="getBoardSize"
        @close="agentOpen = false"
        @apply-plan="applyAgentPlan"
        @run-placed="runPlacedNodes"
        @focus-node="focusNode"
        @streaming-change="agentStreaming = $event"
      />

      <CanvasRail :mode="mode" :can-undo="canUndo" :can-redo="canRedo" :selected-generators="selectedGenerators"
        @mode="mode = $event" @add="addCard($event)" @notes="openNotePicker" @assets="openAiPicker" @undo="travel(-1)" @redo="travel(1)" @run="runSelected" />

      <!-- 多选卡片浮动快捷对齐工具栏 -->
      <div v-if="selectedNodes.length >= 2" class="canvas-align-bar" :class="{ 'is-below': narrow }" role="toolbar" aria-label="多选对齐">
        <span class="canvas-align-title">已选 {{ selectedNodes.length }} 项</span>
        <ElTooltip content="左对齐"><button type="button" @click="alignSelected('horizontal')"><IconLayoutAlignLeft :size="15" />左对齐</button></ElTooltip>
        <ElTooltip content="顶部对齐"><button type="button" @click="alignSelected('vertical')"><IconLayoutAlignTop :size="15" />顶对齐</button></ElTooltip>
        <ElTooltip content="横向等间距排开"><button type="button" @click="alignSelected('distribute')"><IconArrowRight :size="15" />横排</button></ElTooltip>
        <ElTooltip content="纵向等间距排开"><button type="button" @click="alignSelected('distribute-y')"><IconArrowDown :size="15" />竖排</button></ElTooltip>
        <ElTooltip content="自动排成整齐多列网格"><button type="button" @click="alignSelected('grid')"><IconLayoutGrid :size="15" />网格整理</button></ElTooltip>
        <ElTooltip content="用分组框包裹所选卡片 (⌘G)"><button type="button" @click="groupSelected"><IconSitemap :size="15" />打组框</button></ElTooltip>
        <ElTooltip v-if="selectedGenerators" content="按连线层级依次运行所选生成卡 (⌘↵)">
          <button type="button" class="is-accent" @click="runSelected"><IconPlayerPlay :size="15" />运行 ({{ selectedGenerators }})</button>
        </ElTooltip>
      </div>

      <div class="canvas-zoom" role="group" aria-label="缩放与视图控制">
        <ElTooltip content="缩小"><button type="button" aria-label="缩小" @click="zoomOut({ duration: 150 })"><IconMinus :size="16" /></button></ElTooltip>
        <ElTooltip content="恢复 100%"><button type="button" class="canvas-zoom-value" aria-label="恢复 100% 缩放" @click="zoomTo(1, { duration: 150 })">{{ zoomPercent }}%</button></ElTooltip>
        <ElTooltip content="放大"><button type="button" aria-label="放大" @click="zoomIn({ duration: 150 })"><IconPlus :size="16" /></button></ElTooltip>
        <ElTooltip content="适应视图"><button type="button" aria-label="适应视图" @click="fitView({ padding: 0.2, duration: 300 })"><IconMaximize :size="16" /></button></ElTooltip>
        <ElTooltip :content="snapToGrid ? '网格对齐：已开启 (20px)' : '网格对齐：已关闭'"><button type="button" :class="{ active: snapToGrid }" :aria-pressed="snapToGrid" aria-label="网格对齐" @click="toggleSnap"><IconGridDots :size="16" /></button></ElTooltip>
        <ElTooltip content="小地图"><button type="button" :class="{ active: showMap }" :aria-pressed="showMap" aria-label="小地图" @click="showMap = !showMap"><IconMap2 :size="16" /></button></ElTooltip>
        <ElTooltip content="快捷键提示 (?)"><button type="button" :class="{ active: showShortcuts }" aria-label="快捷键提示" :aria-pressed="showShortcuts" @click="showShortcuts = !showShortcuts"><IconQuestionMark :size="16" /></button></ElTooltip>
      </div>

      <div v-if="!loading && !nodes.length" class="canvas-empty">
        <h2>从一张卡片开始</h2>
        <p>双击空白处或点左边的工具添加卡片；从卡片右边的圆点拖线，松手在另一张卡片上就能连上。<br />文本卡和笔记卡当提示词，图片卡当参考图或视频首帧。</p>
        <button type="button" @click="addSample"><IconSparkles :size="16" />插入示例流程</button>
      </div>

      <CanvasMenu v-if="menu" :x="menu.x" :y="menu.y" :items="menu.items" @pick="pickMenu" @close="menu = null" />
      <input ref="fileInput" hidden type="file" accept="image/png,image/jpeg,image/webp" multiple @change="onPick" />
      <input ref="jsonInput" hidden type="file" accept=".json,application/json" @change="importCanvasJson" />
    </div>

    <!-- 快捷键指南弹窗 -->
    <AppDialog v-model="showShortcuts" title="无限画布快捷键指南" :width="560">
      <div class="canvas-shortcuts-dialog">
        <div class="canvas-shortcut-group">
          <h3>视角与导航</h3>
          <ul>
            <li><span>按住空格 + 拖动</span><kbd>Space + Drag</kbd></li>
            <li><span>双指平移 / 滚轮平移</span><kbd>Trackpad / Scroll</kbd></li>
            <li><span>触控板捏合 / ⌘ + 滚轮缩放</span><kbd>Pinch / ⌘ + Scroll</kbd></li>
            <li><span>适应全部卡片到屏幕</span><kbd>⇧ + 1</kbd></li>
            <li><span>恢复 100% 缩放</span><kbd>⌘ + 0</kbd></li>
            <li><span>聚焦到选中的卡片</span><kbd>F</kbd></li>
          </ul>
        </div>
        <div class="canvas-shortcut-group">
          <h3>编辑与管理</h3>
          <ul>
            <li><span>复制 / 粘贴选中的卡片及连线</span><kbd>⌘C / ⌘V</kbd></li>
            <li><span>直接创建副本</span><kbd>⌘D</kbd></li>
            <li><span>撤销 / 重做</span><kbd>⌘Z / ⇧⌘Z</kbd></li>
            <li><span>全选所有卡片</span><kbd>⌘A</kbd></li>
            <li><span>删除选中的卡片或连线</span><kbd>Backspace / Delete</kbd></li>
            <li><span>双击空白处</span><kbd>唤起快速添加菜单</kbd></li>
            <li><span>添加文本卡 / 图片卡 / 视频卡 / 笔记</span><kbd>T / I / V / N</kbd></li>
            <li><span>导入 / 导出画布</span><kbd>右键空白处</kbd></li>
          </ul>
        </div>
        <div class="canvas-shortcut-group">
          <h3>生成与运行</h3>
          <ul>
            <li><span>打开 / 收起 AI 创作搭档</span><kbd>⌘ + J</kbd></li>
            <li><span>一键依次运行所选卡片</span><kbd>⌘ + Enter</kbd></li>
            <li><span>连线重连</span><kbd>拖拽已有连线端点即可重新绑定</kbd></li>
          </ul>
        </div>
      </div>
    </AppDialog>

    <AppDialog v-model="aiPicker.open" title="选择 AI 生成的图片" :width="720">
      <p v-if="aiPicker.busy" class="canvas-picker-note">读取中…</p>
      <p v-else-if="!aiPicker.items.length" class="canvas-picker-note">还没有生成过图片。到「图片生成」里生成后，就能在这里使用；也可以直接在画布上用图片卡生成。</p>
      <div v-else class="canvas-picker-grid">
        <button v-for="item in aiPicker.items" :key="item.id" type="button" :aria-label="'使用图片：' + (item.prompt || '').slice(0, 40)" :title="item.prompt" @click="pickAi(item)"><img :src="`/api/images/${item.id}/file`" :alt="item.prompt" loading="lazy" /></button>
      </div>
    </AppDialog>

    <AppDialog v-model="notePicker.open" title="选择笔记" :width="520">
      <el-input v-model="notePicker.query" clearable placeholder="搜索笔记…" aria-label="搜索笔记" />
      <p v-if="!notePicker.busy && !notePicker.items.length" class="canvas-picker-note">没有找到笔记</p>
      <ul class="canvas-picker-list">
        <li v-for="item in notePicker.items" :key="item.id"><button type="button" @click="pickNote(item)"><strong>{{ item.title }}</strong><span>{{ item.content }}</span></button></li>
      </ul>
    </AppDialog>

    <AppDialog v-model="gallery.open" :title="gallery.items.length > 1 ? `图片对比 (${gallery.index + 1} / ${gallery.items.length})` : '查看图片'" :width="940">
      <div v-if="currentGalleryItem" class="canvas-lightbox">
        <div class="canvas-lightbox-stage">
          <button v-if="gallery.items.length > 1" type="button" class="canvas-lightbox-nav is-prev" aria-label="上一张" @click="stepGallery(-1)"><IconChevronLeft :size="20" /></button>
          <div
            ref="markStageRef"
            class="canvas-mark-stage"
            :class="{ 'is-marking': gallery.markMode }"
            @pointerdown="onMarkPointerDown"
          >
            <img class="canvas-preview-large" :src="currentGalleryItem.url" :alt="currentGalleryItem.label || '放大的图片'" draggable="false" />
            <div
              v-if="gallery.dragBox"
              class="canvas-mark-box is-dragging"
              :style="{
                left: `${gallery.dragBox.x * 100}%`,
                top: `${gallery.dragBox.y * 100}%`,
                width: `${gallery.dragBox.w * 100}%`,
                height: `${gallery.dragBox.h * 100}%`,
              }"
            />
            <template v-for="(m, mIdx) in gallery.marks" :key="m.index">
              <div
                v-if="m.w && m.h"
                class="canvas-mark-box"
                :style="{
                  left: `${m.x * 100}%`,
                  top: `${m.y * 100}%`,
                  width: `${m.w * 100}%`,
                  height: `${m.h * 100}%`,
                }"
              >
                <button
                  type="button"
                  class="canvas-mark-pin is-corner"
                  title="点击移除该框选标记"
                  @pointerdown.stop
                  @click.stop="removeMarkAt(mIdx)"
                >
                  {{ m.index }}
                </button>
              </div>
              <button
                v-else
                type="button"
                class="canvas-mark-pin"
                :style="{ left: `${m.x * 100}%`, top: `${m.y * 100}%` }"
                title="点击移除该标点"
                @pointerdown.stop
                @click.stop="removeMarkAt(mIdx)"
              >
                {{ m.index }}
              </button>
            </template>
          </div>
          <button v-if="gallery.items.length > 1" type="button" class="canvas-lightbox-nav is-next" aria-label="下一张" @click="stepGallery(1)"><IconChevronRight :size="20" /></button>
        </div>
        <div class="canvas-lightbox-bar">
          <span class="canvas-lightbox-caption">
            <template v-if="gallery.markMode">
              {{ gallery.marks.length ? `已标记 ${gallery.marks.length} 处（点击红圈可移除，继续点击打点或拖拽框选）` : '在图片上点击打点，或按住拖拽框选局部区域（最多 6 处）' }}
            </template>
            <template v-else>
              {{ currentGalleryItem.label || (gallery.items.length > 1 ? `第 ${gallery.index + 1} 张（← / → 切换对比）` : '') }}
            </template>
          </span>
          <div class="canvas-lightbox-actions">
            <el-button
              v-if="gallery.nodeId"
              :type="gallery.markMode ? 'warning' : 'default'"
              @click="gallery.markMode = !gallery.markMode"
            >
              <IconFocus2 :size="15" />{{ gallery.markMode ? '退出标点' : '标点改图' }}
            </el-button>
            <el-button
              v-if="gallery.marks.length"
              @click="gallery.marks = []"
            >
              <IconEraser :size="15" />清空标点
            </el-button>
            <el-button
              v-if="gallery.nodeId && gallery.marks.length"
              type="primary"
              @click="sendMarksToAgent"
            >
              <IconSparkles :size="15" />发给 Agent 局部改图 ({{ gallery.marks.length }})
            </el-button>
            <el-button v-if="gallery.nodeId && currentGalleryItem.index >= 0" @click="extractImage(gallery.nodeId, currentGalleryItem.index); gallery.open = false">
              <IconExternalLink :size="15" />拆出到画布
            </el-button>
            <a class="el-button" :class="{ 'el-button--primary': !gallery.marks.length }" :href="currentGalleryItem.url + '?download=1'" download><IconDownload :size="15" />下载原图</a>
          </div>
        </div>
      </div>
    </AppDialog>

    <CanvasImageEditDialog
      v-model="imageEdit.open"
      :node-id="imageEdit.nodeId"
      :result="imageEdit.result"
      :ratio="imageEdit.ratio"
      @applied="onImageEditApplied"
    />
  </section>
</template>
