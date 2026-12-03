<script setup>
// 图片卡的出图参数：比例、分辨率、张数放在同一个弹窗里。按钮上显示当前组合，点开后依次选比例（带形状预览）、分辨率、张数。
// 弹窗直接画在参数面板里（不挂到 body）：开关没有延迟，参数面板收起时弹窗跟着一起淡出。
// 一般往上弹；卡片靠近画布顶边、上面放不下时往下弹。
import { computed, ref } from 'vue'
import { ClickOutside as vClickOutside } from 'element-plus'
import { IconChevronDown, IconArrowsDiagonal, IconSparkles } from '@tabler/icons-vue'
import { IMAGE_RATIOS, IMAGE_TIERS } from '../../state/canvas.js'

const props = defineProps({ ratio: String, tier: String, n: { type: Number, default: 1 } })
const emit = defineEmits(['update:ratio', 'update:tier', 'update:n'])
const open = ref(false), below = ref(false), root = ref(null)
const close = () => { open.value = false }
// 默认往上弹；按钮上方离画布顶边不够放下弹窗（约 180px）、而下方更宽裕时，改成往下弹
const POP_HEIGHT = 180
function toggle() {
  if (!open.value && root.value) {
    const button = root.value.getBoundingClientRect()
    const frame = root.value.closest('.vue-flow')?.getBoundingClientRect() || { top: 0, bottom: window.innerHeight }
    const above = button.top - frame.top, under = frame.bottom - button.bottom
    below.value = above < POP_HEIGHT && under > above
  }
  open.value = !open.value
}

const ratioLabel = r => (r === 'auto' ? '智能' : r)
const tierLabel = computed(() => IMAGE_TIERS.find(([value]) => value === props.tier)?.[1] || props.tier)
// 形状预览：长边固定 12px，按比例算短边
function shape(r) {
  const [w, h] = String(r).split(':').map(Number)
  if (!w || !h) return { width: '11px', height: '11px' }
  const k = 12 / Math.max(w, h)
  return { width: `${Math.round(w * k)}px`, height: `${Math.round(h * k)}px` }
}
</script>

<template>
  <div ref="root" v-click-outside="close" class="canvas-size-picker" @keydown.esc.stop="close">
    <button type="button" class="canvas-size-trigger" :class="{ 'is-open': open }" :aria-expanded="open" aria-haspopup="dialog" aria-label="画面比例、分辨率和张数" @click="toggle">
      <span>{{ ratioLabel(ratio) }} · {{ tierLabel }} · {{ n }} 张</span>
      <IconChevronDown :size="14" />
    </button>

    <Transition name="canvas-pop">
      <div v-if="open" class="canvas-size-pop" :class="{ 'is-below': below }" role="dialog" aria-label="画面比例、分辨率和张数">
        <div class="canvas-size-ratios" role="radiogroup" aria-label="画面比例">
          <button v-for="r in IMAGE_RATIOS" :key="r" type="button" role="radio" :aria-checked="r === ratio" :class="{ active: r === ratio }" @click="emit('update:ratio', r)">
            <span class="canvas-size-shape" aria-hidden="true">
              <i v-if="r === 'auto'" class="is-auto"><IconArrowsDiagonal :size="8" /></i>
              <i v-else :style="shape(r)" />
            </span>
            <span>{{ ratioLabel(r) }}</span>
          </button>
        </div>
        <p class="canvas-size-title">分辨率</p>
        <div class="canvas-size-tiers" role="radiogroup" aria-label="分辨率">
          <button v-for="[value, label] in IMAGE_TIERS" :key="value" type="button" role="radio" :aria-checked="value === tier" :class="{ active: value === tier }" @click="emit('update:tier', value)">
            <span>{{ label }}</span>
            <IconSparkles v-if="value === '4k'" class="canvas-size-star" :size="11" aria-hidden="true" />
          </button>
        </div>
        <p class="canvas-size-title">选择生成数量</p>
        <div class="canvas-size-tiers" role="radiogroup" aria-label="选择生成数量">
          <button v-for="count in 4" :key="count" type="button" role="radio" :aria-checked="count === n" :class="{ active: count === n }" @click="emit('update:n', count)">{{ count }}</button>
        </div>
      </div>
    </Transition>
  </div>
</template>
