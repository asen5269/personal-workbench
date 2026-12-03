// 画布上“生成”卡片的执行：收集上游卡片的文字和图片，调用图片 / 视频生成接口，轮询进度，把结果写回卡片。
// 图片、视频的接口配置在“设置 → 模型配置”里，和“图片生成”“视频生成”页面共用（见 model-config.js）。
import { reactive } from 'vue'
import { api, post, getNote, resultToDataUrl, currentResult, videoDurationBounds } from './canvas.js'
import { readStudioConfig, studioConfigured } from './studio-config.js'
import { imageSize } from '../utils/image-size.js'

const IMAGE_POLL_MS = 2000, VIDEO_POLL_MS = 5000, MAX_REFERENCES = 5
const VIDEO_ACTIVE = new Set(['queued', 'in_progress', 'downloading'])
const VIDEO_STATUS = { queued: '排队中', in_progress: '生成中', downloading: '保存到本机' }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const configOf = (kind, modelId = '') => { const config = readStudioConfig(kind, modelId); return studioConfigured(config) ? config : null }

/** getNodes / getEdges 返回当前的卡片和连线；patch(id, data) 修改卡片数据；askConfig(kind) 打开“设置 → 模型配置”。 */
export function createRunner({ getNodes, getEdges, patch, askConfig }) {
  const runs = reactive({})    // 卡片编号 → { status: 'running' | 'failed', text, progress, error }
  const videos = reactive({})  // 视频编号 → 后端返回的视频记录
  const stops = new Map()      // 卡片编号 → 取消函数
  let disposed = false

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
  async function pollImage(id, jobId) {
    const started = Date.now()
    let cancelled = false
    stops.set(id, () => { cancelled = true; api(`/api/images/jobs/${jobId}`, { method: 'DELETE' }).catch(() => {}) })
    try {
      for (;;) {
        await sleep(IMAGE_POLL_MS)
        if (cancelled) throw Error('已取消')
        if (disposed) return null
        let job
        try { job = await api(`/api/images/jobs/${jobId}`) } catch { throw Error('任务丢失：后端服务可能重启过，请重新生成') }
        if (job.status === 'failed') throw Error(job.error || '生成失败')
        if (job.status === 'done') return job.items
        runs[id] = { status: 'running', text: `生成中 ${Math.round((Date.now() - started) / 1000)} 秒`, progress: 0 }
      }
    } finally { stops.delete(id) }
  }
  function finishImage(id, items) {
    const current = node(id)?.data.results || []
    patch(id, { results: [...items.map(item => ({ source: 'ai', ref: item.id })), ...current].slice(0, 30), active: 0, jobId: '' })
    delete runs[id]
  }
  async function runImage(id) {
    const target = node(id)
    if (!target || runs[id]?.status === 'running') return
    const config = configOf('image', target.data.modelId)
    if (!config) { askConfig('image'); return }
    runs[id] = { status: 'running', text: '准备中…', progress: 0 }
    try {
      const { texts, images } = await collectInputs(id)
      const prompt = promptOf(texts, target.data.prompt)
      if (!prompt) throw Error('先写提示词，或把一个文本卡连进来')
      const references = []
      for (const result of images.slice(0, MAX_REFERENCES)) { const url = await resultToDataUrl(result); if (url) references.push(url) }
      const { id: jobId } = await api('/api/images/generate', post({ config, prompt, n: target.data.n || 1, size: imageSize(target.data.ratio, target.data.tier), references }))
      patch(id, { jobId })
      const items = await pollImage(id, jobId)
      if (items) finishImage(id, items)
    } catch (error) { patch(id, { jobId: '' }); fail(id, error) }
  }

  // ───── 视频 ─────
  async function pollVideo(id, videoId, config) {
    let cancelled = false, failures = 0
    stops.set(id, () => { cancelled = true })
    try {
      for (;;) {
        const item = videos[videoId]
        if (item && !VIDEO_ACTIVE.has(item.status)) return item
        runs[id] = { status: 'running', text: VIDEO_STATUS[item?.status] || '生成中', progress: item?.progress || 0 }
        await sleep(VIDEO_POLL_MS)
        if (cancelled) throw Error('已停止等待，视频仍在服务商那边生成，可以在“视频生成”页面找到')
        if (disposed) return null
        try {
          videos[videoId] = await api(`/api/videos/${videoId}/sync`, post({ config }))
          failures = 0
        } catch (error) {
          if (error.item) videos[videoId] = error.item
          if (++failures >= 5) throw error // 临时的网络错误重试几次再放弃
        }
      }
    } finally { stops.delete(id) }
  }
  async function watchVideo(id, videoId, config) {
    try {
      const item = await pollVideo(id, videoId, config)
      if (!item) return
      if (item.status === 'failed') throw Error(item.error || '视频生成失败')
      delete runs[id]
    } catch (error) { fail(id, error) }
  }
  async function runVideo(id) {
    const target = node(id)
    if (!target || runs[id]?.status === 'running') return
    const config = configOf('video', target.data.modelId)
    if (!config) { askConfig('video'); return }
    runs[id] = { status: 'running', text: '准备中…', progress: 0 }
    try {
      const { texts, images } = await collectInputs(id)
      const prompt = promptOf(texts, target.data.prompt)
      if (!prompt) throw Error('先写提示词，或把一个文本卡连进来')
      const reference = images.length ? await resultToDataUrl(images[0]) : undefined
      const { min, max } = videoDurationBounds(config.model)
      const seconds = String(Math.max(min, Math.min(max, Math.round(Number(target.data.seconds) || 8))))
      const item = await api('/api/videos/generate', post({ config, prompt, size: target.data.size, seconds, reference }))
      videos[item.id] = item
      patch(id, { videoId: item.id })
      await watchVideo(id, item.id, config)
    } catch (error) { fail(id, error) }
  }

  // ───── 对外 ─────
  const run = id => node(id)?.type === 'video' ? runVideo(id) : node(id)?.type === 'image' ? runImage(id) : undefined
  const stop = id => stops.get(id)?.()
  const isGenerator = n => n.type === 'image' || n.type === 'video'

  /** 按连线的先后顺序分层运行：上游先跑完，同一层的并行；上游失败的话下游跳过。返回成功和失败的个数。 */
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
    let ok = 0
    for (const layer of layers.filter(Boolean)) {
      const runnable = layer.filter(id => !upstream(id).some(p => failed.has(p)))
      for (const id of layer) if (!runnable.includes(id)) { failed.add(id); fail(id, Error('上游卡片生成失败，已跳过')) }
      await Promise.all(runnable.map(async id => { await run(id); if (runs[id]?.status === 'failed') failed.add(id); else ok++ }))
    }
    return { ok, failed: failed.size }
  }

  /** 页面打开时接上上次没跑完的任务：视频按编号继续同步，图片按任务编号继续查询 */
  async function resume() {
    const nodes = getNodes()
    const videoNodes = nodes.filter(n => n.type === 'video' && n.data.videoId)
    if (videoNodes.length) {
      try { for (const item of (await api('/api/videos')).items) videos[item.id] = item } catch { /* 列表读不到不影响使用 */ }
      for (const n of videoNodes) {
        const config = configOf('video', n.data.modelId)
        if (config && VIDEO_ACTIVE.has(videos[n.data.videoId]?.status)) watchVideo(n.id, n.data.videoId, config)
      }
    }
    for (const n of nodes.filter(n => n.type === 'image' && n.data.jobId)) {
      const jobId = n.data.jobId
      try {
        const job = await api(`/api/images/jobs/${jobId}`)
        if (job.status === 'running') { runs[n.id] = { status: 'running', text: '生成中…', progress: 0 }; pollImage(n.id, jobId).then(items => { if (items) finishImage(n.id, items) }).catch(error => { patch(n.id, { jobId: '' }); fail(n.id, error) }) }
        else if (job.status === 'done') finishImage(n.id, job.items)
        else { patch(n.id, { jobId: '' }); fail(n.id, Error(job.error || '生成失败')) }
      } catch { patch(n.id, { jobId: '' }); fail(n.id, Error('上次的生成被中断了（后端服务重启过），请重新生成；已经生成的图片在“图片生成”的历史里')) }
    }
  }

  // 离开页面只是不再轮询，不取消服务端的任务；任务编号已经存进卡片，下次打开会接上
  const dispose = () => { disposed = true; stops.clear() }
  const configured = kind => Boolean(configOf(kind))

  return { runs, videos, run, runMany, stop, resume, dispose, upstreamSummary, configured }
}
