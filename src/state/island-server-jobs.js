import { reactive } from 'vue'
import { registerActivitySource } from './activities.js'

// 服务端任务（图片生成、视频生成、发布）：后台定时查询，让这些任务在岛上可见。
// 页面里没有打开也能看到；任务结束后留一会儿提示。只在桌面端启动。

const LINGER_DONE = 6000, LINGER_FAILED = 10000
const IMAGE_ACTIVE = ['running'], VIDEO_ACTIVE = ['queued', 'in_progress', 'downloading']
const PUBLISH_ACTIVE = ['queued', 'running', 'waiting_user', 'submitting']
const clip = (text, n) => { const s = String(text || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s }

// ---- 把各接口的数据整理成岛上的活动（纯函数，方便测试）----
export function imageActivity(job) {
  const failed = job.status === 'failed'
  return {
    id: 'image:' + job.id, kind: 'image', priority: 52, title: '图片生成',
    subtitle: failed ? clip(job.error || '生成失败', 40) : `正在生成${job.n > 1 ? ` ${job.n} 张` : ''}`,
    detail: clip(job.prompt, 28), status: failed ? 'failed' : 'running', progress: null,
    actions: [{ id: failed ? 'dismiss' : 'cancel', label: failed ? '忽略' : '取消', icon: 'cancel' }],
  }
}
export function videoActivity(row) {
  const stage = { queued: '排队中', in_progress: '生成中', downloading: '下载中', completed: '生成完成', failed: clip(row.error || '生成失败', 40) }[row.status] || '生成中'
  const done = row.status === 'completed', failed = row.status === 'failed'
  return {
    id: 'video:' + row.id, kind: 'video', priority: 52, title: '视频生成', subtitle: stage, detail: clip(row.prompt, 28),
    status: failed ? 'failed' : done ? 'done' : 'running', progress: failed ? null : done ? 1 : Math.max(0, Math.min(100, row.progress || 0)) / 100 || null,
    cover: done && row.hasThumb ? `/api/videos/${row.id}/thumbnail` : '',
    actions: done || failed ? [{ id: 'open', label: '查看', icon: 'open', reveal: true, primary: true }] : [],
  }
}
export function publishActivity(job) {
  const status = job.status
  const done = ['published', 'draft', 'submitted'].includes(status)
  const failed = ['failed', 'cancelled', 'unknown'].includes(status)
  const link = done && /^https:\/\//.test(job.result?.url || '') ? job.result.url : ''
  const subtitle = status === 'waiting_user' ? clip(job.message || '等待你在浏览器里操作', 30)
    : status === 'unknown' ? '结果未知，请核对'
    : status === 'published' ? '已发布' : status === 'draft' ? '已存入草稿' : status === 'cancelled' ? '已取消'
    : failed ? clip(job.message || '发布失败', 30) : clip(job.message || (status === 'queued' ? '排队中' : '发布中'), 30)
  return {
    id: 'publish:' + job.id, kind: 'publish', priority: status === 'waiting_user' ? 75 : 53,
    title: `发布${job.accountName || job.platform ? ' · ' + (job.accountName || job.platform) : ''}`,
    subtitle, detail: clip(job.title, 28), status: failed ? 'failed' : done ? 'done' : 'running', progress: done ? 1 : null,
    extra: link ? { url: link } : undefined,
    actions: PUBLISH_ACTIVE.includes(status) && status !== 'submitting'
      ? [{ id: 'cancel', label: '取消', icon: 'cancel' }]
      : done || failed
        // 发布成功且有作品链接：主按钮是“复制链接”（在岛上直接完成，不用打开主窗口）
        ? [...(link ? [{ id: 'copy', label: '复制链接', icon: 'copy', primary: true }] : []), { id: 'open', label: '查看', icon: 'open', reveal: true, primary: !link }]
        : [],
  }
}

// ---- 轮询 ----
// 每个数据源：fetchItems() 返回 [{ key, active, activity }]；之前活动现在结束了的，留 LINGER 毫秒再消失
export function createWatcher(fetchItems, resolveVanished) {
  const state = reactive({ items: new Map() })
  const previous = new Set()
  let lastActive = false
  async function poll() {
    const items = await fetchItems()
    const seen = new Map(items.map(item => [item.key, item]))
    const next = new Map()
    for (const item of items) if (item.active) next.set(item.key, item.activity)
    // 上一轮还在进行、这一轮结束了
    for (const key of [...previous]) {
      if (next.has(key)) continue
      const found = seen.get(key)
      const final = found ? found.activity : await resolveVanished?.(key)
      if (final && final.status !== 'running') {
        next.set(key, final)
        setTimeout(() => state.items.delete(key), final.status === 'failed' ? LINGER_FAILED : LINGER_DONE)
      }
    }
    previous.clear()
    for (const [key, activity] of next) if (activity.status === 'running') previous.add(key)
    // 保留正在停留的结束提示
    for (const [key, activity] of state.items) if (!next.has(key) && activity.status !== 'running') next.set(key, activity)
    state.items = next
    lastActive = previous.size > 0
    return lastActive
  }
  return { state, poll }
}

const getJson = async (url, options) => {
  const response = await fetch(url, options)
  if (!response.ok) throw Error(String(response.status))
  return response.json()
}
const remove = url => fetch(url, { method: 'DELETE' }).catch(() => {})

export function startServerJobSources() {
  const images = createWatcher(
    async () => (await getJson('/api/images/jobs')).items.map(job => ({ key: job.id, active: IMAGE_ACTIVE.includes(job.status), activity: imageActivity(job) })),
    // 任务从列表里消失：完成的还在任务表里（状态 done），取消或关闭的已经删除（404）
    async id => { try { const job = await getJson('/api/images/jobs/' + id); return job.status === 'done' ? { id: 'image:' + id, kind: 'image', priority: 52, title: '图片生成', subtitle: `已生成 ${job.items?.length || 1} 张`, status: 'done', progress: 1, cover: job.items?.[0]?.id ? `/api/images/${job.items[0].id}/file` : '', actions: [{ id: 'open', label: '查看', icon: 'open', reveal: true, primary: true }] } : null } catch { return null } },
  )
  const videos = createWatcher(
    async () => (await getJson('/api/videos')).items.map(row => ({ key: row.id, active: VIDEO_ACTIVE.includes(row.status), activity: videoActivity(row) })),
  )
  const publish = createWatcher(
    async () => (await getJson('/api/publisher')).jobs.map(job => ({ key: job.id, active: PUBLISH_ACTIVE.includes(job.status), activity: publishActivity(job) })),
  )
  const sources = [['images', images], ['videos', videos], ['publish', publish]]
  const route = { image: 'image-studio', video: 'video-studio', publish: 'media-jobs' }

  for (const [name, watcher] of sources) {
    registerActivitySource('server-' + name, {
      describe: () => [...watcher.state.items.values()],
      run: async (action, activity) => {
        const [kind, id] = [activity.kind, activity.id.slice(activity.kind.length + 1)]
        if (action === 'open') (await import('../router.js')).router.push({ name: route[kind] })
        else if (kind === 'image' && ['cancel', 'dismiss'].includes(action)) await remove('/api/images/jobs/' + id)
        else if (kind === 'publish' && action === 'cancel') await fetch(`/api/publisher/jobs/${id}/cancel`, { method: 'POST' }).catch(() => {})
      },
    })
  }

  let stopped = false, timer, running = false, again = false
  async function loop() {
    // 已经在查了：等这一轮结束后马上再查一次，不并发
    if (running) { again = true; return }
    running = true
    let active = false
    do {
      again = false
      active = false
      for (const [, watcher] of sources) {
        try { active = (await watcher.poll()) || active } catch {}
      }
    } while (again && !stopped)
    running = false
    if (!stopped) { clearTimeout(timer); timer = setTimeout(loop, active ? 2500 : 6000) }
  }
  refresh = () => { clearTimeout(timer); loop() }
  loop()
  return () => { stopped = true; clearTimeout(timer); refresh = () => {} }
}

// 页面刚提交了生成、发布之类的任务：不等下一次定时查询，马上查一次，岛上才能立刻出现
let refresh = () => {}
export function refreshServerJobs() { refresh() }
