// 倒数日 / 纪念日：一次性的日子（倒数或已过天数）、每年或每月重复的日子。
import { isDay, diffDays, localDay, addDays } from './task-rules.js'

export const COUNTDOWN_REPEATS = [
  { id: 'none', label: '不重复' },
  { id: 'yearly', label: '每年' },
  { id: 'monthly', label: '每月' },
]
const pad = n => String(n).padStart(2, '0')
const clampDay = (y, m, d) => Math.min(d, new Date(y, m, 0).getDate())
const make = (y, m, d) => `${y}-${pad(m)}-${pad(clampDay(y, m, d))}`

/** 下一次（含今天）的日期；不重复的返回原日期 */
export function nextDate(item, today = localDay()) {
  if (!isDay(item.date)) return null
  const [y, m, d] = item.date.split('-').map(Number)
  if (item.repeat === 'yearly') {
    const ty = Number(today.slice(0, 4))
    const date = make(ty, m, d)
    return date >= today ? date : make(ty + 1, m, d)
  }
  if (item.repeat === 'monthly') {
    let ty = Number(today.slice(0, 4)), tm = Number(today.slice(5, 7))
    let date = make(ty, tm, d)
    if (date < today) { tm++; if (tm > 12) { tm = 1; ty++ } date = make(ty, tm, d) }
    return date < item.date ? item.date : date
  }
  return item.date
}

/** 卡片上显示的状态 */
export function describe(item, today = localDay()) {
  const date = nextDate(item, today)
  if (!date) return null
  const days = diffDays(date, today)
  const years = item.repeat === 'yearly' ? Number(date.slice(0, 4)) - Number(item.date.slice(0, 4)) : 0
  const ordinal = years > 0 ? `第 ${years} 周年` : ''
  if (days === 0) return { date, days, past: false, number: '今天', unit: '', text: ordinal ? `${ordinal} · 就是今天` : '就是今天' }
  if (days > 0) return { date, days, past: false, number: String(days), unit: '天', text: ordinal ? `距${ordinal}` : '还有' }
  return { date, days, past: true, number: String(-days), unit: '天', text: '已经' }
}

/** 排序：即将到来的在前（按天数），已过去的在后 */
export function sortCountdowns(items, today = localDay()) {
  return [...items].map(item => ({ item, info: describe(item, today) })).filter(x => x.info)
    .sort((a, b) => (b.item.pinned ? 1 : 0) - (a.item.pinned ? 1 : 0) || (a.info.past - b.info.past) || (a.info.past ? b.info.days - a.info.days : a.info.days - b.info.days))
}

/** 某一段日期里出现的日子（日历用） */
export function occurrencesBetween(item, start, end) {
  const out = []
  if (!isDay(item.date)) return out
  if (item.repeat === 'none' || !item.repeat) return item.date >= start && item.date <= end ? [item.date] : []
  let cursor = start, guard = 0
  while (cursor <= end && guard++ < 400) {
    const next = nextDate(item, cursor)
    if (!next || next > end) break
    out.push(next)
    cursor = addDays(next, 1)
  }
  return out
}
