<script setup>
// 图片生成 / 视频生成页的 @ 资产库引用包装器：包裹提示词输入框，输入 @ 弹出资产库列表，选中后回调接入参考图并替换光标处文本。
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { aiAssets, categoryLabel, loadAiAssets } from '../../state/ai-assets.js'

const emit = defineEmits(['pick'])
const root = ref(null)
const mention = ref(null) // { start, end, query }
const popStyle = ref({})
const active = ref(0)
let textarea = null
let blurTimer = 0

// 通过隐藏镜像节点测量 textarea 中指定字符偏移量的精确视口坐标
function measureCaret(el, pos) {
  const style = getComputedStyle(el)
  const mirror = document.createElement('div')
  const props = [
    'boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
    'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
    'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight',
    'textTransform', 'textIndent', 'wordSpacing', 'tabSize', 'overflowWrap', 'wordBreak',
  ]
  mirror.style.position = 'fixed'
  mirror.style.visibility = 'hidden'
  mirror.style.pointerEvents = 'none'
  mirror.style.top = '-9999px'
  mirror.style.left = '-9999px'
  mirror.style.whiteSpace = 'pre-wrap'
  for (const p of props) mirror.style[p] = style[p]
  mirror.textContent = el.value.slice(0, pos)
  const marker = document.createElement('span')
  marker.textContent = el.value.slice(pos, pos + 1) || '\u200b'
  mirror.appendChild(marker)
  document.body.appendChild(mirror)
  const rect = el.getBoundingClientRect()
  const left = rect.left + marker.offsetLeft - el.scrollLeft
  const top = rect.top + marker.offsetTop - el.scrollTop
  const height = marker.offsetHeight || parseFloat(style.lineHeight) || 20
  document.body.removeChild(mirror)
  return { left, top, bottom: top + height }
}

function updatePosition(pos) {
  if (!textarea) return
  const caret = measureCaret(textarea, pos)
  const popWidth = Math.min(300, window.innerWidth - 24)
  const left = Math.max(12, Math.min(caret.left, window.innerWidth - popWidth - 12))
  const spaceBelow = window.innerHeight - caret.bottom
  if (spaceBelow < 220 && caret.top > spaceBelow) {
    popStyle.value = { left: `${left}px`, bottom: `${window.innerHeight - caret.top + 6}px`, width: `${popWidth}px` }
  } else {
    popStyle.value = { left: `${left}px`, top: `${caret.bottom + 6}px`, width: `${popWidth}px` }
  }
}

const options = computed(() => {
  if (!mention.value) return []
  const raw = mention.value.query.trim().toLowerCase()
  return aiAssets.value
    .filter(a => !raw || String(a.name || '').toLowerCase().includes(raw) || String(a.tags || '').toLowerCase().includes(raw))
    .slice(0, 24)
})
const open = computed(() => !!mention.value)

watch(open, isOpen => {
  if (isOpen) loadAiAssets().catch(() => {})
})

function detect() {
  if (!textarea || textarea.selectionStart !== textarea.selectionEnd) { mention.value = null; return }
  const pos = textarea.selectionStart
  const before = textarea.value.slice(0, pos)
  const match = before.match(/[@＠]([^\s@＠]{0,16})$/)
  if (!match) { mention.value = null; return }
  const start = before.length - match[0].length
  if (mention.value?.start !== start) active.value = 0
  mention.value = { start, end: pos, query: match[1] }
  updatePosition(start)
}

function onInput(event) {
  if (!event.isComposing) detect()
}

function choose(asset) {
  const at = mention.value
  if (!at || !asset) return
  mention.value = null
  emit('pick', { asset, start: at.start, end: at.end, textarea })
}

function onKeydown(event) {
  if (!open.value || event.isComposing) return
  const count = options.value.length
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); mention.value = null; return }
  if (!count) return
  if (event.key === 'ArrowDown') { event.preventDefault(); active.value = (active.value + 1) % count }
  else if (event.key === 'ArrowUp') { event.preventDefault(); active.value = (active.value - 1 + count) % count }
  else if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); choose(options.value[Math.min(active.value, count - 1)]) }
}

function onBlur() {
  clearTimeout(blurTimer)
  blurTimer = setTimeout(() => {
    if (document.activeElement !== textarea) mention.value = null
  }, 150)
}

onMounted(() => {
  loadAiAssets().catch(() => {})
  textarea = root.value?.querySelector('textarea') || null
  if (!textarea) return
  textarea.addEventListener('input', onInput)
  textarea.addEventListener('compositionend', detect)
  textarea.addEventListener('click', detect)
  textarea.addEventListener('keyup', detect)
  textarea.addEventListener('keydown', onKeydown, true)
  textarea.addEventListener('blur', onBlur)
})

onBeforeUnmount(() => {
  clearTimeout(blurTimer)
  if (!textarea) return
  textarea.removeEventListener('input', onInput)
  textarea.removeEventListener('compositionend', detect)
  textarea.removeEventListener('click', detect)
  textarea.removeEventListener('keyup', detect)
  textarea.removeEventListener('keydown', onKeydown, true)
  textarea.removeEventListener('blur', onBlur)
})
</script>

<template>
  <div ref="root" class="studio-mention-wrap">
    <slot />
    <Teleport to="body">
      <Transition name="canvas-pop">
        <div v-if="open" class="studio-mention-pop" :style="popStyle" role="listbox" aria-label="从资产库引用参考图">
          <p class="studio-mention-head">输入 “@” 引用资产库素材</p>
          <ul class="studio-mention-list">
            <li
              v-for="(asset, i) in options"
              :key="asset.id"
              role="option"
              :aria-selected="i === active"
              :class="{ active: i === active }"
              @mousedown.prevent
              @mouseenter="active = i"
              @click="choose(asset)"
            >
              <img :src="asset.url" :alt="asset.name" loading="lazy" />
              <span class="studio-mention-name" :title="asset.name">{{ asset.name }}</span>
              <small class="studio-mention-tag">{{ categoryLabel(asset.category) }}</small>
            </li>
            <li v-if="!options.length" class="is-empty" role="presentation">
              {{ mention.query ? '资产库里没有匹配的素材' : '资产库还是空的，可到「AI 创作 → 资产库」上传' }}
            </li>
          </ul>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.studio-mention-wrap { position: relative; }
</style>
<style>
.studio-mention-pop { position: fixed; z-index: 3000; box-sizing: border-box; padding: 8px; border: 1px solid var(--color-line); border-radius: 14px; background: var(--color-base); box-shadow: 0 12px 32px color-mix(in srgb, var(--color-ink) 16%, transparent); transform-origin: left top; }
.studio-mention-head { margin: 2px 6px 6px; color: var(--color-faint); font-size: 11.5px; font-weight: 500; }
.studio-mention-list { max-height: 240px; margin: 0; padding: 0; overflow: auto; list-style: none; display: flex; flex-direction: column; gap: 2px; }
.studio-mention-list li { display: flex; align-items: center; gap: 10px; padding: 6px 8px; border-radius: 10px; cursor: pointer; transition: background var(--duration) var(--ease); }
.studio-mention-list li.active { background: color-mix(in oklab, var(--color-base) 93%, var(--color-ink)); }
.studio-mention-list img { flex: none; width: 34px; height: 34px; border-radius: 8px; object-fit: cover; background: var(--color-sunken); }
.studio-mention-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-ink); font-size: 13px; font-weight: 500; }
.studio-mention-tag { flex: none; color: var(--color-faint); font-size: 11.5px; }
.studio-mention-list li.is-empty { padding: 10px 8px; color: var(--color-muted); font-size: 12px; line-height: 1.55; cursor: default; }
</style>
