<script setup>
import { ref, computed, watch, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { IconChevronLeft, IconChevronRight, IconChecklist, IconCreditCard, IconHourglass, IconNotes, IconPlus, IconFlag, IconRepeat } from '@tabler/icons-vue'
import TaskItem from '../components/tasks/TaskItem.vue'
import TaskQuickAdd from '../components/tasks/TaskQuickAdd.vue'
import TaskToast from '../components/tasks/TaskToast.vue'
import CountdownEditor from '../components/CountdownEditor.vue'
import { taskStore, loadTasks, useTaskClock } from '../state/tasks.js'
import { countdownStore, loadCountdowns } from '../state/countdowns.js'
import { localDay, addDays, parseDay, advance, compareTasks, WEEKDAYS, fullDayLabel } from '../utils/task-rules.js'
import { occurrencesBetween, describe } from '../utils/countdown.js'
import { cycleOf, priceLabel, hasPrice } from '../utils/money.js'
import '../css/tasks.css'
import '../css/calendar.css'
import { records, tagOf, openRecord } from '../state/records.js'

// 日历：把待办（安排日、截止日、重复的下一次）、信息管理里的续费/扣费日、倒数日和每天写的笔记放到同一张月历上。
const router = useRouter()
const today = useTaskClock()
const month = ref(today.value.slice(0, 7)), selected = ref(today.value)
const notes = ref([]), editing = ref(null)

onMounted(() => { loadTasks(); loadCountdowns() })

const title = computed(() => { const [y, m] = month.value.split('-'); return `${y}年${Number(m)}月` })
const days = computed(() => {
  const first = parseDay(month.value + '-01')
  const offset = (first.getDay() + 6) % 7 // 周一开始
  const start = addDays(month.value + '-01', -offset)
  return Array.from({ length: 42 }, (_, i) => addDays(start, i))
})
const range = computed(() => [days.value[0], days.value[41]])

watch(range, async ([start, end]) => {
  try {
    const from = parseDay(start).getTime(), to = parseDay(addDays(end, 1)).getTime()
    const response = await fetch(`/api/notes/days?start=${from}&end=${to}`)
    notes.value = response.ok ? await response.json() : []
  } catch { notes.value = [] }
}, { immediate: true })

/** 每天的事件：{ kind, key, title, ... } */
const events = computed(() => {
  const [start, end] = range.value, map = new Map()
  const add = (day, event) => { if (day < start || day > end) return; if (!map.has(day)) map.set(day, []); map.get(day).push(event) }

  for (const task of taskStore.items) {
    const base = task.doneAt ? localDay(new Date(task.doneAt)) : task.plannedOn || task.deadline
    if (base) add(task.doneAt && !task.plannedOn && !task.deadline ? base : task.plannedOn || task.deadline, { kind: 'task', key: 't' + task.id, title: task.title, task, done: !!task.doneAt })
    if (!task.doneAt && task.plannedOn && task.deadline && task.deadline !== task.plannedOn) add(task.deadline, { kind: 'deadline', key: 'd' + task.id, title: task.title + ' 截止', task })
    // 重复任务往后推算几次，淡色显示
    if (!task.doneAt && task.repeat) {
      let day = task.plannedOn || task.deadline, guard = 0
      while (day && guard++ < 62) { day = advance(day, task.repeat); if (day > end) break; add(day, { kind: 'repeat', key: 'r' + task.id + day, title: task.title, task }) }
    }
  }
  for (const item of records.items) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(item.renewal || '')) continue
    const cycle = cycleOf(item)
    let day = item.renewal, guard = 0
    while (day <= end && guard++ < 400) {
      add(day, { kind: 'renewal', key: 'e' + item.id + day, title: item.name, entry: item, projected: day !== item.renewal })
      if (!cycle.months || !hasPrice(item)) break
      const [y, m] = day.split('-').map(Number), anchor = Number(item.renewal.slice(8))
      const nm = m - 1 + cycle.months, ny = y + Math.floor(nm / 12), mm = nm % 12
      day = `${ny}-${String(mm + 1).padStart(2, '0')}-${String(Math.min(anchor, new Date(ny, mm + 1, 0).getDate())).padStart(2, '0')}`
    }
  }
  for (const item of countdownStore.items) for (const day of occurrencesBetween(item, start, end)) add(day, { kind: 'countdown', key: 'c' + item.id + day, title: item.title, countdown: item })
  for (const note of notes.value) add(localDay(new Date(note.created)), { kind: 'note', key: 'n' + note.id, title: note.title, note })
  const order = { countdown: 0, deadline: 1, task: 2, renewal: 3, repeat: 4, note: 5 }
  for (const list of map.values()) list.sort((a, b) => order[a.kind] - order[b.kind] || (a.done ? 1 : 0) - (b.done ? 1 : 0))
  return map
})

const dayEvents = day => events.value.get(day) || []
const selectedEvents = computed(() => dayEvents(selected.value))
const selectedTasks = computed(() => {
  const seen = new Set()
  return selectedEvents.value.filter(e => ['task', 'deadline'].includes(e.kind) && !seen.has(e.task.id) && seen.add(e.task.id)).map(e => e.task).sort(compareTasks)
})
const selectedRepeats = computed(() => selectedEvents.value.filter(e => e.kind === 'repeat'))
const selectedRenewals = computed(() => selectedEvents.value.filter(e => e.kind === 'renewal'))
const selectedCountdowns = computed(() => selectedEvents.value.filter(e => e.kind === 'countdown'))
const selectedNotes = computed(() => selectedEvents.value.filter(e => e.kind === 'note'))
const selectedEmpty = computed(() => !selectedEvents.value.length)

function shift(step) {
  const [y, m] = month.value.split('-').map(Number)
  const date = new Date(y, m - 1 + step, 1)
  month.value = localDay(date).slice(0, 7)
}
function goToday() { month.value = today.value.slice(0, 7); selected.value = today.value }
function pick(day) { selected.value = day; if (day.slice(0, 7) !== month.value) month.value = day.slice(0, 7) }
function onGridKey(event) {
  const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
  if (!(event.key in steps)) return
  event.preventDefault()
  pick(addDays(selected.value, steps[event.key]))
  requestAnimationFrame(() => document.querySelector('.cal-day.is-selected')?.focus())
}
function openTask(id) { taskStore.focusId = id; router.push({ name: 'tasks' }) }
function openNote(id) { router.push({ name: 'notes', query: { note: id } }) }
const countdownText = item => { const info = describe(item, selected.value); return info && info.days === 0 ? info.text : '' }
</script>

<template>
  <section class="calendar-page" aria-label="日历">
    <div class="calendar-heading">
      <div>
        <h1>{{ title }}</h1>
        <p>待办、续费、纪念日和笔记都在这里</p>
      </div>
      <div class="calendar-nav">
        <el-button @click="goToday">今天</el-button>
        <el-button circle aria-label="上个月" @click="shift(-1)"><IconChevronLeft :size="16" /></el-button>
        <el-button circle aria-label="下个月" @click="shift(1)"><IconChevronRight :size="16" /></el-button>
      </div>
    </div>

    <div class="calendar-layout">
      <div class="calendar-board">
        <div class="calendar-legend" aria-hidden="true">
          <span class="is-task">待办</span><span class="is-deadline">截止</span><span class="is-renewal">续费</span><span class="is-countdown">纪念日</span><span class="is-note">笔记</span>
        </div>
        <div class="calendar-weekdays" aria-hidden="true">
          <span v-for="w in [1, 2, 3, 4, 5, 6, 0]" :key="w">周{{ WEEKDAYS[w] }}</span>
        </div>
        <div class="calendar-grid" role="grid" :aria-label="title" @keydown="onGridKey">
          <button
            v-for="day in days"
            :key="day"
            type="button"
            role="gridcell"
            class="cal-day"
            :class="{ 'is-other': day.slice(0, 7) !== month, 'is-today': day === today, 'is-selected': day === selected, 'is-weekend': [0, 6].includes(parseDay(day).getDay()) }"
            :aria-selected="day === selected"
            :aria-label="fullDayLabel(day, today) + (dayEvents(day).length ? `，${dayEvents(day).length} 项` : '')"
            :tabindex="day === selected ? 0 : -1"
            @click="pick(day)"
          >
            <span class="cal-date">{{ Number(day.slice(8)) }}</span>
            <span class="cal-events">
              <span v-for="event in dayEvents(day).slice(0, 3)" :key="event.key" class="cal-chip" :class="['is-' + event.kind, { 'is-done': event.done, 'is-projected': event.projected }]">{{ event.title }}</span>
              <span v-if="dayEvents(day).length > 3" class="cal-more">+{{ dayEvents(day).length - 3 }}</span>
            </span>
            <span class="cal-dots" aria-hidden="true">
              <i v-for="kind in [...new Set(dayEvents(day).map(e => e.kind))].slice(0, 4)" :key="kind" :class="'is-' + kind" />
            </span>
          </button>
        </div>
      </div>

      <aside class="calendar-side" aria-live="polite">
        <div class="calendar-side-head">
          <h2>{{ fullDayLabel(selected, today) }}</h2>
          <el-button text type="primary" @click="editing = { date: selected }"><IconPlus :size="14" />纪念日</el-button>
        </div>
        <TaskQuickAdd compact :defaults="{ plannedOn: selected }" :placeholder="`给${selected === today ? '今天' : '这天'}加一项待办`" />

        <div v-if="selectedCountdowns.length" class="cal-section">
          <h3><IconHourglass :size="14" />纪念日</h3>
          <button v-for="e in selectedCountdowns" :key="e.key" type="button" class="cal-row" @click="editing = e.countdown">
            <span class="cal-row-title">{{ e.title }}</span><span class="cal-row-meta">{{ countdownText(e.countdown) }}</span>
          </button>
        </div>

        <div v-if="selectedTasks.length" class="cal-section">
          <h3><IconChecklist :size="14" />待办</h3>
          <div class="tasks-list">
            <TaskItem v-for="task in selectedTasks" :key="task.id" :task="task" :today="today" compact @open="openTask" />
          </div>
        </div>
        <div v-if="selectedRepeats.length" class="cal-section">
          <h3><IconRepeat :size="14" />重复待办（预计）</h3>
          <button v-for="e in selectedRepeats" :key="e.key" type="button" class="cal-row is-muted" @click="openTask(e.task.id)">
            <span class="cal-row-title">{{ e.title }}</span>
          </button>
        </div>

        <div v-if="selectedRenewals.length" class="cal-section">
          <h3><IconCreditCard :size="14" />续费 / 扣费</h3>
          <button v-for="e in selectedRenewals" :key="e.key" type="button" class="cal-row" @click="openRecord(e.entry.id)">
            <span class="cal-row-title">{{ e.title }}<small>{{ [tagOf(e.entry), e.projected ? '按周期推算' : ''].filter(Boolean).join(' · ') }}</small></span>
            <span class="cal-row-meta">{{ priceLabel(e.entry) }}</span>
          </button>
        </div>

        <div v-if="selectedNotes.length" class="cal-section">
          <h3><IconNotes :size="14" />笔记</h3>
          <button v-for="e in selectedNotes" :key="e.key" type="button" class="cal-row" @click="openNote(e.note.id)">
            <span class="cal-row-title">{{ e.title || '无标题笔记' }}<small>{{ e.note.category }}</small></span>
            <span class="cal-row-meta">{{ new Date(e.note.created).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) }}</span>
          </button>
        </div>

        <p v-if="selectedEmpty" class="cal-empty"><IconFlag :size="16" />这一天还没有安排</p>
      </aside>
    </div>
    <CountdownEditor :item="editing" @close="editing = null" />
    <TaskToast />
  </section>
</template>
