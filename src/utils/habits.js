// 习惯打卡：某天是否需要打卡、连续天数、最近几天的状态。
import { addDays, weekdayOf } from './task-rules.js'

export const scheduled = (habit, day) => (habit.days || [0, 1, 2, 3, 4, 5, 6]).includes(weekdayOf(day))

/** 连续打卡天数：从今天往前数需要打卡的日子；今天还没打不算断 */
export function streak(habit, done, today) {
  let count = 0, day = today, guard = 0
  if (!done.has(today)) day = addDays(today, -1)
  while (guard++ < 3660) {
    if (scheduled(habit, day)) { if (!done.has(day)) break; count++ }
    day = addDays(day, -1)
  }
  return count
}

/** 最近 n 天（最早的在前）：{ day, done, scheduled } */
export function recentDays(habit, done, today, n = 7) {
  return Array.from({ length: n }, (_, i) => { const day = addDays(today, i - n + 1); return { day, done: done.has(day), scheduled: scheduled(habit, day) } })
}

/** 最近 30 天里应打卡日子的完成率 */
export function rate(habit, done, today, n = 30) {
  const days = recentDays(habit, done, today, n).filter(d => d.scheduled)
  return days.length ? days.filter(d => d.done).length / days.length : 0
}
