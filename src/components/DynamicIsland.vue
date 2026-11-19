<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  IconAlertTriangle, IconArrowLeft, IconArrowUpRight, IconBell, IconCheck, IconChevronUp, IconCopy, IconDots, IconDownload, IconFolder,
  IconBrandQq, IconBrandWechat, IconLayoutDashboard, IconMicrophone, IconMusic, IconPhoto, IconPlayerPause, IconPlayerPlay, IconPlayerSkipBack,
  IconPencil, IconPlayerSkipForward, IconPower, IconSend, IconTrash, IconVideo, IconWand, IconX,
} from '@tabler/icons-vue'
import IslandRing from './IslandRing.vue'
import IslandDock from './IslandDock.vue'
import { parseQuickAdd, quickAddTokens, localDay } from '../utils/task-rules.js'
import { dockEntries } from '../state/island-dock.js'

// 灵动岛只负责展示主窗口发布的活动列表（见 state/activities.js），按钮操作通过 island_action 回传。
//
// 动画模型：原生窗口只负责“够大”和裁剪，岛的形状是一个 CSS 元素（.island-shape），
// 展开/收起时它的宽、高、圆角一起过渡；面板内容固定在展开后的尺寸里，被形状裁剪着“露出来”。
// 展开：先让窗口变大 → 形状长大；收起：形状缩小 → 等动画结束再让窗口变小。
const bridge = window.__TAURI__
// 开发时把关键事件打到终端（发布版里 import.meta.env.DEV 为 false，不会调用）
const dbg = message => { if (import.meta.env.DEV) bridge?.core?.invoke('island_debug', { message }).catch(() => {}) }

const BODY = 112, DOCK_BODY = 76, MORE_BODY = 102, HEADER = 28, GAP = 8, CHIPS = 36, LYRIC = 30, CHIN = 22
const MORPH_OPEN = 520, MORPH_CLOSE = 400
const REDUCED = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

const KINDS = {
  music: { icon: IconMusic, tone: '#ff5d8f' },
  download: { icon: IconDownload, tone: '#4ea1ff' },
  transcribe: { icon: IconMicrophone, tone: '#a98bff' },
  rewrite: { icon: IconWand, tone: '#5fd4e8' },
  image: { icon: IconPhoto, tone: '#ff9a52' },
  video: { icon: IconVideo, tone: '#e077ff' },
  publish: { icon: IconSend, tone: '#8fd14f' },
  notice: { icon: IconBell, tone: '#ffc247' },
  wechat: { icon: IconBrandWechat, tone: '#07c160' },
  qq: { icon: IconBrandQq, tone: '#1ebafc' },
}
const CHAT_KINDS = ['wechat', 'qq']
const ACTION_ICONS = { pause: IconPlayerPause, play: IconPlayerPlay, previous: IconPlayerSkipBack, next: IconPlayerSkipForward, open: IconArrowUpRight, copy: IconCopy, cancel: IconX }
const kindIcon = activity => (KINDS[activity?.kind] || { icon: IconLayoutDashboard }).icon
const toneOf = activity => !activity ? 'var(--island-accent)'
  : activity.status === 'failed' ? '#ff7a70'
  : (KINDS[activity.kind] || {}).tone || 'var(--island-accent)'

const SKINS = ['black', 'cream', 'glass-light', 'glass-dark', 'cloud']
const state = ref({ theme: '', skin: 'black', activities: [], pinned: false, peek: true, keepAlive: false, hover: true, dock: [], glance: [] })
const notch = ref(null)
const open = ref(false), busy = ref(false), pending = ref(false), peek = ref(false)
const moreOpen = ref(false), error = ref(''), flash = ref('')
const rootEl = ref(null)
// 速记：在岛上加待办或存笔记。mode = task | note
const capture = ref(null), captureInput = ref(null)
let flashTimer, hoverTimer, hoverOpened = false
// 拖入文件：phase = hover（还在拖）| staged（已放下，等选择）| busy | done | error
const drop = ref(null)
let dropTimer, leaveTimer, hoverWatchdog, openedForDrop = false
const selectedId = ref('')
const shownContent = ref(DOCK_BODY + HEADER + GAP)
const focusTarget = ref(null)
let transition = 0, peekTimer, shrinkTimer, ready = false
const cleanup = []
const seen = new Map()

// ---------- 活动数据 ----------
const list = computed(() => state.value.activities || [])
const primary = computed(() => list.value.find(item => item.id === selectedId.value) || list.value[0] || null)
const others = computed(() => list.value.filter(item => item.id !== primary.value?.id).slice(0, 4))
const hiddenCount = computed(() => Math.max(0, list.value.length - (primary.value ? 1 : 0) - others.value.length))
const hasChips = computed(() => others.value.length > 0 && !drop.value && !capture.value)
// 空闲时只有快捷菜单，比有活动卡片时矮一截
// 音乐卡片下面的歌词行：这首歌有同步歌词、设置里开着才留位置
const panelLyric = computed(() => primary.value?.kind === 'music' && primary.value.extra?.panelLyrics && primary.value.extra?.hasLyrics)
const bodyHeight = computed(() => drop.value || capture.value ? BODY : moreOpen.value ? MORE_BODY : primary.value ? BODY + (panelLyric.value ? LYRIC : 0) : DOCK_BODY)
const contentHeight = computed(() => HEADER + GAP + bodyHeight.value + (hasChips.value && !drop.value && !capture.value ? GAP + CHIPS : 0))
const windowHeight = content => notch.value ? content + 20 : content + 30
const actions = computed(() => primary.value?.actions || [])
const mainAction = computed(() => actions.value.find(action => action.primary))
const sideActions = computed(() => actions.value.filter(action => !action.primary && !['open', 'seek'].includes(action.icon)))
const openAction = computed(() => actions.value.find(action => action.icon === 'open' && !action.primary))
const seekAction = computed(() => actions.value.find(action => action.id === 'seek'))
const previousAction = computed(() => sideActions.value.find(action => action.icon === 'previous'))
const nextAction = computed(() => sideActions.value.find(action => action.icon === 'next'))

const fraction = activity => {
  if (!activity) return null
  if (activity.progress != null) return Math.max(0, Math.min(1, activity.progress))
  return null
}
const percent = activity => Math.round((fraction(activity) || 0) * 100)
const mmss = seconds => Number.isFinite(seconds) ? `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}` : '0:00'

// ---------- 胶囊 ----------
// wave 音乐波形 | ring 进度环 | check 完成 | alert 失败 | dot 提醒
// 胶囊一次只能显示一项：有多项时每几秒轮换；有新任务开始时先“聚焦”它几秒，免得被优先级更高的活动盖住
const cycle = ref(0), spotlightId = ref('')
let cycleTimer, spotlightTimer
const shown = computed(() => {
  if (spotlightId.value) { const found = list.value.find(item => item.id === spotlightId.value); if (found) return found }
  return list.value.length ? list.value[cycle.value % list.value.length] : null
})
const capsuleKind = activity => !activity ? 'none'
  : activity.kind === 'music' ? 'wave'
  : activity.kind === 'notice' ? 'dot'
  : CHAT_KINDS.includes(activity.kind) ? 'badge'
  : activity.status === 'failed' ? 'alert'
  : activity.status === 'done' ? 'check' : 'ring'
// 收起时的一行歌词：胶囊形态直接替换标题；刘海形态中间被刘海挡着，放在刘海下面多出来的“下巴”里
const musicItem = computed(() => list.value.find(item => item.kind === 'music') || null)
const capsuleLyric = computed(() => musicItem.value?.extra?.capsuleLyrics && musicItem.value.extra.hasLyrics ? musicItem.value.extra.lyric || '' : null)
const capsuleLabel = computed(() => !shown.value ? '个人工作台'
  : shown.value.kind === 'music' ? (capsuleLyric.value || shown.value.title)
  : shown.value.subtitle || shown.value.title)
const chinWanted = computed(() => notch.value?.width > 0 && capsuleLyric.value != null ? CHIN : 0)
const shownChin = ref(0)
let chinTimer
const capsuleAria = computed(() => !shown.value ? '展开灵动岛' : `展开灵动岛，${shown.value.title} ${shown.value.subtitle || ''}`.trim())
const musicPlaying = computed(() => Boolean(primary.value?.extra?.playing))
const capsulePlaying = computed(() => Boolean(shown.value?.extra?.playing))

// ---------- 进度拖动（音乐） ----------
const seekTrack = ref(null)
const dragFraction = ref(null)
const musicFraction = computed(() => dragFraction.value ?? fraction(primary.value) ?? 0)
const musicTime = computed(() => dragFraction.value != null ? dragFraction.value * (primary.value?.extra?.duration || 0) : primary.value?.extra?.time || 0)
function seekRatio(event) {
  const box = seekTrack.value.getBoundingClientRect()
  return Math.max(0, Math.min(1, (event.clientX - box.left) / box.width))
}
function seekStart(event) {
  if (!seekAction.value || !primary.value?.extra?.duration) return
  seekTrack.value.setPointerCapture(event.pointerId)
  dragFraction.value = seekRatio(event)
}
function seekMove(event) { if (dragFraction.value != null) dragFraction.value = seekRatio(event) }
async function seekEnd(event) {
  if (dragFraction.value == null) return
  const ratio = seekRatio(event), duration = primary.value.extra.duration
  await act(primary.value.id, seekAction.value, ratio * duration)
  dragFraction.value = null
}

// ---------- 几何 ----------
const compact = computed(() => notch.value
  ? { w: notch.value.collapsed_width, h: notch.value.height + 8 + shownChin.value, top: 0, r: '0 0 18px 18px' }
  : { w: 208, h: 40, top: 4, r: '20px' })
const full = computed(() => notch.value
  ? { w: notch.value.expanded_width, h: notch.value.height + shownContent.value + 20, top: 0, r: '0 0 34px 34px' }
  : { w: 312, h: shownContent.value + 26, top: 4, r: '30px' })
const shapeStyle = computed(() => {
  const box = open.value ? full.value : compact.value
  return { width: box.w + 'px', height: box.h + 'px', top: box.top + 'px', borderRadius: box.r }
})
// ---------- 皮肤 ----------
// 悬浮云的底色跟着专辑封面走：把封面缩到 16×16 取一个偏鲜艳的平均色；跨域图片读不了像素时用主题色
const coverColor = ref('')
let coverRequest = 0
watch(() => state.value.skin === 'cloud' ? musicItem.value?.cover || '' : '', src => {
  const request = ++coverRequest
  if (!src) { coverColor.value = ''; return }
  const image = new Image()
  image.crossOrigin = 'anonymous'
  image.onload = () => {
    if (request !== coverRequest) return
    try {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 16
      const context = canvas.getContext('2d', { willReadFrequently: true })
      context.drawImage(image, 0, 0, 16, 16)
      const data = context.getImageData(0, 0, 16, 16).data
      let r = 0, g = 0, b = 0, weight = 0
      for (let i = 0; i < data.length; i += 4) {
        const max = Math.max(data[i], data[i + 1], data[i + 2]), min = Math.min(data[i], data[i + 1], data[i + 2])
        // 越鲜艳的像素权重越大，免得大片黑白灰把颜色冲淡
        const w = 0.15 + (max - min) / 255
        r += data[i] * w; g += data[i + 1] * w; b += data[i + 2] * w; weight += w
      }
      coverColor.value = weight ? `rgb(${Math.round(r / weight)}, ${Math.round(g / weight)}, ${Math.round(b / weight)})` : ''
    } catch { coverColor.value = '' }
  }
  image.onerror = () => { if (request === coverRequest) coverColor.value = '' }
  image.src = src
}, { immediate: true })
// 悬浮云的柔光跟着鼠标走：直接改形状元素上的变量，不触发重新渲染
const shapeEl = ref(null)
function moveGlow(event) {
  if (state.value.skin !== 'cloud' || !shapeEl.value) return
  const box = shapeEl.value.getBoundingClientRect()
  shapeEl.value.style.setProperty('--mx', `${event.clientX - box.left}px`)
  shapeEl.value.style.setProperty('--my', `${event.clientY - box.top}px`)
}

const rootStyle = computed(() => ({
  '--tone': toneOf(primary.value),
  '--cover': coverColor.value || 'var(--color-accent, #6c7cff)',
  '--band': (notch.value?.height || 0) + 'px',
  '--panel-width': full.value.w + 'px',
  '--panel-height': full.value.h + 'px',
  '--panel-top': (notch.value ? notch.value.height + 6 : 12) + 'px',
  '--notch-width': (notch.value?.width || 0) + 'px',
  '--cap-height': (notch.value ? notch.value.height + 8 : 40) + 'px',
  '--chin': CHIN + 'px',
  '--body-height': bodyHeight.value + 'px',
  '--morph-open': MORPH_OPEN + 'ms',
  '--morph-close': MORPH_CLOSE + 'ms',
}))

// ---------- 展开 / 收起 ----------
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function openPanel({ focus = true } = {}) {
  if (busy.value || open.value) return
  const request = ++transition
  busy.value = true
  error.value = ''
  try {
    if (!selectedId.value && shown.value && list.value.length > 1) selectedId.value = shown.value.id
    shownContent.value = contentHeight.value
    await bridge.core.invoke('island_expand', { expanded: true, height: windowHeight(shownContent.value), focus })
    if (request !== transition) return
    await nextTick()
    // 先让浏览器画出收起状态的一帧，形状才会“长”出来而不是直接跳到终点
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    if (request !== transition) return
    open.value = true
    if (focus) setTimeout(() => focusTarget.value?.focus({ preventScroll: true }), 260)
  } catch {
    error.value = '浮窗操作失败，请重试'
  } finally {
    if (request === transition) busy.value = false
  }
}

async function closePanel() {
  if (!open.value) return
  dbg(`closePanel peek=${peek.value} hoverOpened=${hoverOpened} stack=${new Error().stack.split('\n').slice(2, 4).map(l => l.trim().split(' ')[1]).join('<')}`)
  const request = ++transition
  clearTimeout(peekTimer)
  peek.value = false; hoverOpened = false; stopPointerWatch()
  // 收起后的形状直接缩到带不带下巴的最终大小
  clearTimeout(chinTimer); shownChin.value = chinWanted.value
  open.value = false
  moreOpen.value = false
  if (!capture.value?.busy) capture.value = null
  dragFraction.value = null
  busy.value = true
  try {
    await sleep(REDUCED ? 0 : MORPH_CLOSE + 40)
    if (request !== transition) return
    selectedId.value = ''
    await bridge.core.invoke('island_expand', { expanded: false, height: shownChin.value })
  } catch {
    error.value = '浮窗操作失败，请重试'
  } finally {
    if (request === transition) busy.value = false
  }
}

const toggle = () => open.value ? closePanel() : openPanel()

// 收起时下巴出现或消失：变高时窗口先变大，变矮时等形状缩完再缩窗口（和展开时内容高度变化一样）
watch(chinWanted, async chin => {
  clearTimeout(chinTimer)
  if (open.value || busy.value || chin === shownChin.value) return
  if (chin > shownChin.value) {
    try { await bridge.core.invoke('island_expand', { expanded: false, height: chin }) } catch {}
    if (!open.value && !busy.value) shownChin.value = chin
  } else {
    shownChin.value = chin
    chinTimer = setTimeout(() => {
      if (!open.value && !busy.value) bridge.core.invoke('island_expand', { expanded: false, height: shownChin.value }).catch(() => {})
    }, REDUCED ? 0 : MORPH_CLOSE)
  }
})

// 内容高度变化（出现或消失其他活动）：变高时窗口先变大，变矮时等形状缩完再缩窗口
watch(contentHeight, async height => {
  if (!open.value || busy.value) return
  clearTimeout(shrinkTimer)
  const previous = shownContent.value
  shownContent.value = height
  if (height > previous) {
    try { await bridge.core.invoke('island_expand', { expanded: true, height: windowHeight(height), focus: !peek.value }) } catch {}
  } else {
    shrinkTimer = setTimeout(() => {
      if (open.value) bridge.core.invoke('island_expand', { expanded: true, height: windowHeight(height), focus: !peek.value }).catch(() => {})
    }, MORPH_OPEN)
  }
})

// ---------- 自动弹出 ----------
// 新提醒、任务完成或失败时，岛自己短暂展开几秒，不抢走当前窗口的焦点；鼠标放上去就不收，点一下就变成普通展开。
function maybePeek(next) {
  if (!ready || !state.value.peek || open.value || busy.value || drop.value) return
  let target = null, ms = 4200
  for (const item of next) {
    const before = seen.get(item.id)
    if (item.kind === 'notice' && before === undefined) { target = item; ms = 5200; break }
    if (item.kind !== 'music' && before && before !== item.status && ['done', 'failed'].includes(item.status)) {
      target = item; ms = item.status === 'failed' ? 6000 : 4200; break
    }
  }
  if (!target) return
  selectedId.value = target.id
  peek.value = true
  openPanel({ focus: false }).then(() => {
    if (!open.value) { peek.value = false; return }
    clearTimeout(peekTimer)
    peekTimer = setTimeout(() => { if (peek.value) closePanel() }, ms)
    startPointerWatch()
  })
}
// 悬停展开、自动弹出时岛不是焦点窗口，页面收不到可靠的“鼠标离开”事件：
// 由后端按全局鼠标位置判断鼠标还在不在岛上，离开约 0.6 秒就收起；查不了位置时退回到“一段时间没动静就收起”
let pointerWatch, outsideTicks = 0, ticks = 0, insideSeen = false, watchBroken = false
function stopPointerWatch({ leave = true } = {}) { clearInterval(pointerWatch); pointerWatch = 0; stopPointerEmulation(leave) }
// 同样因为不是焦点窗口，悬停展开后页面也收不到 pointermove，Dock 的放大动画就不动了。
// 这期间按后端给的鼠标位置（页面坐标）自己派发 pointerenter / pointermove / pointerleave；
// 点一下变成焦点窗口后，真实事件接手，模拟就停掉。后端不给坐标（Windows 等）说明网页自己收得到事件，不模拟。
let emulation = 0, emulating = false, hoverChain = []
function startPointerEmulation() { stopPointerEmulation(false); emulation = setInterval(emulatePointer, 33) }
function stopPointerEmulation(leave) { clearInterval(emulation); emulation = 0; if (leave) dispatchHover(null); else hoverChain = [] }
async function emulatePointer() {
  if (emulating) return
  if (!peek.value || !open.value) return stopPointerEmulation(true)
  emulating = true
  let pointer = null
  try { pointer = await bridge.core.invoke('island_pointer') } catch {} finally { emulating = false }
  if (!emulation || !peek.value || !open.value) return
  if (pointer?.x == null) return stopPointerEmulation(false)
  dispatchHover(pointer.inside ? document.elementFromPoint(pointer.x, pointer.y) : null, pointer.x, pointer.y)
}
function dispatchHover(target, x = 0, y = 0) {
  const chain = []
  for (let element = target; element; element = element.parentElement) chain.push(element)
  const init = { clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', isPrimary: true }
  for (const element of hoverChain) if (!chain.includes(element)) element.dispatchEvent(new PointerEvent('pointerleave', init))
  for (const element of chain.slice().reverse()) if (!hoverChain.includes(element)) element.dispatchEvent(new PointerEvent('pointerenter', init))
  hoverChain = chain
  target?.dispatchEvent(new PointerEvent('pointermove', { ...init, bubbles: true }))
}
function armFallback() { clearTimeout(peekTimer); peekTimer = setTimeout(() => { if (peek.value) closePanel() }, 3000) }
function startPointerWatch() {
  stopPointerWatch()
  outsideTicks = 0; ticks = 0; insideSeen = false; watchBroken = false
  startPointerEmulation()
  pointerWatch = setInterval(async () => {
    ticks++
    if (!peek.value || !open.value) return stopPointerWatch()
    let inside
    try { inside = await bridge.core.invoke('island_pointer_inside') } catch { watchBroken = true; stopPointerWatch(); armFallback(); return }
    if (!peek.value || !open.value) return stopPointerWatch()
    if (ticks <= 3 || ticks % 10 === 0) dbg(`watch tick=${ticks} inside=${inside} seen=${insideSeen} outside=${outsideTicks}`)
    if (inside) { insideSeen = true; outsideTicks = 0; clearTimeout(peekTimer) }
    // 悬停展开时鼠标一定在岛上：如果后端一直说“不在”，说明它的位置换算不可信，别据此收起，退回到兜底
    else if (hoverOpened && !insideSeen && ticks >= 6) { watchBroken = true; stopPointerWatch(); armFallback() }
    else if (insideSeen && ++outsideTicks >= 3) closePanel()
  }, 200)
}
const pointerEnter = () => { if (peek.value) clearTimeout(peekTimer) }
const pointerMove = event => { moveGlow(event); if (watchBroken && peek.value) armFallback() }
const pointerLeave = () => { if (peek.value) { clearTimeout(peekTimer); peekTimer = setTimeout(() => { if (peek.value) closePanel() }, hoverOpened ? 800 : 1600) } }
// 鼠标停在胶囊上就立刻展开（不抢焦点）；点一下面板才转成普通展开
function hoverEnter() {
  dbg(`pointerenter hover=${state.value.hover} open=${open.value} busy=${busy.value} drop=${!!drop.value}`)
  if (!state.value.hover || open.value || busy.value || drop.value || hoverTimer) return
  hoverTimer = setTimeout(async () => {
    hoverTimer = 0
    if (open.value || busy.value || drop.value) { dbg(`hover dwell skipped open=${open.value} busy=${busy.value}`); return }
    peek.value = true; hoverOpened = true
    dbg('hover opening')
    await openPanel({ focus: false })
    dbg(`hover opened=${open.value}`)
    if (!open.value) { peek.value = false; hoverOpened = false; return }
    startPointerWatch()
  }, 0)
}
const hoverLeave = () => { clearTimeout(hoverTimer); hoverTimer = 0 }
// macOS 上岛不是焦点窗口（focusable=false），WKWebView 只在焦点窗口里跟踪鼠标，胶囊收不到 pointerenter。
// 所以收起时也按全局鼠标位置轮询：从“不在”变成“在”才算移入，刚收起时鼠标还停在岛上不会立刻又展开。
let hoverPoll, hoverInside = null, hoverPolling = false
async function pollHover() {
  if (!ready || !state.value.hover || open.value || busy.value || drop.value || hoverPolling) { if (open.value || busy.value) hoverInside = null; return }
  hoverPolling = true
  let inside
  try { inside = await bridge.core.invoke('island_pointer_inside') } catch { inside = null } finally { hoverPolling = false }
  if (inside == null || open.value || busy.value) return
  if (hoverInside === null) { hoverInside = inside; return }
  if (inside && !hoverInside) hoverEnter()
  else if (!inside && hoverInside) hoverLeave()
  hoverInside = inside
}
async function adopt() {
  // 点了自动弹出的面板：转成普通展开，之后失去焦点才会收起
  if (!peek.value) return
  // 不派发 pointerleave：鼠标还在原处，Dock 保持放大，等真实事件接手
  peek.value = false; hoverOpened = false; stopPointerWatch({ leave: false })
  clearTimeout(peekTimer)
  try { await bridge.core.invoke('island_expand', { expanded: true, height: windowHeight(shownContent.value), focus: true }) } catch {}
}

// ---------- 拖入文件 ----------
// Rust 把拖放事件转成 island-drag：enter / over / drop / leave，位置是窗口里的物理像素。
// 拖到岛上时展开出两个落点，直接放到落点上就执行；放在别处则先收下文件，再点按钮选择。
const BASE_TARGETS = [
  { id: 'library', title: '资料库', hint: '存一份副本', tone: '#4ea1ff', icon: IconFolder },
  { id: 'trash', title: '回收站', hint: '可在系统里还原', tone: '#ff7a70', icon: IconTrash },
]
// 只拖进一个音频或视频时，多一个“提取字幕”：先存进资料库，再转成文字稿，完成后自动存成笔记
const MEDIA_FILE = /\.(mp3|wav|m4a|aac|flac|ogg|opus|wma|mp4|mov|mkv|webm|avi|m4v|flv)$/i
const SUBTITLE_TARGET = { id: 'subtitle', title: '提取字幕', hint: '转成文字稿', tone: '#a98bff', icon: IconMicrophone }
const dropTargets = computed(() => {
  const paths = drop.value?.paths || []
  return paths.length === 1 && MEDIA_FILE.test(paths[0]) ? [BASE_TARGETS[0], SUBTITLE_TARGET, BASE_TARGETS[1]] : BASE_TARGETS
})
const fileName = path => String(path).split(/[\\/]/).pop()
const dropSummary = computed(() => {
  const paths = drop.value?.paths || []
  return paths.length > 1 ? `${fileName(paths[0])} 等 ${paths.length} 个文件` : fileName(paths[0] || '')
})
const dropCaption = computed(() => {
  const d = drop.value
  if (!d) return ''
  if (d.phase === 'hover') return `${dropSummary.value} · 拖到下面选一个去处`
  if (d.phase === 'staged') return `已收到 ${dropSummary.value}，点上面的去处`
  if (d.phase === 'busy') return d.hover === 'trash' ? '正在移到回收站…' : d.hover === 'subtitle' ? '正在开始提取字幕…' : '正在保存到资料库…'
  return d.message
})

// 位置已由 Rust 换算成这个页面里的 CSS 像素
function hitTarget(position) {
  if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) return ''
  // 按落点自己的位置判断，不依赖 elementFromPoint：展开动画还没结束时面板暂时不接收鼠标，elementFromPoint 会落空
  for (const element of document.querySelectorAll('[data-drop]')) {
    const box = element.getBoundingClientRect()
    if (position.x >= box.left && position.x <= box.right && position.y >= box.top && position.y <= box.bottom) return element.dataset.drop
  }
  return ''
}

async function ensureOpen() {
  for (let i = 0; i < 20 && busy.value; i++) await sleep(50)
  if (!open.value) { openedForDrop = true; await openPanel({ focus: false }) }
}

function finishDrop() {
  clearTimeout(dropTimer); clearTimeout(leaveTimer); clearTimeout(hoverWatchdog)
  drop.value = null
  if (openedForDrop && open.value) closePanel()
  openedForDrop = false
}

// 拖动中系统会不断发 over；很久没有任何事件说明拖动已经取消（或事件丢了），别一直停在“拖入”界面
const armWatchdog = () => { clearTimeout(hoverWatchdog); hoverWatchdog = setTimeout(() => { if (drop.value?.phase === 'hover') finishDrop() }, 6000) }

function onDrag({ phase, paths, position }) {
  if (!ready) return
  // 窗口变大变小时系统可能先发 leave 再发 enter：稍等一下，期间又有事件就当没离开过
  if (phase !== 'leave') clearTimeout(leaveTimer)
  if (phase === 'enter') {
    clearTimeout(peekTimer); clearTimeout(dropTimer)
    peek.value = false; moreOpen.value = false
    drop.value = drop.value?.phase === 'hover' ? { ...drop.value, paths: paths?.length ? paths : drop.value.paths } : { phase: 'hover', paths: paths || [], hover: '', message: '' }
    armWatchdog()
    ensureOpen()
  } else if (phase === 'over') {
    if (drop.value?.phase === 'hover') { drop.value.hover = hitTarget(position); armWatchdog() }
  } else if (phase === 'drop') {
    clearTimeout(hoverWatchdog)
    if (!drop.value) drop.value = { phase: 'staged', paths: paths || [], hover: '', message: '' }
    const target = hitTarget(position)
    drop.value = { ...drop.value, phase: 'staged', paths: paths?.length ? paths : drop.value.paths, hover: '' }
    clearTimeout(dropTimer)
    dropTimer = setTimeout(finishDrop, 25000)
    ensureOpen()
    if (target) runDrop(target)
  } else if (phase === 'leave' && drop.value?.phase === 'hover') {
    clearTimeout(leaveTimer)
    leaveTimer = setTimeout(() => { if (drop.value?.phase === 'hover') finishDrop() }, 350)
  }
}

async function runDrop(target) {
  const d = drop.value
  if (!d || !['staged', 'error'].includes(d.phase) || !d.paths.length) return
  clearTimeout(dropTimer)
  drop.value = { ...d, phase: 'busy', hover: target, message: '' }
  let message = '', failed = false
  try {
    if (target === 'library') {
      const response = await fetch('/api/library/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Workbench-Drop': '1' },
        body: JSON.stringify({ parent: '', paths: d.paths }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw Error(data.error || '保存失败')
      const saved = data.imported?.length || 0, bad = data.failed || []
      failed = !saved
      message = saved ? `已保存 ${saved} 个文件到资料库${bad.length ? `，${bad.length} 个失败：${bad[0].error}` : ''}` : `保存失败：${bad[0]?.error || '未知原因'}`
    } else if (target === 'subtitle') {
      const imported = await fetch('/api/library/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Workbench-Drop': '1' },
        body: JSON.stringify({ parent: '', paths: d.paths }),
      })
      const saved = await imported.json().catch(() => ({}))
      if (!imported.ok) throw Error(saved.error || '保存失败')
      const item = saved.imported?.[0]
      if (!item) throw Error(saved.failed?.[0]?.error || '保存失败')
      const started = await fetch('/api/transcribe', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ libraryId: item.id, hotwords: '', title: item.name.replace(/\.[^.]+$/, '') }),
      })
      const job = await started.json().catch(() => ({}))
      if (!started.ok) throw Error(job.error || '无法开始提取字幕')
      // 让主窗口接着追踪这个任务（岛上显示进度，完成后存成笔记）
      await bridge.core.invoke('island_action', { activityId: '', actionId: 'track-transcribe:' + job.id })
      message = '已开始提取字幕，完成后会存成笔记'
    } else {
      const data = await bridge.core.invoke('island_trash', { paths: d.paths })
      failed = !data.trashed
      message = data.trashed ? `已把 ${data.trashed} 个项目移到回收站${data.failed.length ? `，${data.failed.length} 个失败：${data.failed[0].error}` : ''}` : `移动失败：${data.failed[0]?.error || '未知原因'}`
    }
  } catch (e) {
    failed = true
    message = String(e?.message || e || '操作失败').slice(0, 80)
  }
  drop.value = { ...drop.value, phase: failed ? 'error' : 'done', message }
  dropTimer = setTimeout(finishDrop, failed ? 9000 : 2600)
}

const dockItems = computed(() => dockEntries(state.value.dock))
// 空闲时快捷菜单下面轮播：今天概览（主窗口算好发来的）+ 拖入文件的提示
const idleHints = computed(() => [...state.value.glance.map(line => ({ text: line.text, route: line.route })), { text: '把文件拖到这里，可以存进资料库或移到回收站' }])

// ---------- 速记 ----------
const captureParsed = computed(() => capture.value?.mode === 'task' && capture.value.text.trim() ? parseQuickAdd(capture.value.text, localDay()) : null)
const captureTokens = computed(() => captureParsed.value ? quickAddTokens(captureParsed.value, localDay()) : [])
function openCapture() {
  moreOpen.value = false
  capture.value = { mode: 'task', text: '', busy: false, message: '', error: '' }
  setTimeout(() => captureInput.value?.focus({ preventScroll: true }), 200)
}
function closeCapture() { capture.value = null }
function setCaptureMode(mode) {
  if (!capture.value || capture.value.busy) return
  capture.value.mode = mode; capture.value.error = ''
  captureInput.value?.focus({ preventScroll: true })
}
async function saveCapture() {
  const c = capture.value, text = c?.text.trim()
  if (!c || !text || c.busy) return
  c.busy = true; c.error = ''
  try {
    if (c.mode === 'task') {
      const f = parseQuickAdd(text, localDay())
      const response = await fetch('/api/tasks', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: f.title, plannedOn: f.plannedOn, time: f.time, deadline: f.deadline, list: f.list, important: f.important, repeat: f.repeat, note: '', checklist: [] }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw Error(data.error || '保存失败')
      await bridge.core.invoke('island_action', { activityId: '', actionId: 'refresh-tasks' }).catch(() => {})
      const when = quickAddTokens(f, localDay()).find(token => token.kind === 'planned')
      c.message = `已添加待办${when ? ' · ' + when.text : ''}`
    } else {
      const id = crypto.randomUUID(), first = text.split('\n')[0].slice(0, 30)
      const html = text.split('\n').map(line => `<p>${line.replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch])}</p>`).join('')
      const response = await fetch('/api/notes/' + id, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, title: '速记 · ' + first, category: '速记', content: text, contentHtml: html }),
      })
      if (!response.ok) throw Error((await response.json().catch(() => ({}))).error || '保存失败')
      c.message = '已存为笔记（速记）'
    }
    setTimeout(() => { capture.value = null; if (open.value) closePanel() }, 1100)
  } catch (e) {
    c.error = String(e?.message || '保存失败').slice(0, 60); c.busy = false
  }
}
function captureKey(event) {
  if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); saveCapture() }
}

// 在岛上就能完成的操作（不用主窗口）：复制链接
async function copyText(text) {
  try { await navigator.clipboard.writeText(text) } catch {
    const area = document.createElement('textarea')
    area.value = text; document.body.append(area); area.select()
    const ok = document.execCommand('copy'); area.remove()
    if (!ok) throw Error('复制失败')
  }
  flash.value = '已复制'
  clearTimeout(flashTimer); flashTimer = setTimeout(() => { flash.value = '' }, 1600)
}

// ---------- 操作 ----------
const goTo = item => item.id === 'capture' ? openCapture() : act('', 'go:' + item.id)
const goRoute = line => { if (line.route) act('', 'go:' + line.route) }

async function act(activityId, action, value) {
  if (pending.value) return
  pending.value = true
  error.value = ''
  const id = typeof action === 'string' ? action : action.id
  if (id === 'copy') {
    const url = list.value.find(item => item.id === activityId)?.extra?.url
    pending.value = false
    if (url) await copyText(url).catch(() => { error.value = '复制失败' })
    return
  }
  const reveal = !activityId || action?.reveal
  try {
    await bridge.core.invoke('island_action', { activityId, actionId: id, value })
    if (reveal) closePanel()
  } catch {
    error.value = '操作失败，请重试'
  } finally {
    pending.value = false
  }
}

function spotlight(id) {
  spotlightId.value = id
  clearTimeout(spotlightTimer)
  spotlightTimer = setTimeout(() => { spotlightId.value = ''; cycle.value = Math.max(0, list.value.findIndex(item => item.id === id)) }, 5000)
}

function applyState(value) {
  const next = value?.activities || []
  if (ready) {
    const fresh = next.find(item => !seen.has(item.id) && !['notice', 'music'].includes(item.kind))
    if (fresh) spotlight(fresh.id)
  }
  state.value = { theme: value?.theme || '', skin: SKINS.includes(value?.skin) ? value.skin : 'black', pinned: Boolean(value?.pinned), peek: value?.peek !== false, keepAlive: Boolean(value?.keepAlive), hover: value?.hover !== false, dock: Array.isArray(value?.dock) ? value.dock : [], glance: Array.isArray(value?.glance) ? value.glance : [], activities: next }
  document.documentElement.dataset.theme = state.value.theme || 'green'
  maybePeek(next)
  seen.clear()
  for (const item of next) seen.set(item.id, item.status)
}

function toggleMore() {
  moreOpen.value = !moreOpen.value
}

const onBlur = () => { if (!state.value.pinned && !peek.value) closePanel() }

onMounted(async () => {
  if (!bridge) return
  cleanup.push(await bridge.event.listen('island-activity', ({ payload }) => applyState(payload)))
  cleanup.push(await bridge.event.listen('island-notch', ({ payload }) => { notch.value = payload; if (!payload) shownChin.value = 0 }))
  cleanup.push(await bridge.event.listen('island-collapse', () => {
    transition++
    clearTimeout(peekTimer)
    open.value = false; moreOpen.value = false; busy.value = false; peek.value = false; capture.value = null; hoverOpened = false
    clearTimeout(dropTimer); clearTimeout(leaveTimer); clearTimeout(hoverWatchdog); drop.value = null; openedForDrop = false
  }))
  cleanup.push(await bridge.event.listen('island-drag', ({ payload }) => onDrag(payload || {})))
  applyState(await bridge.core.invoke('island_ready'))
  ready = true
  cycleTimer = setInterval(() => { if (!open.value && !spotlightId.value && list.value.length > 1) cycle.value++ }, 4000)
  hoverPoll = setInterval(pollHover, 150)
  window.addEventListener('blur', onBlur)
})

onUnmounted(() => {
  clearInterval(cycleTimer); clearInterval(pointerWatch); clearInterval(hoverPoll); clearInterval(emulation); clearTimeout(hoverTimer); clearTimeout(spotlightTimer); clearTimeout(chinTimer); clearTimeout(peekTimer); clearTimeout(shrinkTimer); clearTimeout(dropTimer); clearTimeout(leaveTimer); clearTimeout(hoverWatchdog)
  cleanup.forEach(unlisten => unlisten())
  window.removeEventListener('blur', onBlur)
})
</script>

<template>
  <div ref="rootEl" class="dynamic-island" :class="['skin-' + state.skin, { 'has-notch': notch, 'has-cutout': notch?.width > 0, 'is-open': open }]" :style="rootStyle"
    @keydown.esc.stop="drop ? finishDrop() : capture ? closeCapture() : moreOpen ? (moreOpen = false) : closePanel()" @pointerenter="pointerEnter" @pointerleave="pointerLeave" @pointermove.passive="pointerMove" @pointerdown.capture="adopt">
    <div ref="shapeEl" class="island-shape" :class="{ 'is-open': open }" :style="shapeStyle">
      <!-- 收起时的胶囊 -->
      <button type="button" class="island-compact" :inert="open" @pointerenter="hoverEnter" @pointerleave="hoverLeave" :aria-expanded="open" :aria-label="capsuleAria" :aria-disabled="busy" @click="toggle">
        <Transition name="swap">
          <span :key="(shown?.id || 'idle') + capsuleKind(shown)" class="cap-inner" :style="{ '--tone': toneOf(shown) }">
            <span class="cap-left">
              <img v-if="shown?.cover" class="cap-cover" :src="shown.cover" alt="" @error="$event.target.hidden = true">
              <component :is="kindIcon(shown)" v-else :size="16" aria-hidden="true" />
            </span>
            <span v-if="notch?.width" class="cap-gap" aria-hidden="true" />
            <span v-else class="cap-label">{{ capsuleLabel }}</span>
            <span class="cap-right">
              <span v-if="capsuleKind(shown) === 'wave'" class="wave" :class="{ 'is-playing': capsulePlaying }" aria-hidden="true"><i v-for="bar in 4" :key="bar" /></span>
              <IslandRing v-else-if="capsuleKind(shown) === 'ring'" :progress="fraction(shown)" :size="16" :stroke="2.4" />
              <IconCheck v-else-if="capsuleKind(shown) === 'check'" :size="16" aria-hidden="true" />
              <IconAlertTriangle v-else-if="capsuleKind(shown) === 'alert'" :size="16" aria-hidden="true" />
              <span v-else-if="capsuleKind(shown) === 'dot'" class="cap-dot" aria-hidden="true" />
              <span v-else-if="capsuleKind(shown) === 'badge'" class="cap-badge" aria-hidden="true">{{ shown.extra?.badge }}</span>
              <em v-if="list.length > 1" class="cap-count">+{{ list.length - 1 }}</em>
            </span>
          </span>
        </Transition>
        <!-- 刘海下面的一行歌词 -->
        <span v-if="notch?.width && shownChin" class="cap-chin" aria-hidden="true">
          <Transition name="lyric"><span :key="capsuleLyric || '♪'" class="cap-chin-text">{{ capsuleLyric || '♪' }}</span></Transition>
        </span>
      </button>

      <!-- 展开后的面板：固定在展开后的尺寸里，由形状裁剪出来 -->
      <section class="island-panel" :inert="!open" :aria-hidden="!open" aria-label="灵动岛面板">
        <header class="panel-head">
          <span class="kicker" :style="{ '--tone': capture ? '#ff6b35' : drop ? '#4ea1ff' : toneOf(moreOpen ? null : primary) }">
            <component :is="capture ? IconPencil : drop ? IconFolder : moreOpen ? IconDots : kindIcon(primary)" :size="15" aria-hidden="true" />
            {{ capture ? '速记' : drop ? '拖入文件' : moreOpen ? '更多' : primary?.kind === 'music' ? (musicPlaying ? '正在播放' : '已暂停') : primary ? primary.title : '个人工作台' }}
          </span>
          <div class="head-actions">
            <button v-if="capture" type="button" class="ghost-btn" aria-label="返回" @click="closeCapture"><IconArrowLeft :size="18" aria-hidden="true" /></button>
            <template v-else-if="!drop">
              <button type="button" class="ghost-btn" aria-label="收起" @click="closePanel"><IconChevronUp :size="18" aria-hidden="true" /></button>
              <button type="button" class="ghost-btn" :aria-label="moreOpen ? '返回' : '更多操作'" :disabled="busy" @click="toggleMore">
                <component :is="moreOpen ? IconArrowLeft : IconDots" :size="18" aria-hidden="true" />
              </button>
            </template>
            <button v-else-if="['staged', 'error'].includes(drop.phase)" type="button" class="ghost-btn" aria-label="取消" @click="finishDrop"><IconX :size="17" aria-hidden="true" /></button>
          </div>
        </header>

        <div class="panel-body">
          <Transition name="isl-card">
            <div v-if="capture" key="capture" class="isl-card isl-capture">
              <div v-if="capture.message" class="capture-done"><span class="drop-done-icon"><IconCheck :size="26" aria-hidden="true" /></span><strong>{{ capture.message }}</strong></div>
              <template v-else>
                <div class="capture-top">
                  <div class="capture-modes" role="tablist" aria-label="速记类型">
                    <button type="button" role="tab" :aria-selected="capture.mode === 'task'" :class="{ 'is-active': capture.mode === 'task' }" @click="setCaptureMode('task')">待办</button>
                    <button type="button" role="tab" :aria-selected="capture.mode === 'note'" :class="{ 'is-active': capture.mode === 'note' }" @click="setCaptureMode('note')">笔记</button>
                  </div>
                  <span class="capture-keys">回车保存 · Esc 返回</span>
                </div>
                <input ref="captureInput" v-model="capture.text" class="capture-input" type="text" maxlength="500" :disabled="capture.busy"
                  :placeholder="capture.mode === 'task' ? '例：明天下午3点 交周报 #工作 !' : '随手记点什么…'" aria-label="速记内容" @keydown="captureKey">
                <div class="capture-row">
                  <p v-if="capture.error" class="capture-error" role="alert">{{ capture.error }}</p>
                  <p v-else-if="capture.mode === 'task' && captureTokens.length" class="capture-tokens"><span v-for="token in captureTokens" :key="token.kind + token.text">{{ token.text }}</span></p>
                  <p v-else class="capture-tokens is-hint">{{ capture.mode === 'task' ? '能识别日期、时间、#清单、! 重要' : '存进「速记」分类的每日笔记' }}</p>
                  <button type="button" class="pill is-main" :disabled="!capture.text.trim() || capture.busy" @click="saveCapture">保存</button>
                </div>
              </template>
            </div>

            <div v-else-if="drop" key="drop" class="isl-card isl-drop" :class="'is-' + drop.phase">
              <div v-if="drop.phase === 'done'" class="drop-done">
                <span class="drop-done-icon"><IconCheck :size="26" aria-hidden="true" /></span>
                <strong>{{ drop.message }}</strong>
              </div>
              <template v-else>
                <div class="drop-grid" :style="{ gridTemplateColumns: `repeat(${dropTargets.length}, 1fr)` }">
                  <button v-for="target in dropTargets" :key="target.id" type="button" class="drop-target" :class="{ 'is-hover': drop.hover === target.id, 'is-active': drop.phase === 'busy' && drop.hover === target.id }"
                    :data-drop="target.id" :style="{ '--tone': target.tone }" :aria-disabled="!['staged', 'error'].includes(drop.phase)" @click="runDrop(target.id)">
                    <IslandRing v-if="drop.phase === 'busy' && drop.hover === target.id" :size="26" :stroke="2.6" />
                    <component :is="target.icon" v-else :size="26" aria-hidden="true" />
                    <strong>{{ target.title }}</strong><small>{{ target.hint }}</small>
                  </button>
                </div>
                <p class="drop-caption" :class="{ 'is-error': drop.phase === 'error' }" role="status">{{ dropCaption }}</p>
              </template>
            </div>

            <div v-else-if="moreOpen" key="more" class="isl-card isl-card-more" role="group" aria-label="快捷操作">
              <IslandDock :items="dockItems" :disabled="pending" hint="点图标跳到对应页面" @go="item => { moreOpen = false; goTo(item) }" />
              <div class="more-row">
                <button type="button" class="text-btn" @click="closePanel"><IconChevronUp :size="14" aria-hidden="true" />收起</button>
                <button v-if="state.keepAlive" type="button" class="text-btn is-danger" :disabled="pending" @click="moreOpen = false; act('', 'quit')"><IconPower :size="14" aria-hidden="true" />退出工作台</button>
              </div>
            </div>

            <div v-else :key="primary?.id || 'idle'" class="isl-card" :class="{ 'is-dock': !primary, 'is-music': primary?.kind === 'music' }" :style="{ '--tone': toneOf(primary) }">
              <!-- 音乐 -->
              <template v-if="primary?.kind === 'music'">
                <div class="music-row">
                <div class="music-cover" aria-hidden="true">
                  <img v-if="primary.cover" :key="primary.cover" :src="primary.cover" alt="" @error="$event.target.hidden = true">
                  <IconMusic v-else :size="30" />
                </div>
                <div class="music-main">
                  <div class="music-title"><strong>{{ primary.title }}</strong><span>{{ primary.subtitle }}</span></div>
                  <div class="seek" ref="seekTrack" :class="{ 'is-seekable': seekAction, 'is-dragging': dragFraction != null }" role="progressbar" aria-label="播放进度" :aria-valuenow="Math.round(musicFraction * 100)"
                    @pointerdown="seekStart" @pointermove="seekMove" @pointerup="seekEnd" @pointercancel="dragFraction = null">
                    <span class="seek-fill" :style="{ transform: `scaleX(${musicFraction})` }" />
                    <span class="seek-knob" :style="{ left: musicFraction * 100 + '%' }" />
                  </div>
                  <div class="seek-times"><span>{{ mmss(musicTime) }}</span><span>{{ mmss(primary.extra?.duration) }}</span></div>
                  <div class="transport">
                    <button v-if="previousAction" type="button" class="round" :aria-label="previousAction.label" :disabled="pending" @click="act(primary.id, previousAction)"><IconPlayerSkipBack :size="18" aria-hidden="true" /></button>
                    <button v-if="mainAction" :ref="el => { focusTarget = el }" type="button" class="round is-main" :aria-label="mainAction.label" :disabled="pending" @click="act(primary.id, mainAction)">
                      <component :is="ACTION_ICONS[mainAction.icon]" :size="20" aria-hidden="true" />
                    </button>
                    <button v-if="nextAction" type="button" class="round" :aria-label="nextAction.label" :disabled="pending" @click="act(primary.id, nextAction)"><IconPlayerSkipForward :size="18" aria-hidden="true" /></button>
                    <button v-if="openAction" type="button" class="round is-quiet" :aria-label="openAction.label" :disabled="pending" @click="act(primary.id, openAction)"><IconArrowUpRight :size="17" aria-hidden="true" /></button>
                  </div>
                </div>
                </div>
                <!-- 当前这句歌词（有翻译就跟在后面） -->
                <div v-if="panelLyric" class="music-lyric" aria-live="off">
                  <Transition name="lyric">
                    <p :key="primary.extra.lyric || '♪'" :title="primary.extra.lyric"><strong>{{ primary.extra.lyric || '♪' }}</strong><span v-if="primary.extra.lyricTranslation">{{ primary.extra.lyricTranslation }}</span></p>
                  </Transition>
                </div>
              </template>

              <!-- 提醒 -->
              <template v-else-if="primary?.kind === 'notice' || CHAT_KINDS.includes(primary?.kind)">
                <div class="badge" :class="{ 'has-count': CHAT_KINDS.includes(primary.kind) }"><component :is="kindIcon(primary)" :size="26" aria-hidden="true" />
                  <span v-if="CHAT_KINDS.includes(primary.kind)" class="badge-count">{{ primary.extra?.badge }}</span></div>
                <div class="task-main">
                  <strong class="job-title">{{ primary.subtitle }}</strong>
                  <p class="job-detail is-wrap">{{ primary.detail }}</p>
                  <div class="pills">
                    <button v-if="mainAction" :ref="el => { focusTarget = el }" type="button" class="pill is-main" :disabled="pending" @click="act(primary.id, mainAction)">{{ mainAction.label }}</button>
                    <button v-for="action in sideActions" :key="action.id" type="button" class="pill" :disabled="pending" @click="act(primary.id, action)">{{ action.label }}</button>
                  </div>
                </div>
              </template>

              <!-- 其他任务：下载、转写、改写、图片、视频、发布…… -->
              <template v-else-if="primary">
                <img v-if="primary.cover && primary.status === 'done'" class="job-cover" :src="primary.cover" alt="" @error="$event.target.hidden = true">
                <div v-else class="badge">
                  <component :is="primary.status === 'failed' ? IconAlertTriangle : primary.status === 'done' ? IconCheck : kindIcon(primary)" :size="26" aria-hidden="true" />
                </div>
                <div class="task-main">
                  <div class="task-head"><strong class="job-title">{{ primary.title }}</strong><span v-if="fraction(primary) != null && primary.status === 'running'" class="task-percent">{{ percent(primary) }}%</span></div>
                  <p class="job-detail">{{ primary.subtitle }}<template v-if="primary.detail"> · {{ primary.detail }}</template></p>
                  <div class="bar" :class="{ 'is-indeterminate': fraction(primary) == null && primary.status === 'running' }" role="progressbar" :aria-label="primary.title + '进度'" :aria-valuenow="percent(primary)">
                    <span :style="{ transform: `scaleX(${primary.status === 'running' || primary.status === 'paused' ? (fraction(primary) ?? 0.3) : 1})` }" />
                  </div>
                  <div class="pills">
                    <button v-if="mainAction" :ref="el => { focusTarget = el }" type="button" class="pill is-main" :disabled="pending" @click="act(primary.id, mainAction)">{{ mainAction.label }}</button>
                    <button v-for="action in sideActions" :key="action.id" type="button" class="pill" :disabled="pending" @click="act(primary.id, action)">{{ action.label }}</button>
                  </div>
                </div>
              </template>

              <!-- 空闲：快捷菜单 -->
              <template v-else>
                <IslandDock :items="dockItems" :disabled="pending" :hints="idleHints" @go="goTo" @hint="goRoute" />
              </template>
            </div>
          </Transition>
        </div>

        <!-- 其他活动：点一下切换成主卡片 -->
        <div v-if="hasChips" class="chips" role="group" aria-label="其他活动">
          <TransitionGroup name="chip">
            <button v-for="item in others" :key="item.id" type="button" class="chip" :style="{ '--tone': toneOf(item) }" :title="`${item.title} ${item.subtitle || ''}`" :aria-label="`切换到${item.title}`" @click="selectedId = item.id">
              <IslandRing :progress="item.progress != null ? fraction(item) : item.status === 'running' ? null : 1" :size="34" :stroke="2.4" />
              <component :is="kindIcon(item)" class="chip-icon" :size="15" aria-hidden="true" />
            </button>
          </TransitionGroup>
          <span v-if="hiddenCount" class="chip-more">+{{ hiddenCount }}</span>
        </div>
        <span v-if="error" role="alert" class="island-error">{{ error }}</span>
        <span v-else-if="flash" role="status" class="island-error is-ok">{{ flash }}</span>
      </section>
    </div>
  </div>
</template>

<style>
html[data-island], html[data-island] body { background: transparent; overflow: hidden; }
</style>

<style scoped>
.dynamic-island {
  /* 皮肤变量：经典黑是默认值，其他皮肤（下面的 .skin-*）只改这些变量 */
  --ink: #fff;
  --muted: rgba(255, 255, 255, .6);
  --faint: rgba(255, 255, 255, .11);
  --hover: rgba(255, 255, 255, .2);
  --main-bg: #fff;
  --main-ink: #0b0c0d;
  --edge: inset 0 0 0 1px rgba(255, 255, 255, .07);
  --input-bg: rgba(255, 255, 255, .08);
  --input-focus-bg: rgba(255, 255, 255, .11);
  --input-border: rgba(255, 255, 255, .14);
  --placeholder: rgba(255, 255, 255, .38);
  --danger-ink: #ffb4ad;
  --ok-ink: #9be8b0;
  --token-ink: #ffb08f;
  --surface-glow: none;
  --island-accent: color-mix(in srgb, var(--color-accent) 55%, white);
  --surface: #0b0c0d;
  --spring: cubic-bezier(.32, 1.26, .46, 1);
  --smooth: cubic-bezier(.4, 0, .2, 1);
  --out: cubic-bezier(.23, 1, .32, 1);
  position: relative; width: 100vw; height: 100vh; color: var(--ink);
  font-synthesis: none; -webkit-font-smoothing: antialiased; user-select: none; cursor: default;
}
.dynamic-island.has-notch.skin-black { --surface: #000; }

/* ---------- 皮肤 ---------- */
.skin-cream {
  --ink: #2b2620; --muted: rgba(43, 38, 32, .58); --faint: rgba(43, 38, 32, .08); --hover: rgba(43, 38, 32, .14);
  --main-bg: #2b2620; --main-ink: #f7f0e4; --surface: #f7f0e4;
  --edge: inset 0 0 0 1px rgba(43, 38, 32, .08);
  --input-bg: rgba(43, 38, 32, .05); --input-focus-bg: rgba(43, 38, 32, .08); --input-border: rgba(43, 38, 32, .14); --placeholder: rgba(43, 38, 32, .38);
  --danger-ink: #c2410c; --ok-ink: #2f8a4c; --token-ink: #b4501f;
  --island-accent: color-mix(in srgb, var(--color-accent) 80%, #2b2620);
}
/* 毛玻璃：透明窗口里的网页模糊不到背后的桌面，这里用半透明底色 + 高光描边模拟 */
.skin-glass-light {
  --ink: #1c1c1e; --muted: rgba(28, 28, 30, .58); --faint: rgba(28, 28, 30, .08); --hover: rgba(28, 28, 30, .14);
  --main-bg: #1c1c1e; --main-ink: #fff; --surface: rgba(246, 246, 250, .74);
  --surface-glow: linear-gradient(180deg, rgba(255, 255, 255, .55), rgba(255, 255, 255, .1) 60%);
  --edge: inset 0 0 0 1px rgba(255, 255, 255, .7), inset 0 -1px 0 rgba(0, 0, 0, .06);
  --input-bg: rgba(255, 255, 255, .55); --input-focus-bg: rgba(255, 255, 255, .8); --input-border: rgba(28, 28, 30, .12); --placeholder: rgba(28, 28, 30, .38);
  --danger-ink: #c62828; --ok-ink: #2f8a4c; --token-ink: #b4501f;
  --island-accent: color-mix(in srgb, var(--color-accent) 80%, #1c1c1e);
}
.skin-glass-dark {
  --surface: rgba(30, 30, 36, .66);
  --surface-glow: linear-gradient(180deg, rgba(255, 255, 255, .1), rgba(255, 255, 255, 0) 55%);
  --edge: inset 0 0 0 1px rgba(255, 255, 255, .16), inset 0 1px 0 rgba(255, 255, 255, .12);
  --faint: rgba(255, 255, 255, .13); --hover: rgba(255, 255, 255, .24);
}
/* 悬浮云：浅色底，晕着专辑封面的颜色；还有一团跟着鼠标走的柔光 */
.skin-cloud {
  --ink: #1c1c1e; --muted: rgba(28, 28, 30, .58); --faint: rgba(28, 28, 30, .07); --hover: rgba(28, 28, 30, .13);
  --main-bg: color-mix(in srgb, var(--cover) 82%, #1c1c1e); --main-ink: #fff; --surface: rgba(255, 255, 255, .9);
  --surface-glow:
    radial-gradient(150px circle at var(--mx, 50%) var(--my, 0%), rgba(255, 255, 255, .75), transparent 70%),
    radial-gradient(120% 90% at 12% 0%, color-mix(in srgb, var(--cover) 42%, transparent), transparent 62%),
    radial-gradient(90% 90% at 100% 100%, color-mix(in srgb, var(--cover) 30%, transparent), transparent 65%);
  --edge: inset 0 0 0 1px rgba(255, 255, 255, .9), inset 0 0 0 2px color-mix(in srgb, var(--cover) 18%, transparent);
  --input-bg: rgba(255, 255, 255, .7); --input-focus-bg: #fff; --input-border: rgba(28, 28, 30, .12); --placeholder: rgba(28, 28, 30, .38);
  --danger-ink: #c62828; --ok-ink: #2f8a4c; --token-ink: #b4501f;
  --island-accent: color-mix(in srgb, var(--cover) 75%, #1c1c1e);
}
/* 真刘海屏：刘海是黑色的硬件。浅色皮肤收起时整个岛就是刘海，保持纯黑（下巴里的歌词用白字）；
   展开后顶部那一条仍是黑色，往下过渡到皮肤底色 */
.has-cutout:not(.skin-black):not(.is-open) .island-shape { background: #000; }
.has-cutout:not(.skin-black) .island-compact { --ink: #fff; color: #fff; }
.has-cutout:not(.skin-black) .cap-left, .has-cutout:not(.skin-black) .cap-right { color: color-mix(in srgb, var(--tone) 70%, white); }
.has-cutout:not(.skin-black).is-open .island-shape {
  background:
    linear-gradient(180deg, #000 0, #000 var(--band), transparent calc(var(--band) + 12px)),
    var(--surface-glow), var(--surface);
}

/* ---------- 形状：宽高圆角一起过渡 ---------- */
.island-shape {
  position: absolute; left: 50%; transform: translateX(-50%); overflow: hidden;
  background: var(--surface-glow), var(--surface);
  box-shadow: var(--edge);
  transition:
    width var(--morph-close) var(--smooth), height var(--morph-close) var(--smooth),
    border-radius var(--morph-close) var(--smooth);
  will-change: width, height;
}
.has-notch .island-shape { box-shadow: none; }
.island-shape.is-open {
  transition:
    width var(--morph-open) var(--spring), height var(--morph-open) var(--spring),
    border-radius var(--morph-open) var(--out);
}

/* ---------- 胶囊 ---------- */
.island-compact {
  position: absolute; inset: 0; width: 100%; height: 100%; padding: 0; border: 0; background: transparent;
  color: inherit; font: inherit; text-align: start; cursor: pointer;
  opacity: 1; transition: opacity 160ms var(--out) 180ms;
}
.is-open > .island-compact { opacity: 0; pointer-events: none; transition: opacity 90ms var(--out); }
.cap-inner {
  position: absolute; inset: 0; display: flex; align-items: center; gap: 8px; padding: 0 14px;
  font-size: .8125rem; font-weight: 600; color: var(--ink);
}
.has-notch .cap-inner { bottom: auto; height: var(--cap-height); display: grid; grid-template-columns: minmax(0, 1fr) var(--notch-width) minmax(0, 1fr); gap: 0; padding: 0 10px 0 16px; font-size: .75rem; }
.cap-left, .cap-right { display: flex; align-items: center; gap: 6px; min-width: 0; }
.cap-left { color: var(--tone); }
.cap-right { margin-inline-start: auto; color: var(--tone); }
.has-notch .cap-right { justify-self: end; margin: 0; }
.cap-label { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.cap-cover { width: 22px; height: 22px; border-radius: 7px; object-fit: cover; }
.cap-badge {
  min-width: 16px; height: 16px; padding: 0 5px; box-sizing: border-box; border-radius: 8px; background: #ff3b30; color: #fff;
  font-size: .625rem; font-weight: 700; line-height: 16px; text-align: center; font-variant-numeric: tabular-nums;
}
.cap-count { font-style: normal; font-size: .6875rem; font-weight: 600; color: var(--muted); }
.cap-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--tone); animation: dot-pulse 1.4s ease-in-out infinite; }
@keyframes dot-pulse { 0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--tone) 60%, transparent); } 50% { box-shadow: 0 0 0 5px transparent; } }
.wave { display: inline-flex; align-items: center; gap: 2px; height: 16px; }
.wave i { width: 2.5px; height: 14px; border-radius: 2px; background: var(--tone); transform: scaleY(.25); opacity: .55; transition: transform 200ms var(--out), opacity 200ms; }
.wave.is-playing i { opacity: 1; animation: wave 760ms ease-in-out infinite alternate; }
.wave i:nth-child(2) { animation-delay: -420ms; } .wave i:nth-child(3) { animation-delay: -180ms; } .wave i:nth-child(4) { animation-delay: -600ms; }
@keyframes wave { from { transform: scaleY(.25); } to { transform: scaleY(1); } }
.swap-enter-active { transition: opacity 200ms var(--out) 60ms, transform 260ms var(--out) 60ms, filter 200ms var(--out) 60ms; }
.swap-leave-active { transition: opacity 120ms var(--out), transform 120ms var(--out), filter 120ms var(--out); }
.swap-enter-from { opacity: 0; transform: translateY(5px) scale(.96); filter: blur(3px); }
.swap-leave-to { opacity: 0; transform: translateY(-5px) scale(.96); filter: blur(3px); }

/* 刘海下面的歌词“下巴” */
.cap-chin {
  position: absolute; left: 14px; right: 14px; top: calc(var(--cap-height) - 6px); height: var(--chin);
  overflow: hidden; text-align: center; font-size: .75rem; font-weight: 600; line-height: var(--chin); color: var(--ink); opacity: .88;
}
.cap-chin-text { position: absolute; inset: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.lyric-enter-active { transition: opacity 260ms var(--out), transform 320ms var(--out), filter 260ms var(--out); }
.lyric-leave-active { transition: opacity 160ms var(--out), transform 160ms var(--out), filter 160ms var(--out); }
.lyric-enter-from { opacity: 0; transform: translateY(8px); filter: blur(2px); }
.lyric-leave-to { opacity: 0; transform: translateY(-8px); filter: blur(2px); }

/* ---------- 面板 ---------- */
.island-panel {
  position: absolute; top: 0; left: 50%;
  box-sizing: border-box; width: var(--panel-width); height: var(--panel-height);
  padding: var(--panel-top) 16px 14px;
  opacity: 0; filter: blur(8px); transform: translateX(-50%) translateY(-6px);
  transition: opacity 120ms var(--out), filter 120ms var(--out), transform 140ms var(--out);
  pointer-events: none;
}
.is-open .island-panel {
  opacity: 1; filter: none; transform: translateX(-50%); pointer-events: auto;
  transition: opacity 260ms var(--out) 130ms, filter 300ms var(--out) 130ms, transform 380ms var(--out) 110ms;
}
.head-actions { display: flex; align-items: center; gap: 2px; }
.panel-head { display: flex; align-items: center; justify-content: space-between; height: 28px; margin-bottom: 8px; }
.kicker { display: inline-flex; align-items: center; gap: 6px; font-size: .75rem; font-weight: 600; letter-spacing: .02em; color: var(--muted); }
.kicker svg { color: var(--tone); }
.ghost-btn {
  display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 50%;
  background: transparent; color: var(--muted); transition: background 160ms, color 160ms, transform 160ms var(--out);
}
.panel-body { position: relative; height: var(--body-height); transition: height var(--morph-open) var(--spring); }
.isl-card { position: absolute; inset: 0; display: flex; gap: 14px; align-items: center; }
.isl-card-enter-active { transition: opacity 280ms var(--out) 60ms, transform 340ms var(--out) 60ms, filter 280ms var(--out) 60ms; }
.isl-card-leave-active { transition: opacity 130ms var(--out), transform 130ms var(--out), filter 130ms var(--out); pointer-events: none; }
.isl-card-enter-from { opacity: 0; transform: translateY(10px) scale(.97); filter: blur(4px); }
.isl-card-leave-to { opacity: 0; transform: translateY(-8px) scale(.97); filter: blur(4px); }

/* 按钮 */
.round {
  display: grid; place-items: center; flex: none; width: 38px; height: 38px; padding: 0; border: 0; border-radius: 50%;
  background: var(--faint); color: var(--ink); transition: transform 160ms var(--out), background 160ms, opacity 160ms;
}
.round.is-main { width: 46px; height: 46px; background: var(--main-bg); color: var(--main-ink); }
.round.is-quiet { background: transparent; color: var(--muted); }
.pill {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 34px; padding: 0 16px; border: 0; border-radius: 17px;
  background: var(--faint); color: var(--ink); font-size: .8125rem; font-weight: 600; white-space: nowrap;
  transition: transform 160ms var(--out), background 160ms, opacity 160ms;
}
.pill.is-main { background: var(--main-bg); color: var(--main-ink); }
.island-panel button:active:not(:disabled) { transform: scale(.93); }
.island-panel button:disabled { opacity: .5; }
.island-panel button:focus-visible { outline: 2px solid var(--tone); outline-offset: 2px; }
@media (hover: hover) and (pointer: fine) {
  .round:hover:not(:disabled):not(.is-main), .ghost-btn:hover:not(:disabled), .pill:hover:not(:disabled):not(.is-main) { background: var(--hover); color: var(--ink); }
  .round.is-main:hover:not(:disabled), .pill.is-main:hover:not(:disabled) { transform: scale(1.05); }
}

/* 音乐 */
.music-cover {
  display: grid; place-items: center; flex: none; width: 92px; height: 92px; overflow: hidden; border-radius: 18px; color: rgba(255, 255, 255, .85);
  background: linear-gradient(145deg, #174d80, #9054ae 70%, #de4b8d); box-shadow: 0 8px 22px rgba(0, 0, 0, .45);
}
.music-cover img { width: 100%; height: 100%; object-fit: cover; }
.music-main { flex: 1; min-width: 0; display: grid; gap: 4px; align-content: center; }
.music-title { display: grid; line-height: 1.3; }
.music-title strong { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: .9375rem; font-weight: 600; }
.music-title span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: .8125rem; color: var(--muted); }
.seek { position: relative; height: 14px; display: flex; align-items: center; touch-action: none; }
.seek::before { content: ''; position: absolute; left: 0; right: 0; height: 4px; border-radius: 2px; background: var(--faint); transition: height 160ms var(--out); }
.seek-fill { position: absolute; left: 0; width: 100%; height: 4px; border-radius: 2px; background: var(--ink); transform-origin: left center; transition: transform 250ms linear, height 160ms var(--out); }
.seek.is-dragging .seek-fill { transition: none; }
.seek-knob { position: absolute; width: 10px; height: 10px; margin-left: -5px; border-radius: 50%; background: var(--ink); transform: scale(0); transition: transform 160ms var(--out); }
.seek.is-seekable { cursor: pointer; }
.seek.is-seekable:hover::before, .seek.is-seekable:hover .seek-fill, .seek.is-dragging::before, .seek.is-dragging .seek-fill { height: 6px; }
.seek.is-seekable:hover .seek-knob, .seek.is-dragging .seek-knob { transform: scale(1); }
.seek-times { display: flex; justify-content: space-between; margin-top: -2px; font-size: .6875rem; color: var(--muted); font-variant-numeric: tabular-nums; }
.transport { display: flex; align-items: center; justify-content: space-between; margin-top: 2px; }

/* 音乐卡片 + 下面的歌词行 */
.isl-card.is-music { flex-direction: column; align-items: stretch; justify-content: flex-start; gap: 0; }
.music-row { display: flex; gap: 14px; align-items: center; height: 112px; flex: none; }
.music-lyric { position: relative; height: 30px; flex: none; overflow: hidden; }
.music-lyric p {
  position: absolute; inset: 0; margin: 0; display: flex; align-items: center; justify-content: center; gap: 8px;
  overflow: hidden; white-space: nowrap; font-size: .8125rem;
}
.music-lyric strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; font-weight: 600; color: var(--ink); }
.music-lyric span { flex: none; max-width: 45%; overflow: hidden; text-overflow: ellipsis; font-size: .75rem; color: var(--muted); }

/* 通用任务卡 */
.badge {
  display: grid; place-items: center; flex: none; width: 60px; height: 60px; border-radius: 20px; align-self: flex-start; margin-top: 6px;
  color: var(--tone); background: color-mix(in srgb, var(--tone) 18%, transparent);
}
.badge.has-count { position: relative; }
.badge-count {
  position: absolute; top: -5px; right: -5px; min-width: 20px; height: 20px; padding: 0 6px; box-sizing: border-box; border-radius: 10px;
  background: #ff3b30; color: #fff; font-size: .6875rem; font-weight: 700; line-height: 20px; text-align: center;
  box-shadow: 0 0 0 2px var(--surface); font-variant-numeric: tabular-nums;
}
.badge.is-idle { color: var(--muted); background: var(--faint); }
.task-main { flex: 1; min-width: 0; display: grid; gap: 4px; align-content: center; height: 100%; }
.task-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.job-title { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: .9375rem; font-weight: 600; }
.task-percent { font-size: .8125rem; font-weight: 600; color: var(--tone); font-variant-numeric: tabular-nums; }
.job-detail { margin: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: .8125rem; color: var(--muted); }
.job-detail.is-wrap { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.bar { position: relative; height: 6px; overflow: hidden; border-radius: 3px; background: var(--faint); }
.bar span { display: block; width: 100%; height: 100%; border-radius: 3px; background: var(--tone); transform-origin: left center; transition: transform 420ms cubic-bezier(.3, .7, .3, 1); }
.bar.is-indeterminate span { width: 40%; transform: none; animation: bar-slide 1.15s var(--smooth) infinite; }
@keyframes bar-slide { from { margin-left: -40%; } to { margin-left: 100%; } }
.pills { display: flex; gap: 8px; margin-top: 4px; }

/* 空闲时的快捷菜单 */
.isl-card.is-dock, .isl-card-more { flex-direction: column; align-items: stretch; justify-content: flex-start; gap: 4px; }
.more-row { display: flex; justify-content: center; gap: 10px; height: 22px; }
.text-btn {
  display: inline-flex; align-items: center; gap: 4px; padding: 0 10px; border: 0; border-radius: 11px; background: var(--faint);
  color: var(--muted); font-size: .6875rem; font-weight: 600; transition: background 160ms, color 160ms, transform 160ms var(--out);
}
.text-btn.is-danger { color: var(--danger-ink); }
@media (hover: hover) and (pointer: fine) { .text-btn:hover:not(:disabled) { background: var(--hover); color: var(--ink); } }

/* 更多 */

/* 拖入文件 */
.isl-drop { flex-direction: column; align-items: stretch; justify-content: center; gap: 8px; }
.drop-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; height: 80px; }
.drop-target {
  display: grid; align-content: center; justify-items: center; gap: 2px; min-width: 0; padding: 0 8px;
  border: 1.5px dashed color-mix(in srgb, var(--tone) 55%, transparent); border-radius: 22px; color: var(--tone);
  background: color-mix(in srgb, var(--tone) 9%, transparent);
  transition: transform 220ms var(--spring), background 160ms, border-color 160ms, opacity 160ms;
}
.drop-target strong { margin-top: 4px; color: var(--ink); font-size: .875rem; font-weight: 600; }
.drop-target small { color: var(--muted); font-size: .6875rem; }
.drop-target.is-hover { transform: scale(1.05); border-style: solid; border-color: var(--tone); background: color-mix(in srgb, var(--tone) 26%, transparent); }
.drop-target[aria-disabled='true'] { cursor: default; }
.is-busy .drop-target:not(.is-active) { opacity: .35; }
.drop-caption { margin: 0; height: 18px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; text-align: center; font-size: .75rem; color: var(--muted); }
.drop-caption.is-error { color: var(--danger-ink); }
.drop-done { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; text-align: center; padding: 0 8px; }
.drop-done strong { font-size: .875rem; font-weight: 600; line-height: 1.4; }
.drop-done-icon { display: grid; place-items: center; width: 44px; height: 44px; border-radius: 50%; color: #8fd14f; background: color-mix(in srgb, #8fd14f 20%, transparent); animation: pop 360ms var(--spring); }
@keyframes pop { from { transform: scale(.4); opacity: 0; } to { transform: scale(1); opacity: 1; } }

/* 速记 */
.isl-capture { flex-direction: column; align-items: stretch; justify-content: flex-start; gap: 8px; }
.capture-top { display: flex; align-items: center; justify-content: space-between; height: 24px; }
.capture-modes { display: inline-flex; padding: 2px; border-radius: 12px; background: var(--faint); }
.capture-modes button { height: 20px; padding: 0 12px; border: 0; border-radius: 10px; background: transparent; color: var(--muted); font-size: .75rem; font-weight: 600; transition: background 160ms, color 160ms; }
.capture-modes button.is-active { background: var(--main-bg); color: var(--main-ink); }
.capture-keys { font-size: .6875rem; color: var(--muted); }
.capture-input {
  box-sizing: border-box; width: 100%; height: 38px; padding: 0 14px; border: 1px solid var(--input-border); border-radius: 19px;
  background: var(--input-bg); color: var(--ink); font: inherit; font-size: .875rem; outline: none; user-select: text;
  transition: border-color 160ms, background 160ms;
}
.capture-input::placeholder { color: var(--placeholder); }
.capture-input:focus { border-color: #ff6b35; background: var(--input-focus-bg); }
.capture-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; height: 34px; }
.capture-tokens { display: flex; flex-wrap: nowrap; gap: 6px; min-width: 0; margin: 0; overflow: hidden; }
.capture-tokens span { flex: none; padding: 2px 8px; border-radius: 9px; background: color-mix(in srgb, #ff6b35 22%, transparent); color: var(--token-ink); font-size: .6875rem; font-weight: 600; white-space: nowrap; }
.capture-tokens.is-hint { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: .6875rem; color: var(--muted); }
.capture-error { margin: 0; font-size: .75rem; color: var(--danger-ink); }
.capture-done { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; text-align: center; }
.capture-done strong { font-size: .875rem; font-weight: 600; }
.job-cover { flex: none; width: 60px; height: 60px; margin-top: 6px; align-self: flex-start; border-radius: 16px; object-fit: cover; background: var(--faint); }
.island-error.is-ok { color: var(--ok-ink); }

/* 其他活动 */
.chips { display: flex; align-items: center; gap: 8px; height: 36px; margin-top: 8px; }
.chip { position: relative; display: grid; place-items: center; flex: none; width: 36px; height: 36px; padding: 0; border: 0; border-radius: 50%; background: color-mix(in srgb, var(--tone) 14%, transparent); color: var(--tone); transition: transform 200ms var(--out), background 200ms; }
.chip-icon { position: absolute; }
.chip-more { font-size: .75rem; font-weight: 600; color: var(--muted); }
.chip-enter-active, .chip-leave-active { transition: opacity 220ms var(--out), transform 260ms var(--spring); }
.chip-enter-from, .chip-leave-to { opacity: 0; transform: scale(.4); }
.island-error { position: absolute; left: 16px; right: 16px; bottom: 4px; font-size: .75rem; color: var(--danger-ink); text-align: center; }

@media (prefers-reduced-motion: reduce) {
  .island-shape, .island-shape.is-open, .island-panel, .is-open .island-panel, .island-compact, .is-open > .island-compact,
  .lyric-enter-active, .lyric-leave-active, .isl-card-enter-active, .isl-card-leave-active, .swap-enter-active, .swap-leave-active, .chip-enter-active, .chip-leave-active,
  .seek-fill, .bar span, .round, .pill, .drop-target { transition: none; }
  .drop-done-icon { animation: none; }
  .wave.is-playing i, .cap-dot { animation: none; }
  .bar.is-indeterminate span { animation-duration: 3s; }
  .isl-card-enter-from, .isl-card-leave-to, .swap-enter-from, .swap-leave-to { transform: none; filter: none; }
  .island-panel { filter: none; }
}
</style>
