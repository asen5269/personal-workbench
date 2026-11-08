<script setup>
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import {
  IconSearch, IconChecklist, IconNotes, IconBookmark, IconKey, IconFile, IconFolder,
  IconBook, IconHourglass, IconClipboardText, IconClock, IconArrowRight, IconPlus, IconPalette, IconDatabase, IconLock, IconBell, IconCornerDownLeft,
} from '@tabler/icons-vue'
import { pageRoutes } from '../router.js'
import { paletteOpen, openSettings, jump } from '../state/ui.js'
import { themes, setTheme } from '../state/theme.js'
import { taskStore, createTask } from '../state/tasks.js'
import { vault, lock } from '../state/vault.js'
import { listBooks } from '../utils/bookshelf-storage.js'
import { copySnippet } from '../utils/clipboard.js'
import { startFocus, focus } from '../state/focus.js'
import { focusOpen } from '../state/ui.js'
import { parseQuickAdd, localDay } from '../utils/task-rules.js'
import { records, newRecord, openRecord, loadRecords } from '../state/records.js'

// 全局搜索 / 命令面板：Ctrl/⌘ + K 打开，搜索各模块的内容，也能直接执行常用操作。
const router = useRouter()
const query = ref(''), active = ref(0), input = ref(null), list = ref(null)
const remote = ref([]), searching = ref(false), books = ref([])

const GROUPS = {
  action: '操作', page: '页面', create: '新建', task: '待办', note: '笔记', entry: '信息管理', bookmark: '书签', file: '资料库', book: '书架', countdown: '倒数日', snippet: '常用短语',
}

const norm = text => String(text || '').toLowerCase().replace(/\s+/g, '')
const hit = (text, q) => norm(text).includes(q)

const actions = computed(() => {
  const list = [
    { id: 'new-note', title: '写一篇笔记', icon: IconNotes, keywords: 'note biji 新建 笔记', run: () => go('notes', { new: '1' }) },
    { id: 'new-record', title: '新建账号密码记录', icon: IconKey, keywords: 'account password server domain 账号 密码 服务器 域名 信息 新建 添加', run: () => newRecord() },
    { id: 'focus', title: focus.phase === 'idle' ? '开始专注（番茄钟）' : '打开番茄钟', icon: IconClock, keywords: 'focus pomodoro 番茄 专注 计时', run: () => { if (focus.phase === 'idle') startFocus(); focusOpen.value = true } },
    { id: 'wallpaper', title: '更换壁纸', icon: IconPalette, keywords: 'wallpaper 壁纸 背景', run: () => openSettings('wallpaper') },
    { id: 'backup', title: '备份与恢复数据', icon: IconDatabase, keywords: 'backup 备份 导出 恢复', run: () => openSettings('backup') },
    { id: 'engines', title: '转换引擎（导入离线引擎包）', icon: IconDatabase, keywords: 'engine 引擎 libreoffice ffmpeg pandoc pdf 转换 离线', run: () => openSettings('engines') },
    { id: 'reminders', title: '提醒设置', icon: IconBell, keywords: 'remind 提醒 通知', run: () => openSettings('reminders') },
    { id: 'vault', title: vault.unlocked ? '锁定密码' : '密码加密设置', icon: IconLock, keywords: 'lock vault 密码 加密 锁定', run: () => (vault.unlocked ? (lock(), ElMessage.success('已锁定')) : openSettings('vault')) },
    ...themes.map(t => ({ id: 'theme-' + t.id, title: '切换主题：' + t.name, icon: IconPalette, keywords: 'theme 主题 配色 ' + t.note, run: () => setTheme(t.id) })),
  ]
  const q = norm(query.value)
  return q ? list.filter(a => hit(a.title + a.keywords, q)) : list.slice(0, 5)
})
// 输入的内容可以直接变成一条待办，放在最后，免得回车误加
const create = computed(() => {
  if (!query.value.trim()) return []
  const parsed = parseQuickAdd(query.value, localDay())
  return parsed.title ? [{ id: 'quick-task', title: `添加待办「${parsed.title}」`, icon: IconPlus, detail: '支持「明天下午3点」「#清单」「!」', run: () => addTask(parsed) }] : []
})

const pages = computed(() => {
  const q = norm(query.value)
  const items = pageRoutes.map(r => ({ id: 'page-' + r.name, title: r.meta.title, icon: IconArrowRight, keywords: r.name, run: () => go(r.name) }))
  return q ? items.filter(p => hit(p.title + p.keywords, q)) : items.filter(p => ['page-tasks', 'page-calendar', 'page-notes', 'page-info'].includes(p.id))
})

const bookItems = computed(() => {
  const q = norm(query.value)
  return q ? books.value.filter(b => hit(b.title, q)).slice(0, 5).map(b => ({ id: 'book-' + b.id, title: b.title, icon: IconBook, run: () => go('bookshelf', { book: b.id }) })) : []
})

function remoteItems(group) {
  return group.items.map(item => {
    if (group.kind === 'task') return { id: 'task-' + item.id, title: item.title, detail: item.detail, icon: IconChecklist, done: item.done, run: () => { taskStore.focusId = item.id; go('tasks') } }
    if (group.kind === 'note') return { id: 'note-' + item.id, title: item.title, detail: item.detail, icon: IconNotes, run: () => go('notes', { note: item.id }) }
    if (group.kind === 'entry') return { id: 'entry-' + item.id, title: item.title, detail: item.detail, icon: IconKey, run: () => openRecord(item.id) }
    if (group.kind === 'bookmark') return { id: 'bm-' + item.id, title: item.title, detail: item.detail, icon: IconBookmark, run: () => window.open(item.url, '_blank', 'noopener') }
    if (group.kind === 'file') return { id: 'file-' + item.id, title: item.title, detail: item.detail, icon: item.folder ? IconFolder : IconFile, run: () => go('library', item.folder ? { folder: item.id } : { folder: item.parent || undefined, file: item.id }) }
    if (group.kind === 'snippet') return { id: 'sn-' + item.id, title: item.title, detail: '回车复制 · ' + item.detail, icon: IconClipboardText, run: () => copySnippet(item) }
    return { id: 'cd-' + item.id, title: item.title, detail: item.detail, icon: IconHourglass, run: () => go('calendar') }
  })
}

const sections = computed(() => {
  const out = []
  const push = (kind, items) => { if (items.length) out.push({ kind, label: GROUPS[kind], items }) }
  push('action', actions.value)
  for (const group of remote.value) push(group.kind, remoteItems(group))
  push('book', bookItems.value)
  push('page', pages.value)
  push('create', create.value)
  return out
})
const flat = computed(() => sections.value.flatMap(s => s.items))
watch(flat, () => { if (active.value >= flat.value.length) active.value = 0 })

let timer, controller
watch(query, value => {
  active.value = 0
  clearTimeout(timer)
  controller?.abort()
  const q = value.trim()
  if (!q) { remote.value = []; searching.value = false; return }
  searching.value = true
  timer = setTimeout(async () => {
    controller = new AbortController()
    try {
      const response = await fetch('/api/search?q=' + encodeURIComponent(q), { signal: controller.signal })
      const data = await response.json()
      if (response.ok && query.value.trim() === q) remote.value = data.groups
    } catch {}
    finally { if (query.value.trim() === q) searching.value = false }
  }, 140)
})

watch(paletteOpen, async open => {
  if (!open) return
  query.value = ''
  remote.value = []
  active.value = 0
  listBooks().then(rows => { books.value = rows }).catch(() => {})
  if (!records.loaded) loadRecords()
  await nextTick()
  input.value?.focus()
})

function go(name, query = {}) {
  jump.value++
  router.push({ name, query: Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined)) })
}
async function addTask(parsed) {
  try {
    await createTask({ ...parsed, note: '', checklist: [] })
    ElMessage.success('已添加待办')
  } catch (error) { ElMessage.error(error.message) }
}

function run(item) {
  if (!item) return
  paletteOpen.value = false
  item.run()
}
function move(step) {
  if (!flat.value.length) return
  active.value = (active.value + step + flat.value.length) % flat.value.length
  nextTick(() => list.value?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' }))
}
function onKey(event) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'ArrowDown') { event.preventDefault(); move(1) }
  else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1) }
  else if (event.key === 'Enter') { event.preventDefault(); run(flat.value[active.value]) }
  else if (event.key === 'Escape') { event.preventDefault(); paletteOpen.value = false }
}

function shortcut(event) {
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    paletteOpen.value = !paletteOpen.value
  }
}
onMounted(() => document.addEventListener('keydown', shortcut, true))
onBeforeUnmount(() => document.removeEventListener('keydown', shortcut, true))
const close = () => { paletteOpen.value = false }
const indexOf = item => flat.value.indexOf(item)
const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
</script>

<template>
  <Teleport to="body">
    <Transition name="palette">
      <div v-if="paletteOpen" class="palette-backdrop" @mousedown.self="close">
        <div class="palette" role="dialog" aria-modal="true" aria-label="全局搜索">
          <div class="palette-search">
            <IconSearch :size="19" aria-hidden="true" />
            <input
              ref="input"
              v-model="query"
              data-bare
              placeholder="搜索待办、笔记、账号、书签、文件……或输入要做的事"
              aria-label="搜索"
              role="combobox"
              aria-expanded="true"
              aria-controls="palette-list"
              :aria-activedescendant="flat[active] ? 'palette-' + flat[active].id : undefined"
              autocomplete="off"
              spellcheck="false"
              @keydown="onKey"
            />
            <span v-if="searching" class="palette-spinner" aria-hidden="true" />
            <kbd>Esc</kbd>
          </div>
          <div id="palette-list" ref="list" class="palette-list" role="listbox">
            <section v-for="section in sections" :key="section.kind" class="palette-section" role="group" :aria-label="section.label">
              <h3>{{ section.label }}</h3>
              <button
                v-for="item in section.items"
                :id="'palette-' + item.id"
                :key="item.id"
                type="button"
                role="option"
                class="palette-item"
                :class="{ 'is-active': indexOf(item) === active, 'is-done': item.done }"
                :aria-selected="indexOf(item) === active"
                tabindex="-1"
                @mousemove="active = indexOf(item)"
                @click="run(item)"
              >
                <span class="palette-icon"><component :is="item.icon" :size="16" aria-hidden="true" /></span>
                <span class="palette-text">
                  <span class="palette-title">{{ item.title }}</span>
                  <span v-if="item.detail" class="palette-detail">{{ item.detail }}</span>
                </span>
                <IconCornerDownLeft v-if="indexOf(item) === active" :size="14" class="palette-enter" aria-hidden="true" />
              </button>
            </section>
            <p v-if="!flat.length && !searching" class="palette-empty">没有找到「{{ query.trim() }}」</p>
          </div>
          <footer class="palette-foot">
            <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span><kbd>↵</kbd> 打开</span><span><kbd>{{ isMac ? '⌘' : 'Ctrl' }}</kbd><kbd>K</kbd> 随时呼出</span>
          </footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
