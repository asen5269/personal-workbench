<script setup>
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { IconZoomIn, IconZoomOut, IconRestore } from '@tabler/icons-vue'
import { colorScheme, fmtPrice, fmtPct, fmtVol } from '../../state/finance.js'

const props = defineProps({
  points: { type: Array, default: () => [] },
  market: { type: String, default: 'cn' },
  interval: { type: String, default: '1d' },
  loading: { type: Boolean, default: false },
})
const emit = defineEmits(['update:interval'])

const INTERVALS = [
  { id: '15m', label: '15分' },
  { id: '1h', label: '60分' },
  { id: '1d', label: '日K' },
  { id: '1w', label: '周K' },
  { id: '1M', label: '月K' },
]

const MA_CONFIG = [
  { period: 5, label: 'MA5', color: '#f59e0b' },
  { period: 10, label: 'MA10', color: '#3b82f6' },
  { period: 20, label: 'MA20', color: '#a855f7' },
  { period: 60, label: 'MA60', color: '#06b6d4' },
]

const chartMode = ref('candle') // candle | line
const enabledMa = reactive({ 5: true, 10: true, 20: true, 60: false })

// 响应式画布像素宽度，保证文字和蜡烛 1:1 清晰不拉伸
const wrapEl = ref(null)
const width = ref(820)
const HEIGHT = 360
const PAD_LEFT = 10
const PAD_RIGHT = 76
const MAIN_TOP = 14
const MAIN_HEIGHT = 232
const MAIN_BOTTOM = MAIN_TOP + MAIN_HEIGHT
const VOL_TOP = 262
const VOL_HEIGHT = 66
const VOL_BOTTOM = VOL_TOP + VOL_HEIGHT
const X_AXIS_Y = 346

let ro = null
onMounted(() => {
  if (!wrapEl.value) return
  const update = () => {
    const w = Math.floor(wrapEl.value?.clientWidth || 0)
    if (w >= 260) width.value = w
  }
  update()
  ro = new ResizeObserver(update)
  ro.observe(wrapEl.value)
})
onBeforeUnmount(() => ro?.disconnect())

// 视口窗口：[start, end) 控制缩放与拖拽平移
const viewCount = ref(72)
const viewEnd = ref(0)

watch(() => props.points, pts => {
  const len = pts?.length || 0
  viewCount.value = Math.min(len || 72, Math.max(24, Math.min(72, len)))
  viewEnd.value = len
}, { immediate: true })

const viewRange = computed(() => {
  const len = props.points.length
  if (!len) return { start: 0, end: 0, count: 0 }
  const count = Math.min(len, Math.max(15, viewCount.value))
  const end = Math.min(len, Math.max(count, viewEnd.value))
  const start = Math.max(0, end - count)
  return { start, end, count: end - start }
})

// 基于全量数据计算 MA，避免左边缘失真
const maSeries = computed(() => {
  const pts = props.points
  const out = {}
  for (const { period } of MA_CONFIG) {
    const arr = new Array(pts.length).fill(null)
    let sum = 0
    for (let i = 0; i < pts.length; i++) {
      sum += Number(pts[i].close) || 0
      if (i >= period) sum -= Number(pts[i - period].close) || 0
      if (i >= period - 1) arr[i] = sum / period
    }
    out[period] = arr
  }
  return out
})

const upColor = computed(() => colorScheme.value === 'us' ? '#16a34a' : '#dc2626')
const downColor = computed(() => colorScheme.value === 'us' ? '#dc2626' : '#16a34a')
const plotWidth = computed(() => Math.max(120, width.value - PAD_LEFT - PAD_RIGHT))

const layout = computed(() => {
  const { start, end, count } = viewRange.value
  if (!count) return null
  const slice = props.points.slice(start, end)

  // 计算主图 Y 轴范围（含可见均线）
  let minP = Infinity, maxP = -Infinity, maxVol = 0
  let hiIdx = 0, loIdx = 0
  for (let i = 0; i < slice.length; i++) {
    const p = slice[i]
    if (p.high > maxP) { maxP = p.high; hiIdx = i }
    if (p.low < minP) { minP = p.low; loIdx = i }
    if ((p.volume || 0) > maxVol) maxVol = p.volume || 0
    if (chartMode.value === 'candle') {
      for (const { period } of MA_CONFIG) {
        if (!enabledMa[period]) continue
        const mv = maSeries.value[period][start + i]
        if (mv !== null) {
          if (mv > maxP) maxP = mv
          if (mv < minP) minP = mv
        }
      }
    }
  }
  const padSpan = (maxP - minP || maxP * 0.02 || 1) * 0.08
  const yMin = minP - padSpan
  const yMax = maxP + padSpan
  const ySpan = yMax - yMin || 1

  const step = plotWidth.value / count
  const bodyW = Math.max(2, Math.min(14, step * 0.66))
  const xOf = i => PAD_LEFT + step * (i + 0.5)
  const yOf = price => MAIN_TOP + (1 - (price - yMin) / ySpan) * MAIN_HEIGHT
  const volYOf = vol => VOL_BOTTOM - (maxVol > 0 ? (vol / maxVol) * (VOL_HEIGHT - 6) : 0)

  const candles = slice.map((p, i) => {
    const gIdx = start + i
    const prevClose = gIdx > 0 ? props.points[gIdx - 1].close : p.open
    const isUp = p.close >= p.open
    const color = isUp ? upColor.value : downColor.value
    const x = xOf(i)
    const yOpen = yOf(p.open)
    const yClose = yOf(p.close)
    const yHigh = yOf(p.high)
    const yLow = yOf(p.low)
    const bodyTop = Math.min(yOpen, yClose)
    const bodyH = Math.max(1.5, Math.abs(yClose - yOpen))
    const volY = volYOf(p.volume || 0)
    const chgPct = prevClose ? ((p.close - prevClose) / prevClose) * 100 : 0
    return {
      ...p, gIdx, i, x, yOpen, yClose, yHigh, yLow, bodyTop, bodyH, bodyW, color, isUp,
      volY, volH: Math.max(1, VOL_BOTTOM - volY), chgPct,
    }
  })

  // 均线 SVG path
  const maPaths = MA_CONFIG.filter(m => enabledMa[m.period]).map(m => {
    let d = ''
    for (let i = 0; i < count; i++) {
      const val = maSeries.value[m.period][start + i]
      if (val === null) continue
      const x = xOf(i).toFixed(1), y = yOf(val).toFixed(1)
      d += (d ? ' L' : 'M') + `${x},${y}`
    }
    return { ...m, d }
  }).filter(m => m.d)

  // 折线模式路径
  const linePath = candles.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.yClose.toFixed(1)}`).join(' ')
  const areaPath = `${linePath} L${candles.at(-1).x.toFixed(1)},${MAIN_BOTTOM} L${candles[0].x.toFixed(1)},${MAIN_BOTTOM} Z`
  const lineStroke = candles.at(-1).close >= candles[0].close ? upColor.value : downColor.value

  // Y 轴 5 条水平网格
  const yTicks = Array.from({ length: 5 }, (_, k) => {
    const ratio = k / 4
    const price = yMax - ratio * ySpan
    return { y: MAIN_TOP + ratio * MAIN_HEIGHT, price }
  })

  // X 轴 5~6 个均匀时间标签（首尾自动左/右对齐，避免贴边裁切）
  const tickCount = Math.min(6, Math.max(2, Math.floor(plotWidth.value / 115)))
  const xTicks = []
  for (let k = 0; k < tickCount; k++) {
    const idx = Math.round((k / Math.max(1, tickCount - 1)) * (count - 1))
    const c = candles[idx]
    if (!c) continue
    const label = ['15m', '1h'].includes(props.interval) ? c.date.slice(5) : c.date.slice(2)
    const anchor = k === 0 ? 'start' : k === tickCount - 1 ? 'end' : 'middle'
    const tx = k === 0 ? Math.max(PAD_LEFT, c.x - 4) : k === tickCount - 1 ? Math.min(width.value - PAD_RIGHT, c.x + 4) : c.x
    xTicks.push({ x: c.x, tx, label, anchor })
  }

  const last = candles.at(-1)
  return {
    candles, maPaths, linePath, areaPath, lineStroke,
    yTicks, xTicks, yMin, yMax, ySpan, step, last,
    hiCandle: candles[hiIdx], loCandle: candles[loIdx],
  }
})

// 交互：十字光标 + 滚轮缩放 + 左键拖拽平移
const hoverIdx = ref(-1)
const cursorY = ref(null)
const dragState = reactive({ active: false, startX: 0, startEnd: 0 })

const activeCandle = computed(() => {
  if (!layout.value) return null
  if (hoverIdx.value >= 0 && layout.value.candles[hoverIdx.value]) return layout.value.candles[hoverIdx.value]
  return layout.value.last
})

const activeMaValues = computed(() => {
  const c = activeCandle.value
  if (!c) return []
  return MA_CONFIG.map(m => ({
    ...m,
    enabled: enabledMa[m.period],
    value: maSeries.value[m.period]?.[c.gIdx] ?? null,
  }))
})

const cursorPrice = computed(() => {
  if (!layout.value || cursorY.value === null) return null
  if (cursorY.value < MAIN_TOP || cursorY.value > MAIN_BOTTOM) return null
  const ratio = (cursorY.value - MAIN_TOP) / MAIN_HEIGHT
  return layout.value.yMax - ratio * layout.value.ySpan
})

function onPointerMove(e) {
  if (!layout.value) return
  const rect = e.currentTarget.getBoundingClientRect()
  const mx = e.clientX - rect.left
  const my = e.clientY - rect.top
  if (dragState.active) {
    const dx = e.clientX - dragState.startX
    const deltaBars = Math.round(dx / Math.max(2, layout.value.step))
    const len = props.points.length
    const count = viewRange.value.count
    viewEnd.value = Math.min(len, Math.max(count, dragState.startEnd - deltaBars))
    return
  }
  const idx = Math.floor((mx - PAD_LEFT) / layout.value.step)
  hoverIdx.value = Math.max(0, Math.min(layout.value.candles.length - 1, idx))
  cursorY.value = my >= MAIN_TOP && my <= MAIN_BOTTOM ? my : null
}

function onPointerDown(e) {
  if (e.button !== 0 || !layout.value) return
  dragState.active = true
  dragState.startX = e.clientX
  dragState.startEnd = viewRange.value.end
  e.currentTarget.setPointerCapture?.(e.pointerId)
}

function onPointerUp(e) {
  if (!dragState.active) return
  dragState.active = false
  e.currentTarget.releasePointerCapture?.(e.pointerId)
}

function onPointerLeave() {
  if (!dragState.active) {
    hoverIdx.value = -1
    cursorY.value = null
  }
}

function zoomBy(factor, anchorRatio = 0.8) {
  const len = props.points.length
  if (!len) return
  const curCount = viewRange.value.count
  const nextCount = Math.min(len, Math.max(15, Math.round(curCount * factor)))
  if (nextCount === curCount) return
  const anchorIdx = viewRange.value.start + Math.round(curCount * anchorRatio)
  const nextStart = Math.max(0, Math.min(len - nextCount, Math.round(anchorIdx - nextCount * anchorRatio)))
  viewCount.value = nextCount
  viewEnd.value = nextStart + nextCount
}

function onWheel(e) {
  if (!layout.value) return
  const rect = e.currentTarget.getBoundingClientRect()
  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left - PAD_LEFT) / plotWidth.value))
  zoomBy(e.deltaY > 0 ? 1.18 : 0.84, ratio)
}

function resetView() {
  const len = props.points.length
  viewCount.value = Math.min(len || 72, 72)
  viewEnd.value = len
}

const priceTrendClass = c => !c ? '' : (c.chgPct > 0 ? (colorScheme.value === 'us' ? 'is-green' : 'is-red') : c.chgPct < 0 ? (colorScheme.value === 'us' ? 'is-red' : 'is-green') : '')
</script>

<template>
  <div class="kl-wrap">
    <!-- 顶部控制条：周期 + 图表模式 + 缩放 -->
    <div class="kl-bar">
      <div class="kl-seg" role="tablist" aria-label="K线周期">
        <button
          v-for="iv in INTERVALS"
          :key="iv.id"
          type="button"
          role="tab"
          :aria-selected="interval === iv.id"
          :class="{ active: interval === iv.id }"
          @click="emit('update:interval', iv.id)"
        >{{ iv.label }}</button>
      </div>

      <div class="kl-bar-right">
        <div class="kl-seg" role="group" aria-label="图表样式">
          <button type="button" :class="{ active: chartMode === 'candle' }" @click="chartMode = 'candle'">蜡烛图</button>
          <button type="button" :class="{ active: chartMode === 'line' }" @click="chartMode = 'line'">折线</button>
        </div>
        <div class="kl-zoom-btns">
          <button type="button" title="放大（滚轮向上）" @click="zoomBy(0.75)"><IconZoomIn :size="15" /></button>
          <button type="button" title="缩小（滚轮向下）" @click="zoomBy(1.32)"><IconZoomOut :size="15" /></button>
          <button type="button" title="重置视图" @click="resetView"><IconRestore :size="14" /></button>
        </div>
      </div>
    </div>

    <!-- OHLC + MA 实时读数条 -->
    <div v-if="activeCandle" class="kl-hud">
      <div class="kl-ohlc">
        <span class="kl-hud-date">{{ activeCandle.date }}</span>
        <span>开 <b>{{ fmtPrice(activeCandle.open, market) }}</b></span>
        <span>高 <b>{{ fmtPrice(activeCandle.high, market) }}</b></span>
        <span>低 <b>{{ fmtPrice(activeCandle.low, market) }}</b></span>
        <span>收 <b :class="priceTrendClass(activeCandle)">{{ fmtPrice(activeCandle.close, market) }}</b></span>
        <span :class="priceTrendClass(activeCandle)"><b>{{ fmtPct(activeCandle.chgPct) }}</b></span>
        <span>量 <b>{{ fmtVol(activeCandle.volume) }}</b></span>
      </div>
      <div v-if="chartMode === 'candle'" class="kl-ma-row">
        <button
          v-for="m in activeMaValues"
          :key="m.period"
          type="button"
          class="kl-ma-chip"
          :class="{ off: !m.enabled }"
          :style="{ '--ma': m.color }"
          @click="enabledMa[m.period] = !enabledMa[m.period]"
        >
          <i></i>{{ m.label }}<span v-if="m.enabled && m.value !== null">{{ fmtPrice(m.value, market) }}</span>
        </button>
      </div>
    </div>

    <!-- SVG 主图 + 副图 -->
    <div ref="wrapEl" class="kl-canvas-box" :class="{ dragging: dragState.active }">
      <div v-if="loading" class="kl-empty">正在加载 K 线数据…</div>
      <div v-else-if="!layout" class="kl-empty">暂无该周期 K 线数据</div>
      <svg
        v-else
        class="kl-svg"
        :width="width"
        :height="HEIGHT"
        :viewBox="`0 0 ${width} ${HEIGHT}`"
        @pointermove="onPointerMove"
        @pointerdown="onPointerDown"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @pointerleave="onPointerLeave"
        @wheel.prevent="onWheel"
      >
        <defs>
          <linearGradient id="klLineArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" :stop-color="layout.lineStroke" stop-opacity="0.22" />
            <stop offset="100%" :stop-color="layout.lineStroke" stop-opacity="0.01" />
          </linearGradient>
        </defs>

        <!-- 主图网格线 + 右侧价格刻度 -->
        <g v-for="(t, i) in layout.yTicks" :key="'y' + i">
          <line :x1="PAD_LEFT" :y1="t.y" :x2="width - PAD_RIGHT" :y2="t.y" class="kl-grid" />
          <text :x="width - PAD_RIGHT + 6" :y="t.y + 3.5" class="kl-axis-text">{{ fmtPrice(t.price, market) }}</text>
        </g>

        <!-- 副图分隔线与标题 -->
        <line :x1="PAD_LEFT" :y1="VOL_TOP - 8" :x2="width - PAD_RIGHT" :y2="VOL_TOP - 8" class="kl-sep" />
        <text :x="PAD_LEFT + 2" :y="VOL_TOP + 6" class="kl-vol-title">成交量 {{ activeCandle ? fmtVol(activeCandle.volume) : '' }}</text>

        <!-- 底部 X 轴日期刻度 -->
        <g v-for="(t, i) in layout.xTicks" :key="'x' + i">
          <line :x1="t.x" :y1="MAIN_TOP" :x2="t.x" :y2="VOL_BOTTOM" class="kl-grid-v" />
          <text :x="t.tx" :y="X_AXIS_Y" :text-anchor="t.anchor" class="kl-axis-text">{{ t.label }}</text>
        </g>

        <!-- 蜡烛图模式 -->
        <template v-if="chartMode === 'candle'">
          <g v-for="c in layout.candles" :key="c.gIdx">
            <line :x1="c.x" :y1="c.yHigh" :x2="c.x" :y2="c.yLow" :stroke="c.color" stroke-width="1.2" />
            <rect
              :x="c.x - c.bodyW / 2"
              :y="c.bodyTop"
              :width="c.bodyW"
              :height="c.bodyH"
              :fill="c.color"
              rx="0.6"
            />
          </g>
          <!-- MA 均线 -->
          <path
            v-for="m in layout.maPaths"
            :key="m.period"
            :d="m.d"
            fill="none"
            :stroke="m.color"
            stroke-width="1.35"
            stroke-linejoin="round"
          />
        </template>

        <!-- 折线模式 -->
        <template v-else>
          <path :d="layout.areaPath" fill="url(#klLineArea)" />
          <path :d="layout.linePath" fill="none" :stroke="layout.lineStroke" stroke-width="1.8" stroke-linejoin="round" />
        </template>

        <!-- 区间最高/最低价标注 -->
        <g v-if="layout.hiCandle" class="kl-extrema">
          <text
            :x="layout.hiCandle.x + (layout.hiCandle.x > width - PAD_RIGHT - 85 ? -6 : 6)"
            :y="Math.max(MAIN_TOP + 10, layout.hiCandle.yHigh - 4)"
            :text-anchor="layout.hiCandle.x > width - PAD_RIGHT - 85 ? 'end' : 'start'"
          >高 {{ fmtPrice(layout.hiCandle.high, market) }}</text>
        </g>
        <g v-if="layout.loCandle" class="kl-extrema">
          <text
            :x="layout.loCandle.x + (layout.loCandle.x > width - PAD_RIGHT - 85 ? -6 : 6)"
            :y="Math.min(MAIN_BOTTOM - 3, layout.loCandle.yLow + 12)"
            :text-anchor="layout.loCandle.x > width - PAD_RIGHT - 85 ? 'end' : 'start'"
          >低 {{ fmtPrice(layout.loCandle.low, market) }}</text>
        </g>

        <!-- 最新价虚线与右侧标签 -->
        <g v-if="layout.last">
          <line :x1="PAD_LEFT" :y1="layout.last.yClose" :x2="width - PAD_RIGHT" :y2="layout.last.yClose" :stroke="layout.last.color" stroke-dasharray="3 3" stroke-opacity="0.7" />
          <rect :x="width - PAD_RIGHT + 2" :y="layout.last.yClose - 9" :width="PAD_RIGHT - 4" height="18" rx="4" :fill="layout.last.color" />
          <text :x="width - PAD_RIGHT + 6" :y="layout.last.yClose + 3.5" class="kl-tag-text">{{ fmtPrice(layout.last.close, market) }}</text>
        </g>

        <!-- 副图成交量柱 -->
        <g>
          <rect
            v-for="c in layout.candles"
            :key="'v' + c.gIdx"
            :x="c.x - c.bodyW / 2"
            :y="c.volY"
            :width="c.bodyW"
            :height="c.volH"
            :fill="c.color"
            fill-opacity="0.58"
            rx="0.5"
          />
        </g>

        <!-- 交互十字光标 -->
        <g v-if="hoverIdx >= 0 && layout.candles[hoverIdx]">
          <line :x1="layout.candles[hoverIdx].x" :y1="MAIN_TOP" :x2="layout.candles[hoverIdx].x" :y2="VOL_BOTTOM" class="kl-cross" />
          <template v-if="cursorY !== null && cursorPrice !== null">
            <line :x1="PAD_LEFT" :y1="cursorY" :x2="width - PAD_RIGHT" :y2="cursorY" class="kl-cross" />
            <rect :x="width - PAD_RIGHT + 2" :y="cursorY - 9" :width="PAD_RIGHT - 4" height="18" rx="4" class="kl-cross-tag" />
            <text :x="width - PAD_RIGHT + 6" :y="cursorY + 3.5" class="kl-tag-text">{{ fmtPrice(cursorPrice, market) }}</text>
          </template>
          <!-- 底部日期浮标 -->
          <rect
            :x="Math.max(PAD_LEFT, Math.min(width - PAD_RIGHT - 84, layout.candles[hoverIdx].x - 42))"
            :y="VOL_BOTTOM + 4"
            width="84"
            height="18"
            rx="4"
            class="kl-cross-tag"
          />
          <text
            :x="Math.max(PAD_LEFT + 42, Math.min(width - PAD_RIGHT - 42, layout.candles[hoverIdx].x))"
            :y="VOL_BOTTOM + 16"
            text-anchor="middle"
            class="kl-tag-text"
          >{{ ['15m', '1h'].includes(interval) ? layout.candles[hoverIdx].date.slice(5) : layout.candles[hoverIdx].date }}</text>
        </g>
      </svg>
    </div>
    <p class="kl-hint">提示：滚轮缩放视野 · 按住左键左右拖动查看更早历史 · 点击顶部 MA 标签可开关均线</p>
  </div>
</template>

<style scoped>
.kl-wrap { display: flex; flex-direction: column; gap: 8px; }
.kl-bar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.kl-bar-right { display: flex; align-items: center; gap: 8px; }
.kl-seg { display: inline-flex; padding: 2px; border: 1px solid var(--color-line); border-radius: 8px; background: var(--color-surface); }
.kl-seg button { border: 0; background: transparent; color: var(--color-muted); font: inherit; font-size: 12px; padding: 4px 10px; border-radius: 6px; cursor: pointer; }
.kl-seg button.active { background: var(--color-accent-soft); color: var(--color-accent-strong); font-weight: 600; }

.kl-zoom-btns { display: inline-flex; gap: 3px; }
.kl-zoom-btns button {
  display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; border: 1px solid var(--color-line); border-radius: 7px;
  background: var(--color-surface); color: var(--color-ink-2); cursor: pointer;
}
.kl-zoom-btns button:hover { border-color: var(--color-accent-line); color: var(--color-accent-strong); }

.kl-hud { display: flex; flex-direction: column; gap: 5px; padding: 8px 10px; border-radius: 9px; background: color-mix(in srgb, var(--color-line) 24%, transparent); font-variant-numeric: tabular-nums; }
.kl-ohlc { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; font-size: 12px; color: var(--color-muted); }
.kl-ohlc b { color: var(--color-ink); font-weight: 600; }
.kl-ohlc b.is-red, .kl-ohlc .is-red b { color: #dc2626; }
.kl-ohlc b.is-green, .kl-ohlc .is-green b { color: #16a34a; }
.kl-hud-date { font-weight: 600; color: var(--color-ink); }

.kl-ma-row { display: flex; flex-wrap: wrap; gap: 8px; }
.kl-ma-chip {
  display: inline-flex; align-items: center; gap: 4px; border: 0; background: transparent; padding: 0;
  font: inherit; font-size: 11.5px; font-weight: 600; color: var(--ma); cursor: pointer;
}
.kl-ma-chip i { width: 8px; height: 2px; border-radius: 2px; background: var(--ma); display: inline-block; }
.kl-ma-chip span { font-weight: 500; opacity: .9; }
.kl-ma-chip.off { opacity: .35; text-decoration: line-through; }

.kl-canvas-box {
  position: relative;
  border: 1px solid var(--color-line);
  border-radius: 12px;
  background: var(--color-surface);
  overflow: hidden;
  user-select: none;
  touch-action: none;
}
.kl-canvas-box.dragging .kl-svg { cursor: grabbing; }
.kl-svg {
  display: block;
  cursor: crosshair;
  /* 隔离全局 style.css 里 svg { stroke: currentColor; stroke-width: 1.7 } 造成的文字与矩形黑描边 */
  stroke: none;
  stroke-width: 0;
  stroke-linecap: butt;
  stroke-linejoin: miter;
  font-family: inherit;
}
.kl-svg text,
.kl-svg rect { stroke: none; stroke-width: 0; }
.kl-empty { height: 360px; display: grid; place-items: center; color: var(--color-muted); font-size: 13px; }

.kl-grid { stroke: var(--color-line); stroke-opacity: 0.65; stroke-width: 1; }
.kl-grid-v { stroke: var(--color-line); stroke-opacity: 0.35; stroke-width: 1; stroke-dasharray: 2 3; }
.kl-sep { stroke: var(--color-line); stroke-width: 1; }
.kl-axis-text { fill: var(--color-muted); font-size: 11px; font-weight: 500; font-variant-numeric: tabular-nums; }
.kl-vol-title { fill: var(--color-muted); font-size: 11px; font-weight: 500; font-variant-numeric: tabular-nums; }
.kl-extrema text { fill: var(--color-ink-2); font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums; }
.kl-cross { stroke: var(--color-ink-2); stroke-opacity: 0.55; stroke-width: 1; stroke-dasharray: 3 3; }
.kl-cross-tag { fill: #1f2937; }
.kl-tag-text { fill: #ffffff; font-size: 10.5px; font-weight: 600; font-variant-numeric: tabular-nums; }
.kl-hint { margin: 0; font-size: 11.5px; color: var(--color-muted); text-align: right; }
</style>
