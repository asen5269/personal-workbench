import { reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { localDay, dayLabel, isDay } from '../utils/task-rules.js'

// 待办任务的前端状态。改动都是先改本地、再发请求（乐观更新），失败时提示并与服务端重新同步。
// 同一任务的请求按顺序排队，避免快速连续编辑时后发先至。

export const taskStore = reactive({
  items: [],
  loaded: false,
  loading: false,
  error: '',
  done: { items: [], more: true, loading: false, error: '' },
  keep: new Set(), // 刚完成、还在原位置停留的任务
  focusId: null, // 从总览点进来时要打开的任务
  toast: null, // { id, text, actionText, action }
  outdated: false, // 后端还是旧版任务接口（没重启服务）
})

/**
 * 把服务端返回的任务整理成界面需要的形状。
 * 一条字段缺失的任务（例如旧版后端写入的数据）不应该让整个页面渲染失败。
 */
export function normalizeTask(t) {
  return {
    ...t,
    id: String(t.id),
    title: String(t.title ?? ''),
    note: typeof t.note === 'string' ? t.note : typeof t.notes === 'string' ? t.notes : '',
    list: typeof t.list === 'string' ? t.list : typeof t.category === 'string' ? t.category : '',
    important: typeof t.important === 'boolean' ? t.important : Number(t.priority) > 0,
    plannedOn: isDay(t.plannedOn) ? t.plannedOn : null,
    time: typeof t.time === 'string' && isDay(t.plannedOn) ? t.time : null,
    deadline: isDay(t.deadline) ? t.deadline : isDay(t.dueDate) ? t.dueDate : null,
    repeat: t.repeat && typeof t.repeat === 'object' ? t.repeat : null,
    checklist: Array.isArray(t.checklist) ? t.checklist
      : Array.isArray(t.subtasks) ? t.subtasks.map((step, i) => ({ id: `${t.id}-${i}`, title: String(step?.title ?? ''), done: !!step?.done })) : [],
    doneAt: t.doneAt ?? (t.status === 'done' ? t.completedAt || t.updatedAt || Date.now() : null),
    createdAt: Number(t.createdAt) || 0,
  }
}

/* ---------- 当天日期（跨过午夜自动更新） ---------- */

export const today = ref(localDay())
let clock
export function useTaskClock() {
  if (!clock) {
    const tick = () => { const day = localDay(); if (day !== today.value) today.value = day }
    clock = setInterval(tick, 30000)
    document.addEventListener('visibilitychange', tick)
  }
  return today
}

/* ---------- 请求 ---------- */

async function request(path = '', options = {}) {
  const response = await fetch(`/api/tasks${path}`, { ...options, headers: options.body ? { 'Content-Type': 'application/json' } : undefined })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Error(data.error || '任务请求失败，请重试')
  return data
}
const queues = new Map()
function queue(id, job) {
  const run = (queues.get(id) || Promise.resolve()).catch(() => {}).then(job)
  queues.set(id, run)
  run.finally(() => { if (queues.get(id) === run) queues.delete(id) }).catch(() => {})
  return run
}
const find = id => taskStore.items.find(t => t.id === id)
function upsert(raw) {
  const task = normalizeTask(raw)
  const index = taskStore.items.findIndex(t => t.id === task.id)
  if (index < 0) taskStore.items.push(task)
  else taskStore.items.splice(index, 1, task)
}
function drop(id) {
  taskStore.items = taskStore.items.filter(t => t.id !== id)
  taskStore.done.items = taskStore.done.items.filter(t => t.id !== id)
}
function failed(error) {
  ElMessage.error(error.message)
  loadTasks(true)
}

/* ---------- 读取 ---------- */

let loading
export function loadTasks(force = false) {
  if (loading) return loading
  if (taskStore.loaded && !force) return Promise.resolve()
  taskStore.loading = true
  taskStore.error = ''
  // 新接口才有 /done；旧后端返回 404，说明服务还没重启，此时禁止写入，免得存下旧格式的数据
  const probe = fetch('/api/tasks/done?limit=1').then(r => r.status !== 404, () => true)
  loading = Promise.all([request(), probe])
    .then(([items, current]) => { taskStore.items = items.map(normalizeTask); taskStore.outdated = !current; taskStore.loaded = true })
    .catch(error => { taskStore.error = error.message })
    .finally(() => { taskStore.loading = false; loading = null })
  return loading
}

export async function loadDone(reset = false) {
  const log = taskStore.done
  if (log.loading || (!reset && !log.more)) return
  log.loading = true
  log.error = ''
  try {
    const before = reset || !log.items.length ? '' : log.items[log.items.length - 1].doneAt
    const { items, more } = await request(`/done?limit=50${before ? `&before=${before}` : ''}`)
    const page = items.map(normalizeTask)
    log.items = reset ? page : [...log.items, ...page]
    log.more = more
  } catch (error) { log.error = error.message }
  finally { log.loading = false }
}

/* ---------- 修改 ---------- */

export async function createTask(fields) {
  if (taskStore.outdated) throw Error(OUTDATED)
  const task = await request('', { method: 'POST', body: JSON.stringify(fields) })
  upsert(task)
  return task
}

export const OUTDATED = '任务服务还是旧版本，请重启 npm start 后再使用'

const blocked = () => { if (taskStore.outdated) { ElMessage.error(OUTDATED); return true } return false }
const edits = new Map() // 每个任务尚未返回的修改数
export function updateTask(id, patch) {
  if (blocked()) return Promise.resolve()
  const task = find(id) || taskStore.done.items.find(t => t.id === id)
  if (!task) return Promise.resolve()
  Object.assign(task, patch)
  if ('plannedOn' in patch && !patch.plannedOn) task.time = null
  edits.set(id, (edits.get(id) || 0) + 1)
  return queue(id, () => request(`/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }))
    .then(saved => {
      const left = edits.get(id) - 1
      left ? edits.set(id, left) : edits.delete(id)
      // 只有最后一次修改返回时才整体覆盖，否则会把正在输入的内容冲掉
      if (!left) Object.assign(task, normalizeTask(saved))
      else task.updatedAt = saved.updatedAt
      return saved
    })
    .catch(error => { edits.delete(id); failed(error) })
}

const lingerTimers = new Map()
function linger(id) {
  taskStore.keep.add(id)
  clearTimeout(lingerTimers.get(id))
  lingerTimers.set(id, setTimeout(() => { taskStore.keep.delete(id); lingerTimers.delete(id) }, 1400))
}

export function setDone(id, done) {
  if (blocked()) return Promise.resolve()
  const task = find(id) || taskStore.done.items.find(t => t.id === id)
  if (!task || !!task.doneAt === done) return Promise.resolve()
  task.doneAt = done ? Date.now() : null
  if (done) linger(id)
  else { taskStore.keep.delete(id); if (!find(id)) upsert(task); taskStore.done.items = taskStore.done.items.filter(t => t.id !== id) }
  return queue(id, () => request(`/${encodeURIComponent(id)}/done`, { method: 'POST', body: JSON.stringify({ done, today: localDay() }) }))
    .then(({ task: saved, next, removedId }) => {
      upsert(saved)
      if (next) upsert(next)
      if (removedId) drop(removedId)
      if (done) {
        const later = next && (next.plannedOn || next.deadline)
        showToast(later ? `已完成，下一次：${dayLabel(later, localDay())}` : `已完成「${saved.title}」`, '撤销', () => setDone(id, false))
      }
    })
    .catch(failed)
}

export function removeTask(id) {
  if (blocked()) return Promise.resolve()
  const task = find(id) || taskStore.done.items.find(t => t.id === id)
  if (!task) return Promise.resolve()
  drop(id)
  return queue(id, () => request(`/${encodeURIComponent(id)}`, { method: 'DELETE' }))
    .then(({ deleted }) => showToast(`已删除「${deleted.title}」`, '撤销', () => restoreTask(deleted)))
    .catch(failed)
}
async function restoreTask(task) {
  try { upsert(await request('', { method: 'POST', body: JSON.stringify({ ...task, restore: true }) })) }
  catch (error) { failed(error) }
}

export async function renameList(from, to) {
  try {
    await request('/rename-list', { method: 'POST', body: JSON.stringify({ from, to }) })
    for (const t of [...taskStore.items, ...taskStore.done.items]) if (t.list === from) t.list = to.trim()
  } catch (error) { ElMessage.error(error.message); throw error }
}

/* ---------- 撤销提示 ---------- */

let toastTimer
export function showToast(text, actionText, action) {
  clearTimeout(toastTimer)
  taskStore.toast = { id: Date.now(), text, actionText, action }
  toastTimer = setTimeout(() => { taskStore.toast = null }, 5000)
}
export function runToast() {
  const toast = taskStore.toast
  taskStore.toast = null
  clearTimeout(toastTimer)
  toast?.action?.()
}
