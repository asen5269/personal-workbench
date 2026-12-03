<script setup>
// 桌宠窗口：260×270 的透明窗口，桌宠站在底部正中，上方给气泡留位置。
// 平时在可用区域底边（任务栏 / Dock 上方）待机、走动、犯困睡觉；能拖起来再松手掉回地面；
// 主窗口发来的提醒和任务完成消息以气泡显示，点气泡回到主窗口对应的页面；右键是系统菜单。
// 和灵动岛一样，把文件拖到桌宠身上会在它头顶展开“资料库 / 回收站”两个落点。
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { IconFolder, IconTrash, IconPhotoScan, IconSparkles } from '@tabler/icons-vue'
import {
  PET_SPEEDS, assetBox, chooseNext, displayHeight, clampSize, fall, floorY, pickAsset, resolveMode, shouldFlip, stepToward, walkRange,
} from '../utils/pet-brain.js'

// 窗口大小要和 src-tauri/src/pet.rs 的 WINDOW 一致：最高 340 的桌宠 + 头顶气泡
const W = 360, H = 440, TICK = 50
const IS_MAC = /Mac/i.test(navigator.platform || navigator.userAgent)
const bridge = window.__TAURI__
const invoke = (command, args) => bridge ? bridge.core.invoke(command, args) : Promise.reject(new Error('不在桌面端'))

const settings = reactive({ enabled: false, size: 96, walk: true, speed: 'normal', facing: 'right', assets: 0, theme: 'light' })
const slots = ref({})
const naturals = reactive({})
const area = ref(null)
const now = ref(Date.now())
const plan = reactive({ mode: 'idle', until: 0, target: null })
const heading = ref('right')
const dragging = ref(false), falling = ref(false), manualSleep = ref(false), happyUntil = ref(0), hovered = ref(false), menuOpen = ref(false)
const bubbles = ref([])
const bubbleEl = ref(null)
const drop = ref(null)
const dropEl = ref(null)
let dropTimer, leaveTimer, dropWatchdog
const pos = { x: 0, y: 0 }
let velocity = 0, lastInteraction = Date.now(), lastFrame = null, sentPos = '', sentHit = '', press = null
let timer, screenTimer, bubbleTimer, raf
const cleanup = []

const mode = computed(() => resolveMode({
  base: plan.mode, dragging: dragging.value, falling: falling.value, happy: happyUntil.value > now.value,
  manualSleep: manualSleep.value, hovered: hovered.value || !!drop.value || menuOpen.value,
}))
const asset = computed(() => pickAsset(slots.value, mode.value))
const box = computed(() => {
  const item = asset.value
  if (!item) { const h = clampSize(settings.size); return { width: Math.round(h * 1.15), height: h } }
  // 显示高度按待机素材算，所有动作同一个高度
  const idle = pickAsset(slots.value, 'idle')
  const height = idle ? displayHeight(naturals[idle.url], idle.frames, settings.size) : clampSize(settings.size)
  return assetBox(naturals[item.url], item.frames, settings.size, height)
})
const flipped = computed(() => shouldFlip(asset.value ? settings.facing : 'right', heading.value))
const range = () => area.value ? walkRange(area.value, W, box.value.width) : [pos.x, pos.x]
const floor = () => area.value ? floorY(area.value, H) : pos.y
const bubble = computed(() => bubbles.value[0])

const spriteStyle = computed(() => {
  const item = asset.value, { width, height } = box.value
  if (!item || item.frames <= 1) return { width: width + 'px', height: height + 'px' }
  return {
    width: width + 'px', height: height + 'px',
    backgroundImage: `url("${item.url}")`, backgroundSize: `${width * item.frames}px ${height}px`,
    '--sheet': `-${width * item.frames}px`, animation: `pet-sprite ${item.frames / item.fps}s steps(${item.frames}) infinite`,
  }
})

// 窗口坐标对齐到物理像素（Retina 上是半个逻辑像素），比取整到逻辑像素步子更均匀
const snap = v => { const r = window.devicePixelRatio || 1; return Math.round(v * r) / r }
function move() {
  const x = snap(pos.x), y = snap(pos.y), key = x + ',' + y
  if (key === sentPos) return
  sentPos = key
  invoke('pet_move', { x, y }).catch(() => {})
}

function sendHit() {
  const { width, height } = box.value
  // 按住拖动、或者正把文件拖过来时，整个窗口都接收鼠标（文件要能拖到头顶的落点上）
  const whole = press || drop.value?.phase === 'hover'
  const rects = whole ? [[0, 0, W, H]] : [[(W - width) / 2, H - height, width, height]]
  for (const el of whole ? [] : [bubbleEl.value, dropEl.value]) {
    if (!el) continue
    const r = el.getBoundingClientRect()
    rects.push([r.left, r.top, r.width, r.height])
  }
  const key = JSON.stringify(rects.map(r => r.map(Math.round)))
  if (key === sentHit) return
  sentHit = key
  invoke('pet_hit', { rects: rects.map(r => r.map(Math.round)) }).catch(() => {})
}

async function readScreen({ adopt = false } = {}) {
  try {
    const screen = await invoke('pet_screen')
    area.value = screen.area
    if (adopt) { pos.x = screen.x; pos.y = screen.y; sentPos = snap(pos.x) + ',' + snap(pos.y) }
    const [min, max] = range()
    if (!dragging.value && (pos.x < min || pos.x > max)) { pos.x = Math.min(max, Math.max(min, pos.x)); move() }
    // 不在地面上（刚拖完、屏幕或任务栏变了）就掉下去
    if (!dragging.value && !falling.value && Math.abs(pos.y - floor()) > 1) { falling.value = true; velocity = 0 }
  } catch {}
}

function rest(ms) { Object.assign(plan, { mode: 'idle', until: Date.now() + ms, target: null }) }

// 走路和下落跟着屏幕刷新逐帧移动窗口；其余判断（换动作、碰撞区域）仍由 50ms 的 tick 做
function frame(stamp) {
  raf = requestAnimationFrame(frame)
  const dt = Math.min(100, stamp - (lastFrame ?? stamp))
  lastFrame = stamp
  if (!dt || !area.value || !settings.enabled || dragging.value) return
  if (falling.value) {
    const result = fall(pos.y, velocity, floor(), dt)
    pos.y = result.y; velocity = result.velocity; move()
    if (result.landed) { falling.value = false; rest(2500) }
    return
  }
  if (mode.value === 'walk') {
    const result = stepToward(pos.x, plan.target, PET_SPEEDS[settings.speed] || PET_SPEEDS.normal, dt)
    pos.x = result.x; move()
    if (result.arrived) rest(3000 + Math.random() * 3000)
  }
}

function tick() {
  now.value = Date.now()
  sendHit()
  if (!area.value || !settings.enabled || dragging.value || falling.value || mode.value === 'walk') return
  const t = now.value
  if (plan.mode === 'walk' && !settings.walk) rest(3000)
  if (plan.mode !== 'walk' && t >= plan.until && !manualSleep.value && mode.value !== 'happy') {
    const next = chooseNext({ walk: settings.walk, quietFor: t - lastInteraction, x: pos.x, range: range() })
    Object.assign(plan, { mode: next.mode, until: t + next.duration, target: next.target ?? null })
    if (next.mode === 'walk') heading.value = next.target < pos.x ? 'left' : 'right'
  }
}

function wake() {
  lastInteraction = Date.now()
  manualSleep.value = false
  if (plan.mode === 'sleep') rest(4000)
}
function cheer(ms = 1400) { happyUntil.value = Date.now() + ms }

function onPointerDown(event) {
  // macOS 上 Ctrl+点击（以及部分触控板双指点按）是“右键”，但按下事件报的是左键，不能当成拎起来；Windows 上 Ctrl+左键就是左键
  if (event.button !== 0 || (IS_MAC && event.ctrlKey)) return
  event.currentTarget.setPointerCapture(event.pointerId)
  press = { sx: event.screenX, sy: event.screenY, wx: pos.x, wy: pos.y, moved: false }
  sendHit()
}
function onPointerMove(event) {
  if (!press) return
  // 松手事件被别处吞掉了（比如右键菜单），移动时发现已经没有按键按着，就当已经松手
  if (event.buttons === 0) { onPointerUp(); return }
  const dx = event.screenX - press.sx, dy = event.screenY - press.sy
  if (!press.moved && Math.hypot(dx, dy) < 4) return
  if (!press.moved) { press.moved = true; dragging.value = true; falling.value = false; wake() }
  heading.value = dx < 0 ? 'left' : dx > 0 ? 'right' : heading.value
  pos.x = press.wx + dx; pos.y = press.wy + dy; move()
}
async function onPointerUp() {
  if (!press) return
  const moved = press.moved
  press = null
  if (!moved) { wake(); cheer(); return }
  dragging.value = false
  velocity = 0
  await readScreen()
  falling.value = Math.abs(pos.y - floor()) > 1
}
// 窗口失去焦点（点了桌面或别的应用）时还没收到松手，也按松手处理，免得桌宠挂在半空
function onBlur() { if (press) onPointerUp() }

function onMenu() {
  // 系统菜单会吞掉这次的松手事件：弹菜单前先把按下 / 拖动的状态收掉，否则整个窗口一直接管鼠标，
  // 关菜单后鼠标划过就会把桌宠拎走、挂在半空
  if (press) {
    const moved = press.moved
    press = null
    if (moved) { dragging.value = false; velocity = 0; readScreen() }
    sendHit()
  }
  // 菜单开着时原地站住；系统菜单是同步弹出的（macOS / Windows 都是），pet_menu 返回就说明菜单关了
  menuOpen.value = true
  invoke('pet_menu', { sleeping: mode.value === 'sleep' }).catch(() => {}).finally(() => { menuOpen.value = false })
}

function showNext() {
  clearTimeout(bubbleTimer)
  if (!bubbles.value.length) return
  bubbleTimer = setTimeout(() => { bubbles.value = bubbles.value.slice(1); showNext() }, 9000)
}
function dismiss() { bubbles.value = bubbles.value.slice(1); showNext() }
function openBubble() {
  const item = bubble.value
  if (!item) return
  invoke('pet_action', { bubble: item.id }).catch(() => {})
  dismiss()
}
function onBubble(item) {
  if (!item?.id) return
  const idle = !bubbles.value.length
  bubbles.value = [...bubbles.value.filter(b => b.id !== item.id), item].slice(-3)
  wake()
  if (plan.mode === 'walk') rest(6000)
  if (item.mood === 'happy') cheer(2200)
  if (idle) showNext()
}

// ---------- 拖入文件 ----------
// Rust 把拖放事件转成 pet-drag：enter / over / drop / leave，位置是页面里的 CSS 像素。
// 直接放到落点上就执行；放在桌宠身上则先收下，再点落点选择去处。
const BASE_DROP_TARGETS = [
  { id: 'library', title: '资料库', hint: '存一份副本', icon: IconFolder },
  { id: 'trash', title: '回收站', hint: '可在系统里还原', icon: IconTrash },
]
const IMAGE_FILE = /\.(png|jpe?g|webp|gif|bmp|avif)$/i
const IMAGE_DROP_TARGETS = [
  { id: 'reverse', title: '反推提示词', hint: '看图写提示词', icon: IconPhotoScan },
  { id: 'generate', title: '去生图', hint: '作为参考图', icon: IconSparkles },
]
const dropTargets = computed(() => {
  const paths = drop.value?.paths || []
  return paths.length >= 1 && paths.every(p => IMAGE_FILE.test(p)) ? [...IMAGE_DROP_TARGETS, ...BASE_DROP_TARGETS] : BASE_DROP_TARGETS
})
const fileName = path => String(path).split(/[\\/]/).pop()
const hoverLabels = { trash: '移到回收站', library: '存进资料库', reverse: '反推提示词', generate: '去生图' }
const busyLabels = { trash: '正在移到回收站…', library: '正在保存到资料库…', reverse: '正在打开反推提示词…', generate: '正在打开图片生成…' }
const dropCaption = computed(() => {
  const d = drop.value
  if (!d) return ''
  const paths = d.paths || []
  const summary = paths.length > 1 ? `${fileName(paths[0])} 等 ${paths.length} 个` : fileName(paths[0] || '')
  if (d.phase === 'hover') return d.hover ? `松手${hoverLabels[d.hover] || '处理'}` : '拖到上面选一个去处'
  if (d.phase === 'staged') return `收到 ${summary}，点一个去处`
  if (d.phase === 'busy') return busyLabels[d.hover] || '正在处理…'
  return d.message
})

function dropAt(position) {
  if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y) || !dropEl.value) return ''
  for (const element of dropEl.value.querySelectorAll('[data-drop]')) {
    const box = element.getBoundingClientRect()
    if (position.x >= box.left && position.x <= box.right && position.y >= box.top && position.y <= box.bottom) return element.dataset.drop
  }
  return ''
}
function finishDrop() {
  clearTimeout(dropTimer); clearTimeout(leaveTimer); clearTimeout(dropWatchdog)
  drop.value = null
}
// 拖动中系统会不断发 over；很久没有事件说明拖动取消了（或事件丢了），别一直停在拖入状态
const armWatchdog = () => { clearTimeout(dropWatchdog); dropWatchdog = setTimeout(() => { if (drop.value?.phase === 'hover') finishDrop() }, 6000) }

function onDrag({ phase, paths, position }) {
  if (!settings.enabled || ['busy'].includes(drop.value?.phase)) return
  if (phase !== 'leave') clearTimeout(leaveTimer)
  if (phase === 'enter') {
    clearTimeout(dropTimer)
    drop.value = { phase: 'hover', paths: paths?.length ? paths : drop.value?.paths || [], hover: '', message: '' }
    wake(); armWatchdog()
  } else if (phase === 'over') {
    if (drop.value?.phase === 'hover') { drop.value.hover = dropAt(position); armWatchdog() }
  } else if (phase === 'drop') {
    clearTimeout(dropWatchdog)
    const target = dropAt(position)
    drop.value = { phase: 'staged', paths: paths?.length ? paths : drop.value?.paths || [], hover: '', message: '' }
    dropTimer = setTimeout(finishDrop, 25000)
    if (target) runDrop(target)
  } else if (phase === 'leave' && drop.value?.phase === 'hover') {
    // 窗口接管鼠标的瞬间系统可能先发 leave 再发 enter：稍等一下再收起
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
      message = saved ? `已存进资料库 ${saved} 个${bad.length ? `，${bad.length} 个失败` : ''}` : `保存失败：${bad[0]?.error || '未知原因'}`
    } else if (target === 'reverse' || target === 'generate') {
      const paths = target === 'reverse' ? d.paths.slice(0, 1) : d.paths.slice(0, 5)
      const response = await fetch('/api/images/drop-stage', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Workbench-Drop': '1' },
        body: JSON.stringify({ paths }),
      })
      const staged = await response.json().catch(() => ({}))
      if (!response.ok || !staged.id) throw Error(staged.error || '读取图片失败')
      await invoke('pet_action', { bubble: `drop-image:${target}:${staged.id}` })
      message = target === 'reverse' ? '已填入反推提示词' : `已带入图片生成（${staged.count} 张）`
    } else {
      const data = await invoke('pet_trash', { paths: d.paths })
      failed = !data.trashed
      message = data.trashed ? `已移到回收站 ${data.trashed} 个${data.failed.length ? `，${data.failed.length} 个失败` : ''}` : `移动失败：${data.failed[0]?.error || '未知原因'}`
    }
  } catch (e) {
    failed = true
    message = String(e?.message || e || '操作失败').slice(0, 60)
  }
  drop.value = { ...drop.value, phase: failed ? 'error' : 'done', message }
  if (!failed) cheer(1800)
  dropTimer = setTimeout(finishDrop, 500)
}

async function loadAssets() {
  try {
    const response = await fetch('/api/pet')
    if (!response.ok) return
    const manifest = await response.json()
    slots.value = manifest.slots || {}
    for (const item of Object.values(slots.value)) {
      if (naturals[item.url]) continue
      const image = new Image()
      image.onload = () => { naturals[item.url] = { width: image.naturalWidth, height: image.naturalHeight } }
      image.src = item.url
    }
  } catch {}
}

function apply(state) {
  if (!state || typeof state !== 'object') return
  const assets = settings.assets
  Object.assign(settings, {
    enabled: state.enabled === true, size: clampSize(state.size), walk: state.walk !== false,
    speed: PET_SPEEDS[state.speed] ? state.speed : 'normal', facing: state.facing === 'left' ? 'left' : 'right',
    assets: Number(state.assets) || 0, theme: state.theme === 'dark' ? 'dark' : 'light',
  })
  if (settings.assets !== assets) loadAssets()
  if (settings.enabled) readScreen()
}

onMounted(async () => {
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', onPointerUp)
  window.addEventListener('blur', onBlur)
  if (!bridge) return
  cleanup.push(await bridge.event.listen('pet-state', ({ payload }) => apply(payload)))
  cleanup.push(await bridge.event.listen('pet-bubble', ({ payload }) => onBubble(payload)))
  cleanup.push(await bridge.event.listen('pet-drag', ({ payload }) => onDrag(payload || {})))
  cleanup.push(await bridge.event.listen('pet-hover', ({ payload }) => { hovered.value = payload === true }))
  cleanup.push(await bridge.event.listen('pet-command', ({ payload }) => {
    if (payload === 'sleep') { manualSleep.value = true; Object.assign(plan, { mode: 'sleep', until: Infinity, target: null }) }
    if (payload === 'wake') { wake(); cheer() }
    if (payload === 'floor') readScreen()
  }))
  await loadAssets()
  await readScreen({ adopt: true })
  apply(await invoke('pet_ready').catch(() => null))
  rest(2000)
  timer = setInterval(tick, TICK)
  raf = requestAnimationFrame(frame)
  screenTimer = setInterval(() => { if (settings.enabled && !dragging.value) readScreen() }, 10000)
})
onUnmounted(() => {
  clearInterval(timer); clearInterval(screenTimer); clearTimeout(bubbleTimer); cancelAnimationFrame(raf); finishDrop()
  window.removeEventListener('pointerup', onPointerUp)
  window.removeEventListener('pointercancel', onPointerUp)
  window.removeEventListener('blur', onBlur)
  cleanup.forEach(unlisten => unlisten())
})
watch(() => bubbles.value.length, () => requestAnimationFrame(sendHit))
</script>

<template>
  <div class="desktop-pet" :class="'theme-' + settings.theme">
    <Transition name="pet-bubble">
      <div v-if="bubble && !drop" ref="bubbleEl" :key="bubble.id" class="pet-bubble" :class="'mood-' + bubble.mood"
        :style="{ bottom: box.height + 10 + 'px' }" role="button" tabindex="-1" @click="openBubble">
        <strong>{{ bubble.title }}</strong>
        <span v-if="bubble.body">{{ bubble.body }}</span>
        <button type="button" class="pet-close pet-bubble-close" aria-label="关闭" @click.stop="dismiss"><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 2.5l5 5M7.5 2.5l-5 5" /></svg></button>
        <i v-if="bubbles.length > 1" class="pet-bubble-more">+{{ bubbles.length - 1 }}</i>
      </div>
    </Transition>

    <Transition name="pet-bubble">
      <div v-if="drop" ref="dropEl" class="pet-drop" :class="'is-' + drop.phase" :style="{ bottom: box.height + 8 + 'px' }">
        <div class="pet-drop-grid">
          <button v-for="target in dropTargets" :key="target.id" type="button" class="pet-drop-target" :data-drop="target.id"
            :class="{ 'is-hover': drop.hover === target.id, 'is-active': drop.phase === 'busy' && drop.hover === target.id }"
            :aria-disabled="!['staged', 'error'].includes(drop.phase)" @click="runDrop(target.id)">
            <span class="pet-drop-icon"><component :is="target.icon" :size="19" stroke-width="2" /></span>
            <strong>{{ target.title }}</strong>
            <small>{{ target.hint }}</small>
          </button>
        </div>
        <div class="pet-drop-footer">
          <p class="pet-drop-caption" :class="{ 'is-error': drop.phase === 'error' }" role="status">{{ dropCaption }}</p>
          <button v-if="drop.phase !== 'hover' && drop.phase !== 'busy'" type="button" class="pet-close pet-drop-close" aria-label="关闭" @click="finishDrop">
            <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 2.5l5 5M7.5 2.5l-5 5" /></svg>
          </button>
        </div>
      </div>
    </Transition>

    <div class="pet-body" :class="'mode-' + mode" :style="{ width: box.width + 'px', height: box.height + 'px' }"
      @pointerdown="onPointerDown" @pointermove="onPointerMove" @contextmenu.prevent="onMenu">
      <div class="pet-flip" :class="{ flipped }">
      <template v-if="asset">
        <img v-if="asset.frames <= 1" :src="asset.url" alt="" draggable="false" :style="{ width: box.width + 'px', height: box.height + 'px' }" />
        <div v-else class="pet-sprite" :style="spriteStyle" />
      </template>
      <svg v-else class="pet-default" viewBox="0 0 115 100" aria-hidden="true">
        <g class="pd-shadow"><ellipse cx="57" cy="95" rx="34" ry="4" /></g>
        <g class="pd-figure">
          <path class="pd-tail" d="M88 74 q20 -4 16 -26" />
          <path class="pd-ear" d="M28 38 L32 12 L50 30 Z" />
          <path class="pd-ear" d="M86 38 L82 12 L64 30 Z" />
          <path class="pd-ear-in" d="M33 32 L35 19 L44 29 Z" />
          <path class="pd-ear-in" d="M81 32 L79 19 L70 29 Z" />
          <rect class="pd-main" x="18" y="24" width="78" height="68" rx="34" />
          <g class="pd-feet"><ellipse cx="40" cy="91" rx="9" ry="5" /><ellipse cx="74" cy="91" rx="9" ry="5" /></g>
          <g class="pd-eyes pd-eyes-open"><ellipse cx="44" cy="56" rx="4.2" ry="5.4" /><ellipse cx="70" cy="56" rx="4.2" ry="5.4" /><circle cx="45.4" cy="54" r="1.5" class="pd-glint" /><circle cx="71.4" cy="54" r="1.5" class="pd-glint" /></g>
          <g class="pd-eyes pd-eyes-closed"><path d="M39 57 q5 4 10 0" /><path d="M65 57 q5 4 10 0" /></g>
          <g class="pd-eyes pd-eyes-happy"><path d="M39 58 q5 -7 10 0" /><path d="M65 58 q5 -7 10 0" /></g>
          <g class="pd-eyes pd-eyes-wide"><circle cx="44" cy="56" r="6" /><circle cx="70" cy="56" r="6" /><circle cx="44" cy="56" r="2.6" class="pd-glint" /><circle cx="70" cy="56" r="2.6" class="pd-glint" /></g>
          <ellipse class="pd-cheek" cx="35" cy="66" rx="5" ry="3" /><ellipse class="pd-cheek" cx="79" cy="66" rx="5" ry="3" />
          <path class="pd-mouth" d="M53 64 q4 4 8 0" />
        </g>
        <g class="pd-zzz"><text x="92" y="22">z</text><text x="100" y="12">z</text></g>
      </svg>
      </div>
    </div>
  </div>
</template>

<style>
html[data-pet], html[data-pet] body { background: transparent; overflow: hidden; margin: 0; user-select: none; -webkit-user-select: none; }
@keyframes pet-sprite { to { background-position: var(--sheet) 0; } }
</style>

<style scoped>
.desktop-pet { position: fixed; inset: 0; font-family: 'Manrope Variable', 'Noto Sans SC Variable', system-ui, sans-serif; }
.pet-body { position: absolute; left: 50%; bottom: 0; transform: translateX(-50%); cursor: grab; touch-action: none; }
.pet-body:active { cursor: grabbing; }
.pet-body img, .pet-sprite, .pet-default { display: block; pointer-events: none; }
.pet-flip { width: 100%; height: 100%; }
.pet-flip.flipped { transform: scaleX(-1); }
.pet-sprite { background-repeat: no-repeat; }
.pet-default { width: 100%; height: 100%; overflow: visible; }

/* 内置形象：奶白小团子 */
.pd-main { fill: #fff8ef; stroke: #3b2f2a; stroke-width: 2.4; }
.pd-ear { fill: #fff8ef; stroke: #3b2f2a; stroke-width: 2.4; stroke-linejoin: round; }
.pd-ear-in { fill: #ffc9c2; }
.pd-tail { fill: none; stroke: #3b2f2a; stroke-width: 2.4; stroke-linecap: round; transform-origin: 88px 74px; animation: pd-tail 2.4s ease-in-out infinite; }
.pd-feet ellipse { fill: #fff8ef; stroke: #3b2f2a; stroke-width: 2.2; }
.pd-eyes ellipse, .pd-eyes circle { fill: #3b2f2a; }
.pd-eyes .pd-glint { fill: #fff; }
.pd-eyes path, .pd-mouth { fill: none; stroke: #3b2f2a; stroke-width: 2.4; stroke-linecap: round; }
.pd-cheek { fill: #ffb3aa; opacity: .75; }
.pd-shadow ellipse { fill: rgba(0, 0, 0, .16); }
.pd-zzz text { font-size: 14px; font-weight: 700; fill: #6b6a8a; opacity: 0; }
.pd-figure { transform-origin: 57px 95px; }
.pd-eyes-closed, .pd-eyes-happy, .pd-eyes-wide { display: none; }

.mode-idle .pd-figure { animation: pd-breathe 3s ease-in-out infinite; }
.mode-idle .pd-eyes-open { animation: pd-blink 4.5s infinite; transform-origin: 57px 56px; }
.mode-walk .pd-figure { animation: pd-hop .5s ease-in-out infinite; }
.mode-walk .pd-feet ellipse:first-child { animation: pd-step .5s ease-in-out infinite; }
.mode-walk .pd-feet ellipse:last-child { animation: pd-step .5s ease-in-out infinite reverse; }
.mode-sleep .pd-figure { animation: pd-breathe 4.5s ease-in-out infinite; }
.mode-sleep .pd-eyes-open, .mode-happy .pd-eyes-open, .mode-drag .pd-eyes-open { display: none; }
.mode-sleep .pd-eyes-closed { display: inline; }
.mode-sleep .pd-zzz text { animation: pd-float 3s ease-in-out infinite; }
.mode-sleep .pd-zzz text + text { animation-delay: 1.5s; }
.mode-sleep .pd-tail { animation: none; }
.mode-happy .pd-eyes-happy { display: inline; }
.mode-happy .pd-figure { animation: pd-jump .7s cubic-bezier(.3, 0, .4, 1) infinite; }
.mode-drag .pd-eyes-wide { display: inline; }
.mode-drag .pd-figure { animation: pd-dangle 1s ease-in-out infinite; transform-origin: 57px 20px; }
.mode-drag .pd-shadow { display: none; }

@keyframes pd-breathe { 50% { transform: scale(1.02, .97); } }
@keyframes pd-blink { 0%, 92%, 100% { transform: scaleY(1); } 95% { transform: scaleY(.1); } }
@keyframes pd-hop { 50% { transform: translateY(-4px); } }
@keyframes pd-step { 50% { transform: translateY(-2px); } }
@keyframes pd-jump { 0%, 100% { transform: translateY(0) scale(1.05, .94); } 45% { transform: translateY(-14px) scale(.97, 1.04); } }
@keyframes pd-dangle { 0%, 100% { transform: rotate(-5deg) scale(.96, 1.06); } 50% { transform: rotate(5deg) scale(.96, 1.06); } }
@keyframes pd-tail { 50% { transform: rotate(-12deg); } }
@keyframes pd-float { 0% { opacity: 0; transform: translateY(6px); } 30% { opacity: 1; } 100% { opacity: 0; transform: translateY(-10px); } }

/* 自定义素材的通用动效：素材本身是动图时不额外加；静态图靠这些动起来一点 */
.mode-happy img, .mode-happy .pet-sprite { animation: pd-jump .7s cubic-bezier(.3, 0, .4, 1) infinite; }

.pet-bubble, .pet-drop {
  /* iOS 风格：毛玻璃材质、系统色 */
  --ios-blue: #007aff; --ios-red: #ff3b30; --ios-orange: #ff9500; --label: #1c1c1e; --label-2: rgba(60, 60, 67, .6); --fill: rgba(120, 120, 128, .16);
  --material: rgba(246, 246, 248, .82);
  position: absolute; left: 50%; transform: translateX(-50%); box-sizing: border-box; color: var(--label);
  background: var(--material); -webkit-backdrop-filter: saturate(180%) blur(24px); backdrop-filter: saturate(180%) blur(24px);
  box-shadow: 0 12px 32px rgba(0, 0, 0, .18), 0 0 0 .5px rgba(0, 0, 0, .12);
  font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', 'Noto Sans SC Variable', system-ui, sans-serif;
  -webkit-font-smoothing: antialiased;
}
.theme-dark .pet-bubble, .theme-dark .pet-drop {
  --ios-blue: #0a84ff; --ios-red: #ff453a; --ios-orange: #ff9f0a; --label: #fff; --label-2: rgba(235, 235, 245, .6); --fill: rgba(120, 120, 128, .32);
  --material: rgba(30, 30, 32, .82);
  box-shadow: 0 12px 32px rgba(0, 0, 0, .45), 0 0 0 .5px rgba(255, 255, 255, .12);
}

/* 关闭按钮：灰色小圆钮，气泡和拖放面板共用 */
.pet-close {
  display: grid; place-items: center; width: 20px; height: 20px; padding: 0; border: 0; border-radius: 50%;
  background: var(--fill); color: var(--label-2); cursor: pointer;
}
.pet-close svg { width: 8px; height: 8px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
.pet-close:hover { background: rgba(120, 120, 128, .26); color: var(--label); }
.theme-dark .pet-close:hover { background: rgba(120, 120, 128, .44); }

/* 提醒气泡 */
.pet-bubble {
  width: max-content; max-width: 236px; padding: 10px 34px 11px 14px; border-radius: 18px; cursor: pointer;
  display: flex; flex-direction: column; gap: 2px; font-size: 12px; line-height: 1.4;
}
/* 小尾巴：只露出气泡外面的半个三角，半透明底不会叠出一块深色 */
.pet-bubble::after {
  content: ''; position: absolute; left: 50%; bottom: -6px; width: 12px; height: 12px; background: var(--material);
  -webkit-backdrop-filter: saturate(180%) blur(24px); backdrop-filter: saturate(180%) blur(24px);
  transform: translateX(-50%) rotate(45deg); clip-path: polygon(100% 0, 100% 100%, 0 100%); border-bottom-right-radius: 3px;
}
.pet-bubble strong { font-size: 13.5px; font-weight: 600; letter-spacing: -.01em; }
.pet-bubble span { color: var(--label-2); display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.pet-bubble.mood-happy strong { color: var(--ios-orange); }
.pet-bubble.mood-sad strong { color: var(--ios-red); }
.pet-bubble-close { position: absolute; top: 8px; right: 8px; }
.pet-bubble-more {
  position: absolute; right: 8px; bottom: 8px; min-width: 18px; padding: 1px 5px; box-sizing: border-box; border-radius: 9px;
  background: var(--fill); color: var(--label-2); font-style: normal; font-size: 10px; font-weight: 600; line-height: 14px; text-align: center;
}

/* 拖入文件的落点面板 */
.pet-drop { width: 236px; padding: 10px 10px 8px; border-radius: 22px; }
.pet-drop-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.pet-drop-target {
  --tone: var(--ios-blue);
  display: flex; flex-direction: column; align-items: center; gap: 3px; padding: 11px 4px 9px; border: 0; border-radius: 16px;
  background: rgba(255, 255, 255, .92); box-shadow: 0 1px 2px rgba(0, 0, 0, .06);
  color: var(--label); cursor: pointer; font: inherit;
  transition: transform .25s cubic-bezier(.2, .9, .3, 1.2), background-color .2s, box-shadow .2s;
}
.pet-drop-target[data-drop='trash'] { --tone: var(--ios-red); }
.pet-drop-icon {
  display: grid; place-items: center; width: 38px; height: 38px; margin-bottom: 3px; border-radius: 50%;
  background: var(--tone); color: #fff; box-shadow: 0 2px 6px color-mix(in srgb, var(--tone) 35%, transparent);
}
.pet-drop-target strong { font-size: 13px; font-weight: 600; letter-spacing: -.01em; }
.pet-drop-target small { color: var(--label-2); font-size: 10.5px; }
.pet-drop-target.is-hover { transform: scale(1.05); background: color-mix(in srgb, var(--tone) 12%, #fff); box-shadow: 0 0 0 2px var(--tone), 0 4px 12px color-mix(in srgb, var(--tone) 25%, transparent); }
.pet-drop-target:not([aria-disabled='true']):active { transform: scale(.96); }
.pet-drop-target[aria-disabled='true'] { cursor: default; }
.pet-drop.is-busy .pet-drop-target:not(.is-active) { opacity: .35; }
.pet-drop-footer { position: relative; display: flex; align-items: center; justify-content: center; height: 22px; margin-top: 6px; padding: 0 24px; }
.pet-drop-caption { margin: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 11.5px; color: var(--label-2); }
.pet-drop-caption.is-error { color: var(--ios-red); }
.pet-drop-close { position: absolute; right: 0; top: 50%; transform: translateY(-50%); }
.theme-dark .pet-drop-target { background: rgba(58, 58, 60, .72); box-shadow: none; }
.theme-dark .pet-drop-target.is-hover { background: color-mix(in srgb, var(--tone) 22%, rgb(44, 44, 46)); }
@media (prefers-reduced-motion: reduce) { .pet-drop-target { transition: none; } }
.pet-bubble-enter-active, .pet-bubble-leave-active { transition: opacity .2s, transform .2s; }
.pet-bubble-enter-from, .pet-bubble-leave-to { opacity: 0; transform: translateX(-50%) translateY(6px) scale(.96); }
</style>
