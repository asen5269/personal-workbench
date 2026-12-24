<script setup>
// 画布 Agent 对话富文本输入框（基于 TipTap，对齐 CanvasPromptEditor.vue）：
// - 输入 @ 触发三级素材联想（画布节点 / AI 资产库 / 短剧资产），选中后在光标处插入内联原子标签芯片（CanvasAgentMentionChip）
// - 点击上方参考托盘缩略图同样直接插入内联原子标签芯片，退格键整体删除，告别冗长纯文本 @名称
// - 支持 Enter 发送（内置中文输入法 IME 组字保护）、Shift+Enter 换行与 Ctrl/⌘+V 粘贴图片上传
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { Node as TiptapNode, VueNodeViewRenderer, useEditor, EditorContent } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import CanvasAgentMentionChip from './CanvasAgentMentionChip.vue'
import { isImeEnter } from '../../utils/ime.js'

const props = defineProps({
  modelValue: { type: String, default: '' },
  placeholder: { type: String, default: '' },
  ariaLabel: { type: String, default: '向画布 Agent 发送指令' },
  disabled: { type: Boolean, default: false },
  autofocus: { type: Boolean, default: false },
  slashEnabled: { type: Boolean, default: false },
})

const emit = defineEmits([
  'update:modelValue',
  'submit',
  'focus',
  'paste-files',
  'mention-change', // { open, query }
  'mention-key',    // 'up' | 'down' | 'enter' | 'escape'
  'slash-change',   // { open, query }
  'slash-key',      // 'up' | 'down' | 'enter' | 'escape'
])

const AgentMention = TiptapNode.create({
  name: 'agentMention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      refKey: { default: '' },
      label: { default: '引用' },
      thumbUrl: { default: '' },
      nodeType: { default: 'image' },
    }
  },
  parseHTML() {
    return [{
      tag: 'span[data-agent-mention]',
      getAttrs: el => ({
        refKey: el.getAttribute('data-agent-mention') || '',
        label: el.getAttribute('data-label') || '引用',
        thumbUrl: el.getAttribute('data-thumb') || '',
        nodeType: el.getAttribute('data-node-type') || 'image',
      }),
    }]
  },
  renderHTML({ node }) {
    return [
      'span',
      {
        'data-agent-mention': node.attrs.refKey || '',
        'data-label': node.attrs.label || '',
        'data-thumb': node.attrs.thumbUrl || '',
        'data-node-type': node.attrs.nodeType || 'image',
      },
      `@${node.attrs.label}`,
    ]
  },
  renderText({ node }) {
    return `@${node.attrs.label}`
  },
  addNodeView() {
    return VueNodeViewRenderer(CanvasAgentMentionChip)
  },
})

function textToDoc(raw) {
  const lines = String(raw || '').split('\n')
  return {
    type: 'doc',
    content: lines.map(line => (line ? { type: 'paragraph', content: [{ type: 'text', text: line }] } : { type: 'paragraph' })),
  }
}

function docToPrompt(doc) {
  const lines = []
  doc.forEach(block => {
    let line = ''
    block.forEach(child => {
      if (child.type.name === 'agentMention') line += `@${child.attrs.label}`
      else if (child.isText) line += child.text || ''
    })
    lines.push(line)
  })
  return lines.join('\n')
}

const mentionState = ref(null) // { from, to, query }
const slashState = ref(null)   // { from, to, query }
const docHasChip = ref(false)
let lastEmitted = props.modelValue || ''
let blurTimer = 0

function syncMention(next) {
  mentionState.value = next
  emit('mention-change', next ? { open: true, query: next.query } : { open: false, query: '' })
}

function syncSlash(next) {
  slashState.value = next
  emit('slash-change', next ? { open: true, query: next.query } : { open: false, query: '' })
}

function detectTriggers(ed) {
  if (!ed) {
    if (mentionState.value) syncMention(null)
    if (slashState.value) syncSlash(null)
    return
  }
  const { selection } = ed.state
  if (!selection.empty) {
    if (mentionState.value) syncMention(null)
    if (slashState.value) syncSlash(null)
    return
  }
  const { $from } = selection
  // 用 \0 表示原子节点占位，避免紧贴着上一个标签芯片误匹配
  const before = $from.parent.textBetween(0, $from.parentOffset, '\0', '\0')

  const atMatch = before.match(/(?:^|[\s\0])([@＠]([^\s@＠\0]{0,24}))$/)
  if (atMatch) {
    if (slashState.value) syncSlash(null)
    const token = atMatch[1]
    syncMention({ from: selection.from - token.length, to: selection.from, query: atMatch[2] || '' })
    return
  }
  if (mentionState.value) syncMention(null)

  if (props.slashEnabled) {
    const slashMatch = before.match(/(?:^|[\s\0])(\/([^\s/\0]{0,20}))$/)
    if (slashMatch) {
      const token = slashMatch[1]
      syncSlash({ from: selection.from - token.length, to: selection.from, query: slashMatch[2] || '' })
      return
    }
  }
  if (slashState.value) syncSlash(null)
}

function countChips(doc) {
  let found = false
  doc.descendants(node => {
    if (node.type.name === 'agentMention') { found = true; return false }
    return true
  })
  docHasChip.value = found
}

const editor = useEditor({
  content: textToDoc(props.modelValue),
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
    AgentMention,
  ],
  editorProps: {
    attributes: {
      class: 'canvas-tiptap-content cag-tiptap-content',
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-label': props.ariaLabel,
    },
    handleKeyDown(_view, event) {
      if (mentionState.value && !isImeEnter(event)) {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          emit('mention-key', 'down')
          return true
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          emit('mention-key', 'up')
          return true
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          event.preventDefault()
          emit('mention-key', 'enter')
          return true
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          syncMention(null)
          emit('mention-key', 'escape')
          return true
        }
      }

      if (slashState.value && !isImeEnter(event)) {
        if (event.key === 'ArrowDown') { event.preventDefault(); emit('slash-key', 'down'); return true }
        if (event.key === 'ArrowUp') { event.preventDefault(); emit('slash-key', 'up'); return true }
        if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); emit('slash-key', 'enter'); return true }
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          syncSlash(null)
          emit('slash-key', 'escape')
          return true
        }
      }

      if (event.key === 'Enter' && !event.shiftKey) {
        if (isImeEnter(event)) return false
        event.preventDefault()
        emit('submit')
        return true
      }
      return false
    },
    handlePaste(_view, event) {
      const files = [...(event.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'))
      if (files.length) {
        event.preventDefault()
        emit('paste-files', files)
        return true
      }
      return false
    },
  },
  onCreate({ editor: ed }) {
    if (props.autofocus && !props.disabled) {
      requestAnimationFrame(() => ed.commands.focus('end'))
    }
  },
  onFocus() {
    if (isEmpty.value) {
      // 确保空文档聚焦时 WKWebView 的 DOM Selection 锚定在 <p> 内部而非根 div
      const dom = editor.value?.view?.dom
      const sel = window.getSelection?.()
      if (dom && sel) {
        const firstP = dom.firstElementChild
        const anchoredInP = sel.rangeCount > 0 && firstP && firstP.contains(sel.anchorNode)
        if (firstP && !anchoredInP) {
          try {
            const range = document.createRange()
            range.setStart(firstP, 0)
            range.collapse(true)
            sel.removeAllRanges()
            sel.addRange(range)
          } catch {}
        }
      }
    }
    emit('focus')
  },
  onUpdate({ editor: ed }) {
    countChips(ed.state.doc)
    const next = docToPrompt(ed.state.doc)
    lastEmitted = next
    emit('update:modelValue', next)
    detectTriggers(ed)
  },
  onSelectionUpdate({ editor: ed }) {
    detectTriggers(ed)
  },
  onBlur() {
    clearTimeout(blurTimer)
    blurTimer = setTimeout(() => {
      if (!editor.value?.isFocused) {
        if (mentionState.value) syncMention(null)
        if (slashState.value) syncSlash(null)
      }
    }, 180)
  },
})

watch(() => props.disabled, val => {
  editor.value?.setEditable(!val)
})

watch(() => props.modelValue, value => {
  const next = value || ''
  if (next === lastEmitted || !editor.value) return
  lastEmitted = next
  if (!next) {
    editor.value.commands.clearContent(false)
    docHasChip.value = false
    syncMention(null)
  } else {
    editor.value.commands.setContent(textToDoc(next), false)
    countChips(editor.value.state.doc)
  }
})

const shellRef = ref(null)
const isEmpty = computed(() => !(props.modelValue || '').length && !docHasChip.value)

/**
 * 同步聚焦编辑区并校准 DOM Selection（修复 macOS Tauri WKWebView 点击不显示光标/失焦问题）：
 * TipTap v3 的 commands.focus() 通过 UA 中的 "Safari" 判断是否同步调用 dom.focus()，
 * 而 WKWebView 的 UA 不含 "Safari"，会延迟到 rAF 导致脱离用户点击手势。
 */
function syncDomFocus(placeAtEnd = false) {
  const ed = editor.value
  if (!ed || props.disabled) return
  const dom = ed.view?.dom
  if (!dom) return

  if (document.activeElement !== dom) {
    try { dom.focus({ preventScroll: true }) } catch { dom.focus() }
  }

  if (placeAtEnd) {
    const endPos = ed.state.doc.content.size
    if (ed.state.selection.from !== endPos || ed.state.selection.to !== endPos) {
      try { ed.commands.setTextSelection(endPos) } catch {}
    }
  }

  const sel = window.getSelection?.()
  if (sel) {
    const inEditor = sel.rangeCount > 0 && dom.contains(sel.anchorNode)
    const onRootDiv = inEditor && sel.anchorNode === dom
    if (!inEditor || onRootDiv || isEmpty.value) {
      const targetBlock = placeAtEnd
        ? (dom.lastElementChild || dom)
        : (dom.firstElementChild || dom)
      try {
        const range = document.createRange()
        if (isEmpty.value || targetBlock.childNodes.length === 0) {
          range.setStart(targetBlock, 0)
          range.collapse(true)
        } else {
          range.selectNodeContents(targetBlock)
          range.collapse(false)
        }
        sel.removeAllRanges()
        sel.addRange(range)
      } catch {}
    }
  }

  try { ed.view.focus() } catch {}
}

function focus() {
  const run = () => {
    if (!editor.value || props.disabled) return
    syncDomFocus(true)
  }
  if (editor.value) run()
  else nextTick(run)
}

function clear() {
  if (!editor.value) return
  lastEmitted = ''
  docHasChip.value = false
  syncMention(null)
  syncSlash(null)
  editor.value.commands.clearContent(false)
  emit('update:modelValue', '')
}

/** 替换正在输入的 /query 区间（或向光标处插入文本，如 Goal 目标：） */
function replaceSlash(text = '') {
  const ed = editor.value
  if (!ed) return ''
  const sl = slashState.value
  syncSlash(null)
  const chain = ed.chain().focus()
  if (sl) chain.deleteRange({ from: sl.from, to: sl.to })
  if (text) chain.insertContent(text)
  chain.run()
  return docToPrompt(ed.state.doc)
}

/** 在当前光标（或正在输入的 @query 区间）插入一个原子引用标签芯片 */
function insertMentionChip({ refKey = '', label = '引用', thumbUrl = '', nodeType = 'image' } = {}) {
  const ed = editor.value
  if (!ed) return
  const at = mentionState.value
  syncMention(null)
  const chain = ed.chain().focus()
  if (at) {
    chain.deleteRange({ from: at.from, to: at.to })
  }
  chain.insertContent([
    {
      type: 'agentMention',
      attrs: {
        refKey,
        label: String(label || '引用').slice(0, 48),
        thumbUrl: thumbUrl || '',
        nodeType: nodeType || 'image',
      },
    },
    { type: 'text', text: ' ' },
  ]).run()
}

/** 点击底部「@ 引用」按钮时在光标处插入 @ 并触发联想浮层 */
function triggerAt() {
  const ed = editor.value
  if (!ed) return
  if (mentionState.value) {
    syncMention(null)
    return
  }
  const { selection } = ed.state
  const { $from } = selection
  const before = $from.parent.textBetween(0, $from.parentOffset, ' ', ' ')
  const needSpace = before.length > 0 && !/\s$/.test(before)
  ed.chain().focus().insertContent(`${needSpace ? ' ' : ''}@`).run()
}

function onShellMouseDown(event) {
  if (event.button !== 0 || props.disabled || !editor.value) return
  const dom = editor.value.view?.dom
  if (!dom) return
  if (isEmpty.value) {
    event.preventDefault()
    syncDomFocus(true)
    return
  }
  // 非空状态下：点击在段落文字/标签芯片内部交给原生选区处理；点击在空白区域（段落下方或壳体边缘）则同步聚焦到末尾
  const target = event.target
  const insideBlock = Boolean(
    target
    && typeof target.nodeType === 'number'
    && [...dom.children].some(ch => ch === target || ch.contains(target)),
  )
  if (!insideBlock) {
    event.preventDefault()
    syncDomFocus(true)
  }
}

function onShellClick(event) {
  if (props.disabled || !editor.value) return
  const dom = editor.value.view?.dom
  if (dom && document.activeElement !== dom) {
    syncDomFocus(true)
  } else if (!event.target?.closest?.('.ProseMirror')) {
    syncDomFocus(true)
  }
}

defineExpose({ focus, clear, insertMentionChip, triggerAt, replaceSlash })

onBeforeUnmount(() => {
  clearTimeout(blurTimer)
  editor.value?.destroy()
})
</script>

<template>
  <div
    ref="shellRef"
    class="canvas-editor-shell cag-editor-shell"
    :class="{ 'is-empty': isEmpty }"
    :data-placeholder="placeholder"
    @mousedown="onShellMouseDown"
    @click="onShellClick"
  >
    <EditorContent :editor="editor" class="canvas-tiptap cag-tiptap" />
  </div>
</template>
