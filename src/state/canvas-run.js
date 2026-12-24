// 画布上“生成”卡片的执行：收集上游卡片的文字和图片，调用图片 / 视频生成接口，轮询进度，把结果写回卡片。
// 图片、视频的接口配置在“设置 → 模型配置”里，和“图片生成”“视频生成”页面共用（见 model-config.js）。
import { reactive } from 'vue'
import { api as defaultApi, post, getNote as defaultGetNote, resultToDataUrl as defaultResultToDataUrl, currentResult, videoResultsOf, videoDurationBounds } from './canvas.js'
import { readStudioConfig, studioConfigured } from './studio-config.js'
import { imageSize } from '../utils/image-size.js'

const IMAGE_POLL_MS = 2000, VIDEO_POLL_MS = 5000, MAX_REFERENCES = 5
const IMAGE_CONCURRENCY = 3, VIDEO_CONCURRENCY = 2, MAX_429_RETRIES = 60
const VIDEO_ACTIVE = new Set(['queued', 'in_progress', 'downloading'])
const VIDEO_STATUS = { queued: '排队中', in_progress: '生成中', downloading: '保存到本机' }

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(Error('已取消')); return }
  const timer = setTimeout(() => { cleanup(); resolve() }, ms)
  const onAbort = () => { clearTimeout(timer); cleanup(); reject(Error('已取消')) }
  const cleanup = () => signal?.removeEventListener('abort', onAbort)
  signal?.addEventListener('abort', onAbort, { once: true })
})

/** 可取消的并发信号量：保证图片/视频批量生成不超出并发上限，取消排队中的卡片立即释放。 */
function createPool(limit) {
  let active = 0
  const queue = []
  const acquire = signal => new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(Error('已取消')); return }
    const grant = () => {
      active++
      let released = false
      resolve(() => {
        if (released) return
        released = true
        active--
        while (queue.length && active < limit) {
          const next = queue.shift()
          if (!next.cancelled) { next.cleanup(); next.grant(); break }
        }
      })
    }
    if (active < limit) { grant(); return }
    const entry = { grant, cancelled: false, cleanup: () => {} }
    const onAbort = () => {
      entry.cancelled = true
      const idx = queue.indexOf(entry)
      if (idx >= 0) queue.splice(idx, 1)
      reject(Error('已取消'))
    }
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
      entry.cleanup = () => signal.removeEventListener('abort', onAbort)
    }
    queue.push(entry)
  })
  return { acquire }
}

/** getNodes / getEdges 返回当前的卡片和连线；patch(id, data) 修改卡片数据；askConfig(kind) 打开“设置 → 模型配置”。 */
export function createRunner({
  getNodes, getEdges, patch, askConfig,
  api = defaultApi,
  getNote = defaultGetNote,
  resultToDataUrl = defaultResultToDataUrl,
  readConfig = readStudioConfig,
  imagePollMs = IMAGE_POLL_MS,
  videoPollMs = VIDEO_POLL_MS,
  imageConcurrency = IMAGE_CONCURRENCY,
  videoConcurrency = VIDEO_CONCURRENCY,
}) {
  const runs = reactive({})    // 卡片编号 → { status: 'running' | 'failed', text, progress, error }
  const videos = reactive({})  // 视频编号 → 后端返回的视频记录
  const stops = new Map()      // 卡片编号 → 用户主动取消函数
  const localAborts = new Set()// 离开页面时仅中断本地等待计时器，不取消后端任务
  const inFlight = new Map()   // 卡片编号 → 正在执行中的 Promise<boolean>
  const imagePool = createPool(Math.max(1, imageConcurrency))
  const videoPool = createPool(Math.max(1, videoConcurrency))
  let disposed = false

  const configOf = (kind, modelId = '') => { const config = readConfig(kind, modelId); return studioConfigured(config) ? config : null }
  const node = id => getNodes().find(n => n.id === id)
  const upstreamNodes = id => {
    const byId = new Map(getNodes().map(n => [n.id, n]))
    return getEdges().filter(e => e.target === id).map(e => byId.get(e.source)).filter(Boolean)
  }

  /** 给卡片上的“已连接 …”提示用：只数个数，不读取内容 */
  function upstreamSummary(id) {
    const list = upstreamNodes(id)
    const texts = list.filter(n => n.type === 'text' || n.type === 'note').length
    const images = list.filter(n => n.type === 'image' && currentResult(n.data)).length
    return { texts, images }
  }

  async function collectInputs(id) {
    const texts = [], images = []
    for (const source of upstreamNodes(id)) {
      if (source.type === 'text' && source.data.text?.trim()) texts.push(source.data.text.trim())
      else if (source.type === 'note' && source.data.noteId) {
        try { const note = await getNote(source.data.noteId); texts.push(`${note.title}\n${note.content}`.trim().slice(0, 4000)) } catch { /* 笔记没了就当没有 */ }
      } else if (source.type === 'image') { const result = currentResult(source.data); if (result) images.push(result) }
    }
    return { texts, images }
  }
  // 提示词里的「@图2」发给接口时去掉 @，写成「图2」：编号就是参考图的顺序
  const plainMentions = text => text?.replace(/[@＠](图\d+)/g, '$1')
  const promptOf = (texts, own) => [...texts, plainMentions(own)?.trim()].filter(Boolean).join('\n\n')

  function fail(id, error) { runs[id] = { status: 'failed', error: error.message || String(error) } }

  // ───── 图片 ─────
  async function pollImage(id, jobId, signal) {
    const started = Date.now()
    for (;;) {
      await sleep(imagePollMs, signal)
      if (disposed) return null
      let job
      try { job = await api(`/api/images/jobs/${jobId}`) } catch { throw Error('任务丢失：后端服务可能重启过，请重新生成') }
      if (job.status === 'failed') throw Error(job.error || '生成失败')
      if (job.status === 'done') return job.items
      runs[id] = { status: 'running', text: `生成中 ${Math.round((Date.now() - started) / 1000)} 秒`, progress: 0 }
    }
  }
  const newBatchId = () => `b-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  function finishImage(id, items) {
    const current = node(id)?.data.results || []
    const batch = newBatchId()
    const fresh = items.map(item => ({ source: 'ai', ref: item.id, batch }))
    patch(id, {
      results: [...fresh, ...current].slice(0, 30),
      active: 0,
      jobId: '',
      view: fresh.length > 1 ? 'grid' : 'single',
    })
    delete runs[id]
  }
  async function runImage(id, { silentConfig = false } = {}) {
    const target = node(id)
    if (!target) return false
    const config = configOf('image', target.data.modelId)
    if (!config) {
      if (!silentConfig) askConfig('image')
      fail(id, Error('请先在“设置 → 模型配置”里配置图片模型'))
      return false
    }
    const controller = new AbortController()
    localAborts.add(controller)
    let activeJobId = ''
    stops.set(id, () => {
      controller.abort()
      if (activeJobId) api(`/api/images/jobs/${activeJobId}`, { method: 'DELETE' }).catch(() => {})
    })
    runs[id] = { status: 'running', text: '排队中…', progress: 0 }
    let release = null
    try {
      release = await imagePool.acquire(controller.signal)
      runs[id] = { status: 'running', text: '准备中…', progress: 0 }
      const { texts, images } = await collectInputs(id)
      const prompt = promptOf(texts, target.data.prompt)
      if (!prompt) throw Error('先写提示词，或把一个文本卡连进来')
      const selfRef = target.data.editSelf ? currentResult(target.data) : null
      const refResults = selfRef ? [selfRef, ...images] : images
      const references = []
      for (const result of refResults.slice(0, MAX_REFERENCES)) { const url = await resultToDataUrl(result); if (url) references.push(url) }
      const payload = post({ config, prompt, n: target.data.n || 1, size: imageSize(target.data.ratio, target.data.tier), references })
      // 如果独立「图片生成」页也在跑任务触发后端 429 并发上限，等待空闲槽位自动重试
      let jobId = ''
      for (let attempt = 0; ; attempt++) {
        try {
          const created = await api('/api/images/generate', payload)
          jobId = created.id
          break
        } catch (error) {
          if (error?.status === 429 && attempt < MAX_429_RETRIES) {
            runs[id] = { status: 'running', text: '排队等待空闲槽位…', progress: 0 }
            await sleep(imagePollMs, controller.signal)
            continue
          }
          throw error
        }
      }
      activeJobId = jobId
      patch(id, { jobId })
      const items = await pollImage(id, jobId, controller.signal)
      if (items) finishImage(id, items)
      return !disposed
    } catch (error) {
      if (disposed) return false
      patch(id, { jobId: '' })
      fail(id, error)
      return false
    } finally {
      stops.delete(id)
      localAborts.delete(controller)
      release?.()
    }
  }

  // ───── 视频 ─────
  function prependVideoResult(id, videoId, batch, preferGrid = false) {
    const curData = node(id)?.data || {}
    const current = videoResultsOf(curData)
    const next = [videoId, ...current.filter(v => v !== videoId)].slice(0, 30)
    const batches = { ...(curData.batches || {}) }
    if (batch) batches[videoId] = batch
    for (const key of Object.keys(batches)) if (!next.includes(key)) delete batches[key]
    patch(id, {
      results: next,
      active: 0,
      videoId: next[0] || '',
      batches,
      ...(preferGrid ? { view: 'grid' } : {}),
    })
  }

  async function pollVideo(videoId, config, signal, onUpdate) {
    let failures = 0
    for (;;) {
      const item = videos[videoId]
      onUpdate?.(item)
      if (item && !VIDEO_ACTIVE.has(item.status)) return item
      try {
        await sleep(videoPollMs, signal)
      } catch {
        throw Error('已停止等待，视频仍在服务商那边生成，可以在“视频生成”页面找到')
      }
      if (disposed) return null
      try {
        videos[videoId] = await api(`/api/videos/${videoId}/sync`, post({ config }))
        failures = 0
      } catch (error) {
        if (error.item) videos[videoId] = error.item
        if (++failures >= 5) throw error // 临时的网络错误重试几次再放弃
      }
    }
  }

  async function watchVideos(id, videoIds, config) {
    const controller = new AbortController()
    localAborts.add(controller)
    stops.set(id, () => controller.abort())
    const states = new Map(videoIds.map(vid => [vid, { status: videos[vid]?.status || 'queued', progress: videos[vid]?.progress || 0 }]))
    const syncRunProgress = () => {
      const list = [...states.values()]
      const done = list.filter(s => s.status === 'completed').length
      const avg = Math.round(list.reduce((sum, s) => sum + (s.status === 'completed' ? 100 : s.progress || 0), 0) / Math.max(1, list.length))
      const text = list.length === 1
        ? (VIDEO_STATUS[list[0].status] || '生成中')
        : `生成中 ${done}/${list.length}`
      runs[id] = { status: 'running', text, progress: avg }
    }
    syncRunProgress()
    let succeeded = 0, firstError = null
    try {
      await Promise.all(videoIds.map(async vid => {
        try {
          const item = await pollVideo(vid, config, controller.signal, cur => {
            if (cur) states.set(vid, { status: cur.status, progress: cur.progress || 0 })
            syncRunProgress()
          })
          if (!item) return
          if (item.status === 'failed') throw Error(item.error || '视频生成失败')
          states.set(vid, { status: 'completed', progress: 100 })
          succeeded++
          syncRunProgress()
        } catch (error) {
          states.set(vid, { status: 'failed', progress: 0 })
          if (!firstError) firstError = error
        }
      }))
      if (disposed) return false
      if (firstError) {
        if (succeeded > 0 && videoIds.length > 1) {
          fail(id, Error(`部分失败（成功 ${succeeded}/${videoIds.length}）：${firstError.message || firstError}`))
        } else {
          fail(id, firstError)
        }
        return false
      }
      delete runs[id]
      return true
    } finally {
      stops.delete(id)
      localAborts.delete(controller)
    }
  }

  async function runVideo(id, { silentConfig = false } = {}) {
    const target = node(id)
    if (!target) return false
    const config = configOf('video', target.data.modelId)
    if (!config) {
      if (!silentConfig) askConfig('video')
      fail(id, Error('请先在“设置 → 模型配置”里配置视频模型'))
      return false
    }
    const count = Math.max(1, Math.min(4, Math.round(Number(target.data.n) || 1)))
    const controller = new AbortController()
    localAborts.add(controller)
    stops.set(id, () => controller.abort())
    runs[id] = { status: 'running', text: '准备中…', progress: 0 }

    let prompt, reference, seconds
    try {
      const { texts, images } = await collectInputs(id)
      prompt = promptOf(texts, target.data.prompt)
      if (!prompt) throw Error('先写提示词，或把一个文本卡连进来')
      reference = images.length ? await resultToDataUrl(images[0]) : undefined
      const { min, max } = videoDurationBounds(config.model)
      seconds = String(Math.max(min, Math.min(max, Math.round(Number(target.data.seconds) || 8))))
    } catch (error) {
      stops.delete(id)
      localAborts.delete(controller)
      fail(id, error)
      return false
    }

    const states = Array.from({ length: count }, () => ({ phase: 'waiting', status: 'queued', progress: 0 }))
    const syncRunProgress = () => {
      if (disposed) return
      const done = states.filter(s => s.phase === 'done').length
      const active = states.filter(s => s.phase === 'running')
      const avg = Math.round(states.reduce((sum, s) => sum + (s.phase === 'done' ? 100 : s.progress || 0), 0) / count)
      let text
      if (count === 1) {
        text = states[0].phase === 'waiting' ? '排队中…' : (VIDEO_STATUS[states[0].status] || '生成中')
      } else if (!active.length && !done) {
        text = `排队中（0/${count}）`
      } else {
        text = `生成中 ${done}/${count}`
      }
      runs[id] = { status: 'running', text, progress: avg }
    }
    syncRunProgress()

    const batchId = newBatchId()
    let succeeded = 0, firstError = null
    try {
      await Promise.all(states.map(async state => {
        let release = null
        try {
          release = await videoPool.acquire(controller.signal)
          state.phase = 'running'
          state.status = 'queued'
          syncRunProgress()
          const item = await api('/api/videos/generate', post({ config, prompt, size: target.data.size, seconds, reference }))
          videos[item.id] = item
          prependVideoResult(id, item.id, batchId, count > 1)
          const finalItem = await pollVideo(item.id, config, controller.signal, cur => {
            if (cur) { state.status = cur.status; state.progress = cur.progress || 0 }
            syncRunProgress()
          })
          if (!finalItem) return
          if (finalItem.status === 'failed') throw Error(finalItem.error || '视频生成失败')
          state.phase = 'done'
          state.progress = 100
          succeeded++
          syncRunProgress()
        } catch (error) {
          state.phase = 'failed'
          if (!firstError) firstError = error
        } finally {
          release?.()
        }
      }))
      if (disposed) return false
      if (firstError) {
        if (succeeded > 0 && count > 1) {
          fail(id, Error(`部分失败（成功 ${succeeded}/${count}）：${firstError.message || firstError}`))
        } else {
          fail(id, firstError)
        }
        return false
      }
      delete runs[id]
      return true
    } finally {
      stops.delete(id)
      localAborts.delete(controller)
    }
  }

  // ───── 对外 ─────
  function run(id, opts) {
    if (inFlight.has(id)) return inFlight.get(id)
    const type = node(id)?.type
    if (type !== 'video' && type !== 'image') return Promise.resolve(false)
    const task = (type === 'video' ? runVideo(id, opts) : runImage(id, opts))
      .finally(() => { inFlight.delete(id) })
    inFlight.set(id, task)
    return task
  }
  const stop = id => stops.get(id)?.()
  const isGenerator = n => n.type === 'image' || n.type === 'video'

  /** 按连线的先后顺序分层运行：上游先跑完，同层受图片/视频并发池限流并行；上游失败的话下游跳过。返回成功和失败的个数。 */
  async function runMany(ids) {
    const wanted = new Set(ids.filter(id => isGenerator(node(id) || {})))
    const edges = getEdges()
    const upstream = id => edges.filter(e => e.target === id).map(e => e.source)
    const depth = new Map()
    const measure = (id, seen = new Set()) => {
      if (depth.has(id)) return depth.get(id)
      if (seen.has(id)) return 0
      seen.add(id)
      const value = Math.max(-1, ...upstream(id).filter(p => wanted.has(p)).map(p => measure(p, seen))) + 1
      depth.set(id, value); return value
    }
    for (const id of wanted) measure(id)
    const layers = []
    for (const [id, level] of depth) (layers[level] ||= []).push(id)
    const failed = new Set()
    let ok = 0, askedKind = new Set()
    for (const layer of layers.filter(Boolean)) {
      const runnable = layer.filter(id => !upstream(id).some(p => failed.has(p)))
      for (const id of layer) if (!runnable.includes(id)) { failed.add(id); fail(id, Error('上游卡片生成失败，已跳过')) }
      await Promise.all(runnable.map(async id => {
        const type = node(id)?.type
        const hasConfig = Boolean(configOf(type, node(id)?.data?.modelId))
        const silentConfig = !hasConfig && askedKind.has(type)
        if (!hasConfig && type) askedKind.add(type)
        const success = await run(id, { silentConfig })
        if (!success || runs[id]?.status === 'failed') failed.add(id)
        else ok++
      }))
    }
    return { ok, failed: failed.size }
  }

  /** 页面打开时接上上次没跑完的任务：视频按编号继续同步（含多条），图片按任务编号继续查询 */
  async function resume() {
    const nodes = getNodes()
    const videoNodes = nodes.filter(n => n.type === 'video' && videoResultsOf(n.data).length)
    if (videoNodes.length) {
      try { for (const item of (await api('/api/videos')).items) videos[item.id] = item } catch { /* 列表读不到不影响使用 */ }
      for (const n of videoNodes) {
        const config = configOf('video', n.data.modelId)
        const activeIds = videoResultsOf(n.data).filter(vid => VIDEO_ACTIVE.has(videos[vid]?.status))
        if (config && activeIds.length && !inFlight.has(n.id)) {
          const task = watchVideos(n.id, activeIds, config).finally(() => { inFlight.delete(n.id) })
          inFlight.set(n.id, task)
        }
      }
    }
    for (const n of nodes.filter(n => n.type === 'image' && n.data.jobId)) {
      const jobId = n.data.jobId
      try {
        const job = await api(`/api/images/jobs/${jobId}`)
        if (job.status === 'running') {
          const controller = new AbortController()
          localAborts.add(controller)
          stops.set(n.id, () => { controller.abort(); api(`/api/images/jobs/${jobId}`, { method: 'DELETE' }).catch(() => {}) })
          runs[n.id] = { status: 'running', text: '生成中…', progress: 0 }
          const task = pollImage(n.id, jobId, controller.signal)
            .then(items => { if (items) finishImage(n.id, items); return !disposed })
            .catch(error => { if (disposed) return false; patch(n.id, { jobId: '' }); fail(n.id, error); return false })
            .finally(() => { stops.delete(n.id); localAborts.delete(controller); inFlight.delete(n.id) })
          inFlight.set(n.id, task)
        }
        else if (job.status === 'done') finishImage(n.id, job.items)
        else { patch(n.id, { jobId: '' }); fail(n.id, Error(job.error || '生成失败')) }
      } catch { patch(n.id, { jobId: '' }); fail(n.id, Error('上次的生成被中断了（后端服务重启过），请重新生成；已经生成的图片在“图片生成”的历史里')) }
    }
  }

  // 离开页面只是不再轮询，不取消服务端的任务；任务编号已经存进卡片，下次打开会接上
  const dispose = () => {
    disposed = true
    for (const c of localAborts) c.abort()
    localAborts.clear()
    stops.clear()
  }
  const configured = kind => Boolean(configOf(kind))

  return { runs, videos, run, runMany, stop, resume, dispose, upstreamSummary, configured }
}
