<script setup>
// 视频卡的时长选择器：胶囊按钮触发实色浮窗，内置粗轨滑块 + 刻度 + 右侧数字输入，按视频模型自动兼容 15s（Seedance 2.0）/ 30s（Seedance 2.5）上限。
import { computed, ref, watch } from 'vue'
import { ClickOutside as vClickOutside } from 'element-plus'
import { IconChevronDown } from '@tabler/icons-vue'

const props = defineProps({
  modelValue: { type: [String, Number], default: '8' },
  min: { type: Number, default: 1 },
  max: { type: Number, default: 15 },
  n: { type: Number, default: 1 },
})
const emit = defineEmits(['update:modelValue', 'update:n'])

const open = ref(false), below = ref(false), root = ref(null), trackRef = ref(null)
const close = () => { open.value = false }
const POP_HEIGHT = 196

const clamp = v => {
  const n = Math.round(Number(v))
  if (!Number.isFinite(n)) return Math.max(props.min, Math.min(8, props.max))
  return Math.max(props.min, Math.min(props.max, n))
}

const current = computed(() => clamp(props.modelValue))
const draft = ref(String(current.value))
watch(current, v => { draft.value = String(v) })

const percent = computed(() => Math.max(0, Math.min(100, (current.value / props.max) * 100)))
const marks = computed(() => {
  const step = props.max / 3
  return [0, Math.round(step), Math.round(step * 2), props.max]
})

function toggle() {
  if (!open.value && root.value) {
    const button = root.value.getBoundingClientRect()
    const frame = root.value.closest('.vue-flow')?.getBoundingClientRect() || { top: 0, bottom: window.innerHeight }
    const above = button.top - frame.top, under = frame.bottom - button.bottom
    below.value = above < POP_HEIGHT && under > above
  }
  open.value = !open.value
}

function setSec(val) {
  const next = String(clamp(val))
  draft.value = next
  if (next !== String(props.modelValue)) emit('update:modelValue', next)
}

function pickAtClientX(clientX) {
  const rect = trackRef.value?.getBoundingClientRect()
  if (!rect || !rect.width) return
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
  setSec(Math.round(ratio * props.max))
}

function onTrackPointerDown(event) {
  event.preventDefault()
  pickAtClientX(event.clientX)
  const onMove = e => pickAtClientX(e.clientX)
  const onUp = () => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
}

function commitDraft() {
  setSec(draft.value)
}
</script>

<template>
  <div ref="root" v-click-outside="close" class="canvas-size-picker" @keydown.esc.stop="close">
    <button
      type="button"
      class="canvas-size-trigger"
      :class="{ 'is-open': open }"
      :aria-expanded="open"
      aria-haspopup="dialog"
      aria-label="选择视频生成时长和数量"
      @click="toggle"
    >
      <span>{{ current }}s<template v-if="n > 1"> · {{ n }} 条</template></span>
      <IconChevronDown :size="14" />
    </button>

    <Transition name="canvas-pop">
      <div v-if="open" class="canvas-duration-pop" :class="{ 'is-below': below }" role="dialog" aria-label="选择视频生成时长">
        <p class="canvas-duration-title">选择视频生成时长</p>
        <div class="canvas-duration-row">
          <div class="canvas-duration-slider">
            <div
              ref="trackRef"
              class="canvas-duration-track"
              role="slider"
              tabindex="0"
              aria-label="视频时长（秒）"
              :aria-valuemin="min"
              :aria-valuemax="max"
              :aria-valuenow="current"
              @pointerdown="onTrackPointerDown"
              @keydown.left.prevent="setSec(current - 1)"
              @keydown.down.prevent="setSec(current - 1)"
              @keydown.right.prevent="setSec(current + 1)"
              @keydown.up.prevent="setSec(current + 1)"
            >
              <span class="canvas-duration-fill" :style="{ width: percent + '%' }" />
              <span class="canvas-duration-thumb" :style="{ left: percent + '%' }" />
            </div>
            <div class="canvas-duration-marks">
              <button
                v-for="(mark, idx) in marks"
                :key="mark"
                type="button"
                :class="{ 'is-first': idx === 0, 'is-last': idx === marks.length - 1 }"
                :style="{ left: (mark / max * 100) + '%' }"
                @click="setSec(mark || min)"
              >{{ mark }}</button>
            </div>
          </div>

          <label class="canvas-duration-box">
            <input
              v-model="draft"
              type="number"
              inputmode="numeric"
              :min="min"
              :max="max"
              aria-label="输入视频时长（秒）"
              data-bare
              @blur="commitDraft"
              @keydown.enter.prevent="commitDraft"
            />
            <span>s</span>
          </label>
        </div>

        <p class="canvas-size-title">选择生成数量</p>
        <div class="canvas-size-tiers" role="radiogroup" aria-label="选择生成数量">
          <button v-for="count in 4" :key="count" type="button" role="radio" :aria-checked="count === n" :class="{ active: count === n }" @click="emit('update:n', count)">{{ count }}</button>
        </div>
      </div>
    </Transition>
  </div>
</template>
