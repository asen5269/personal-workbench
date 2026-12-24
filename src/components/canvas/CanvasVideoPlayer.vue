<script setup>
// 画布视频卡专用播放器：去掉随画布缩放而畸变的原生 <video controls>，
// 根据 VueFlow 当前缩放倍率对居中播放键与底部控制栏做反向缩放补偿，
// 保证画布放大到任意倍率时，播放/进度条/静音/全屏控件始终保持固定、清晰的屏幕像素尺寸。
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useVueFlow } from '@vue-flow/core'
import {
  IconPlayerPlayFilled,
  IconPlayerPauseFilled,
  IconVolume,
  IconVolumeOff,
  IconMaximize,
  IconMinimize,
} from '@tabler/icons-vue'

const props = defineProps({
  src: { type: String, required: true },
  poster: { type: String, default: undefined },
})

const { viewport } = useVueFlow()

const container = ref(null)
const video = ref(null)
const track = ref(null)

const playing = ref(false)
const current = ref(0)
const duration = ref(0)
const muted = ref(false)
const hovering = ref(false)
const seeking = ref(false)
const isFullscreen = ref(false)

// 放大时按 1/zoom 补偿保持恒定屏幕尺寸；缩小时保持 1，随小卡片自然缩小避免溢出
const controlScale = computed(() => (isFullscreen.value ? 1 : Math.max(1, viewport.value.zoom || 1)))
const progress = computed(() => (duration.value > 0 ? Math.max(0, Math.min(100, (current.value / duration.value) * 100)) : 0))
const barVisible = computed(() => !playing.value || hovering.value || seeking.value || isFullscreen.value)

function formatTime(sec) {
  const n = Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`
}

async function togglePlay() {
  const el = video.value
  if (!el) return
  if (el.paused) {
    try { await el.play() } catch { /* 自动播放策略拦截时忽略 */ }
  } else {
    el.pause()
  }
}

function toggleMute() {
  const el = video.value
  if (!el) return
  el.muted = !el.muted
  muted.value = el.muted
}

function toggleFullscreen() {
  const fsEl = document.fullscreenElement || document.webkitFullscreenElement
  if (fsEl) {
    ;(document.exitFullscreen || document.webkitExitFullscreen)?.call(document)
    return
  }
  const el = container.value
  if (el?.requestFullscreen) {
    el.requestFullscreen().catch(() => video.value?.webkitEnterFullscreen?.())
  } else if (el?.webkitRequestFullscreen) {
    el.webkitRequestFullscreen()
  } else {
    video.value?.webkitEnterFullscreen?.()
  }
}

function onFullscreenChange() {
  const fsEl = document.fullscreenElement || document.webkitFullscreenElement
  isFullscreen.value = Boolean(fsEl && container.value && (fsEl === container.value || container.value.contains(fsEl)))
}

function seekAt(clientX) {
  const el = video.value
  const trackEl = track.value
  if (!el || !trackEl || !duration.value) return
  const rect = trackEl.getBoundingClientRect()
  if (!rect.width) return
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
  const next = ratio * duration.value
  current.value = next
  el.currentTime = next
}

function onSeekDown(e) {
  if (e.button !== 0 || !duration.value) return
  seeking.value = true
  e.currentTarget.setPointerCapture?.(e.pointerId)
  seekAt(e.clientX)
}

function onSeekMove(e) {
  if (!seeking.value) return
  seekAt(e.clientX)
}

function onSeekUp(e) {
  if (!seeking.value) return
  seeking.value = false
  if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
    e.currentTarget.releasePointerCapture(e.pointerId)
  }
}

// 播放中轻点画面暂停；拖动卡片不误触
let downPos = null
function onVideoPointerDown(e) {
  if (e.button !== 0) return
  downPos = { x: e.clientX, y: e.clientY }
}
function onVideoPointerUp(e) {
  if (!downPos) return
  const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y)
  downPos = null
  if (moved < 5 && playing.value) video.value?.pause()
}

watch(() => props.src, () => {
  playing.value = false
  current.value = 0
  duration.value = 0
})

onMounted(() => {
  document.addEventListener('fullscreenchange', onFullscreenChange)
  document.addEventListener('webkitfullscreenchange', onFullscreenChange)
})
onBeforeUnmount(() => {
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  document.removeEventListener('webkitfullscreenchange', onFullscreenChange)
})
</script>

<template>
  <div
    ref="container"
    class="cvp-root"
    :class="{ 'is-playing': playing, 'is-fullscreen': isFullscreen, 'show-bar': barVisible }"
    :style="{ '--cvp-scale': controlScale }"
    @pointerenter="hovering = true"
    @pointerleave="hovering = false"
  >
    <video
      ref="video"
      :src="src"
      :poster="poster"
      preload="metadata"
      playsinline
      @pointerdown="onVideoPointerDown"
      @pointerup="onVideoPointerUp"
      @play="playing = true"
      @pause="playing = false"
      @ended="playing = false"
      @loadedmetadata="duration = $event.target.duration || 0"
      @durationchange="duration = $event.target.duration || 0"
      @timeupdate="!seeking && (current = $event.target.currentTime || 0)"
      @volumechange="muted = $event.target.muted"
    />

    <!-- 居中播放按钮（暂停时显示，不随画布放大而变大） -->
    <div v-if="!playing" class="cvp-play-wrap nodrag nopan">
      <button type="button" class="cvp-play-btn" aria-label="播放视频" @click.stop="togglePlay">
        <IconPlayerPlayFilled :size="20" class="cvp-icon-filled" aria-hidden="true" />
      </button>
    </div>

    <!-- 底部控制栏（反向缩放补偿，放大画布时保持固定清晰像素） -->
    <div class="cvp-bar nodrag nopan nowheel" @pointerdown.stop>
      <button type="button" class="cvp-btn" :aria-label="playing ? '暂停' : '播放'" @click.stop="togglePlay">
        <component :is="playing ? IconPlayerPauseFilled : IconPlayerPlayFilled" :size="15" class="cvp-icon-filled" aria-hidden="true" />
      </button>

      <div
        ref="track"
        class="cvp-track"
        role="slider"
        tabindex="0"
        aria-label="播放进度"
        :aria-valuemin="0"
        :aria-valuemax="Math.round(duration)"
        :aria-valuenow="Math.round(current)"
        @pointerdown.stop="onSeekDown"
        @pointermove.stop="onSeekMove"
        @pointerup.stop="onSeekUp"
        @pointercancel.stop="onSeekUp"
      >
        <div class="cvp-rail">
          <div class="cvp-fill" :style="{ width: progress + '%' }" />
          <span class="cvp-thumb" :style="{ left: progress + '%' }" />
        </div>
      </div>

      <span class="cvp-time">{{ formatTime(current) }} / {{ formatTime(duration) }}</span>

      <button type="button" class="cvp-btn" :aria-label="muted ? '取消静音' : '静音'" @click.stop="toggleMute">
        <component :is="muted ? IconVolumeOff : IconVolume" :size="15" aria-hidden="true" />
      </button>

      <button type="button" class="cvp-btn" :aria-label="isFullscreen ? '退出全屏' : '全屏播放'" @click.stop="toggleFullscreen">
        <component :is="isFullscreen ? IconMinimize : IconMaximize" :size="15" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>
