// 图片生成工作台：调用 OpenAI 协议的图片接口（POST {接口地址}/images/generations，带参考图时用 /images/edits），
// 生成的图片保存到本机 <数据目录>/generated/images，记录存在 SQLite 的 gen_images 表，页面上可以随时回看、下载、删除。
//   POST   /api/images/generate     { config, prompt, n, size, quality, background, outputFormat, references: [dataURL] } → 202 { id }
//   GET    /api/images/jobs         正在生成的和刚失败的任务（页面打开时据此恢复“生成中”的卡片，不依赖浏览器标签页）
//   GET    /api/images/jobs/:id     { status: running|done|failed, error, items }
//   DELETE /api/images/jobs/:id     取消正在生成的任务；失败的任务用它关闭提示
//   POST   /api/images/optimize-prompt  { config（对话模型）, prompt, size, edit } → { prompt }  把想法优化成更具体的提示词，见 image-prompt.js
//   POST   /api/images/:id/reveal       在系统文件管理器里定位这张图片的原始文件
//   POST   /api/images/reverse-prompt   { config（识图对话模型）, image, format, language, detail, focus, extra, width, height } → { prompt }  看图反推提示词，见 image-reverse.js
//   GET    /api/images              历史列表（最近 200 张）
//   GET    /api/images/:id/file     图片文件（?download=1 下载）
//   DELETE /api/images/:id          删除一张
// API Key 由前端随请求带来，只用于转发这一次请求，不落盘、不写日志；上游返回的图片地址不会带 Key。
// 生成可能要一两分钟，所以在后台跑，前端轮询任务状态；图片一生成就存库，刷新页面不会丢。
import { mkdirSync } from 'node:fs'
import { writeFile, readFile, unlink, stat } from 'node:fs/promises'
import { join, basename, extname, isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import { dataDirectory } from './app-paths.js'
import { badRequest, httpError } from './http-error.js'
import { cleanBase, upstreamError } from './rewrite.js'
import { sendFile, sniffImage, sniffResult, SVG_HEADERS } from './send-file.js'
import { cleanOptimizeRequest, optimizePrompt } from './image-prompt.js'
import { cleanReverseRequest, reversePrompt } from './image-reverse.js'
import { connectError } from './network-error.js'
import { revealFileInFolder } from './native-open.js'
import { foreignOriginError } from './local-origin.js'
import { checkImageRequest } from '../../src/utils/image-models.js'

export const MAX_PROMPT = 32000
export const MAX_REFERENCES = 5
export const MAX_N = 10
const MAX_REFERENCE_BYTES = 20 * 1024 * 1024
const MAX_RESULT_BYTES = 50 * 1024 * 1024
const MAX_RUNNING = 3
const HISTORY = 200
const CONFIG_HINT = '“图片生成”页面的接口设置里'

/** 校验并整理前端提交的生成参数；没填的参数不发给服务商（不同模型支持的取值不一样，由服务商用自己的默认值）。 */
export function cleanImageRequest(body) {
  const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : ''
  if (!prompt) throw badRequest('请先写下想生成的画面')
  if (prompt.length > MAX_PROMPT) throw badRequest(`提示词太长，最多 ${MAX_PROMPT} 字`)
  const n = body.n === undefined || body.n === '' ? 1 : Number(body.n)
  if (!Number.isInteger(n) || n < 1 || n > MAX_N) throw badRequest(`一次最多生成 ${MAX_N} 张`)
  const optional = (value, pattern, label) => {
    if (value === undefined || value === null || value === '') return undefined
    const text = String(value).trim()
    if (!pattern.test(text)) throw badRequest(`${label}不正确`)
    return text
  }
  const size = optional(body.size, /^(auto|\d{3,4}x\d{3,4})$/, '尺寸')
  const quality = optional(body.quality, /^[a-z]{3,12}$/, '质量')
  const background = optional(body.background, /^(auto|transparent|opaque)$/, '背景')
  const outputFormat = optional(body.outputFormat, /^(png|jpeg|webp|gif|svg)$/, '输出格式')
  // 2.6 系列的“规划力度”；GIF 的帧数和每帧时长；SVG 的编写模型（服务商开了模型选择才需要）
  const complexity = optional(body.complexity, /^(low|medium|high)$/, '复杂度')
  const integer = (value, min, max, label) => {
    if (value === undefined || value === null || value === '') return undefined
    const number = Number(value)
    if (!Number.isInteger(number) || number < min || number > max) throw badRequest(`${label}要在 ${min} 到 ${max} 之间`)
    return number
  }
  const frameCount = integer(body.frameCount, 2, 16, '动图帧数')
  const frameDurationMs = integer(body.frameDurationMs, 20, 2000, '每帧时长')
  const svgModel = optional(body.svgModel, /^[\w.:/-]{1,100}$/, 'SVG 编写模型')
  if (outputFormat === 'svg' && n !== 1) throw badRequest('矢量图（SVG）一次只能生成 1 张')
  const references = []
  const raw = body.references ?? []
  if (!Array.isArray(raw)) throw badRequest('参考图格式不正确')
  if (raw.length > MAX_REFERENCES) throw badRequest(`参考图最多 ${MAX_REFERENCES} 张`)
  for (const item of raw) {
    const match = typeof item === 'string' ? item.match(/^data:image\/[\w.+-]+;base64,([A-Za-z0-9+/=\s]+)$/) : null
    if (!match) throw badRequest('参考图格式不正确')
    const buffer = Buffer.from(match[1], 'base64')
    if (buffer.length > MAX_REFERENCE_BYTES) throw badRequest('单张参考图不能超过 20MB')
    const type = sniffImage(buffer)
    if (!type) throw badRequest('参考图只支持 PNG、JPG、WebP')
    references.push({ buffer, ...type })
  }
  if (outputFormat === 'svg' && references.length) throw badRequest('矢量图（SVG）只能用文字生成，不能带参考图')
  return { prompt, n, size, quality, background, outputFormat, complexity, references, svgModel,
    // 帧数和时长只对 GIF 有意义，其他格式不发
    frameCount: outputFormat === 'gif' ? frameCount : undefined, frameDurationMs: outputFormat === 'gif' ? frameDurationMs : undefined }
}

/**
 * 调用 OpenAI 协议图片接口的客户端：图片生成页和桌宠工坊共用。
 * request(config, params, signal) 返回服务商的 data 数组；download(url, signal) 下载地址形式的结果（不带 Key）。
 * params：prompt、n、size、quality、background、outputFormat、complexity、frameCount、frameDurationMs、svgModel、references（[{ buffer, mime, ext }]）。
 */
export function createImageClient({ fetchImpl = fetch } = {}) {
  async function download(url, signal) {
    let parsed
    try { parsed = new URL(url) } catch { throw httpError(502, '服务商返回的图片地址无效') }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw httpError(502, '服务商返回的图片地址无效')
    let response
    try { response = await fetchImpl(parsed.href, { signal }) } catch { throw httpError(502, '下载生成的图片失败，请重试') }
    if (!response.ok) throw httpError(502, `下载生成的图片失败（${response.status}）`)
    if (Number(response.headers.get('content-length')) > MAX_RESULT_BYTES) throw httpError(502, '生成的图片太大')
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.length > MAX_RESULT_BYTES) throw httpError(502, '生成的图片太大')
    return buffer
  }

  async function request({ baseUrl, apiKey, model }, params, signal) {
    const headers = { Authorization: `Bearer ${apiKey}` }
    const fields = { model, prompt: params.prompt, n: params.n, size: params.size, quality: params.quality, background: params.background, output_format: params.outputFormat,
      complexity: params.complexity, frame_count: params.frameCount, frame_duration_ms: params.frameDurationMs }
    let response
    try {
      if (params.references.length) {
        // 带参考图：走图片编辑接口，一张用 image，多张用 image[]
        const form = new FormData()
        for (const [key, value] of Object.entries(fields)) if (value !== undefined) form.append(key, String(value))
        const field = params.references.length === 1 ? 'image' : 'image[]'
        params.references.forEach((ref, i) => form.append(field, new Blob([ref.buffer], { type: ref.mime }), `reference-${i + 1}.${ref.ext}`))
        response = await fetchImpl(baseUrl + '/images/edits', { method: 'POST', headers, body: form, signal })
      } else {
        response = await fetchImpl(baseUrl + '/images/generations', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)), ...(params.svgModel ? { svg: { model: params.svgModel } } : {}) }), signal })
      }
    } catch (error) {
      if (signal.aborted) throw httpError(499, signal.reason === 'cancelled' ? '已取消' : '服务商响应超时，生成可能需要更久，请稍后重试')
      throw connectError(error, baseUrl)
    }
    if (!response.ok) throw await upstreamError(response)
    let payload
    try { payload = await response.json() } catch { throw httpError(502, '服务商返回的内容无法解析') }
    const data = payload?.data
    if (!Array.isArray(data) || !data.length) {
      const errMsg = (typeof payload?.error === 'string' ? payload.error : payload?.error?.message)
        || payload?.message
        || payload?.msg
        || payload?.detail
        || ''
      if (String(errMsg).trim()) {
        throw httpError(502, `服务商返回错误：${String(errMsg).trim().slice(0, 300)}`)
      }
      const chatText = payload?.choices?.[0]?.message?.content
      if (typeof chatText === 'string' && chatText.trim()) {
        throw httpError(502, `模型未返回图片，仅返回文本：${chatText.trim().slice(0, 200)}`)
      }
      throw httpError(502, '服务商没有返回图片，请检查模型名称是否支持图片生成')
    }
    return data
  }
  return { request, download }
}

const slug = text => text.replace(/[\\/:*?"<>|\x00-\x1f\s]+/g, '_').slice(0, 40).replace(/^_+|_+$/g, '') || 'image'

export function registerImageStudio(app, db, { fetchImpl = fetch, directory = join(dataDirectory, 'generated', 'images'), timeout = 6 * 60 * 1000, revealFile = revealFileInFolder, mcpFlow = null } = {}) {
  mkdirSync(directory, { recursive: true })
  db.exec(`CREATE TABLE IF NOT EXISTS gen_images (
    id TEXT PRIMARY KEY, created INTEGER NOT NULL, prompt TEXT NOT NULL, revised_prompt TEXT, model TEXT NOT NULL, mode TEXT NOT NULL,
    size TEXT, quality TEXT, mime TEXT NOT NULL, file TEXT NOT NULL, bytes INTEGER NOT NULL, references_count INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS gen_images_created ON gen_images(created DESC);`)

  const columns = 'id, created, prompt, revised_prompt AS revisedPrompt, model, mode, size, quality, mime, bytes, references_count AS referencesCount'
  const get = id => db.prepare(`SELECT ${columns}, file FROM gen_images WHERE id=?`).get(id)
  const publicRow = ({ file, ...row }) => row
  const jobs = new Map()

  const { request, download } = createImageClient({ fetchImpl })

  async function run(job, config, params) {
    const mode = params.references.length ? 'edit' : 'generate'
    const mcpServerId = mcpFlow?.parseMcpServerId?.(config.baseUrl)
    let data
    if (mcpServerId) {
      data = await mcpFlow.generateImages(mcpServerId, config, params, job.controller.signal)
    } else {
      data = await request(config, params, job.controller.signal)
    }
    for (const item of data) {
      let buffer
      if (Buffer.isBuffer(item?.buffer)) buffer = item.buffer
      else if (typeof item?.b64_json === 'string' && item.b64_json) buffer = Buffer.from(item.b64_json, 'base64')
      else if (typeof item?.url === 'string' && item.url) buffer = await download(item.url, job.controller.signal)
      else continue
      if (buffer.length > MAX_RESULT_BYTES) throw httpError(502, '生成的图片太大')
      const type = sniffResult(buffer)
      if (!type) throw httpError(502, '服务商返回了无法识别的图片')
      if (type.unsafe) throw httpError(502, '服务商返回的矢量图含有脚本或外部内容，已丢弃')
      const id = randomUUID(), file = `${id}.${type.ext}`
      await writeFile(join(directory, file), buffer)
      db.prepare('INSERT INTO gen_images (id,created,prompt,revised_prompt,model,mode,size,quality,mime,file,bytes,references_count) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, Date.now(), params.prompt, typeof item.revised_prompt === 'string' ? item.revised_prompt.slice(0, 4000) : null, config.model, mode, params.size || null, params.quality || null, type.mime, file, buffer.length, params.references.length)
      job.ids.push(id)
    }
    if (!job.ids.length) throw httpError(502, '服务商没有返回可用的图片')
    // 只留最近 HISTORY 张：超出的连文件一起删
    const old = db.prepare('SELECT id, file FROM gen_images ORDER BY created DESC, rowid DESC LIMIT -1 OFFSET ?').all(HISTORY)
    for (const row of old) { await unlink(join(directory, row.file)).catch(() => {}); db.prepare('DELETE FROM gen_images WHERE id=?').run(row.id) }
  }

  app.post('/api/images/generate', { bodyLimit: 110 * 1024 * 1024 }, (req, reply) => {
    let config, params
    try {
      config = cleanBase(req.body?.config, CONFIG_HINT)
      params = cleanImageRequest(req.body)
      // 这个模型明确不支持的参数（页面按模型收起了这些选项，这里是兜底）：直接说明原因，不发给服务商
      const problem = checkImageRequest(config.model, params)
      if (problem) throw badRequest(problem)
    } catch (error) { return reply.code(error.statusCode || 400).send({ error: error.message }) }
    if ([...jobs.values()].filter(job => job.status === 'running').length >= MAX_RUNNING) return reply.code(429).send({ error: `同时最多生成 ${MAX_RUNNING} 个任务，请等前面的完成` })
    const controller = new AbortController()
    const job = { id: randomUUID(), status: 'running', error: '', ids: [], started: Date.now(), controller, prompt: params.prompt, n: params.n }
    jobs.set(job.id, job)
    const timer = setTimeout(() => controller.abort('timeout'), timeout)
    run(job, config, params)
      .then(() => { job.status = 'done' })
      .catch(error => { job.status = 'failed'; job.error = error.message || '生成失败' })
      .finally(() => { clearTimeout(timer); setTimeout(() => jobs.delete(job.id), 3600000).unref() })
    return reply.code(202).send({ id: job.id })
  })

  app.get('/api/images/jobs/:id', (req, reply) => {
    const job = jobs.get(req.params.id)
    if (!job) return reply.code(404).send({ error: '任务不存在或服务已重启；生成好的图片已经在历史里' })
    return { id: job.id, status: job.status, error: job.error, started: job.started, items: job.ids.map(id => get(id)).filter(Boolean).map(publicRow) }
  })

  // 取消正在生成的任务，或关闭失败任务的提示：两种情况任务都从列表里去掉
  app.delete('/api/images/jobs/:id', (req, reply) => {
    const job = jobs.get(req.params.id)
    if (!job) return reply.code(404).send({ error: '任务不存在' })
    if (job.status === 'running') job.controller.abort('cancelled')
    jobs.delete(job.id)
    return { ok: true }
  })

  // 正在生成的和失败了还没关掉的任务；成功的不在这里，图片已经在历史里。
  // 后端重启后这个列表是空的：进行中的请求随进程一起中断了，页面靠自己记下的任务编号发现“丢了”。
  app.get('/api/images/jobs', () => ({
    items: [...jobs.values()].filter(job => job.status !== 'done').sort((a, b) => b.started - a.started)
      .map(job => ({ id: job.id, status: job.status, error: job.error, started: job.started, prompt: job.prompt.slice(0, 200), n: job.n })),
  }))

  // 优化提示词：用“设置 → API 配置”里的对话模型把想法改写成更具体的图片提示词（和生成图片用的图片模型是两回事）
  app.post('/api/images/optimize-prompt', { bodyLimit: 64 * 1024 }, async (req, reply) => {
    const controller = new AbortController()
    reply.raw.on('close', () => { if (!reply.raw.writableEnded) controller.abort() })
    try {
      const request = cleanOptimizeRequest(req.body)
      return { prompt: await optimizePrompt(req.body?.config, request, { fetchImpl, signal: controller.signal }) }
    } catch (error) { return reply.code(error.statusCode || 500).send({ error: error.message }) }
  })

  // 反推提示词：把图片交给支持识图的对话模型，写出能复刻它（或只复刻风格）的提示词；图片只转发，不保存
  app.post('/api/images/reverse-prompt', { bodyLimit: 16 * 1024 * 1024 }, async (req, reply) => {
    const controller = new AbortController()
    reply.raw.on('close', () => { if (!reply.raw.writableEnded) controller.abort() })
    try {
      const request = cleanReverseRequest(req.body)
      return { prompt: await reversePrompt(req.body?.config, request, { fetchImpl, signal: controller.signal }) }
    } catch (error) { return reply.code(error.statusCode || 500).send({ error: error.message }) }
  })

  // 灵动岛 / 桌宠拖入本机图片的一次性内存暂存（5 分钟过期、读取即焚，避免污染资料库）
  const dropStages = new Map()
  const DROP_IMAGE_MIMES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp', '.avif': 'image/avif' }
  const pruneDropStages = () => {
    const now = Date.now()
    for (const [id, entry] of dropStages) if (now - entry.created > 5 * 60_000) dropStages.delete(id)
    while (dropStages.size > 10) dropStages.delete(dropStages.keys().next().value)
  }

  app.post('/api/images/drop-stage', { bodyLimit: 64 * 1024 }, async (req, reply) => {
    const foreign = foreignOriginError(req)
    if (foreign) return reply.code(403).send({ error: foreign })
    if (req.headers['x-workbench-drop'] !== '1') return reply.code(403).send({ error: '仅允许桌面拖放请求' })
    const rawPaths = Array.isArray(req.body?.paths) ? req.body.paths.filter(p => typeof p === 'string' && p.trim()).slice(0, 5) : []
    if (!rawPaths.length) return reply.code(400).send({ error: '没有收到图片路径' })
    const files = []
    for (const filePath of rawPaths) {
      if (!isAbsolute(filePath)) return reply.code(400).send({ error: '仅支持本机绝对路径' })
      const ext = extname(filePath).toLowerCase()
      const mime = DROP_IMAGE_MIMES[ext]
      if (!mime) return reply.code(400).send({ error: `${basename(filePath)} 不是支持的图片格式` })
      const info = await stat(filePath).catch(() => null)
      if (!info?.isFile()) return reply.code(400).send({ error: `找不到图片文件：${basename(filePath)}` })
      if (info.size <= 0 || info.size > 30 * 1024 * 1024) return reply.code(400).send({ error: `${basename(filePath)} 大小无效或超过 30MB` })
      const buffer = await readFile(filePath)
      files.push({ name: basename(filePath), mime, dataUrl: `data:${mime};base64,${buffer.toString('base64')}` })
    }
    pruneDropStages()
    const id = randomUUID()
    dropStages.set(id, { created: Date.now(), files })
    return { id, count: files.length }
  })

  app.get('/api/images/drop-stage/:id', (req, reply) => {
    pruneDropStages()
    const entry = dropStages.get(req.params.id)
    if (!entry) return reply.code(404).send({ error: '拖入的图片已过期或已被读取' })
    dropStages.delete(req.params.id)
    return { files: entry.files }
  })

  app.get('/api/images', () => ({ items: db.prepare(`SELECT ${columns} FROM gen_images ORDER BY created DESC, rowid DESC LIMIT ?`).all(HISTORY), limit: HISTORY }))

  app.get('/api/images/:id/file', (req, reply) => {
    const row = get(req.params.id)
    if (!row) return reply.code(404).send({ error: '这张图片已经不存在' })
    return sendFile(req, reply, join(directory, row.file), { headers: row.mime === 'image/svg+xml' ? SVG_HEADERS : {}, type: row.mime, downloadName: `${slug(row.prompt)}-${row.id.slice(0, 6)}.${row.file.split('.').pop()}`, missing: '图片文件已经不存在' })
  })

  // 在系统文件管理器里打开图片所在的文件夹（数据目录的 generated/images）并选中这张图；只接受图片编号，路径由后端拼出
  app.post('/api/images/:id/reveal', async (req, reply) => {
    const foreign = foreignOriginError(req)
    if (foreign) return reply.code(403).send({ error: foreign })
    const row = get(req.params.id)
    if (!row) return reply.code(404).send({ error: '这张图片已经不存在' })
    const path = join(directory, row.file)
    if (!await stat(path).catch(() => null)) return reply.code(410).send({ error: '图片文件已经不存在' })
    try { await revealFile(path) } catch { return reply.code(502).send({ error: '无法打开所在文件夹，请检查系统文件管理器是否可用' }) }
    return { revealed: true }
  })

  app.delete('/api/images/:id', async req => {
    const row = get(req.params.id)
    if (!row) return { deleted: 0 }
    await unlink(join(directory, row.file)).catch(() => {})
    return { deleted: db.prepare('DELETE FROM gen_images WHERE id=?').run(row.id).changes }
  })
}
