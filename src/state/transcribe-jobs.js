import { reactive } from 'vue'
import { registerActivitySource } from './activities.js'
import { pushIslandNotice } from './island-notices.js'

// 语音转写任务的后台追踪：转写弹窗关掉后任务在服务端仍在跑，这里继续查询进度，让灵动岛能显示出来。
// 弹窗自己的进度条仍由弹窗轮询，两边互不影响；这里只读取，不改任务。

const jobs = reactive(new Map())
const polling = new Set()
let registered = false

// 提取音频占前 30%，识别占后 70%（与转写弹窗一致）
function progressOf(job) {
  if (job.status === 'done') return 1
  if (job.total) return Math.min(1, 0.3 + job.done / job.total * 0.7)
  return Math.min(0.3, (job.extract || 0) * 0.3)
}

function register() {
  if (registered) return
  registered = true
  registerActivitySource('transcribe', {
    describe: () => [...jobs.values()].map(job => {
      const failed = job.status === 'failed', done = job.status === 'done'
      return {
        id: 'transcribe:' + job.id, kind: 'transcribe', priority: done || failed ? 55 : 60,
        title: '语音转写',
        subtitle: failed ? job.error || '转写失败' : done ? '转写完成' : job.stage || '转写中',
        detail: job.title,
        status: job.status === 'running' ? 'running' : failed ? 'failed' : 'done',
        progress: failed ? null : progressOf(job),
        actions: job.status === 'running'
          ? [{ id: 'cancel', label: '取消', icon: 'cancel' }]
          : [{ id: 'open', label: '查看', icon: 'open', reveal: true, primary: true }],
      }
    }),
    run: async (action, activity) => {
      if (action !== 'cancel') return
      await fetch('/api/transcribe/' + activity.id.slice('transcribe:'.length), { method: 'DELETE' }).catch(() => {})
    },
  })
}

const forget = (id, delay) => setTimeout(() => jobs.delete(id), delay)

const escapeHtml = text => text.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const mmss = seconds => { const s = Math.floor(seconds || 0); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` }

/** 转写结果存成“转写稿”分类的每日笔记（和转写弹窗里的“存为每日笔记”一致） */
export async function saveTranscriptNote(job, label) {
  const lines = job.result?.lines || []
  const plain = lines.map(line => line.text).join('').replace(/([。？！])/g, '$1\n').trim()
  if (!plain) throw Error('没有识别出文字')
  const id = crypto.randomUUID()
  const metaText = `${label ? label + ' · ' : ''}语音转写，${mmss(job.result?.duration)}`
  const paragraphs = plain.split('\n').map(p => `<p>${escapeHtml(p)}</p>`).join('')
  const response = await fetch('/api/notes/' + id, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, title: '转写 · ' + (label || '语音'), category: '转写稿', content: [metaText, ...plain.split('\n')].join('\n'), contentHtml: `<p><em>${escapeHtml(metaText)}</em></p>` + paragraphs }),
  })
  if (!response.ok) throw Error((await response.json().catch(() => ({}))).error || '保存笔记失败')
  return id
}

/** saveNote：转写完成后自动存成笔记（从岛上拖入音视频时用） */
export function trackTranscribeJob(id, title = '', { saveNote = false } = {}) {
  if (!id || polling.has(id)) return
  polling.add(id)
  register()
  let label = String(title).replace(/#\S+/g, '').trim().slice(0, 40)
  jobs.set(id, { id, title: label, status: 'running', stage: '提取音频', extract: 0, done: 0, total: 0 })
  ;(async () => {
    try {
      for (;;) {
        const response = await fetch('/api/transcribe/' + id)
        // 任务不存在（服务重启或已过期）：不再追踪
        if (!response.ok) return jobs.delete(id)
        const data = await response.json()
        if (!label && data.title) label = String(data.title).replace(/#\S+/g, '').trim().slice(0, 40)
        if (data.status === 'cancelled') return jobs.delete(id)
        jobs.set(id, { id, title: label, status: data.status, stage: data.stage, extract: data.extract, done: data.done, total: data.total, error: data.error })
        if (data.status === 'done' && saveNote) {
          try {
            await saveTranscriptNote(data, label)
            pushIslandNotice('转写完成', `${label || '语音'} 已存为笔记（转写稿）`, async () => (await import('../router.js')).router.push({ name: 'notes' }), { kind: 'job' })
          } catch (error) { pushIslandNotice('转写完成，但没能存成笔记', error.message, null, { kind: 'job' }) }
        }
        if (data.status !== 'running') return forget(id, data.status === 'failed' ? 10000 : 6000)
        await new Promise(resolve => setTimeout(resolve, 1000))
      }
    } catch {
      jobs.delete(id)
    } finally {
      polling.delete(id)
    }
  })()
}
