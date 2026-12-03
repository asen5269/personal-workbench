<script setup>
// Obsidian 风格交互式力导向关系图谱：支持拖拽节点、缩放、平移、悬停高亮邻接、点击打开笔记。
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { IconRestore } from '@tabler/icons-vue'

const props = defineProps({
  nodes: { type: Array, default: () => [] },
  edges: { type: Array, default: () => [] },
  activeId: { type: String, default: '' },
  height: { type: Number, default: 260 },
  localOnly: { type: Boolean, default: false },
})
const emit = defineEmits(['select'])

const wrapEl = ref(null)
const width = ref(520)
const hoveredId = ref('')
const simNodes = ref([])
const view = reactive({ x: 0, y: 0, scale: 1 })
const drag = reactive({ type: '', node: null, startX: 0, startY: 0, origX: 0, origY: 0, moved: false })

let ro = null
onMounted(() => {
  if (!wrapEl.value) return
  const update = () => {
    const w = Math.floor(wrapEl.value?.clientWidth || 0)
    if (w >= 180) width.value = w
  }
  update()
  ro = new ResizeObserver(update)
  ro.observe(wrapEl.value)
})
onBeforeUnmount(() => ro?.disconnect())

const filtered = computed(() => {
  if (!props.localOnly || !props.activeId) {
    return { nodes: props.nodes, edges: props.edges }
  }
  const keep = new Set([props.activeId])
  for (const e of props.edges) {
    if (e.source === props.activeId) keep.add(e.target)
    if (e.target === props.activeId) keep.add(e.source)
  }
  return {
    nodes: props.nodes.filter(n => keep.has(n.id)),
    edges: props.edges.filter(e => keep.has(e.source) && keep.has(e.target)),
  }
})

// 轻量同步力导向计算（60~100 次迭代，毫秒级稳定收敛）
function runLayout() {
  const { nodes, edges } = filtered.value
  const cx = width.value / 2, cy = props.height / 2
  const count = nodes.length
  if (!count) { simNodes.value = []; return }
  const radius = Math.min(cx, cy) * 0.62
  const pts = nodes.map((n, i) => {
    const angle = (i / Math.max(1, count)) * Math.PI * 2
    return {
      ...n,
      x: n.id === props.activeId && props.localOnly ? cx : cx + Math.cos(angle) * radius * (0.65 + (i % 3) * 0.16),
      y: n.id === props.activeId && props.localOnly ? cy : cy + Math.sin(angle) * radius * (0.65 + (i % 3) * 0.16),
      vx: 0,
      vy: 0,
      r: Math.min(13, 6 + Math.sqrt(n.degree || 0) * 2.4),
    }
  })
  const byId = new Map(pts.map(p => [p.id, p]))
  const idealLen = Math.max(68, Math.min(130, Math.min(width.value, props.height) * 0.36))
  const repulse = 2400

  for (let iter = 0; iter < 90; iter++) {
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const a = pts[i], b = pts[j]
        let dx = b.x - a.x, dy = b.y - a.y
        const dist2 = dx * dx + dy * dy + 1
        const dist = Math.sqrt(dist2)
        const f = repulse / dist2
        dx = (dx / dist) * f
        dy = (dy / dist) * f
        a.vx -= dx; a.vy -= dy
        b.vx += dx; b.vy += dy
      }
    }
    for (const e of edges) {
      const a = byId.get(e.source), b = byId.get(e.target)
      if (!a || !b) continue
      const dx = b.x - a.x, dy = b.y - a.y
      const dist = Math.sqrt(dx * dx + dy * dy) || 1
      const f = (dist - idealLen) * 0.045
      const fx = (dx / dist) * f, fy = (dy / dist) * f
      a.vx += fx; a.vy += fy
      b.vx -= fx; b.vy -= fy
    }
    for (const p of pts) {
      p.vx += (cx - p.x) * 0.015
      p.vy += (cy - p.y) * 0.015
      p.vx *= 0.82; p.vy *= 0.82
      p.x += p.vx; p.y += p.vy
    }
  }
  simNodes.value = pts
  view.x = 0; view.y = 0; view.scale = 1
}

watch([filtered, width, () => props.height], runLayout, { immediate: true })

const nodeMap = computed(() => new Map(simNodes.value.map(n => [n.id, n])))

const neighbors = computed(() => {
  const focus = hoveredId.value
  if (!focus) return null
  const set = new Set([focus])
  for (const e of filtered.value.edges) {
    if (e.source === focus) set.add(e.target)
    if (e.target === focus) set.add(e.source)
  }
  return set
})

function onSvgDown(e) {
  if (e.button !== 0) return
  drag.type = 'pan'
  drag.startX = e.clientX; drag.startY = e.clientY
  drag.origX = view.x; drag.origY = view.y
  drag.moved = false
}

function onNodeDown(e, node) {
  e.stopPropagation()
  if (e.button !== 0) return
  drag.type = 'node'
  drag.node = node
  drag.startX = e.clientX; drag.startY = e.clientY
  drag.origX = node.x; drag.origY = node.y
  drag.moved = false
}

function onMove(e) {
  if (!drag.type) return
  const dx = e.clientX - drag.startX
  const dy = e.clientY - drag.startY
  if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true
  if (drag.type === 'pan') {
    view.x = drag.origX + dx
    view.y = drag.origY + dy
  } else if (drag.type === 'node' && drag.node) {
    drag.node.x = drag.origX + dx / view.scale
    drag.node.y = drag.origY + dy / view.scale
  }
}

function onUp() {
  if (drag.type === 'node' && drag.node && !drag.moved) {
    emit('select', drag.node.id)
  }
  drag.type = ''
  drag.node = null
}

function onWheel(e) {
  const next = Math.max(0.45, Math.min(2.4, view.scale * (e.deltaY > 0 ? 0.9 : 1.1)))
  view.scale = next
}

function resetView() { view.x = 0; view.y = 0; view.scale = 1 }
</script>

<template>
  <div ref="wrapEl" class="kb-graph-box" :style="{ height: `${height}px` }">
    <div v-if="!simNodes.length" class="kb-graph-empty">暂无笔记节点</div>
    <template v-else>
      <button type="button" class="kb-graph-reset" title="重置视角" @click="resetView"><IconRestore :size="13" /></button>
      <svg
        class="kb-graph-svg"
        :width="width"
        :height="height"
        :viewBox="`0 0 ${width} ${height}`"
        @pointerdown="onSvgDown"
        @pointermove="onMove"
        @pointerup="onUp"
        @pointerleave="onUp"
        @wheel.prevent="onWheel"
      >
        <g :transform="`translate(${view.x}, ${view.y}) scale(${view.scale})`">
          <line
            v-for="(e, i) in filtered.edges"
            :key="i"
            :x1="nodeMap.get(e.source)?.x || 0"
            :y1="nodeMap.get(e.source)?.y || 0"
            :x2="nodeMap.get(e.target)?.x || 0"
            :y2="nodeMap.get(e.target)?.y || 0"
            class="kb-edge"
            :class="{
              'is-hi': hoveredId && (e.source === hoveredId || e.target === hoveredId),
              'is-dim': hoveredId && e.source !== hoveredId && e.target !== hoveredId,
            }"
          />
          <g
            v-for="n in simNodes"
            :key="n.id"
            class="kb-node"
            :class="{
              'is-active': n.id === activeId,
              'is-dim': neighbors && !neighbors.has(n.id),
            }"
            :transform="`translate(${n.x}, ${n.y})`"
            @pointerenter="hoveredId = n.id"
            @pointerleave="hoveredId = ''"
            @pointerdown="onNodeDown($event, n)"
          >
            <circle :r="n.r" />
            <text :y="n.r + 13" text-anchor="middle">{{ n.title.slice(0, 14) }}</text>
          </g>
        </g>
      </svg>
    </template>
  </div>
</template>

<style scoped>
.kb-graph-box {
  position: relative;
  width: 100%;
  border: 1px solid var(--color-line);
  border-radius: 10px;
  background: var(--color-surface);
  overflow: hidden;
  user-select: none;
  touch-action: none;
}
.kb-graph-empty { height: 100%; display: grid; place-items: center; color: var(--color-muted); font-size: 12.5px; }
.kb-graph-reset {
  position: absolute; top: 8px; right: 8px; z-index: 2;
  display: inline-flex; align-items: center; justify-content: center;
  width: 26px; height: 26px; border: 1px solid var(--color-line); border-radius: 7px;
  background: var(--color-surface); color: var(--color-muted); cursor: pointer;
}
.kb-graph-reset:hover { color: var(--color-ink); border-color: var(--color-accent-line); }
.kb-graph-svg {
  display: block;
  cursor: grab;
  stroke: none;
  stroke-width: 0;
  font-family: inherit;
}
.kb-graph-svg:active { cursor: grabbing; }
.kb-edge { stroke: var(--color-line); stroke-width: 1.3; stroke-opacity: 0.78; transition: stroke-opacity .15s; }
.kb-edge.is-hi { stroke: var(--color-accent); stroke-width: 1.8; stroke-opacity: 0.95; }
.kb-edge.is-dim { stroke-opacity: 0.14; }
.kb-node { cursor: pointer; transition: opacity .15s; }
.kb-node.is-dim { opacity: 0.2; }
.kb-node circle { fill: color-mix(in srgb, var(--color-ink-2) 55%, var(--color-accent)); stroke: var(--color-surface); stroke-width: 1.8; }
.kb-node.is-active circle { fill: var(--color-accent); stroke: var(--color-accent-soft); stroke-width: 4; }
.kb-node text { fill: var(--color-ink-2); font-size: 11px; font-weight: 500; stroke: none; pointer-events: none; }
.kb-node.is-active text { fill: var(--color-accent-strong); font-weight: 700; }
</style>
