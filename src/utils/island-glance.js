import { isToday, isOverdue, localDay } from './task-rules.js'
import { sortCountdowns } from './countdown.js'

// 灵动岛空闲时快捷菜单下面轮播的“今天概览”：待办数量、下一项带时间的待办、最近的倒数日。
// 每一行带一个路由名，点一下跳到对应页面。纯函数，方便测试。
const clip = (text, max) => { const s = String(text || '').replace(/\s+/g, ' ').trim(); return s.length > max ? s.slice(0, max - 1) + '…' : s }

export function buildGlance({ tasks = [], countdowns = [], today = localDay(), nowTime = '00:00' } = {}) {
  const lines = []
  const open = tasks.filter(task => isToday(task, today))
  if (open.length) {
    const overdue = open.filter(task => isOverdue(task, today)).length
    lines.push({ text: `今天 ${open.length} 项待办${overdue ? `，${overdue} 项已逾期` : ''}`, route: 'tasks' })
    const next = open.filter(task => task.time && task.plannedOn === today && task.time >= nowTime).sort((a, b) => a.time.localeCompare(b.time))[0]
    if (next) lines.push({ text: `下一项 ${next.time} ${clip(next.title, 16)}`, route: 'tasks' })
  } else {
    lines.push({ text: '今天没有待办', route: 'tasks' })
  }
  const upcoming = sortCountdowns(countdowns, today).find(entry => !entry.info.past && entry.info.days <= 30)
  if (upcoming) {
    const title = clip(upcoming.item.title, 12)
    lines.push({ text: upcoming.info.days === 0 ? `今天是「${title}」` : `距「${title}」还有 ${upcoming.info.days} 天`, route: 'calendar' })
  }
  return lines.slice(0, 3)
}
