import { reactive } from 'vue'

// 提醒进岛：reminders.js 每发出一条提醒（到点待办、每日汇总、续费、纪念日、专注结束……），
// 也在这里登记一条，由灵动岛显示一小段时间。点“查看”会执行和页面通知相同的跳转。
const notices = reactive(new Map())
const handlers = new Map()
let counter = 0

export const islandNotices = notices

export function removeIslandNotice(id) {
  notices.delete(id)
  handlers.delete(id)
}

// kind：reminder（到点提醒、每日汇总……）| job（后台任务完成）| notice（其他）；桌宠按它决定要不要冒气泡
export function pushIslandNotice(title, body, onClick, { sticky = false, kind = 'notice' } = {}) {
  const id = `notice:${Date.now()}:${counter++}`
  notices.set(id, { id, kind, title: String(title).slice(0, 40), body: String(body).slice(0, 200), at: Date.now() })
  if (onClick) handlers.set(id, onClick)
  // 只在岛上停留一会儿；需要处理的提醒（sticky）留得久一些
  setTimeout(() => removeIslandNotice(id), sticky ? 120000 : 30000)
  // 同时最多保留 5 条，更早的被挤掉
  for (const old of [...notices.keys()].slice(0, Math.max(0, notices.size - 5))) removeIslandNotice(old)
  return id
}

export function runIslandNotice(id, action) {
  if (action === 'open') handlers.get(id)?.()
  removeIslandNotice(id)
}
