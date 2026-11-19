<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import IslandGlyph from './IslandGlyph.vue'

// 像 macOS Dock 的快捷菜单：鼠标靠近的图标会放大，两边的邻居跟着按距离放大，其余图标被挤开；
// 放大和还原用逐帧插值，所以鼠标移动、离开时都是顺滑的；点击时图标弹跳几下。
// items: [{ id, label, color }]（见 state/island-dock.js）；点击后 emit('go', item)。
const props = defineProps({ items: { type: Array, default: () => [] }, disabled: Boolean, hint: { type: String, default: '' }, hints: { type: Array, default: () => [] } })
const emit = defineEmits(['go', 'hint'])

// 图标区 54 像素高（放大后的最大尺寸），下面一行 18 像素：平时放提示，鼠标在图标上时换成图标名字
const MAX = 1.5, SIGMA = 44, GAP = 5, ICONS = 54, CAPTION = 18, HEIGHT = ICONS + 4 + CAPTION
const REDUCED = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

const box = ref(null)
const width = ref(280)
const mouseX = ref(null)           // 鼠标在 Dock 里的横坐标，null 表示不在上面
const scales = ref([])
const bounce = ref(-1)
let raf = 0, bounceTimer, observer

const count = computed(() => props.items.length)
// 图标的基础尺寸：保证放大后整排仍然放得下
const base = computed(() => Math.max(26, Math.min(ICONS / MAX, (width.value - (count.value - 1) * GAP) / (count.value + 1.0))))
const baseCenters = computed(() => {
  const total = count.value * base.value + (count.value - 1) * GAP
  const start = (width.value - total) / 2
  return props.items.map((_, i) => start + i * (base.value + GAP) + base.value / 2)
})
const targets = computed(() => baseCenters.value.map(center =>
  mouseX.value == null || REDUCED ? 1 : 1 + (MAX - 1) * Math.exp(-(((mouseX.value - center) / SIGMA) ** 2))))

// 放大后的实际位置：宽度按缩放累加，整排居中
const layout = computed(() => {
  const sizes = props.items.map((_, i) => base.value * (scales.value[i] ?? 1))
  const total = sizes.reduce((sum, size) => sum + size, 0) + (count.value - 1) * GAP
  let x = (width.value - total) / 2
  return sizes.map(size => { const item = { x, size }; x += size + GAP; return item })
})
const hovered = computed(() => {
  if (mouseX.value == null) return -1
  let best = -1, gap = Infinity
  baseCenters.value.forEach((center, i) => { const d = Math.abs(center - mouseX.value); if (d < gap) { gap = d; best = i } })
  return gap <= base.value * 0.9 + GAP ? best : -1
})
// 下面一行：鼠标在图标上时是图标名字，否则轮播 hints（可以点），没有 hints 就是固定的 hint
const lines = computed(() => props.hints.length ? props.hints : [{ text: props.hint }])
const cycle = ref(0)
const line = computed(() => lines.value[cycle.value % lines.value.length] || { text: '' })
const caption = computed(() => hovered.value >= 0 ? props.items[hovered.value]?.label || line.value.text : line.value.text)
const captionClickable = computed(() => hovered.value < 0 && !!line.value.route)
let cycleTimer

function tick() {
  let moving = false
  const next = scales.value.slice()
  targets.value.forEach((target, i) => {
    const current = next[i] ?? 1, delta = target - current
    if (Math.abs(delta) > 0.002) { next[i] = current + delta * 0.3; moving = true } else next[i] = target
  })
  scales.value = next
  raf = moving ? requestAnimationFrame(tick) : 0
}
const kick = () => { if (REDUCED) { scales.value = targets.value.slice(); return } if (!raf) raf = requestAnimationFrame(tick) }
watch([targets, () => props.items], kick, { immediate: true })

const measure = () => { if (box.value) width.value = box.value.clientWidth || width.value }
function move(event) {
  if (props.disabled) return
  mouseX.value = event.clientX - box.value.getBoundingClientRect().left
}
const leave = () => { mouseX.value = null }
function focusItem(i) { mouseX.value = baseCenters.value[i] }
function choose(item, i) {
  if (props.disabled) return
  bounce.value = i
  clearTimeout(bounceTimer)
  bounceTimer = setTimeout(() => { bounce.value = -1 }, 900)
  emit('go', item)
}

onMounted(() => {
  cycleTimer = setInterval(() => { if (hovered.value < 0 && lines.value.length > 1) cycle.value++ }, 4200)
  measure()
  observer = new ResizeObserver(measure)
  observer.observe(box.value)
})
onUnmounted(() => { clearInterval(cycleTimer); cancelAnimationFrame(raf); clearTimeout(bounceTimer); observer?.disconnect() })
</script>

<template>
  <div class="island-dock" :style="{ height: HEIGHT + 'px' }">
  <div ref="box" class="dock-icons" :style="{ height: ICONS + 'px' }" role="menu" aria-label="快捷菜单" @pointermove="move" @pointerleave="leave" @focusout="leave">
    <button v-for="(item, i) in items" :key="item.id" type="button" class="dock-item" :class="{ 'is-bounce': bounce === i }" role="menuitem"
      :aria-label="item.label" :disabled="disabled" :style="{ left: (layout[i]?.x ?? 0) + 'px', width: (layout[i]?.size ?? base) + 'px', height: (layout[i]?.size ?? base) + 'px', '--c': item.color }"
      @focus="focusItem(i)" @click="choose(item, i)">
      <span class="dock-tile" :class="{ 'is-light': item.id === 'calendar' }"><IslandGlyph :name="item.id" :size="Math.round((layout[i]?.size ?? base) * (item.id === 'calendar' ? 1 : 0.6))" /></span>
    </button>
  </div>
  <Transition name="dock-caption" mode="out-in">
    <component :is="captionClickable ? 'button' : 'p'" :key="caption" class="dock-caption" :class="{ 'is-label': hovered >= 0, 'is-link': captionClickable }" :style="{ height: CAPTION + 'px' }"
      :type="captionClickable ? 'button' : undefined" aria-live="polite" @click="captionClickable && emit('hint', line)">{{ caption }}</component>
  </Transition>
  </div>
</template>

<style scoped>
.island-dock { position: relative; width: 100%; user-select: none; }
.dock-item {
  position: absolute; bottom: 0; padding: 0; border: 0; background: transparent; cursor: pointer; transform-origin: bottom center;
}
.dock-tile {
  position: relative; display: grid; place-items: center; width: 100%; height: 100%; overflow: hidden;
  border-radius: 22.5%; corner-shape: squircle; color: #fff;
  /* 上面略浅、下面是系统色本身：很轻的渐变，没有高光 */
  background: linear-gradient(180deg, color-mix(in srgb, var(--c) 88%, #fff), var(--c));
  box-shadow: inset 0 0 0 .5px rgba(255, 255, 255, .16);
}
.dock-tile.is-light { color: #1c1c1e; background: linear-gradient(180deg, #fff, #ececf1); box-shadow: none; }
.dock-item:focus-visible { outline: none; }
.dock-item:focus-visible .dock-tile { box-shadow: 0 0 0 2px var(--ink, #fff); }
.dock-item:disabled { opacity: .6; }
.dock-item.is-bounce .dock-tile { animation: dock-bounce 860ms cubic-bezier(.28, .84, .42, 1); }
@keyframes dock-bounce {
  0%, 100% { transform: translateY(0); }
  18% { transform: translateY(-16px); }
  36% { transform: translateY(0); }
  54% { transform: translateY(-9px); }
  72% { transform: translateY(0); }
  86% { transform: translateY(-3px); }
}
.dock-icons { position: relative; width: 100%; }
.dock-caption { position: absolute; left: 0; right: 0; bottom: 0; margin: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; text-align: center; font-size: .6875rem; line-height: 18px; color: var(--muted, rgba(255, 255, 255, .6)); }
.dock-caption.is-link { padding: 0; border: 0; background: transparent; font-family: inherit; cursor: pointer; }
.dock-caption.is-link:hover { color: var(--ink, #fff); }
.dock-caption.is-label { font-size: .75rem; font-weight: 600; color: var(--ink, #fff); }
.dock-caption-enter-active, .dock-caption-leave-active { transition: opacity 110ms ease, transform 140ms cubic-bezier(.23, 1, .32, 1); }
.dock-caption-enter-from { opacity: 0; transform: translateY(3px); }
.dock-caption-leave-to { opacity: 0; transform: translateY(-3px); }
@media (prefers-reduced-motion: reduce) {
  .dock-item.is-bounce .dock-tile { animation: none; }
  .dock-caption-enter-active, .dock-caption-leave-active { transition: none; }
}
</style>
