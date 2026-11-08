<script setup>
import { ref, computed, nextTick, onMounted, onUnmounted } from 'vue'
import { IconBook, IconFileText } from '@tabler/icons-vue'
import { listBooks } from '../../utils/bookshelf-storage.js'
const emit = defineEmits(['navigate'])
onMounted(() => { loadBooks(); loadFiles() })
onUnmounted(() => filesRequest?.abort())
function formatShortDate(timestamp) {
  return timestamp ? new Date(timestamp).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }) : ''
}
// 书架与资料库
const knowledgeTab = ref('bookshelf')
const books = ref([])
const files = ref([])
const booksState = ref('loading')
const filesState = ref('loading')
let filesRequest

async function loadBooks() {
  booksState.value = 'loading'
  try {
    const rows = await listBooks()
    let marks = {}
    try { marks = JSON.parse(localStorage.getItem('bookshelf-reading') || '{}') || {} } catch {}
    books.value = rows
      .sort((a, b) => (marks[b.id]?.time || 0) - (marks[a.id]?.time || 0) || b.created - a.created)
      .slice(0, 3)
      .map(item => ({
        ...item,
        name: item.title,
        detail: marks[item.id] ? `已读 ${Math.max(0, Math.min(100, Number(marks[item.id].progress) || 0))}%` : '未开始',
      }))
    booksState.value = 'ready'
  } catch {
    booksState.value = 'error'
  }
}

async function loadFiles() {
  filesRequest?.abort()
  const controller = new AbortController()
  filesRequest = controller
  filesState.value = 'loading'
  try {
    const res = await fetch('/api/library/recent', { signal: controller.signal })
    if (!res.ok) throw Error('读取失败')
    const data = await res.json()
    files.value = (data.items || []).slice(0, 3).map(item => ({ ...item, detail: formatShortDate(item.created) }))
    filesState.value = 'ready'
  } catch {
    if (!controller.signal.aborted) filesState.value = 'error'
  }
}

function focusTab(name) {
  knowledgeTab.value = name
  nextTick(() => document.getElementById('ov-tab-' + name)?.focus())
}

const knowledge = computed(() => knowledgeTab.value === 'bookshelf'
  ? { name: 'bookshelf', title: '书架', icon: IconBook, items: books.value, state: booksState.value, reload: loadBooks, empty: '书架还没有导入书籍', action: '前往导入电子书', query: item => ({ book: item.id }) }
  : { name: 'library', title: '资料库', icon: IconFileText, items: files.value, state: filesState.value, reload: loadFiles, empty: '资料库还没有上传文件', action: '前往上传文件', query: item => ({ folder: item.parent || undefined, file: item.id }) })
</script>

<template>
  <section class="ov-card" aria-label="最近的书籍与资料">
          <div class="ov-card-head">
            <div class="ov-tab-switch" role="tablist" aria-label="书架与资料库">
              <button
                id="ov-tab-bookshelf"
                type="button"
                role="tab"
                class="ov-tab-btn"
                :class="{ 'is-active': knowledgeTab === 'bookshelf' }"
                :aria-selected="knowledgeTab === 'bookshelf'"
                :tabindex="knowledgeTab === 'bookshelf' ? 0 : -1"
                aria-controls="ov-knowledge-panel"
                @click="knowledgeTab = 'bookshelf'"
                @keydown.right.prevent="focusTab('library')"
              >
                <IconBook :size="15" aria-hidden="true" />最近阅读
              </button>
              <button
                id="ov-tab-library"
                type="button"
                role="tab"
                class="ov-tab-btn"
                :class="{ 'is-active': knowledgeTab === 'library' }"
                :aria-selected="knowledgeTab === 'library'"
                :tabindex="knowledgeTab === 'library' ? 0 : -1"
                aria-controls="ov-knowledge-panel"
                @click="knowledgeTab = 'library'"
                @keydown.left.prevent="focusTab('bookshelf')"
              >
                <IconFileText :size="15" aria-hidden="true" />资料文件
              </button>
            </div>
            <el-button text type="primary" @click="emit('navigate', knowledge.name)">查看全部 →</el-button>
          </div>

          <div id="ov-knowledge-panel" role="tabpanel" :aria-labelledby="'ov-tab-' + knowledge.name">
            <p v-if="knowledge.state === 'loading'" class="ov-empty" role="status">正在读取…</p>
            <div v-else-if="knowledge.state === 'error'" class="ov-empty" role="alert">
              <span>{{ knowledge.title }}暂时无法读取</span>
              <el-button text type="primary" @click="knowledge.reload">重试</el-button>
            </div>
            <ul v-else-if="knowledge.items.length" class="ov-collection-list">
              <li v-for="item in knowledge.items" :key="item.id">
                <router-link :to="{ name: knowledge.name, query: knowledge.query(item) }" class="ov-collection-item">
                  <component :is="knowledge.icon" :size="16" class="ov-collection-icon" aria-hidden="true" />
                  <span class="ov-collection-name" :title="item.name">{{ item.name }}</span>
                  <span class="ov-collection-detail">{{ item.detail }}</span>
                </router-link>
              </li>
            </ul>
            <div v-else class="ov-empty">
              <span>{{ knowledge.empty }}</span>
              <el-button text type="primary" @click="emit('navigate', knowledge.name)">{{ knowledge.action }}</el-button>
            </div>
          </div>
        </section>
</template>
