import { reactive, watch } from 'vue'
import { ElNotification } from 'element-plus'
import { taskStore, loadTasks } from './tasks.js'
import { countdownStore, loadCountdowns } from './countdowns.js'
import { localDay, isOverdue, isToday } from '../utils/task-rules.js'
import { daysUntil } from '../utils/renewal.js'
import { nextDate } from '../utils/countdown.js'
import { pushIslandNotice } from './island-notices.js'

// 提醒：工作台开着时，按时提醒带时间的待办；每天第一次到「每日提醒时间」后汇总今天的待办、
// 即将到期的资源和今天的纪念日。页面在后台且允许了系统通知时用系统通知，否则在页面右上角提示。

const KEY = 'workbench-reminders', FIRED = 'workbench-reminders-fired'
export const DEFAULTS = { enabled: true, system: false, lead: 0, morning: '09:00', renewalDays: 7 }

function read(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback } catch { return fallback } }
export const reminderSettings = reactive({ ...DEFAULTS, ...read(KEY, {}) })
watch(reminderSettings, value => { try { localStorage.setItem(KEY, JSON.stringify(value)) } catch {} }, { deep: true })

let fired = read(FIRED, {})
function once(id, day) {
  if (fired[id]) return false
  fired[id] = day
  const keep = localDay(new Date(Date.now() - 3 * 86400000))
  fired = Object.fromEntries(Object.entries(fired).filter(([, d]) => d >= keep))
  try { localStorage.setItem(FIRED, JSON.stringify(fired)) } catch {}
  return true
}

export const notificationSupported = typeof window !== 'undefined' && 'Notification' in window
export async function requestSystemPermission() {
  if (!notificationSupported) return 'unsupported'
  const result = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission
  reminderSettings.system = result === 'granted'
  return result
}

export function notify(title, body, onClick, { sticky = false } = {}) {
  pushIslandNotice(title, body, onClick, { sticky, kind: 'reminder' })
  const useSystem = reminderSettings.system && notificationSupported && Notification.permission === 'granted' && document.visibilityState !== 'visible'
  if (useSystem) {
    try {
      const n = new Notification(title, { body, tag: title + body })
      n.onclick = () => { window.focus(); onClick?.(); n.close() }
      return
    } catch {}
  }
  const notice = ElNotification({
    title, message: body, type: 'info', position: 'bottom-right', duration: sticky ? 0 : 12000, customClass: 'reminder-notice',
    onClick: () => { onClick?.(); notice.close() },
  })
}

const minutes = time => { const [h, m] = time.split(':').map(Number); return h * 60 + m }

let started = false
/** getEntries 返回信息管理里的记录，navigate(name, query) 切换页面 */
export function startReminders({ getEntries, navigate }) {
  if (started) return
  started = true
  loadTasks()
  loadCountdowns()

  function check() {
    if (!reminderSettings.enabled) return
    const now = new Date(), today = localDay(now), nowMin = now.getHours() * 60 + now.getMinutes()

    if (taskStore.loaded) for (const task of taskStore.items) {
      if (task.doneAt || task.plannedOn !== today || !task.time) continue
      const at = minutes(task.time) - Number(reminderSettings.lead || 0)
      if (nowMin >= at && nowMin < minutes(task.time) + 60 && once(`task:${task.id}:${today}:${task.time}`, today)) {
        notify(`待办 · ${task.time}`, task.title, () => { taskStore.focusId = task.id; navigate('tasks') }, { sticky: true })
      }
    }

    if (nowMin < minutes(reminderSettings.morning || '09:00')) return
    if (taskStore.loaded && once(`digest:${today}`, today)) {
      const open = taskStore.items.filter(t => !t.doneAt)
      const overdue = open.filter(t => isOverdue(t, today)).length
      const due = open.filter(t => t.deadline === today).length
      const todays = open.filter(t => isToday(t, today) && !isOverdue(t, today)).length
      if (todays || overdue) {
        const parts = [`今天有 ${todays + overdue} 项待办`]
        if (due) parts.push(`${due} 项今天截止`)
        if (overdue) parts.push(`${overdue} 项已逾期`)
        notify('今日待办', parts.join('，'), () => navigate('tasks'))
      }
    }

    const entries = getEntries()
    if (entries && once(`renewal:${today}`, today)) {
      const soon = entries.map(item => ({ item, days: daysUntil(item.renewal, now) })).filter(x => x.days !== null && x.days <= Number(reminderSettings.renewalDays)).sort((a, b) => a.days - b.days)
      if (soon.length) {
        const text = soon.slice(0, 3).map(({ item, days }) => `${item.name}（${days < 0 ? `已过期 ${-days} 天` : days === 0 ? '今天到期' : `${days} 天后`}）`).join('、')
        notify('续费提醒', soon.length > 3 ? `${text} 等 ${soon.length} 项` : text, () => navigate('info', { id: String(soon[0].item.id) }))
      }
    }

    if (countdownStore.loaded && once(`countdown:${today}`, today)) {
      const hits = countdownStore.items.filter(item => item.remind !== false && nextDate(item, today) === today)
      if (hits.length) notify('今天的日子', hits.map(x => x.title).join('、'), () => navigate('calendar'))
    }
  }

  setTimeout(check, 4000)
  setInterval(check, 20000)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check() })
}
