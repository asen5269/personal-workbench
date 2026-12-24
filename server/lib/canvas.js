// 无限画布：一张画布 = 若干卡片（nodes：文本、笔记、图片、视频）+ 连线（edges）+ 视口位置，整体存成一份 JSON。
// 卡片只存引用（AI 图片编号、视频编号、笔记编号），不复制内容；手动上传的图片存到 <数据目录>/canvas/，数据库里只记文件名。
// 图片、视频的生成由前端直接调用 /api/images、/api/videos，这里只负责保存画布。
//   GET    /api/canvases               画布列表（不含内容）
//   GET    /api/canvases/:id           单张画布
//   PUT    /api/canvases/:id           保存（不存在则创建）
//   DELETE /api/canvases/:id           删除画布（连带清理只被它引用的图片文件）
//   POST   /api/canvases/assets        上传图片（JSON: { dataUrl }），返回 { name, url }
//   GET    /api/canvases/assets/:name  读取图片
import { mkdirSync } from 'node:fs'
import { writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { dataDirectory } from './app-paths.js'
import { sendFile, sniffImage } from './send-file.js'
import { badRequest } from './http-error.js'

export const NODE_TYPES = ['text', 'image', 'video', 'note', 'group']
export const MAX_NODES = 2000
export const MAX_EDGES = 5000
export const MAX_RESULTS = 30
const MAX_ASSET_BYTES = 10 * 1024 * 1024
const ASSET_NAME = /^[0-9a-f-]{36}\.(?:png|jpg|webp)$/
const finite = n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 1e7
const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : ''
const pick = (value, allowed, fallback) => allowed.includes(value) ? value : fallback
const int = (value, min, max, fallback) => Number.isInteger(value) && value >= min && value <= max ? value : fallback
const RATIO = /^(?:auto|[1-9]\d?:[1-9]\d?)$/
const VIDEO_SIZE = /^\d{3,4}x\d{3,4}$/
const SECONDS = /^\d{1,3}$/

// 图片卡：提示词和生成参数，加上生成（或上传）出来的结果列表。早期版本的图片卡只有 { source, ref }，读到时转成只有一个结果的列表。
function cleanImageData(raw) {
  const legacy = raw.results === undefined && raw.ref ? [{ source: raw.source, ref: raw.ref }] : []
  const results = (Array.isArray(raw.results) ? raw.results : legacy).slice(0, MAX_RESULTS)
    .map(r => {
      const name = text(r?.name, 200).trim()
      const batch = text(r?.batch, 40).trim()
      return {
        source: pick(r?.source, ['ai', 'asset', 'library'], 'ai'),
        ref: text(r?.ref, 80),
        ...(name ? { name } : {}),
        ...(batch ? { batch } : {}),
      }
    }).filter(r => r.ref)
  const view = pick(raw.view, ['grid', 'single'], '')
  const modelId = text(raw.modelId, 80)
  return {
    prompt: text(raw.prompt, 32000), ratio: typeof raw.ratio === 'string' && RATIO.test(raw.ratio) ? raw.ratio : 'auto',
    tier: pick(raw.tier, ['1k', '2k', '4k'], '1k'), n: int(raw.n, 1, 4, 1),
    results, active: int(raw.active, 0, Math.max(0, results.length - 1), 0), jobId: text(raw.jobId, 64),
    ...(view ? { view } : {}),
    ...(raw.editSelf ? { editSelf: true } : {}),
    ...(modelId ? { modelId } : {}),
  }
}

// 视频卡：提示词、分辨率、时长、生成数量，加上多版本视频结果列表与批次映射。兼容只有单个 videoId 的旧格式。
function cleanVideoData(raw) {
  const legacyId = text(raw.videoId, 64).trim()
  const rawList = Array.isArray(raw.results) ? raw.results : (legacyId ? [legacyId] : [])
  const seen = new Set()
  const results = []
  for (const item of rawList) {
    const id = text(typeof item === 'string' ? item : item?.id, 64).trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    results.push(id)
    if (results.length >= MAX_RESULTS) break
  }
  const batches = {}
  if (raw.batches && typeof raw.batches === 'object') {
    for (const id of results) {
      const b = text(raw.batches[id], 40).trim()
      if (b) batches[id] = b
    }
  }
  const active = int(raw.active, 0, Math.max(0, results.length - 1), 0)
  const videoId = results[active] || legacyId
  const view = pick(raw.view, ['grid', 'single'], '')
  const modelId = text(raw.modelId, 80)
  return {
    prompt: text(raw.prompt, 32000),
    size: typeof raw.size === 'string' && VIDEO_SIZE.test(raw.size) ? raw.size : '1280x720',
    seconds: typeof raw.seconds === 'string' && SECONDS.test(raw.seconds) ? raw.seconds : '8',
    n: int(raw.n, 1, 4, 1),
    videoId,
    results,
    active,
    ...(Object.keys(batches).length ? { batches } : {}),
    ...(view ? { view } : {}),
    ...(modelId ? { modelId } : {}),
  }
}

function cleanNode(node) {
  if (!node || typeof node.id !== 'string' || !node.id || node.id.length > 64) throw badRequest('卡片数据无效')
  if (!NODE_TYPES.includes(node.type)) throw badRequest('不支持的卡片类型')
  if (!finite(node.position?.x) || !finite(node.position?.y)) throw badRequest('卡片位置无效')
  const size = value => finite(value) && value > 0 ? Math.min(value, 20000) : undefined
  const raw = node.data && typeof node.data === 'object' ? node.data : {}
  const label = text(raw.label, 120).trim()
  // 每种卡片只保留自己用到的字段，其余丢弃
  const base = node.type === 'text' ? { text: text(raw.text, 20000), color: text(raw.color, 16) }
    : node.type === 'image' ? cleanImageData(raw)
    : node.type === 'video' ? cleanVideoData(raw)
    : node.type === 'group' ? { title: text(raw.title, 120), color: text(raw.color, 16) }
    : { noteId: text(raw.noteId, 80), title: text(raw.title, 200) }
  const data = label ? { ...base, label } : base
  return { id: node.id, type: node.type, position: { x: node.position.x, y: node.position.y }, width: size(node.width), height: size(node.height), data }
}

function cleanEdge(edge, nodeIds) {
  if (!edge || typeof edge.id !== 'string' || !edge.id || edge.id.length > 80) throw badRequest('连线数据无效')
  if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) return null // 两端的卡片不在了，连线直接丢掉
  return { id: edge.id, source: edge.source, target: edge.target, label: text(edge.label, 100) }
}

export function cleanCanvas(body) {
  if (!body || !Array.isArray(body.nodes) || !Array.isArray(body.edges)) throw badRequest('画布数据无效')
  if (body.nodes.length > MAX_NODES) throw badRequest(`一张画布最多 ${MAX_NODES} 张卡片`)
  if (body.edges.length > MAX_EDGES) throw badRequest(`一张画布最多 ${MAX_EDGES} 条连线`)
  const nodes = body.nodes.map(cleanNode)
  const ids = new Set(nodes.map(n => n.id))
  if (ids.size !== nodes.length) throw badRequest('卡片编号重复')
  const edges = body.edges.map(e => cleanEdge(e, ids)).filter(Boolean)
  const v = body.viewport
  const viewport = v && finite(v.x) && finite(v.y) && finite(v.zoom) && v.zoom > 0 ? { x: v.x, y: v.y, zoom: v.zoom } : { x: 0, y: 0, zoom: 1 }
  const title = text(body.title, 100).trim() || '未命名画布'
  return { title, nodes, edges, viewport }
}

// 读库里的数据：旧格式在这里升级；坏数据当成空画布，不让一张坏画布影响别的
const stored = data => { try { return cleanCanvas(JSON.parse(data)) } catch { return { title: '', nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } } } }
const assetsOf = canvas => canvas.nodes.filter(n => n.type === 'image').flatMap(n => n.data.results || [])
  .filter(r => r.source === 'asset' && ASSET_NAME.test(r.ref)).map(r => r.ref)
function coverOf(canvas) {
  for (const n of canvas.nodes) {
    if (n.type !== 'image') continue
    const result = n.data.results?.[n.data.active || 0] || n.data.results?.[0]
    if (!result?.ref) continue
    if (result.source === 'asset') return `/api/canvases/assets/${result.ref}`
    if (result.source === 'library') return `/api/ai-assets/${result.ref}/file`
    return `/api/images/${result.ref}/file`
  }
  return ''
}

export function registerCanvas(app, db, { directory = join(dataDirectory, 'canvas') } = {}) {
  mkdirSync(directory, { recursive: true })
  db.exec(`CREATE TABLE IF NOT EXISTS canvases (id TEXT PRIMARY KEY, title TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS canvases_updated ON canvases(updated DESC);`)
  const validId = id => typeof id === 'string' && /^[\w-]{1,64}$/.test(id)

  app.get('/api/canvases', () => ({
    items: db.prepare('SELECT id,title,created,updated,data FROM canvases ORDER BY updated DESC LIMIT 500').all().map(({ data, ...meta }) => {
      const canvas = stored(data)
      return { ...meta, nodes: canvas.nodes.length, edges: canvas.edges.length, cover: coverOf(canvas) }
    }),
  }))

  app.get('/api/canvases/:id', (req, reply) => {
    const row = db.prepare('SELECT id,title,created,updated,data FROM canvases WHERE id=?').get(req.params.id)
    if (!row) return reply.code(404).send({ error: '画布不存在' })
    const { data, ...meta } = row
    // 读出来时再整理一遍：旧版本存的卡片格式在这里升级，页面只需要认识当前的格式
    const { title, ...content } = stored(data)
    return { ...meta, ...content }
  })

  app.put('/api/canvases/:id', { bodyLimit: 16 * 1024 * 1024 }, req => {
    if (!validId(req.params.id)) throw badRequest('画布编号无效')
    const { title, ...content } = cleanCanvas(req.body)
    const now = Date.now()
    db.prepare('INSERT INTO canvases (id,title,created,updated,data) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,updated=excluded.updated,data=excluded.data')
      .run(req.params.id, title, now, now, JSON.stringify(content))
    return { saved: true, updated: now }
  })

  app.delete('/api/canvases/:id', async req => {
    try {
      db.prepare('DELETE FROM canvas_agent_messages WHERE session_id IN (SELECT id FROM canvas_agent_sessions WHERE canvas_id=?)').run(req.params.id)
      db.prepare('DELETE FROM canvas_agent_sessions WHERE canvas_id=?').run(req.params.id)
      db.prepare('DELETE FROM canvas_agent_memory WHERE canvas_id=?').run(req.params.id)
    } catch { /* Agent 表未初始化时忽略，兼容独立挂载 registerCanvas 的单测 */ }
    const row = db.prepare('SELECT data FROM canvases WHERE id=?').get(req.params.id)
    if (!row) return { deleted: 0 }
    db.prepare('DELETE FROM canvases WHERE id=?').run(req.params.id)
    // 只清理不再被任何画布引用的图片文件
    const others = new Set(db.prepare('SELECT data FROM canvases').all().flatMap(r => assetsOf(stored(r.data))))
    for (const name of assetsOf(stored(row.data))) if (!others.has(name)) await unlink(join(directory, name)).catch(() => {})
    return { deleted: 1 }
  })

  app.post('/api/canvases/assets', { bodyLimit: 16 * 1024 * 1024 }, async req => {
    const match = typeof req.body?.dataUrl === 'string' && req.body.dataUrl.match(/^data:image\/[a-z+.-]+;base64,([A-Za-z0-9+/=]+)$/)
    if (!match) throw badRequest('请提供 PNG、JPEG 或 WebP 图片')
    const buffer = Buffer.from(match[1], 'base64')
    if (buffer.length > MAX_ASSET_BYTES) throw badRequest('图片不能超过 10MB')
    const type = sniffImage(buffer)
    if (!type) throw badRequest('只支持 PNG、JPEG、WebP 图片')
    const name = `${randomUUID()}.${type.ext}`
    await writeFile(join(directory, name), buffer)
    return { name, url: `/api/canvases/assets/${name}` }
  })

  app.get('/api/canvases/assets/:name', (req, reply) => {
    if (!ASSET_NAME.test(req.params.name)) return reply.code(404).send({ error: '图片不存在' })
    const ext = req.params.name.split('.').pop()
    return sendFile(req, reply, join(directory, req.params.name), { type: { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' }[ext], downloadName: req.params.name, missing: '图片文件已经不存在' })
  })

  // P2 本地零成本 2× 高清放大（sharp Lanczos3 + 锐化）
  app.post('/api/canvases/assets/upscale', { bodyLimit: 16 * 1024 * 1024 }, async req => {
    const match = typeof req.body?.dataUrl === 'string' && req.body.dataUrl.match(/^data:image\/[a-z+.-]+;base64,([A-Za-z0-9+/=]+)$/)
    if (!match) throw badRequest('请提供 PNG、JPEG 或 WebP 图片')
    const buffer = Buffer.from(match[1], 'base64')
    if (buffer.length > MAX_ASSET_BYTES) throw badRequest('图片不能超过 10MB')
    if (!sniffImage(buffer)) throw badRequest('只支持 PNG、JPEG、WebP 图片')
    const scale = Math.min(3, Math.max(1.5, Number(req.body?.scale) || 2))
    const meta = await sharp(buffer).rotate().metadata()
    const srcW = meta.width || 512
    const srcH = meta.height || 512
    const maxEdge = 4096
    const factor = Math.min(scale, maxEdge / Math.max(srcW, srcH))
    const targetW = Math.max(srcW, Math.round(srcW * factor))
    const targetH = Math.max(srcH, Math.round(srcH * factor))
    const outBuf = await sharp(buffer)
      .rotate()
      .resize({ width: targetW, height: targetH, kernel: sharp.kernel.lanczos3, fit: 'fill' })
      .sharpen({ sigma: 0.9 })
      .png({ compressionLevel: 7 })
      .toBuffer()
    const name = `${randomUUID()}.png`
    await writeFile(join(directory, name), outBuf)
    return { name, url: `/api/canvases/assets/${name}`, width: targetW, height: targetH }
  })

  // P2 本地零成本纯色背景一键抠透明 PNG（四角采样 + 边缘泛洪扣透明 + 羽化）
  app.post('/api/canvases/assets/chroma-cutout', { bodyLimit: 16 * 1024 * 1024 }, async req => {
    const match = typeof req.body?.dataUrl === 'string' && req.body.dataUrl.match(/^data:image\/[a-z+.-]+;base64,([A-Za-z0-9+/=]+)$/)
    if (!match) throw badRequest('请提供 PNG、JPEG 或 WebP 图片')
    const buffer = Buffer.from(match[1], 'base64')
    if (buffer.length > MAX_ASSET_BYTES) throw badRequest('图片不能超过 10MB')
    if (!sniffImage(buffer)) throw badRequest('只支持 PNG、JPEG、WebP 图片')
    const tol = Math.min(90, Math.max(8, Number(req.body?.tolerance) || 30))
    const { data, info } = await sharp(buffer).rotate().ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const { width: w, height: h } = info
    const px = new Uint8Array(data)
    // 采样四角像素均值作为背景基准色
    const corners = [0, w - 1, (h - 1) * w, (h - 1) * w + (w - 1)]
    let br = 0, bg = 0, bb = 0
    for (const c of corners) {
      br += px[c * 4]
      bg += px[c * 4 + 1]
      bb += px[c * 4 + 2]
    }
    br /= 4; bg /= 4; bb /= 4
    const tolSq = tol * tol * 3
    const softSq = (tol + 16) * (tol + 16) * 3
    const visited = new Uint8Array(w * h)
    const queue = new Int32Array(w * h)
    let head = 0, tail = 0
    const colorDistSq = idx => {
      const dr = px[idx * 4] - br
      const dg = px[idx * 4 + 1] - bg
      const db = px[idx * 4 + 2] - bb
      return dr * dr + dg * dg + db * db
    }
    const pushIfBg = idx => {
      if (visited[idx]) return
      const d = colorDistSq(idx)
      if (d <= tolSq) {
        visited[idx] = 1
        px[idx * 4 + 3] = 0
        queue[tail++] = idx
      } else if (d <= softSq) {
        visited[idx] = 1
        const ratio = (d - tolSq) / Math.max(1, softSq - tolSq)
        px[idx * 4 + 3] = Math.round(px[idx * 4 + 3] * ratio)
      }
    }
    for (let x = 0; x < w; x++) {
      pushIfBg(x)
      pushIfBg((h - 1) * w + x)
    }
    for (let y = 0; y < h; y++) {
      pushIfBg(y * w)
      pushIfBg(y * w + (w - 1))
    }
    while (head < tail) {
      const cur = queue[head++]
      const x = cur % w
      const y = (cur - x) / w
      if (x > 0) pushIfBg(cur - 1)
      if (x + 1 < w) pushIfBg(cur + 1)
      if (y > 0) pushIfBg(cur - w)
      if (y + 1 < h) pushIfBg(cur + w)
    }
    const outBuf = await sharp(px, { raw: { width: w, height: h, channels: 4 } })
      .png({ compressionLevel: 7 })
      .toBuffer()
    const name = `${randomUUID()}.png`
    await writeFile(join(directory, name), outBuf)
    return { name, url: `/api/canvases/assets/${name}`, width: w, height: h }
  })
}
