<script setup>
import { ref, watch, computed, inject } from 'vue'
import { useRouter } from 'vue-router'
import { NodeResizer } from '@vue-flow/node-resizer'
import CanvasNodeToolbar from './CanvasNodeToolbar.vue'
import { IconExternalLink } from '@tabler/icons-vue'
import CanvasHandles from './CanvasHandles.vue'
import CanvasNodeHead from './CanvasNodeHead.vue'
import { getNote } from '../../state/canvas.js'

defineOptions({ inheritAttrs: false })
const props = defineProps({ id: String, data: Object, selected: Boolean })
const router = useRouter()
const canvas = inject('canvas')
// 笔记卡只存笔记编号：标题和摘要每次从笔记里读，笔记改了这里跟着变；连到图片、视频卡上时，笔记全文就是提示词
const note = ref(null), gone = ref(false)
watch(() => props.data.noteId, async noteId => {
  note.value = null; gone.value = false
  try { note.value = await getNote(noteId) } catch { gone.value = true }
}, { immediate: true })
const title = computed(() => note.value?.title || props.data.title || '笔记')
const excerpt = computed(() => (note.value?.content || '').slice(0, 400))
const open = () => router.push({ path: '/notes', query: { note: props.data.noteId } })
</script>
<template>
  <div class="canvas-card canvas-note">
    <NodeResizer :is-visible="selected" :min-width="200" :min-height="120" />
    <CanvasNodeToolbar :selected="selected">
      <div class="canvas-toolbar"><button v-if="!gone" type="button" @click="open"><IconExternalLink :size="16" />打开笔记</button></div>
    </CanvasNodeToolbar>
    <CanvasNodeHead type="note" :label="data.label" @update:label="canvas.patch(id, { label: $event })" />
    <div class="canvas-note-body">
      <strong>{{ title }}</strong>
      <p v-if="gone" class="canvas-missing">这篇笔记已经不存在</p>
      <p v-else>{{ excerpt }}</p>
    </div>
    <CanvasHandles :input="false" />
  </div>
</template>
