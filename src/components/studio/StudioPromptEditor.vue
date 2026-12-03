<script setup>
// 图片生成 / 视频生成页的富文本提示词编辑器（TipTap）：
// 支持纯文本 @图N 与内联原子图片标签双向同步；输入 @ 在光标正下方弹出当前参考图 + 资产库素材，选中即插入标签并自动接入参考图。
import { computed, onBeforeUnmount, provide, ref, watch } from 'vue'
import { Node, VueNodeViewRenderer, useEditor, EditorContent } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import StudioMentionChip from './StudioMentionChip.vue'
import { aiAssets, categoryLabel, loadAiAssets } from '../../state/ai-assets.js'

const props = defineProps({
  modelValue: { type: String, default: '' },
  references: { type: Array, default: () => [] },
  placeholder: String,
  ariaLabel: String,
  disabled: Boolean,
  attachAsset: { type: Function, required: true }, // async (asset) => 1-based index (0 表示未加入)
})
const emit = defineEmits(['update:modelValue', 'submit'])

provide('studioPromptRefs', () => props.references || [])

const StudioMention = Node.create({
  name: 'studioMention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return { index: { default: 1 } }
  },
  parseHTML() {
    return [{
      tag: 'span[data-studio-mention]',
      getAttrs: el => ({ index: Number(el.getAttribute('data-studio-mention')) || 1 }),
    }]
  },
  renderHTML({ node }) {
    return ['span', { 'data-studio-mention': String(node.attrs.index) }, `@图${node.attrs.index}`]
  },
  renderText({ node }) {
    return `@图${node.attrs.index}`
  },
  addNodeView() {
    return VueNodeViewRenderer(StudioMentionChip)
  },
})

function promptToDoc(raw) {
  const lines = String(raw || '').split('\n')
  return {
    type: 'doc',
    content: lines.map(line => {
      const content = []
      const re = /[@＠]图(\d+)/g
      let last = 0, m
      while ((m = re.exec(line))) {
        if (m.index > last) content.push({ type: 'text', text: line.slice(last, m.index) })
        content.push({ type: 'studioMention', attrs: { index: Number(m[1]) || 1 } })
        last = m.index + m[0].length
      }
      if (last < line.length) content.push({ type: 'text', text: line.slice(last) })
      return content.length ? { type: 'paragraph', content } : { type: 'paragraph' }
    }),
  }
}

function docToPrompt(doc) {
  const lines = []
  doc.forEach(block => {
    let line = ''
    block.forEach(child => {
      if (child.type.name === 'studioMention') line += `@图${child.attrs.index}`
      else if (child.isText) line += child.text || ''
    })
    lines.push(line)
  })
  return lines.join('\n')
}

const mention = ref(null) // { from, to, query }
const popStyle = ref({})
const active = ref(0)
let lastEmitted = props.modelValue || ''
let blurTimer = 0

const refOptions = computed(() => {
  if (!mention.value) return []
  const raw = mention.value.query.trim().toLowerCase()
  const num = raw.replace(/^图/, '')
  return (props.references || []).map((r, i) => ({
    key: `ref:${r.id || i}`,
    kind: 'ref',
    index: i + 1,
    name: r.name || `图${i + 1}`,
    url: r.dataUrl,
    assetId: r.assetId || '',
  })).filter(o => !raw || String(o.index).startsWith(num) || String(o.name).toLowerCase().includes(raw))
})

const libraryOptions = computed(() => {
  if (!mention.value) return []
  const raw = mention.value.query.trim().toLowerCase()
  const attachedIds = new Set((props.references || []).map(r => r.assetId).filter(Boolean))
  return aiAssets.value
    .filter(a => !attachedIds.has(a.id))
    .filter(a => !raw || String(a.name || '').toLowerCase().includes(raw) || String(a.tags || '').toLowerCase().includes(raw))
    .slice(0, 24)
    .map(a => ({ key: `lib:${a.id}`, kind: 'library', name: a.name, url: a.url, tag: categoryLabel(a.category), asset: a }))
})

const options = computed(() => [...refOptions.value, ...libraryOptions.value])
const open = computed(() => !!mention.value)

watch(open, isOpen => {
  if (isOpen) loadAiAssets().catch(() => {})
})

function updatePopPosition(ed, pos) {
  try {
    const coords = ed.view.coordsAtPos(pos)
    const popWidth = Math.min(300, window.innerWidth - 24)
    const left = Math.max(12, Math.min(coords.left, window.innerWidth - popWidth - 12))
    const spaceBelow = window.innerHeight - coords.bottom
    if (spaceBelow < 220 && coords.top > spaceBelow) {
      popStyle.value = { left: `${left}px`, bottom: `${window.innerHeight - coords.top + 6}px`, width: `${popWidth}px` }
    } else {
      popStyle.value = { left: `${left}px`, top: `${coords.bottom + 6}px`, width: `${popWidth}px` }
    }
  } catch {}
}

function detect(ed) {
  if (!ed) { mention.value = null; return }
  const { selection } = ed.state
  if (!selection.empty) { mention.value = null; return }
  const { $from } = selection
  const before = $from.parent.textBetween(0, $from.parentOffset, '\0', '\0')
  const match = before.match(/[@＠]([^\s@＠\0]{0,16})$/)
  if (!match) { mention.value = null; return }
  const from = selection.from - match[0].length
  const to = selection.from
  if (mention.value?.from !== from) active.value = 0
  mention.value = { from, to, query: match[1] }
  updatePopPosition(ed, from)
}

async function pick(option) {
  const ed = editor.value, at = mention.value
  if (!ed || !at) return
  mention.value = null
  let index = 0
  if (option.kind === 'library') {
    index = await props.attachAsset(option.asset)
  } else {
    index = option.index
  }
  if (!index) return
  ed.chain()
    .focus()
    .deleteRange({ from: at.from, to: at.to })
    .insertContent([
      { type: 'studioMention', attrs: { index } },
      { type: 'text', text: ' ' },
    ])
    .run()
}

const editor = useEditor({
  content: promptToDoc(props.modelValue),
  editable: !props.disabled,
  extensions: [
    StarterKit.configure({
      heading: false,
      blockquote: false,
      bulletList: false,
      orderedList: false,
      listItem: false,
      codeBlock: false,
      code: false,
      bold: false,
      italic: false,
      strike: false,
      horizontalRule: false,
      hardBreak: false,
    }),
    StudioMention,
  ],
  editorProps: {
    attributes: {
      class: 'studio-tiptap-content',
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-label': props.ariaLabel || '提示词',
    },
    handleKeyDown(_view, event) {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault()
        emit('submit')
        return true
      }
      if (!open.value || event.isComposing) return false
      const count = options.value.length
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); mention.value = null; return true }
      if (!count) return false
      if (event.key === 'ArrowDown') { event.preventDefault(); active.value = (active.value + 1) % count; return true }
      if (event.key === 'ArrowUp') { event.preventDefault(); active.value = (active.value - 1 + count) % count; return true }
      if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); pick(options.value[Math.min(active.value, count - 1)]); return true }
      return false
    },
    handlePaste(_view, event) {
      const text = event.clipboardData?.getData('text/plain')
      if (!text || !/[@＠]图\d+/.test(text)) return false
      event.preventDefault()
      const doc = promptToDoc(text)
      editor.value?.chain().focus().insertContent(doc.content).run()
      return true
    },
  },
  onUpdate({ editor: ed }) {
    const next = docToPrompt(ed.state.doc)
    lastEmitted = next
    emit('update:modelValue', next)
    detect(ed)
  },
  onSelectionUpdate({ editor: ed }) {
    detect(ed)
  },
  onBlur() {
    clearTimeout(blurTimer)
    blurTimer = setTimeout(() => {
      if (!editor.value?.isFocused) mention.value = null
    }, 150)
  },
})

watch(() => props.modelValue, value => {
  const next = value || ''
  if (next === lastEmitted || !editor.value) return
  lastEmitted = next
  editor.value.commands.setContent(promptToDoc(next), false)
})

watch(() => props.disabled, disabled => {
  editor.value?.setEditable(!disabled)
})

const isEmpty = computed(() => !(props.modelValue || '').length)

onBeforeUnmount(() => {
  clearTimeout(blurTimer)
  editor.value?.destroy()
})
</script>

<template>
  <div class="studio-editor-shell" :class="{ 'is-empty': isEmpty, 'is-disabled': disabled }" :data-placeholder="placeholder">
    <EditorContent :editor="editor" class="studio-tiptap" />
    <Teleport to="body">
      <Transition name="canvas-pop">
        <div v-if="open" class="studio-mention-pop" :style="popStyle" role="listbox" aria-label="引用参考图或资产库">
          <p class="studio-mention-head">输入 “@” 引用素材</p>
          <ul class="studio-mention-list">
            <template v-if="refOptions.length">
              <li
                v-for="(option, i) in refOptions"
                :key="option.key"
                role="option"
                :aria-selected="i === active"
                :class="{ active: i === active }"
                @mousedown.prevent
                @mouseenter="active = i"
                @click="pick(option)"
              >
                <img :src="option.url" :alt="option.name" loading="lazy" />
                <span class="studio-mention-name" :title="option.name">{{ option.name }}</span>
                <small class="studio-mention-tag">图{{ option.index }}</small>
              </li>
            </template>
            <template v-if="libraryOptions.length">
              <li class="studio-mention-section" role="presentation">资产库</li>
              <li
                v-for="(option, j) in libraryOptions"
                :key="option.key"
                role="option"
                :aria-selected="refOptions.length + j === active"
                :class="{ active: refOptions.length + j === active }"
                @mousedown.prevent
                @mouseenter="active = refOptions.length + j"
                @click="pick(option)"
              >
                <img :src="option.url" :alt="option.name" loading="lazy" />
                <span class="studio-mention-name" :title="option.name">{{ option.name }}</span>
                <small class="studio-mention-tag">{{ option.tag }}</small>
              </li>
            </template>
            <li v-if="!options.length" class="is-empty" role="presentation">
              {{ mention.query ? '没有匹配的参考图或资产库素材' : '资产库还是空的，可到「AI 创作 → 资产库」上传' }}
            </li>
          </ul>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style>
.studio-editor-shell { position: relative; width: 100%; }
.studio-editor-shell.is-disabled { opacity: .6; pointer-events: none; }
.studio-editor-shell.is-empty::before { content: attr(data-placeholder); position: absolute; left: 12px; top: 10px; right: 12px; color: var(--color-faint); font-size: 14px; line-height: 1.65; pointer-events: none; }
.studio-tiptap { min-height: 126px; max-height: 320px; padding: 10px 12px; overflow-y: auto; cursor: text; }
.studio-tiptap-content { min-height: 106px; outline: none !important; border: 0 !important; box-shadow: none !important; color: var(--color-ink); font: inherit; font-size: 14px; line-height: 1.65; word-break: break-word; }
.studio-tiptap-content:focus, .studio-tiptap-content:focus-visible { outline: none !important; box-shadow: none !important; }
.studio-tiptap-content p { margin: 0; }
.studio-mention-chip { display: inline-flex; align-items: center; gap: 5px; vertical-align: -4px; margin: 0 2px; padding: 2px 7px 2px 3px; border-radius: 7px; background: color-mix(in oklab, var(--color-ink) 7%, transparent); color: var(--color-ink); font-size: 12.5px; font-weight: 500; line-height: 1.35; cursor: default; user-select: none; transition: background var(--duration) var(--ease), box-shadow var(--duration) var(--ease); }
.studio-mention-chip:hover { background: color-mix(in oklab, var(--color-ink) 12%, transparent); }
.studio-mention-chip.is-selected { box-shadow: 0 0 0 1.5px var(--color-accent); background: var(--color-accent-soft); }
.studio-mention-chip.is-missing { color: var(--color-muted); opacity: .75; }
.studio-mention-chip img { display: block; flex: none; width: 18px; height: 18px; border-radius: 4px; object-fit: cover; background: var(--color-sunken); }
.studio-mention-chip-label { max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.studio-mention-pop { position: fixed; z-index: 3000; box-sizing: border-box; padding: 8px; border: 1px solid var(--color-line); border-radius: 14px; background: var(--color-base); box-shadow: 0 12px 32px color-mix(in srgb, var(--color-ink) 16%, transparent); transform-origin: left top; }
.studio-mention-head { margin: 2px 6px 6px; color: var(--color-faint); font-size: 11.5px; font-weight: 500; }
.studio-mention-list { max-height: 240px; margin: 0; padding: 0; overflow: auto; list-style: none; display: flex; flex-direction: column; gap: 2px; }
.studio-mention-list li { display: flex; align-items: center; gap: 10px; padding: 6px 8px; border-radius: 10px; cursor: pointer; transition: background var(--duration) var(--ease); }
.studio-mention-list li.active { background: color-mix(in oklab, var(--color-base) 93%, var(--color-ink)); }
.studio-mention-list li.studio-mention-section { margin-top: 4px; padding: 6px 8px 3px; border-top: 1px solid var(--color-line-soft); border-radius: 0; color: var(--color-faint); font-size: 11px; font-weight: 500; cursor: default; }
.studio-mention-list li.studio-mention-section:first-child { margin-top: 0; padding-top: 2px; border-top: 0; }
.studio-mention-list img { flex: none; width: 34px; height: 34px; border-radius: 8px; object-fit: cover; background: var(--color-sunken); }
.studio-mention-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-ink); font-size: 13px; font-weight: 500; }
.studio-mention-tag { flex: none; color: var(--color-faint); font-size: 11.5px; }
.studio-mention-list li.is-empty { padding: 10px 8px; color: var(--color-muted); font-size: 12px; line-height: 1.55; cursor: default; }
</style>
