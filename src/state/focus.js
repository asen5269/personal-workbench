import { reactive, computed, watch } from 'vue'
import { notify } from './reminders.js'
import { localDay } from '../utils/task-rules.js'

// 番茄钟：专注 → 休息 → 专注……每完成一次专注记一条记录。计时状态存在浏览器里，刷新页面不会丢。
const KEY = 'workbench-focus', SETTINGS_KEY = 'workbench-focus-settings'
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback } catch { return fallback } }
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)) } catch {} }

export const focusSettings = reactive({ focus: 25, short: 5, long: 15, longEvery: 4, autoBreak: true, ...read(SETTINGS_KEY, {}) })
watch(focusSettings, value => write(SETTINGS_KEY, value), { deep: true })

// phase: idle | focus | break；running 时用 endsAt 计算剩余，暂停时用 left 保存剩余毫秒
export const focus = reactive({ phase: 'idle', running: false, endsAt: 0, left: 0, total: 0, started: 0, taskId: null, title: '', round: 0, now: Date.now(), ...read(KEY, {}) })
watch(() => [focus.phase, focus.running, focus.endsAt, focus.left, focus.total, focus.started, focus.taskId, focus.title, focus.round], () => {
  const { now, ...rest } = focus
  write(KEY, rest)
})
export const sessions = reactive({ items: [], loaded: false })

export const remaining = computed(() => (focus.phase === 'idle' ? focusSettings.focus * 60000 : focus.running ? Math.max(0, focus.endsAt - focus.now) : focus.left))
export const progress = computed(() => (focus.total ? 1 - remaining.value / focus.total : 0))
export const clock = ms => { const s = Math.ceil(ms / 1000); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` }

export async function loadSessions() {
  try {
    const response = await fetch('/api/focus?since=' + (Date.now() - 14 * 86400000))
    if (response.ok) { sessions.items = await response.json(); sessions.loaded = true }
  } catch {}
}
/** 最近 n 天每天的专注分钟数（含今天，最早的在前） */
export function dailyMinutes(items, today = localDay(), n = 7) {
  const days = Array.from({ length: n }, (_, i) => { const d = new Date(today + 'T00:00:00'); d.setDate(d.getDate() - (n - 1 - i)); return localDay(d) })
  const map = Object.fromEntries(days.map(d => [d, { day: d, minutes: 0, count: 0 }]))
  for (const s of items) { const d = map[localDay(new Date(s.started))]; if (d) { d.minutes += s.minutes; d.count++ } }
  return days.map(d => map[d])
}

function begin(phase, minutes) {
  const total = minutes * 60000
  Object.assign(focus, { phase, running: true, total, left: total, endsAt: Date.now() + total, started: Date.now(), now: Date.now() })
}
export function startFocus(task) {
  if (task) Object.assign(focus, { taskId: task.id, title: task.title })
  begin('focus', focusSettings.focus)
}
export function pause() { if (!focus.running) return; focus.left = Math.max(0, focus.endsAt - Date.now()); focus.running = false }
export function resume() { if (focus.running || focus.phase === 'idle') return; focus.endsAt = Date.now() + focus.left; focus.running = true }
export function stop() { Object.assign(focus, { phase: 'idle', running: false, left: 0, total: 0, endsAt: 0 }) }
export function setTask(task) { focus.taskId = task?.id || null; focus.title = task?.title || '' }
export function skip() { if (focus.phase === 'focus') finish(true); else if (focus.phase === 'break') finish(true) }

async function record(minutes) {
  try {
    const response = await fetch('/api/focus', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ started: focus.started, ended: Date.now(), minutes, taskId: focus.taskId, title: focus.title }) })
    if (response.ok) sessions.items.unshift(await response.json())
  } catch {}
}

function finish(early = false) {
  if (focus.phase === 'focus') {
    const minutes = Math.round((focus.total - remaining.value) / 60000)
    if (minutes >= 1) record(minutes)
    focus.round++
    const long = focus.round % focusSettings.longEvery === 0
    if (!early) notify('专注完成', `${focus.title ? '「' + focus.title + '」' : ''}专注了 ${minutes} 分钟，${long ? '好好休息一会儿' : '休息一下'}`, null, { sticky: true })
    if (focusSettings.autoBreak) begin('break', long ? focusSettings.long : focusSettings.short)
    else stop()
  } else {
    if (!early) notify('休息结束', '准备开始下一轮专注')
    stop()
  }
}

let timer
export function startFocusClock() {
  if (timer) return
  timer = setInterval(() => {
    focus.now = Date.now()
    if (focus.running && focus.endsAt <= focus.now) finish()
  }, 500)
  loadSessions()
}
