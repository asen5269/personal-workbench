<script setup>
// 基于 TipTap 的提示词编辑器：纯文本（含 @图N）与内联原子图片标签双向同步；输入 @ 弹出已连线素材列表。
import { computed, inject, nextTick, onBeforeUnmount, provide, ref, watch } from 'vue'
import { Node, VueNodeViewRenderer, useEditor, EditorContent } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import CanvasMentionChip from './CanvasMentionChip.vue'
import { aiAssets, categoryLabel, loadAiAssets } from '../../state/ai-assets.js'

const props = defineProps({
  modelValue: { type: String, default: '' },
  nodeId: String,
  placeholder: String,
  ariaLabel: String,
  first: Boolean,
  isModal: Boolean,
})
const emit = defineEmits(['update:modelValue'])

const canvas = inject('canvas')
provide('canvasPromptNodeId', () => props.nodeId)

const ImageMention = Node.create({
  name: 'imageMention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return { index: { default: 1 } }
  },
  parseHTML() {
    return [{
      tag: 'span[data-canvas-mention]',
      getAttrs: el => ({ index: Number(el.getAttribute('data-canvas-mention')) || 1 }),
    }]
  },
  renderHTML({ node }) {
    return ['span', { 'data-canvas-mention': String(node.attrs.index) }, `@图${node.attrs.index}`]
  },
  renderText({ node }) {
    return `@图${node.attrs.index}`
  },
  addNodeView() {
    return VueNodeViewRenderer(CanvasMentionChip)
  },
})

// 纯文本（含 @图N） → TipTap JSON 文档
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
        content.push({ type: 'imageMention', attrs: { index: Number(m[1]) || 1 } })
        last = m.index + m[0].length
      }
      if (last < line.length) content.push({ type: 'text', text: line.slice(last) })
      return content.length ? { type: 'paragraph', content } : { type: 'paragraph' }
    }),
  }
}

// TipTap 文档 → 纯文本（含 @图N）
function docToPrompt(doc) {
  const lines = []
  doc.forEach(block => {
    let line = ''
    block.forEach(child => {
      if (child.type.name === 'imageMention') line += `@图${child.attrs.index}`
      else if (child.isText) line += child.text || ''
    })
    lines.push(line)
  })
  return lines.join('\n')
}

const mention = ref(null) // { from, to, query }
const active = ref(0)
let lastEmitted = props.modelValue || ''
let blurTimer = 0

const linkedOptions = computed(() => {
  if (!mention.value) return []
  const raw = mention.value.query.trim().toLowerCase()
  const num = raw.replace(/^图/, '')
  return (canvas?.references(props.nodeId) || []).filter(o =>
    !raw
    || String(o.index).startsWith(num)
    || String(o.name || '').toLowerCase().includes(raw),
  ).map(o => ({ ...o, kind: 'linked', key: `linked:${o.id}` }))
})

const libraryOptions = computed(() => {
  if (!mention.value) return []
  const raw = mention.value.query.trim().toLowerCase()
  const linkedLibIds = new Set((canvas?.references(props.nodeId) || []).map(o => o.libraryId).filter(Boolean))
  return aiAssets.value
    .filter(a => !linkedLibIds.has(a.id))
    .filter(a => !raw || String(a.name || '').toLowerCase().includes(raw) || String(a.tags || '').toLowerCase().includes(raw))
    .slice(0, 24)
    .map(a => ({ id: a.id, key: `lib:${a.id}`, kind: 'library', url: a.url, name: a.name, tag: categoryLabel(a.category), asset: a }))
})

const options = computed(() => [...linkedOptions.value, ...libraryOptions.value])
const open = computed(() => !!mention.value)

watch(open, isOpen => {
  if (isOpen) loadAiAssets().catch(() => {})
})

function detect(ed) {
  if (!ed) { mention.value = null; return }
  const { selection } = ed.state
  if (!selection.empty) { mention.value = null; return }
  const { $from } = selection
  const before = $from.parent.textBetween(0, $from.parentOffset, '\0', '\0')
  const match = before.match(/[@＠]([^\s@＠\0]{0,12})$/)
  if (!match) { mention.value = null; return }
  const from = selection.from - match[0].length
  const to = selection.from
  if (mention.value?.from !== from) active.value = 0
  mention.value = { from, to, query: match[1] }
}

async function pick(option) {
  const ed = editor.value, at = mention.value
  if (!ed || !at) return
  mention.value = null
  let index = 0
  if (option.kind === 'library') {
    index = await canvas?.attachLibraryAsset?.(props.nodeId, option.asset)
  } else {
    index = props.first ? (await canvas.linkReference(option.id, props.nodeId, true)) : option.index
  }
  if (!index) return
  ed.chain()
    .focus()
    .deleteRange({ from: at.from, to: at.to })
    .insertContent([
      { type: 'imageMention', attrs: { index } },
      { type: 'text', text: ' ' },
    ])
    .run()
}

const editor = useEditor({
  content: promptToDoc(props.modelValue),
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
    ImageMention,
  ],
  editorProps: {
    attributes: {
      class: 'canvas-tiptap-content',
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-label': props.ariaLabel || '提示词',
    },
    handleKeyDown(_view, event) {
      if (!open.value || event.isComposing) return false
      const count = options.value.length
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation()
        mention.value = null
        return true
      }
      if (!count) return false
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        active.value = (active.value + 1) % count
        return true
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        active.value = (active.value - 1 + count) % count
        return true
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        pick(options.value[Math.min(active.value, count - 1)])
        return true
      }
      return false
    },
    handlePaste(view, event) {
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

const isEmpty = computed(() => !(props.modelValue || '').length)

function focus() {
  nextTick(() => editor.value?.commands.focus('end'))
}
function insertMention(index) {
  if (!editor.value || !index) return
  editor.value.chain().focus().insertContent([
    { type: 'imageMention', attrs: { index } },
    { type: 'text', text: ' ' },
  ]).run()
}
defineExpose({ focus, insertMention })

onBeforeUnmount(() => {
  clearTimeout(blurTimer)
  editor.value?.destroy()
})
</script>

<template>
  <div class="canvas-editor-shell" :class="{ 'is-modal': isModal, 'is-empty': isEmpty }" :data-placeholder="placeholder">
    <EditorContent :editor="editor" class="canvas-tiptap" />
    <Transition name="canvas-pop">
      <div v-if="open" class="canvas-mention" :class="{ 'is-modal': isModal }" role="listbox" aria-label="引用素材与资产库">
        <p class="canvas-mention-head">输入 “@” 引用素材</p>
        <ul class="canvas-mention-list">
          <template v-if="linkedOptions.length">
            <li v-for="(option, i) in linkedOptions" :key="option.key" role="option" :aria-selected="i === active" :class="{ active: i === active }"
              @mousedown.prevent @mouseenter="active = i" @click="pick(option)">
              <img :src="option.url" alt="" loading="lazy" />
              <span class="canvas-mention-name" :title="option.name">{{ option.name }}</span>
              <small class="canvas-mention-tag">{{ first && option.index === 1 ? '首帧' : `图${option.index}` }}</small>
            </li>
          </template>
          <template v-if="libraryOptions.length">
            <li class="canvas-mention-section" role="presentation">资产库</li>
            <li v-for="(option, j) in libraryOptions" :key="option.key" role="option" :aria-selected="linkedOptions.length + j === active" :class="{ active: linkedOptions.length + j === active }"
              @mousedown.prevent @mouseenter="active = linkedOptions.length + j" @click="pick(option)">
              <img :src="option.url" alt="" loading="lazy" />
              <span class="canvas-mention-name" :title="option.name">{{ option.name }}</span>
              <small class="canvas-mention-tag">{{ option.tag }}</small>
            </li>
          </template>
          <li v-if="!options.length" class="is-empty" role="presentation">{{ mention.query ? '没有匹配的已连线素材或资产库图片' : '暂无已连线图片或资产库素材，可到「资产库」上传' }}</li>
        </ul>
      </div>
    </Transition>
  </div>
</template>
