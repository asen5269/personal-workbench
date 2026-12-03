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
  IconArrowRight, IconShare, IconQuestionMark, IconFileImport
} from '@tabler/icons-vue'
import '@vue-flow/core/dist/style.css'
import '@vue-flow/minimap/dist/style.css'
import '@vue-flow/node-resizer/dist/style.css'
import AppDialog from '../components/AppDialog.vue'
import CanvasTextNode from '../components/canvas/CanvasTextNode.vue'
import CanvasImageNode from '../components/canvas/CanvasImageNode.vue'
import CanvasVideoNode from '../components/canvas/CanvasVideoNode.vue'
import CanvasNoteNode from '../components/canvas/CanvasNoteNode.vue'
import CanvasRail from '../components/canvas/CanvasRail.vue'
import CanvasSwitcher from '../components/canvas/CanvasSwitcher.vue'
import CanvasMenu from '../components/canvas/CanvasMenu.vue'
import CanvasEdge from '../components/canvas/CanvasEdge.vue'
import { loadCanvas, saveCanvas, uploadAsset, listAiImages, listNotes, newId, readFileAsDataUrl, serialize, imageUrl, currentResult, NODE_TYPES, AUTO_HEIGHT } from '../state/canvas.js'
import { loadAiAssets } from '../state/ai-assets.js'
import { createRunner } from '../state/canvas-run.js'
import { modelConfigRevision } from '../state/model-config.js'
import { openSettings } from '../state/ui.js'

const route = useRoute(), router = useRouter()
const SNAP_KEY = 'workbench-canvas-snap'
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp']
const SAVE_DELAY = 600, HISTORY_LIMIT = 100

const { nodes, edges, setNodes, setEdges, viewport, setViewport, screenToFlowCoordinate, addEdges, onConnect, onConnectStart, onConnectEnd, onEdgeUpdateStart, onEdgeUpdateEnd, onNodesChange, onEdgesChange, onNodeDragStop, onMoveEnd, zoomIn, zoomOut, zoomTo, fitView, updateNodeData } = useVueFlow()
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
// 画布区域太窄时，多选对齐栏放不进左上角画布名和右边之间，改放到画布名下面一行
const narrow = ref(false)
let boardObserver = null
const preview = ref(''), previewOpen = ref(false)
const aiPicker = reactive({ open: false, items: [], busy: false }), notePicker = reactive({ open: false, items: [], busy: false, query: '' })
let pendingAt = null // 弹窗选择后，新卡片放在哪（右键菜单里选“笔记…”时用）

const toggleSnap = () => {
  snapToGrid.value = !snapToGrid.value
  try { localStorage.setItem(SNAP_KEY, snapToGrid.value ? '1' : '0') } catch {}
}

const edgeHandles = { sourceHandle: 'out', targetHandle: 'in', reconnectable: true }
const toFlowNode = n => ({ ...n })
const toFlowEdge = e => ({ ...e, ...edgeHandles, markerEnd: MarkerType.ArrowClosed })
const snapshot = () => ({ title: title.value, ...serialize({ nodes: nodes.value, edges: edges.value, viewport: viewport.value }) })
const contentKey = s => JSON.stringify([s.nodes, s.edges])

// ---- 生成 ----
const patchNode = (id, data) => { updateNodeData(id, data); touch() }
const makeRunner = () => createRunner({
  getNodes: () => nodes.value, getEdges: () => edges.value,
  patch: patchNode,
  askConfig: kind => openSettings('models', kind),
})
const runner = shallowRef(makeRunner())
provide('canvas', {
  get runs() { return runner.value.runs }, get videos() { return runner.value.videos },
  run: id => runner.value.run(id), stop: id => runner.value.stop(id),
  patch: patchNode, touch: () => touch(),
  configured: kind => (modelConfigRevision.value, runner.value.configured(kind)), // 读 revision，设置里保存后卡片上的按钮跟着变
  preview: url => { preview.value = url; previewOpen.value = true }, spawn: (id, type) => spawn(id, type),
  references: id => referenceOptions(id),
  upstreamTexts: id => upstreamTexts(id),
  linkReference: (source, target, first) => linkReference(source, target, first),
  unlinkReference: (source, target) => unlinkReference(source, target),
  uploadReference: (target, files) => uploadReference(target, files),
  attachLibraryAsset: (target, asset) => attachLibraryAsset(target, asset),
})

// ---- 提示词里的 @图N ----
// 一张生成卡的参考图 = 连进来的、已经有图的图片卡，按连线的先后排成 图1、图2…（和发给接口的顺序一致，见 canvas-run.js）
function linkedImages(id) {
  const byId = new Map(nodes.value.map(n => [n.id, n]))
  return edges.value.filter(e => e.target === id).map(e => byId.get(e.source)).filter(n => n?.type === 'image' && currentResult(n.data))
}
/** @ 弹窗与顶部参考托盘：只包含已连线到当前卡片且有图片的上游图片卡（按连线顺序） */
function referenceOptions(id) {
  return linkedImages(id).map((n, i) => {
    const res = currentResult(n.data)
    const name = (n.data.label || '').trim() || res?.name || `图${i + 1}`
    return { id: n.id, url: imageUrl(res), linked: true, index: i + 1, name, libraryId: res?.source === 'library' ? res.ref : '' }
  })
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
/** 断开某张上游参考卡与当前卡片的连线 */
function unlinkReference(source, target) {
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
async function addUploads(files, at) {
  let index = 0
  for (const file of files) {
    if (!IMAGE_TYPES.includes(file.type)) { ElMessage.error(`「${file.name}」不是 PNG、JPG 或 WebP 图片`); continue }
    if (file.size > 10 * 1024 * 1024) { ElMessage.error(`「${file.name}」超过 10MB`); continue }
    try {
      const { name } = await uploadAsset(await readFileAsDataUrl(file))
      addCard('image', { results: [{ source: 'asset', ref: name, ...(file.name ? { name: file.name } : {}) }] }, at && { x: at.x + index * 40, y: at.y + index * 40 })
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
    // 水平自动流式排版：按 X 顺序排列，间距 80px
    const sorted = [...selected].sort((a, b) => a.position.x - b.position.x)
    let currentX = sorted[0].position.x
    for (const n of sorted) {
      n.position.x = currentX
      const w = n.dimensions?.width || n.width || 320
      currentX += w + 80
    }
  }
  touch()
  ElMessage.success('已完成排版对齐')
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
          { key: 'align:distribute', label: '水平横向等间距排列', icon: IconArrowRight }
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
        { key: 'export', label: '导出画布 (JSON)', icon: IconShare },
        { key: 'import', label: '导入画布 (JSON)…', icon: IconFileImport },
        { key: 'fit', label: '适应视图', icon: IconMaximize }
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
  else if (key === 'fit') fitView({ padding: 0.2, duration: 300 })
  else if (key === 'export') exportCanvasJson()
  else if (key === 'import') jsonInput.value.click()
  else if (key === 'align:left') alignSelected('horizontal')
  else if (key === 'align:top') alignSelected('vertical')
  else if (key === 'align:distribute') alignSelected('distribute')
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
  if (typing(event.target)) return
  if (event.code === 'Space' && !event.repeat) {
    isSpacePressed.value = true
  }
  const mod = event.metaKey || event.ctrlKey, key = event.key.toLowerCase()
  if (!mod) {
    if (key === '?' || (event.shiftKey && key === '/')) showShortcuts.value = !showShortcuts.value
    else if (!event.altKey && !event.shiftKey && !event.repeat && !menu.value && !showShortcuts.value && !aiPicker.open && !notePicker.open) {
      const type = ADD_KEYS[key]
      if (type === 'note') { event.preventDefault(); openNotePicker() } else if (type) { event.preventDefault(); addCard(type) }
    }
    return
  }
  if (key === 'z') { event.preventDefault(); travel(event.shiftKey ? 1 : -1) }
  else if (key === 'c') { if (selectedNodes.value.length && !window.getSelection()?.toString()) { event.preventDefault(); copyCards() } }
  else if (key === 'd') { event.preventDefault(); duplicate() }
  else if (key === 'a') { event.preventDefault(); for (const n of nodes.value) n.selected = true }
  else if (key === 'enter') { event.preventDefault(); runSelected() }
}
function onKeyup(event) {
  if (event.code === 'Space') {
    isSpacePressed.value = false
  }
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
    <div ref="board" class="canvas-board" :data-mode="isSpacePressed ? 'hand' : mode" :data-zoom-out="viewport.zoom < 0.4 ? 'true' : null" @dragover.prevent @drop.prevent="onDrop" @dblclick="onDblClick">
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
      <CanvasRail :mode="mode" :can-undo="canUndo" :can-redo="canRedo" :selected-generators="selectedGenerators"
        @mode="mode = $event" @add="addCard($event)" @notes="openNotePicker" @assets="openAiPicker" @undo="travel(-1)" @redo="travel(1)" @run="runSelected" />

      <!-- 多选卡片浮动快捷对齐工具栏 -->
      <div v-if="selectedNodes.length >= 2" class="canvas-align-bar" :class="{ 'is-below': narrow }" role="toolbar" aria-label="多选对齐">
        <span class="canvas-align-title">已选 {{ selectedNodes.length }} 项</span>
        <ElTooltip content="左对齐"><button type="button" @click="alignSelected('horizontal')"><IconLayoutAlignLeft :size="16" />左对齐</button></ElTooltip>
        <ElTooltip content="顶部对齐"><button type="button" @click="alignSelected('vertical')"><IconLayoutAlignTop :size="16" />顶对齐</button></ElTooltip>
        <ElTooltip content="按顺序等间距排开"><button type="button" @click="alignSelected('distribute')"><IconArrowRight :size="16" />横向分布</button></ElTooltip>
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
            <li><span>适应全部卡片到屏幕</span><kbd>左下角 适应视图</kbd></li>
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

    <AppDialog v-model="previewOpen" title="查看图片" :width="900"><img class="canvas-preview-large" :src="preview" alt="放大的图片" /></AppDialog>
  </section>
</template>
