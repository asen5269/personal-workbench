// 待办任务的纯逻辑：日期、视图分组、重复规则、快速输入解析。
// 前端和服务端共用（服务端经 server/lib/tasks.js 引入），因此不能依赖任何库或浏览器 API。
//
// 字段约定：
//   plannedOn  安排日期（打算哪天做）。过了也不算逾期，只会滚进「今天」。
//   time       安排时间 HH:MM，依附于 plannedOn。
//   deadline   截止日期（硬期限）。过了就是「逾期」。
//   important  重要标记。
//   list       所属清单名，空串表示不属于任何清单。
//   repeat     { rule, day? }，完成时按规则生成下一次。
//   checklist  步骤 [{ id, title, done }]。
//   doneAt     完成时间戳，null 表示未完成。

export const REPEAT_RULES = { daily: '每天', weekdays: '工作日', weekly: '每周', monthly: '每月', yearly: '每年' }
export const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六']
export const LIMITS = { title: 200, note: 5000, list: 20, checklist: 30 }

const pad = n => String(n).padStart(2, '0')

export function localDay(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
export function parseDay(day) {
  const [y, m, d] = day.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  date.setFullYear(y) // 避免 0099 之类年份被当成 1999
  return date
}
export function isDay(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && localDay(parseDay(value)) === value
}
export function addDays(day, n) {
  const date = parseDay(day)
  date.setDate(date.getDate() + n)
  return localDay(date)
}
export function diffDays(a, b) {
  return Math.round((parseDay(a) - parseDay(b)) / 86400000)
}
export const weekdayOf = day => parseDay(day).getDay()
const daysInMonth = (y, m) => new Date(y, m + 1, 0).getDate()
function dateWithDay(y, m, day) {
  const first = new Date(y, m, 1)
  return localDay(new Date(first.getFullYear(), first.getMonth(), Math.min(day, daysInMonth(first.getFullYear(), first.getMonth()))))
}

/* ---------- 重复 ---------- */

export function advance(day, repeat) {
  const date = parseDay(day), y = date.getFullYear(), m = date.getMonth(), anchor = repeat.day || date.getDate()
  switch (repeat.rule) {
    case 'daily': return addDays(day, 1)
    case 'weekdays': {
      let next = addDays(day, 1)
      while (weekdayOf(next) === 0 || weekdayOf(next) === 6) next = addDays(next, 1)
      return next
    }
    case 'weekly': return addDays(day, 7)
    case 'monthly': return dateWithDay(y, m + 1, anchor)
    case 'yearly': return dateWithDay(y + 1, m, anchor)
    default: throw Error('未知的重复规则')
  }
}

/** 完成一个重复任务后，下一次的日期。错过的周期直接跳过，下一次总在今天之后。 */
export function nextOccurrence(task, today) {
  const base = task.plannedOn || task.deadline
  if (!task.repeat || !base) return null
  let next = advance(base, task.repeat)
  for (let i = 0; next <= today && i < 5000; i++) next = advance(next, task.repeat)
  return {
    plannedOn: task.plannedOn ? next : null,
    deadline: task.deadline ? (task.plannedOn ? addDays(task.deadline, diffDays(next, base)) : next) : null,
  }
}

/* ---------- 状态判断 ---------- */

export const firstDate = t => (t.plannedOn && t.deadline ? (t.plannedOn < t.deadline ? t.plannedOn : t.deadline) : t.plannedOn || t.deadline || null)
export const isOverdue = (t, today) => !t.doneAt && !!t.deadline && t.deadline < today
export const isToday = (t, today) => !t.doneAt && (!!(t.plannedOn && t.plannedOn <= today) || !!(t.deadline && t.deadline <= today))
export const isUpcoming = (t, today) => !t.doneAt && !isToday(t, today) && !!firstDate(t)
export const isInbox = t => !t.doneAt && !t.plannedOn && !t.deadline

const order = (x, y) => (x === y ? 0 : x == null ? 1 : y == null ? -1 : x < y ? -1 : 1)
/** 同一组内：重要的在前，其次有时间的按时间，再按日期，最后先建先做。 */
export function compareTasks(a, b) {
  return (b.important - a.important) || order(a.time, b.time) || order(firstDate(a), firstDate(b)) || a.createdAt - b.createdAt
}

/* ---------- 文案 ---------- */

export function dayLabel(day, today) {
  const d = diffDays(day, today), date = parseDay(day)
  if (d === 0) return '今天'
  if (d === 1) return '明天'
  if (d === 2) return '后天'
  if (d === -1) return '昨天'
  if (d > 2 && d < 7) return '周' + WEEKDAYS[date.getDay()]
  const year = date.getFullYear() !== parseDay(today).getFullYear() ? `${date.getFullYear()}年` : ''
  return `${year}${date.getMonth() + 1}月${date.getDate()}日`
}
export function fullDayLabel(day, today) {
  const date = parseDay(day), md = `${date.getMonth() + 1}月${date.getDate()}日`, week = '周' + WEEKDAYS[date.getDay()]
  const near = dayLabel(day, today)
  return /^\d|年/.test(near) ? `${near} · ${week}` : near.startsWith('周') ? `${week} · ${md}` : `${near} · ${md} ${week}`
}
export function repeatLabel(repeat) {
  if (!repeat) return ''
  if (repeat.rule === 'monthly' && repeat.day) return `每月${repeat.day}日`
  return REPEAT_RULES[repeat.rule] || ''
}
/** 任务行上的日期提示：[{ kind, text }]，kind 为 overdue / today / planned / deadline。 */
export function dateBadges(t, today) {
  const badges = []
  if (t.plannedOn && !t.doneAt) {
    const late = t.plannedOn < today
    badges.push({ kind: t.plannedOn <= today ? 'today' : 'planned', text: (late ? `原定${dayLabel(t.plannedOn, today)}` : dayLabel(t.plannedOn, today)) + (t.time ? ` ${t.time}` : '') })
  }
  if (t.deadline) {
    const d = diffDays(t.deadline, today)
    badges.push(t.doneAt ? { kind: 'deadline', text: `截止 ${dayLabel(t.deadline, today)}` }
      : d < 0 ? { kind: 'overdue', text: `逾期 ${-d} 天` }
      : d === 0 ? { kind: 'overdue', text: '今天截止' }
      : { kind: 'deadline', text: d <= 3 ? `还剩 ${d} 天` : `截止 ${dayLabel(t.deadline, today)}` })
  }
  return badges
}

/* ---------- 视图 ---------- */

export const VIEWS = { today: '今天', upcoming: '即将', inbox: '收集箱', important: '重要', done: '已完成' }

export function listNames(tasks) {
  return [...new Set(tasks.map(t => t.list).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'))
}
export function viewCounts(tasks, today) {
  const open = tasks.filter(t => !t.doneAt), lists = {}
  for (const t of open) if (t.list) lists[t.list] = (lists[t.list] || 0) + 1
  return {
    today: open.filter(t => isToday(t, today)).length,
    overdue: open.filter(t => isOverdue(t, today)).length,
    upcoming: open.filter(t => isUpcoming(t, today)).length,
    inbox: open.filter(isInbox).length,
    important: open.filter(t => t.important).length,
    lists,
  }
}

/**
 * 把任务分成带标题的组。keep 是刚刚完成、需要在原位置停留片刻的任务 id。
 * 返回 [{ key, label, tone?, tasks }]。
 */
export function buildGroups(view, tasks, today, keep = new Set()) {
  const visible = tasks.filter(t => !t.doneAt || keep.has(t.id))
  const live = t => (keep.has(t.id) ? { ...t, doneAt: null } : t) // 停留中的任务仍按未完成来分组
  const sorted = list => list.sort(compareTasks)
  if (view === 'today') {
    const overdue = [], due = []
    for (const t of visible) { const v = live(t); if (isOverdue(v, today)) overdue.push(t); else if (isToday(v, today)) due.push(t) }
    return [
      { key: 'overdue', label: '已逾期', tone: 'danger', tasks: sorted(overdue) },
      { key: 'today', label: '今天', tasks: sorted(due) },
    ].filter(g => g.tasks.length)
  }
  if (view === 'upcoming') return byDate(visible.filter(t => isUpcoming(live(t), today)), today)
  if (view === 'inbox') return single(visible.filter(t => isInbox(live(t))).sort((a, b) => (b.important - a.important) || b.createdAt - a.createdAt))
  if (view === 'important') return scheduleGroups(visible.filter(t => t.important), today, live)
  if (view.startsWith('list:')) return scheduleGroups(visible.filter(t => t.list === view.slice(5)), today, live)
  return []
}
const single = tasks => (tasks.length ? [{ key: 'all', label: '', tasks }] : [])
function scheduleGroups(tasks, today, live) {
  const now = [], later = [], none = []
  for (const t of tasks) { const v = live(t); (isToday(v, today) ? now : isUpcoming(v, today) ? later : none).push(t) }
  return [
    { key: 'today', label: '今天', tasks: now.sort(compareTasks) },
    { key: 'later', label: '之后', tasks: later.sort((a, b) => order(firstDate(a), firstDate(b)) || compareTasks(a, b)) },
    { key: 'none', label: '未安排', tasks: none.sort((a, b) => (b.important - a.important) || b.createdAt - a.createdAt) },
  ].filter(g => g.tasks.length)
}
function byDate(tasks, today) {
  const groups = new Map()
  for (const t of tasks) {
    const day = firstDate(t), ahead = diffDays(day, today), date = parseDay(day)
    const key = ahead < 7 ? day : `${date.getFullYear()}-${pad(date.getMonth() + 1)}-99` // 月份组排在同月的日期组之后
    const label = ahead < 7 ? fullDayLabel(day, today) : (date.getFullYear() !== parseDay(today).getFullYear() ? `${date.getFullYear()}年` : '') + `${date.getMonth() + 1}月`
    if (!groups.has(key)) groups.set(key, { key, label, tasks: [] })
    groups.get(key).tasks.push(t)
  }
  return [...groups.values()].sort((a, b) => order(a.key, b.key)).map(g => ({ ...g, tasks: g.tasks.sort((a, b) => order(firstDate(a), firstDate(b)) || compareTasks(a, b)) }))
}
/** 已完成按完成当天分组。 */
export function doneGroups(tasks, today) {
  const groups = new Map()
  for (const t of tasks) {
    const day = localDay(new Date(t.doneAt))
    if (!groups.has(day)) groups.set(day, { key: day, label: fullDayLabel(day, today), tasks: [] })
    groups.get(day).tasks.push(t)
  }
  return [...groups.values()]
}

export function matchesSearch(t, query) {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [t.title, t.note, t.list, ...t.checklist.map(s => s.title)].some(text => text && text.toLowerCase().includes(q))
}

/* ---------- 快速输入 ---------- */

const CN_NUM = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }
function cnNumber(text) {
  if (/^\d+$/.test(text)) return Number(text)
  if (text === '十') return 10
  const [tens, ones] = text.includes('十') ? text.split('十') : ['', text]
  const t = text.includes('十') ? (tens ? CN_NUM[tens] : 1) : 0, o = ones ? CN_NUM[ones] : 0
  return t === undefined || o === undefined ? NaN : t * 10 + o
}
const WEEK_CHAR = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 }
const mondayIndex = wd => (wd + 6) % 7
function weekdayDate(prefix, target, today) {
  const wd = weekdayOf(today)
  if (!prefix || /^(这|本|这个)$/.test(prefix)) return addDays(today, (target - wd + 7) % 7)
  const weeks = prefix.startsWith('下下') ? 2 : 1
  return addDays(today, 7 * weeks - mondayIndex(wd) + mondayIndex(target))
}
function monthDayDate(month, day, today) {
  const year = parseDay(today).getFullYear()
  for (const y of [year, year + 1]) {
    const value = `${y}-${pad(month)}-${pad(day)}`
    if (isDay(value) && value >= today) return value
  }
  return null
}
function dayOfMonthDate(day, today) {
  const date = parseDay(today)
  for (let i = 0; i < 12; i++) {
    const value = `${new Date(date.getFullYear(), date.getMonth() + i, 1).getFullYear()}-${pad(new Date(date.getFullYear(), date.getMonth() + i, 1).getMonth() + 1)}-${pad(day)}`
    if (isDay(value) && value >= today) return value
  }
  return null
}

const DATE_PATTERNS = [
  [/(大后天|后天|明天|明日|今天|今日|今晚)/, (m, today) => addDays(today, { 今天: 0, 今日: 0, 今晚: 0, 明天: 1, 明日: 1, 后天: 2, 大后天: 3 }[m[1]])],
  [/(\d{1,3})\s*天后/, (m, today) => addDays(today, Number(m[1]))],
  [/(下下|下个?|这个?|本)?(?:周|星期|礼拜)([一二三四五六日天])/, (m, today) => weekdayDate(m[1], WEEK_CHAR[m[2]], today)],
  [/(下个?)?周末/, (m, today) => weekdayDate(m[1] || '', 6, today)],
  [/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})[日号]?/, m => { const v = `${m[1]}-${pad(m[2])}-${pad(m[3])}`; return isDay(v) ? v : null }],
  [/(\d{1,2})月(\d{1,2})[日号]?/, (m, today) => monthDayDate(Number(m[1]), Number(m[2]), today)],
  [/(?<![\d:：])(\d{1,2})\/(\d{1,2})(?![\d/])/, (m, today) => monthDayDate(Number(m[1]), Number(m[2]), today)],
  [/(?<![\d月])(\d{1,2})[号日](?![\d])/, (m, today) => dayOfMonthDate(Number(m[1]), today)],
]
const TIME_PATTERN = /(上午|早上|早晨|中午|下午|傍晚|晚上)?\s*(?:(\d{1,2})[:：](\d{2})|(\d{1,2}|[一二两三四五六七八九十]{1,3})点(?:(半)|(\d{1,2})分?)?)/
const DEADLINE_BEFORE = /(截止|截至|due)\s*(?:到|于)?\s*$/i
const DEADLINE_AFTER = /^\s*(之前|以前|前|截止)/
const START_AFTER = /^\s*(开始|起)/

/**
 * 解析快速输入，例如「明天下午3点 给客户回电话 #工作 !」。
 * 返回字段与识别到的标记（用于输入框下方的预览）。识别不了的内容原样留在标题里。
 */
export function parseQuickAdd(text, today) {
  let rest = ` ${text} `
  const result = { title: '', plannedOn: null, time: null, deadline: null, list: '', important: false, repeat: null }
  const take = (start, end) => { rest = rest.slice(0, start) + ' ' + rest.slice(end) }

  const list = rest.match(/[#＃]([^\s#＃!！]{1,20})/)
  if (list) { result.list = list[1]; take(list.index, list.index + list[0].length) }
  const bang = rest.match(/\s[!！]{1,3}(?=\s)/)
  if (bang) { result.important = true; take(bang.index, bang.index + bang[0].length) }

  let repeatPlanned = null, evening = false
  const repeat = rest.match(/每(?:个)?(?:(天|日)|工作日|周([一二三四五六日天])?|星期([一二三四五六日天])|月(\d{1,2})[号日]?|月|年)|工作日/)
  if (repeat) {
    const word = repeat[0], weekChar = repeat[2] || repeat[3]
    if (/工作日/.test(word)) {
      result.repeat = { rule: 'weekdays' }
      const wd = weekdayOf(today)
      repeatPlanned = wd === 0 ? addDays(today, 1) : wd === 6 ? addDays(today, 2) : today
    } else if (repeat[1]) { result.repeat = { rule: 'daily' }; repeatPlanned = today }
    else if (word.startsWith('每周') || word.startsWith('每星期') || word.startsWith('每个周')) {
      result.repeat = { rule: 'weekly' }
      repeatPlanned = weekChar ? weekdayDate('', WEEK_CHAR[weekChar], today) : today
    } else if (repeat[4]) {
      const day = Number(repeat[4])
      if (day >= 1 && day <= 31) { result.repeat = { rule: 'monthly', day }; repeatPlanned = dayOfMonthDate(day, today) || today }
    } else if (/月/.test(word)) { result.repeat = { rule: 'monthly' }; repeatPlanned = today }
    else if (/年/.test(word)) { result.repeat = { rule: 'yearly' }; repeatPlanned = today }
    if (result.repeat) take(repeat.index, repeat.index + word.length)
  }

  for (let guard = 0; guard < 4; guard++) {
    let found = null
    for (const [pattern, resolve] of DATE_PATTERNS) {
      const m = rest.match(pattern)
      if (m && (!found || m.index < found.m.index)) { const day = resolve(m, today); if (day) found = { m, day } }
    }
    if (!found) break
    let start = found.m.index, end = start + found.m[0].length
    const before = rest.slice(0, start).match(DEADLINE_BEFORE), after = rest.slice(end).match(DEADLINE_AFTER)
    const isDeadline = !!(before || after)
    if (before) start -= before[0].length
    if (after) end += after[0].length
    if (!isDeadline) { const starts = rest.slice(end).match(START_AFTER); if (starts) end += starts[0].length }
    if (isDeadline ? result.deadline : result.plannedOn) { take(start, end); continue }
    if (isDeadline) result.deadline = found.day
    else { result.plannedOn = found.day; if (found.m[1] === '今晚') evening = true }
    take(start, end)
  }

  if (!result.plannedOn && !result.deadline) result.plannedOn = repeatPlanned // 明确写了日期时以日期为准

  const time = rest.match(TIME_PATTERN)
  if (time) {
    let hour = time[2] != null ? Number(time[2]) : cnNumber(time[4]), minute = time[3] != null ? Number(time[3]) : time[5] ? 30 : time[6] ? Number(time[6]) : 0
    const period = time[1]
    if ((evening || (period && /下午|傍晚|晚上/.test(period))) && hour < 12) hour += 12
    if (period === '中午' && hour < 3) hour += 12
    if (Number.isInteger(hour) && hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && (time[1] || time[2] != null || time[4])) {
      result.time = `${pad(hour)}:${pad(minute)}`
      if (!result.plannedOn) result.plannedOn = today
      take(time.index, time.index + time[0].length)
    }
  }
  if (evening && !result.time) result.time = '20:00'

  result.title = rest.replace(/\s+/g, ' ').replace(/^[\s，,、。；;:：-]+|[\s，,、；;:：-]+$/g, '').trim() || text.trim()
  return result
}

/** 解析结果里值得给用户看的标记。 */
export function quickAddTokens(parsed, today) {
  const tokens = []
  if (parsed.plannedOn) tokens.push({ kind: 'planned', text: dayLabel(parsed.plannedOn, today) + (parsed.time ? ` ${parsed.time}` : '') })
  if (parsed.deadline) tokens.push({ kind: 'deadline', text: `截止 ${dayLabel(parsed.deadline, today)}` })
  if (parsed.repeat) tokens.push({ kind: 'repeat', text: repeatLabel(parsed.repeat) })
  if (parsed.list) tokens.push({ kind: 'list', text: parsed.list })
  if (parsed.important) tokens.push({ kind: 'important', text: '重要' })
  return tokens
}
