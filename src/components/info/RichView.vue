<script setup>
import { watch, onBeforeUnmount } from 'vue'
import { useEditor, EditorContent } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import Image from '@tiptap/extension-image'
import { notesHtml } from '../../utils/rich-text.js'

// 只读显示富文本备注。用编辑器的结构来渲染，只会出现编辑器认识的标签。
const props = defineProps({ html: { type: String, default: '' } })
const editor = useEditor({
  content: notesHtml(props.html),
  editable: false,
  extensions: [StarterKit.configure({ link: { openOnClick: true, HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer' } } }), Image],
})
watch(() => props.html, html => editor.value?.commands.setContent(notesHtml(html), { emitUpdate: false }))
onBeforeUnmount(() => editor.value?.destroy())
</script>

<template><EditorContent class="rich-view" :editor="editor" /></template>
