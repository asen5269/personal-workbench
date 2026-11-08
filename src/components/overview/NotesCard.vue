<script setup>
import { ref, onMounted, onUnmounted } from 'vue'
import { IconNotes, IconPlus } from '@tabler/icons-vue'
const emit = defineEmits(['navigate'])
onMounted(() => loadRecentNotes())
onUnmounted(() => notesRequest?.abort())
// 每日笔记
const recentNotes = ref([])
const notesState = ref('loading')
let notesRequest

async function loadRecentNotes() {
  notesRequest?.abort()
  const controller = new AbortController()
  notesRequest = controller
  notesState.value = 'loading'
  try {
    const res = await fetch('/api/notes?size=3', { signal: controller.signal })
    if (!res.ok) throw Error('读取失败')
    const data = await res.json()
    recentNotes.value = data.items || []
    notesState.value = 'ready'
  } catch {
    if (!controller.signal.aborted) notesState.value = 'error'
  }
}

function formatShortDate(timestamp) {
  return timestamp ? new Date(timestamp).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }) : ''
}
</script>

<template>
  <section class="ov-card" aria-labelledby="ov-notes-title">
          <div class="ov-card-head">
            <h2 id="ov-notes-title" class="ov-card-title">
              <IconNotes :size="17" aria-hidden="true" />
              每日笔记
            </h2>
            <div class="ov-card-actions">
              <el-button plain class="ov-notes-write" aria-label="写笔记" @click="emit('navigate', 'notes')"><IconPlus :size="14" aria-hidden="true" />写笔记</el-button>
              <el-button text type="primary" @click="emit('navigate', 'notes')">查看全部 →</el-button>
            </div>
          </div>

          <p v-if="notesState === 'loading'" class="ov-empty" role="status">正在读取…</p>
          <div v-else-if="notesState === 'error'" class="ov-empty" role="alert">
            <span>笔记暂时无法读取</span>
            <el-button text type="primary" @click="loadRecentNotes">重试</el-button>
          </div>
          <ul v-else-if="recentNotes.length" class="ov-notes-list">
            <li v-for="note in recentNotes" :key="note.id">
              <button type="button" class="ov-note-item" @click="emit('navigate', 'notes', { note: note.id })">
                <span class="ov-note-top">
                  <span class="ov-note-title">{{ note.title || '无标题笔记' }}</span>
                  <span class="ov-note-date">{{ formatShortDate(note.created) }}</span>
                </span>
                <span v-if="note.content" class="ov-note-snippet">{{ note.content }}</span>
                <span v-if="note.category" class="ov-note-cat">{{ note.category }}</span>
              </button>
            </li>
          </ul>
          <div v-else class="ov-empty">
            <strong>还没有笔记</strong>
            <span>随手记下今天的想法、灵感和见闻。</span>
            <el-button text type="primary" @click="emit('navigate', 'notes')">写第一篇笔记</el-button>
          </div>
        </section>
</template>
