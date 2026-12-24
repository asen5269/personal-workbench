// 视频生成工作台：调用 OpenAI 协议的视频接口（Sora：POST {接口地址}/videos 创建，GET /videos/{id} 查询进度，GET /videos/{id}/content 取回文件）。
// 视频要生成几分钟，所以创建后只在库里记一条，由页面定时调用 sync 推进：每次 sync 向服务商查一次状态，完成时把视频和封面下载到
// <数据目录>/generated/videos。服务不保存 API Key（每次 sync 由页面带来），所以刷新页面、重启后端都不会丢任务，打开页面接着查就行。
//   POST   /api/videos/generate     { config, prompt, size, seconds, reference: dataURL } → 记录
//   POST   /api/videos/:id/sync     { config } 查询进度；完成后保存文件，返回最新记录
//   GET    /api/videos              历史列表（最近 50 条）
//   GET    /api/videos/:id/file     视频文件（支持拖动进度；?download=1 下载）
//   GET    /api/videos/:id/thumbnail 封面
//   DELETE /api/videos/:id          删除本机记录和文件（服务商那边已经开始的任务不会因此取消）
import { mkdirSync, createWriteStream } from 'node:fs'
import { rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { dataDirectory } from './app-paths.js'
import { badRequest, httpError } from './http-error.js'
import { cleanBase, upstreamError } from './rewrite.js'
import { sendFile, sniffImage } from './send-file.js'
import { connectError } from './network-error.js'

export const MAX_PROMPT = 32000
const MAX_REFERENCE_BYTES = 20 * 1024 * 1024
const MAX_VIDEO_BYTES = 2 * 1024 * 1024 * 1024
const HISTORY = 200
const CONFIG_HINT = '“视频生成”页面的接口设置里'
const ACTIVE = new Set(['queued', 'in_progress', 'downloading'])

export function cleanVideoRequest(body) {
  const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : ''
  if (!prompt) throw badRequest('请先写下想生成的视频内容')
  if (prompt.length > MAX_PROMPT) throw badRequest(`提示词太长，最多 ${MAX_PROMPT} 字`)
  const optional = (value, pattern, label) => {
    if (value === undefined || value === null || value === '') return undefined
    const text = String(value).trim()
    if (!pattern.test(text)) throw badRequest(`${label}不正确`)
    return text
  }
  const size = optional(body.size, /^\d{3,4}x\d{3,4}$/, '分辨率')
  const seconds = optional(body.seconds, /^\d{1,3}$/, '时长')
  let reference = null
  if (body.reference) {
    const match = typeof body.reference === 'string' ? body.reference.match(/^data:image\/[\w.+-]+;base64,([A-Za-z0-9+/=\s]+)$/) : null
    if (!match) throw badRequest('参考图格式不正确')
    const buffer = Buffer.from(match[1], 'base64')
    if (buffer.length > MAX_REFERENCE_BYTES) throw badRequest('参考图不能超过 20MB')
    const type = sniffImage(buffer)
    if (!type) throw badRequest('参考图只支持 PNG、JPG、WebP')
    reference = { buffer, ...type }
  }
  return { prompt, size, seconds, reference }
}

const slug = text => text.replace(/[\\/:*?"<>|\x00-\x1f\s]+/g, '_').slice(0, 40).replace(/^_+|_+$/g, '') || 'video'
// 服务商返回的状态统一成 queued / in_progress / completed / failed，不认识的当作进行中
const normalize = status => ['queued', 'in_progress', 'completed', 'failed'].includes(status) ? status : status === 'cancelled' || status === 'error' ? 'failed' : 'in_progress'

export function registerVideoStudio(app, db, { fetchImpl = fetch, directory = join(dataDirectory, 'generated', 'videos'), mcpFlow = null } = {}) {
  mkdirSync(directory, { recursive: true })
  db.exec(`CREATE TABLE IF NOT EXISTS gen_videos (
    id TEXT PRIMARY KEY, remote_id TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL, status TEXT NOT NULL, progress INTEGER NOT NULL DEFAULT 0,
    prompt TEXT NOT NULL, model TEXT NOT NULL, size TEXT, seconds TEXT, error TEXT, file TEXT, thumb TEXT, bytes INTEGER, has_reference INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS gen_videos_created ON gen_videos(created DESC);`)

  const columns = 'id, created, updated, status, progress, prompt, model, size, seconds, error, bytes, has_reference AS hasReference, file IS NOT NULL AS hasFile, thumb IS NOT NULL AS hasThumb'
  const raw = id => db.prepare('SELECT * FROM gen_videos WHERE id=?').get(id)
  const view = id => { const row = db.prepare(`SELECT ${columns} FROM gen_videos WHERE id=?`).get(id); return row && { ...row, hasReference: !!row.hasReference, hasFile: !!row.hasFile, hasThumb: !!row.hasThumb } }
  const update = (id, fields) => {
    const keys = Object.keys(fields)
    db.prepare(`UPDATE gen_videos SET ${keys.map(k => `${k}=@${k}`).join(',')}, updated=@updated WHERE id=@id`).run({ ...fields, updated: Date.now(), id })
  }
  const syncing = new Set()

  const call = async (url, options) => {
    try { return await fetchImpl(url, { ...options, signal: AbortSignal.timeout(options?.timeout ?? 60000) }) }
    catch (error) { throw error?.name === 'TimeoutError' ? httpError(502, '服务商响应超时，请稍后重试') : connectError(error, url) }
  }

  async function save(response, path, limit) {
    let size = 0
    const guard = new Transform({ transform(chunk, _encoding, done) { size += chunk.length; size > limit ? done(httpError(502, '文件太大')) : done(null, chunk) } })
    const temp = path + '.part'
    try {
      await pipeline(Readable.fromWeb(response.body), guard, createWriteStream(temp))
      await rename(temp, path)
    } catch (error) { await unlink(temp).catch(() => {}); throw error }
    return size
  }

  async function download(row, config) {
    const headers = { Authorization: `Bearer ${config.apiKey}` }
    const base = `${config.baseUrl}/videos/${encodeURIComponent(row.remote_id)}/content`
    const video = await call(base, { headers, timeout: 30 * 60 * 1000 })
    if (!video.ok) throw await upstreamError(video)
    if (!video.body) throw httpError(502, '服务商没有返回视频内容')
    const file = `${row.id}.mp4`
    const bytes = await save(video, join(directory, file), MAX_VIDEO_BYTES).catch(error => { throw error.statusCode ? error : httpError(502, '下载视频中断，请稍后重试') })
    // 封面拿不到不影响视频
    let thumb = null
    try {
      const response = await call(base + '?variant=thumbnail', { headers, timeout: 60000 })
      if (response.ok && response.body) {
        const type = response.headers.get('content-type') || ''
        const ext = type.includes('png') ? 'png' : type.includes('jpeg') || type.includes('jpg') ? 'jpg' : 'webp'
        thumb = `${row.id}.thumb.${ext}`
        await save(response, join(directory, thumb), 20 * 1024 * 1024)
      }
    } catch { thumb = null }
    update(row.id, { status: 'completed', progress: 100, file, thumb, bytes, error: null })
  }

  async function sync(row, config) {
    if (String(row.remote_id || '').startsWith('mcp:')) {
      if (!mcpFlow) throw httpError(500, '当前后端未启用 MCP 桥接')
      const next = await mcpFlow.syncVideo(row, directory)
      if (next.status === 'completed') {
        update(row.id, { status: 'completed', progress: 100, file: next.file, thumb: next.thumb ?? null, bytes: next.bytes, error: null })
      } else if (next.status === 'failed') {
        update(row.id, { status: 'failed', progress: 0, error: next.error || '生成失败' })
      } else {
        update(row.id, { status: next.status, progress: Math.max(next.progress || 0, row.progress && next.status === row.status ? row.progress : 0) })
      }
      return
    }
    if (row.status === 'downloading') { await download(row, config); return }
    const response = await call(`${config.baseUrl}/videos/${encodeURIComponent(row.remote_id)}`, { headers: { Authorization: `Bearer ${config.apiKey}` } })
    if (response.status === 404) { update(row.id, { status: 'failed', error: '服务商已经找不到这个视频任务（可能已过期），请重新生成' }); return }
    if (!response.ok) throw await upstreamError(response)
    let data
    try { data = await response.json() } catch { throw httpError(502, '服务商返回的内容无法解析') }
    const status = normalize(data?.status)
    const progress = Math.max(0, Math.min(100, Math.round(Number(data?.progress) || 0)))
    if (status === 'failed') {
      update(row.id, { status, progress, error: String(data?.error?.message || data?.error?.code || data?.error || '生成失败').slice(0, 500) })
      return
    }
    if (status === 'completed') {
      update(row.id, { status: 'downloading', progress: 100 })
      await download(raw(row.id), config)
      return
    }
    update(row.id, { status, progress: Math.max(progress, row.progress && status === row.status ? row.progress : 0) })
  }

  app.post('/api/videos/generate', { bodyLimit: 40 * 1024 * 1024 }, async (req, reply) => {
    let config, params
    try {
      config = cleanBase(req.body?.config, CONFIG_HINT)
      params = cleanVideoRequest(req.body)
    } catch (error) { return reply.code(error.statusCode || 400).send({ error: error.message }) }
    const mcpServerId = mcpFlow?.parseMcpServerId?.(config.baseUrl)
    try {
      let remoteId, status, progress, resSize, resSeconds
      if (mcpServerId) {
        const created = await mcpFlow.createVideo(mcpServerId, config, params)
        remoteId = created.remoteId
        status = created.status
        progress = created.progress
        resSize = created.size
        resSeconds = created.seconds
      } else {
        const form = new FormData()
        form.append('model', config.model)
        form.append('prompt', params.prompt)
        if (params.size) form.append('size', params.size)
        if (params.seconds) form.append('seconds', params.seconds)
        if (params.reference) form.append('input_reference', new Blob([params.reference.buffer], { type: params.reference.mime }), `reference.${params.reference.ext}`)
        const response = await call(config.baseUrl + '/videos', { method: 'POST', headers: { Authorization: `Bearer ${config.apiKey}` }, body: form, timeout: 120000 })
        if (!response.ok) throw await upstreamError(response)
        let data
        try { data = await response.json() } catch { throw httpError(502, '服务商返回的内容无法解析') }
        if (!data?.id || typeof data.id !== 'string') throw httpError(502, '服务商没有返回视频任务编号，请检查模型名称是否支持视频生成')
        remoteId = data.id
        status = normalize(data.status)
        progress = Math.round(Number(data.progress) || 0)
        resSize = String(data.size || params.size || '') || null
        resSeconds = String(data.seconds || params.seconds || '') || null
      }
      const id = randomUUID(), now = Date.now()
      db.prepare('INSERT INTO gen_videos (id,remote_id,created,updated,status,progress,prompt,model,size,seconds,error,has_reference) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, remoteId, now, now, status === 'completed' ? 'in_progress' : status, progress, params.prompt, config.model, resSize, resSeconds, null, params.reference ? 1 : 0)
      // 只留最近 HISTORY 条：超出的连文件一起删，但保留仍被任意画布引用的视频
      const referenced = new Set()
      try {
        for (const row of db.prepare('SELECT data FROM canvases').all()) {
          const parsed = JSON.parse(row.data)
          for (const node of parsed?.nodes || []) {
            if (node?.type !== 'video') continue
            if (node.data?.videoId) referenced.add(node.data.videoId)
            for (const vid of node.data?.results || []) if (typeof vid === 'string' && vid) referenced.add(vid)
          }
        }
      } catch { /* 尚未初始化画布表时忽略 */ }
      for (const old of db.prepare('SELECT id, file, thumb FROM gen_videos ORDER BY created DESC, rowid DESC LIMIT -1 OFFSET ?').all(HISTORY)) {
        if (referenced.has(old.id)) continue
        for (const name of [old.file, old.thumb]) if (name) await unlink(join(directory, name)).catch(() => {})
        db.prepare('DELETE FROM gen_videos WHERE id=?').run(old.id)
      }
      return reply.code(201).send(view(id))
    } catch (error) { return reply.code(error.statusCode || 500).send({ error: error.message }) }
  })

  app.post('/api/videos/:id/sync', async (req, reply) => {
    const row = raw(req.params.id)
    if (!row) return reply.code(404).send({ error: '这条记录已经不存在' })
    if (!ACTIVE.has(row.status) || syncing.has(row.id)) return view(row.id)
    let config = null
    if (!String(row.remote_id || '').startsWith('mcp:')) {
      try { config = cleanBase(req.body?.config, CONFIG_HINT) } catch (error) { return reply.code(error.statusCode || 400).send({ error: error.message }) }
    }
    syncing.add(row.id)
    try { await sync(row, config) }
    catch (error) {
      // 临时的网络和服务商错误不改变任务状态，页面下次再查；只把错误告诉页面
      return reply.code(error.statusCode || 500).send({ error: error.message, item: view(row.id) })
    } finally { syncing.delete(row.id) }
    return view(row.id)
  })

  app.get('/api/videos', () => ({ items: db.prepare(`SELECT ${columns} FROM gen_videos ORDER BY created DESC, rowid DESC LIMIT ?`).all(HISTORY).map(row => ({ ...row, hasReference: !!row.hasReference, hasFile: !!row.hasFile, hasThumb: !!row.hasThumb })), limit: HISTORY }))

  app.get('/api/videos/:id/file', (req, reply) => {
    const row = raw(req.params.id)
    if (!row?.file) return reply.code(404).send({ error: '视频还没有生成好或已经删除' })
    return sendFile(req, reply, join(directory, row.file), { type: 'video/mp4', downloadName: `${slug(row.prompt)}-${row.id.slice(0, 6)}.mp4`, missing: '视频文件已经不存在' })
  })

  app.get('/api/videos/:id/thumbnail', (req, reply) => {
    const row = raw(req.params.id)
    if (!row?.thumb) return reply.code(404).send({ error: '没有封面' })
    const ext = row.thumb.split('.').pop()
    return sendFile(req, reply, join(directory, row.thumb), { type: ext === 'png' ? 'image/png' : ext === 'jpg' ? 'image/jpeg' : 'image/webp', downloadName: `cover.${ext}`, missing: '封面已经不存在' })
  })

  app.delete('/api/videos/:id', async req => {
    const row = raw(req.params.id)
    if (!row) return { deleted: 0 }
    for (const name of [row.file, row.thumb]) if (name) await unlink(join(directory, name)).catch(() => {})
    return { deleted: db.prepare('DELETE FROM gen_videos WHERE id=?').run(row.id).changes }
  })
}
