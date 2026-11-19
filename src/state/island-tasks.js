import { reactive } from 'vue'
import { registerActivitySource } from './activities.js'

// 页面里发起的长任务（目前是 AI 改写）：开始时登记，结束后在岛上停留一会儿。
// 服务端任务（图片、视频、发布）由 island-server-jobs.js 轮询，不走这里。
const tasks = reactive(new Map())
const handlers = new Map()
let registered = false, counter = 0

function register() {
  if (registered) return
  registered = true
  registerActivitySource('task', {
    describe: () => [...tasks.values()].map(task => ({
      id: task.id, kind: task.kind, priority: task.status === 'running' ? 50 : 55,
      title: task.title, subtitle: task.subtitle, detail: task.detail, status: task.status, progress: task.progress,
      actions: task.status === 'running'
        ? (handlers.get(task.id)?.cancel ? [{ id: 'cancel', label: '停止', icon: 'cancel' }] : [])
        : task.route ? [{ id: 'open', label: '查看', icon: 'open', reveal: true, primary: true }] : [],
    })),
    run: async (action, activity) => {
      const handler = handlers.get(activity.id)
      if (action === 'cancel') handler?.cancel?.()
      if (action === 'open' && tasks.get(activity.id)?.route) (await import('../router.js')).router.push({ name: tasks.get(activity.id).route })
    },
  })
}

/** 开始一个任务，返回 { update, done, fail, close }。cancel 存在时岛上会出现“停止”按钮 */
export function startIslandTask({ kind, title, subtitle = '处理中', detail = '', route = '', cancel }) {
  register()
  const id = `task:${kind}:${Date.now()}:${counter++}`
  tasks.set(id, { id, kind, title, subtitle, detail, route, status: 'running', progress: null })
  handlers.set(id, { cancel })
  let timer
  const finish = (status, text, ms) => {
    if (!tasks.has(id)) return
    tasks.set(id, { ...tasks.get(id), status, subtitle: text, progress: status === 'done' ? 1 : null })
    handlers.delete(id)
    clearTimeout(timer)
    timer = setTimeout(() => tasks.delete(id), ms)
  }
  return {
    update: patch => { if (tasks.get(id)?.status === 'running') tasks.set(id, { ...tasks.get(id), ...patch }) },
    done: (text = '已完成') => finish('done', text, 6000),
    fail: (text = '失败') => finish('failed', String(text).slice(0, 80), 10000),
    close: () => { clearTimeout(timer); tasks.delete(id); handlers.delete(id) },
  }
}
