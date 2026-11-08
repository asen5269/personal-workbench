<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { ElDrawer, ElMessageBox } from 'element-plus'
import { IconSun, IconCalendarEvent, IconInbox, IconStar, IconCircleCheck, IconHash, IconSearch, IconX, IconPencil, IconChevronRight } from '@tabler/icons-vue'
import TaskItem from '../components/tasks/TaskItem.vue'
import TaskQuickAdd from '../components/tasks/TaskQuickAdd.vue'
import TaskDetail from '../components/tasks/TaskDetail.vue'
import TaskToast from '../components/tasks/TaskToast.vue'
import { taskStore, loadTasks, loadDone, renameList, showToast, useTaskClock, OUTDATED } from '../state/tasks.js'
import { VIEWS, buildGroups, doneGroups, viewCounts, listNames, matchesSearch, compareTasks, isToday, isUpcoming, isInbox, localDay, addDays, parseDay, WEEKDAYS, firstDate, dayLabel } from '../utils/task-rules.js'
import '../css/tasks.css'

const today = useTaskClock()
const VIEW_KEY = 'workbench-tasks-view'
const readView = () => { try { return localStorage.getItem(VIEW_KEY) || 'today' } catch { return 'today' } }
const view = ref(readView())
const query = ref(''), searching = ref(false), searchInput = ref(null), quickAdd = ref(null)
const openId = ref(null), showDoneToday = ref(false)

const mobile = ref(false)
const media = window.matchMedia('(max-width: 760px)')
const syncMedia = () => { mobile.value = media.matches }

onMounted(() => {
  syncMedia()
  media.addEventListener('change', syncMedia)
  document.addEventListener('keydown', shortcut)
  loadTasks()
})
watch(() => taskStore.focusId, id => { if (id) { openId.value = id; taskStore.focusId = null } }, { immediate: true })
onBeforeUnmount(() => { media.removeEventListener('change', syncMedia); document.removeEventListener('keydown', shortcut) })

watch(view, value => {
  try { localStorage.setItem(VIEW_KEY, value) } catch {}
  if (value === 'done') loadDone(true)
}, { immediate: true })

/* 侧栏 */
const counts = computed(() => viewCounts(taskStore.items, today.value))
const lists = computed(() => listNames(taskStore.items))
const views = [
  { id: 'today', icon: IconSun },
  { id: 'upcoming', icon: IconCalendarEvent },
  { id: 'inbox', icon: IconInbox },
  { id: 'important', icon: IconStar },
  { id: 'done', icon: IconCircleCheck },
]
const currentList = computed(() => (view.value.startsWith('list:') ? view.value.slice(5) : ''))
watch([lists, () => taskStore.loaded], () => {
  if (taskStore.loaded && currentList.value && !lists.value.includes(currentList.value)) view.value = 'today'
})
function choose(id) { view.value = id; query.value = ''; searching.value = false }

/* 标题 */
const heading = computed(() => (currentList.value ? currentList.value : VIEWS[view.value] || '待办'))
const subtitle = computed(() => {
  if (query.value.trim()) return `搜索「${query.value.trim()}」`
  const d = parseDay(today.value), date = `${d.getMonth() + 1}月${d.getDate()}日 周${WEEKDAYS[d.getDay()]}`
  const n = groups.value.reduce((sum, g) => sum + g.tasks.filter(t => !t.doneAt).length, 0)
  if (view.value === 'today') return n ? `${date} · ${n} 项待办` : date
  if (view.value === 'done') return '完成记录按完成日期排列'
  return n ? `${n} 项待办` : ''
})

/* 列表 */
const groups = computed(() => {
  const q = query.value.trim()
  if (q) {
    const hits = [...taskStore.items, ...taskStore.done.items.filter(d => !taskStore.items.some(t => t.id === d.id))].filter(t => matchesSearch(t, q))
    return [
      { key: 'open', label: '待办', tasks: hits.filter(t => !t.doneAt).sort(compareTasks) },
      { key: 'done', label: '已完成', tasks: hits.filter(t => t.doneAt).sort((a, b) => b.doneAt - a.doneAt) },
    ].filter(g => g.tasks.length)
  }
  if (view.value === 'done') return doneGroups(taskStore.done.items, today.value)
  return buildGroups(view.value, taskStore.items, today.value, taskStore.keep)
})
const doneToday = computed(() => (view.value === 'today' && !query.value.trim()
  ? taskStore.items.filter(t => t.doneAt && !taskStore.keep.has(t.id) && localDay(new Date(t.doneAt)) === today.value).sort((a, b) => b.doneAt - a.doneAt)
  : []))
const empty = computed(() => {
  if (query.value.trim()) return ['没有找到相关任务', '换个关键词试试，已完成的任务只搜索最近 7 天和已加载的记录。']
  return {
    today: doneToday.value.length ? ['今天的事都做完了', '休息一下，或者从「收集箱」里挑一件。'] : ['今天没有安排', '在上面写下要做的事，回车就能加进今天。'],
    upcoming: ['接下来没有安排', '给任务设置安排日期或截止日期，就会出现在这里。'],
    inbox: ['收集箱是空的', '想到什么先记下来，不用马上决定哪天做。'],
    important: ['没有重要的任务', '点任务右侧的星标，或在输入时加上「!」。'],
    done: ['还没有完成记录', '完成的任务会按日期记在这里。'],
  }[view.value] || ['这个清单里没有待办', '在上面添加，任务会自动放进这个清单。']
})

/* 快速添加 */
const defaults = computed(() => {
  if (view.value === 'today') return { plannedOn: today.value }
  if (view.value === 'upcoming') return { plannedOn: addDays(today.value, 1) }
  if (view.value === 'important') return { important: true }
  if (currentList.value) return { list: currentList.value }
  return {}
})
function created(task) {
  const visible = groups.value.some(g => g.tasks.some(t => t.id === task.id))
  if (visible) return
  const where = isToday(task, today.value) ? '今天' : isUpcoming(task, today.value) ? `即将 · ${dayLabel(firstDate(task), today.value)}` : isInbox(task) ? '收集箱' : ''
  if (where) showToast(`已添加到「${where}」`)
}

/* 搜索与快捷键 */
async function openSearch() { searching.value = true; await nextTick(); searchInput.value?.focus() }
function closeSearch() { query.value = ''; searching.value = false }
function shortcut(event) {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName) || event.target.isContentEditable
  if (typing || event.metaKey || event.ctrlKey || event.altKey || openId.value) return
  if (event.key === 'n') { event.preventDefault(); quickAdd.value?.focus() }
  if (event.key === '/') { event.preventDefault(); openSearch() }
}

/* 清单管理 */
async function editList() {
  const from = currentList.value
  try {
    const { value } = await ElMessageBox.prompt('清空名称会把任务移出清单，任务本身不会删除。', '重命名清单', {
      inputValue: from, inputPlaceholder: '清单名称', confirmButtonText: '保存', cancelButtonText: '取消',
      inputValidator: v => (v.trim().length <= 20 && !/[#＃]/.test(v)) || '最多 20 字，且不能包含 #',
    })
    const to = value.trim()
    if (to === from) return
    await renameList(from, to)
    view.value = to ? `list:${to}` : 'inbox'
  } catch {}
}

/* 详情 */
const detail = ref(null)
function open(id) { openId.value = id }
function closeDetail() { detail.value?.flush(); openId.value = null }
</script>

<template>
  <section class="tasks-page" aria-label="待办任务">
    <nav class="tasks-rail" aria-label="任务视图">
      <button v-for="item in views" :key="item.id" type="button" class="tasks-rail-item" :class="{ selected: view === item.id && !query }" :aria-current="view === item.id ? 'page' : undefined" @click="choose(item.id)">
        <component :is="item.icon" :size="18" aria-hidden="true" />
        <span>{{ VIEWS[item.id] }}</span>
        <em v-if="item.id !== 'done' && counts[item.id]" :class="{ 'is-danger': item.id === 'today' && counts.overdue }" :title="item.id === 'today' && counts.overdue ? `其中 ${counts.overdue} 项逾期` : undefined">{{ counts[item.id] }}</em>
      </button>
      <template v-if="lists.length">
        <p class="tasks-rail-label">清单</p>
        <button v-for="name in lists" :key="name" type="button" class="tasks-rail-item" :class="{ selected: currentList === name && !query }" :aria-current="currentList === name ? 'page' : undefined" @click="choose('list:' + name)">
          <IconHash :size="18" aria-hidden="true" />
          <span>{{ name }}</span>
          <em v-if="counts.lists[name]">{{ counts.lists[name] }}</em>
        </button>
      </template>
    </nav>

    <div class="tasks-main">
      <header class="tasks-heading">
        <div>
          <h1>{{ query.trim() ? '搜索' : heading }}</h1>
          <p>{{ subtitle }}</p>
        </div>
        <div class="tasks-heading-tools">
          <button v-if="currentList && !query" type="button" class="task-icon-button" aria-label="重命名清单" title="重命名清单" @click="editList"><IconPencil :size="18" aria-hidden="true" /></button>
          <div v-if="searching" class="tasks-search">
            <IconSearch :size="16" aria-hidden="true" />
            <input ref="searchInput" v-model="query" data-bare placeholder="搜索标题、备注、步骤" aria-label="搜索任务" @keydown.esc="closeSearch" />
            <button type="button" aria-label="关闭搜索" @click="closeSearch"><IconX :size="15" aria-hidden="true" /></button>
          </div>
          <button v-else type="button" class="task-icon-button" aria-label="搜索任务" title="搜索（/）" @click="openSearch"><IconSearch :size="18" aria-hidden="true" /></button>
        </div>
      </header>

      <div v-if="taskStore.outdated" class="tasks-feedback is-warning" role="alert">{{ OUTDATED }}</div>
      <TaskQuickAdd v-else-if="view !== 'done' && !query.trim()" ref="quickAdd" :defaults="defaults" @created="created" />

      <div v-if="taskStore.error" class="tasks-feedback" role="alert">
        <span>{{ taskStore.error }}</span>
        <el-button text type="primary" @click="loadTasks(true)">重试</el-button>
      </div>
      <p v-else-if="!taskStore.loaded" class="tasks-feedback" role="status">正在读取任务…</p>
      <template v-else>
        <TransitionGroup v-if="groups.length" tag="div" name="task-group" class="tasks-groups">
          <section v-for="group in groups" :key="group.key" class="tasks-group" :class="group.tone && 'is-' + group.tone">
            <h2 v-if="group.label">{{ group.label }}<span>{{ group.tasks.length }}</span></h2>
            <TransitionGroup tag="div" name="task-row" class="tasks-list">
              <TaskItem
                v-for="task in group.tasks"
                :key="task.id"
                :task="task"
                :today="today"
                :selected="openId === task.id"
                :show-list="!currentList"
                :in-today="view === 'today' && !query"
                @open="open"
              />
            </TransitionGroup>
          </section>
        </TransitionGroup>
        <div v-else-if="!(view === 'done' && taskStore.done.loading)" class="tasks-empty">
          <strong>{{ empty[0] }}</strong>
          <p>{{ empty[1] }}</p>
        </div>

        <div v-if="view === 'done' && !query" class="tasks-more">
          <span v-if="taskStore.done.loading">加载中…</span>
          <el-button v-else-if="taskStore.done.error" text type="primary" @click="loadDone()">{{ taskStore.done.error }}，重试</el-button>
          <el-button v-else-if="taskStore.done.more && taskStore.done.items.length" text type="primary" @click="loadDone()">加载更早的记录</el-button>
        </div>

        <section v-if="doneToday.length" class="tasks-group tasks-done-today">
          <button type="button" class="tasks-done-toggle" :aria-expanded="showDoneToday" @click="showDoneToday = !showDoneToday">
            <IconChevronRight :size="16" aria-hidden="true" />今天已完成 {{ doneToday.length }} 项
          </button>
          <div v-if="showDoneToday" class="tasks-list">
            <TaskItem v-for="task in doneToday" :key="task.id" :task="task" :today="today" :selected="openId === task.id" in-today @open="open" />
          </div>
        </section>
      </template>
    </div>

    <ElDrawer
      :model-value="!!openId"
      :direction="mobile ? 'btt' : 'rtl'"
      :size="mobile ? '88%' : 440"
      :with-header="false"
      append-to-body
      class="task-drawer"
      @update:model-value="value => !value && closeDetail()"
    >
      <TaskDetail v-if="openId" :id="openId" ref="detail" @close="closeDetail" />
    </ElDrawer>
    <TaskToast />
  </section>
</template>
