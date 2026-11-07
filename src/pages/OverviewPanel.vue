<script setup>
import { computed, ref, nextTick, onMounted, onUnmounted } from 'vue'
import WeatherCard from '../components/WeatherCard.vue'
import DateTimeCard from '../components/DateTimeCard.vue'
import BookmarkBar from '../components/BookmarkBar.vue'
import TasksWidget from '../components/TasksWidget.vue'
import AppCard from '../components/AppCard.vue'
import AppDialog from '../components/AppDialog.vue'
import { daysUntil } from '../utils/renewal.js'
import { listBooks } from '../utils/bookshelf-storage.js'
import {
  IconNotes,
  IconPlus,
  IconBook,
  IconFileText,
  IconVideo,
  IconRefresh,
  IconPhoto,
  IconDice,
  IconServer,
  IconWorld,
  IconUserCheck,
  IconAlertTriangle,
  IconArchive,
} from '@tabler/icons-vue'
import '../css/overview-fixed.css'
import '../css/overview-modern.css'

const props = defineProps({ items: { type: Array, required: true } })
const emit = defineEmits(['add', 'edit', 'navigate'])

// 续费与资源
const today = ref(new Date())
const renewalsOpen = ref(false)
let timer
onMounted(() => {
  timer = setInterval(() => { today.value = new Date() }, 60000)
  loadRecentNotes()
  loadBooks()
  loadFiles()
})
onUnmounted(() => {
  clearInterval(timer)
  notesRequest?.abort()
  filesRequest?.abort()
})

function remaining(date) {
  return daysUntil(date, today.value)
}

const labels = { account: '账号订阅', server: '服务器', domain: '域名' }
const renewals = computed(() =>
  props.items
    .filter(item => remaining(item.renewal) !== null && remaining(item.renewal) <= 30)
    .sort((a, b) => remaining(a.renewal) - remaining(b.renewal))
)
const overdue = computed(() => renewals.value.filter(item => remaining(item.renewal) < 0).length)
const missing = computed(() => props.items.filter(item => remaining(item.renewal) === null).length)
const subscriptions = computed(() => props.items.filter(item => item.type === 'account'))
const servers = computed(() => props.items.filter(item => item.type === 'server'))
const domains = computed(() => props.items.filter(item => item.type === 'domain'))
const priced = computed(() =>
  subscriptions.value.filter(item => String(item.price ?? '').trim() !== '' && Number.isFinite(Number(item.price)) && Number(item.price) >= 0)
)
const total = computed(() =>
  priced.value.reduce((sum, item) => sum + Number(item.price), 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
)
const dated = computed(() => props.items.length - missing.value)
const metrics = computed(() => [
  { type: 'account', label: '账号订阅', count: subscriptions.value.length, unit: '个', icon: IconUserCheck },
  { type: 'server', label: '服务器', count: servers.value.length, unit: '台', icon: IconServer },
  { type: 'domain', label: '域名', count: domains.value.length, unit: '个', icon: IconWorld },
])

function status(item) {
  const days = remaining(item.renewal)
  return days < 0 ? `已过期 ${Math.abs(days)} 天` : days === 0 ? '今天到期' : `${days} 天后到期`
}
function fillMissing() {
  const first = props.items.find(item => remaining(item.renewal) === null)
  emit('navigate', first?.type || 'account')
}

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

// 常用工具
const quickTools = [
  { id: 'parse', name: '自媒体解析', desc: '解析公开作品链接', icon: IconVideo },
  { id: 'file-tools', name: '文件转换', desc: '文档、表格、音视频格式', icon: IconRefresh },
  { id: 'image-tools', name: '图片处理', desc: '批量压缩、缩放与转格式', icon: IconPhoto },
  { id: 'food', name: '今天吃什么', desc: '随机决定下一顿', icon: IconDice },
]
</script>

<template>
  <div class="overview-modern">
    <div class="overview-top-row">
      <AppCard class="overview-widgets overview-fixed-weather">
        <WeatherCard />
        <DateTimeCard />
      </AppCard>
      <div class="overview-fixed-bookmarks">
        <BookmarkBar />
      </div>
    </div>

    <div class="ov-main-grid">
      <div class="ov-col">
        <TasksWidget @navigate="emit('navigate', $event)" />

        <section class="ov-card" aria-labelledby="ov-notes-title">
          <div class="ov-card-head">
            <h2 id="ov-notes-title" class="ov-card-title">
              <IconNotes :size="17" aria-hidden="true" />
              每日笔记
            </h2>
            <div class="ov-card-actions">
              <el-button plain @click="emit('navigate', 'notes')"><IconPlus :size="14" aria-hidden="true" />写笔记</el-button>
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
              <button type="button" class="ov-note-item" @click="emit('navigate', 'notes')">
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
            <span>还没有笔记</span>
            <el-button text type="primary" @click="emit('navigate', 'notes')">写第一篇笔记</el-button>
          </div>
        </section>
      </div>

      <div class="ov-col">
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

        <section class="ov-card" aria-labelledby="ov-tools-title">
          <div class="ov-card-head">
            <h2 id="ov-tools-title" class="ov-card-title">常用工具</h2>
          </div>
          <div class="ov-tools-grid">
            <button v-for="tool in quickTools" :key="tool.id" type="button" class="ov-tool-btn" @click="emit('navigate', tool.id)">
              <span class="ov-tool-icon"><component :is="tool.icon" :size="18" aria-hidden="true" /></span>
              <span class="ov-tool-texts">
                <span class="ov-tool-name">{{ tool.name }}</span>
                <span class="ov-tool-desc">{{ tool.desc }}</span>
              </span>
            </button>
          </div>
        </section>
      </div>
    </div>

    <section class="ov-card ov-asset-hub" aria-labelledby="ov-hub-title">
      <div class="ov-card-head ov-hub-header">
        <h2 id="ov-hub-title" class="ov-card-title">
          <IconArchive :size="17" aria-hidden="true" />
          档案库
        </h2>
        <div class="ov-card-actions">
          <el-button plain @click="emit('add', 'account')"><IconPlus :size="14" aria-hidden="true" />账号</el-button>
          <el-button plain @click="emit('add', 'server')"><IconPlus :size="14" aria-hidden="true" />服务器</el-button>
          <el-button plain @click="emit('add', 'domain')"><IconPlus :size="14" aria-hidden="true" />域名</el-button>
        </div>
      </div>

      <div class="ov-metric-strip">
        <button v-for="metric in metrics" :key="metric.type" type="button" class="ov-metric-capsule" @click="emit('navigate', metric.type)">
          <span class="ov-metric-icon" :class="metric.type"><component :is="metric.icon" :size="20" aria-hidden="true" /></span>
          <span class="ov-metric-data">
            <span class="ov-metric-num">{{ metric.count }}<small>{{ metric.unit }}</small></span>
            <span class="ov-metric-label">{{ metric.label }}</span>
          </span>
        </button>
        <button type="button" class="ov-metric-capsule" :class="{ 'has-overdue': overdue > 0 }" @click="renewalsOpen = true">
          <span class="ov-metric-icon renewal"><IconAlertTriangle :size="20" aria-hidden="true" /></span>
          <span class="ov-metric-data">
            <span class="ov-metric-num">{{ renewals.length }}<small>项</small></span>
            <span class="ov-metric-label">{{ overdue > 0 ? `${overdue} 项已过期` : '30 天内到期' }}</span>
          </span>
        </button>
      </div>

      <div class="ov-hub-split">
        <div class="ov-hub-pane">
          <div class="ov-pane-head">
            <h3 class="ov-pane-title">续费提醒</h3>
            <el-button v-if="renewals.length" text type="primary" @click="renewalsOpen = true">查看全部 →</el-button>
          </div>
          <ul v-if="renewals.length" class="ov-renewal-rows">
            <li v-for="item in renewals.slice(0, 5)" :key="item.id">
              <button type="button" class="ov-renewal-item" @click="emit('edit', item)">
                <span class="ov-renewal-type-tag">{{ labels[item.type] }}</span>
                <span class="ov-renewal-name" :title="item.name">{{ item.name }}</span>
                <span class="ov-renewal-status" :class="{ 'is-overdue': remaining(item.renewal) <= 0 }">{{ status(item) }}</span>
              </button>
            </li>
          </ul>
          <div v-else class="ov-empty">
            <strong>{{ items.length ? '近期没有待续费资源' : '还没有资源' }}</strong>
            <span>{{ items.length ? (missing ? `${missing} 项未设置到期日期` : '全部资源都不在 30 天内到期') : '添加账号、服务器或域名后在这里提醒续费' }}</span>
          </div>
        </div>

        <div class="ov-hub-pane">
          <div class="ov-pane-head">
            <h3 class="ov-pane-title">每月订阅费用</h3>
            <el-button text type="primary" @click="emit('navigate', 'account')">管理 →</el-button>
          </div>
          <div class="ov-finance-amount-row">
            <span class="ov-currency-sym">¥</span>
            <span class="ov-amount-num">{{ total }}</span>
            <span class="ov-amount-unit">/ 月</span>
          </div>
          <p class="ov-finance-note">{{ priced.length }} / {{ subscriptions.length }} 个账号已填写费用</p>

          <div class="ov-health">
            <div class="ov-health-row">
              <span>已设置到期日期</span>
              <strong>{{ dated }} / {{ items.length }}</strong>
            </div>
            <div
              class="ov-health-bar"
              role="meter"
              aria-label="已设置到期日期的资源"
              :aria-valuenow="dated"
              aria-valuemin="0"
              :aria-valuemax="Math.max(items.length, 1)"
            >
              <span :style="{ transform: `scaleX(${items.length ? dated / items.length : 0})` }"></span>
            </div>
            <el-button v-if="missing" text type="primary" class="ov-health-action" @click="fillMissing">补全 {{ missing }} 项到期日期 →</el-button>
          </div>
        </div>
      </div>
    </section>

    <AppDialog v-model="renewalsOpen" title="续费提醒" :width="720">
      <el-table v-if="renewals.length" :data="renewals">
        <el-table-column prop="name" label="资源" min-width="160" />
        <el-table-column label="分类" width="110">
          <template #default="{ row }"><el-tag size="small" type="info">{{ labels[row.type] }}</el-tag></template>
        </el-table-column>
        <el-table-column label="状态" width="140">
          <template #default="{ row }">
            <span :class="{ 'ov-text-danger': remaining(row.renewal) <= 0 }">{{ status(row) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="90" align="center">
          <template #default="{ row }">
            <el-button text type="primary" @click="renewalsOpen = false; emit('edit', row)">编辑</el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-empty v-else description="30 天内没有到期的资源" />
    </AppDialog>
  </div>
</template>
