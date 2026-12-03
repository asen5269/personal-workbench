// AI 创作资产库：用户上传的常用角色/场景/道具/风格等参考图，支持在无限画布、图片生成、视频生成页面通过 @ 快捷引用。
//   GET    /api/ai-assets           列表（支持 ?q= & ?category=）
//   POST   /api/ai-assets           上传（JSON: { name?, category?, tags?, dataUrl }）
//   PUT    /api/ai-assets/:id       重命名 / 改分类 / 改标签
//   DELETE /api/ai-assets/:id       删除记录与本地图片文件
//   GET    /api/ai-assets/:id/file  读取图片（?download=1 触发下载）
import { mkdirSync } from 'node:fs'
import { writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { dataDirectory } from './app-paths.js'
import { sendFile, sniffImage } from './send-file.js'
import { badRequest } from './http-error.js'

export const AI_ASSET_CATEGORIES = ['character', 'scene', 'prop', 'style', 'other']
const MAX_BYTES = 20 * 1024 * 1024
const MIME_BY_EXT = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' }
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const pickCategory = v => (AI_ASSET_CATEGORIES.includes(v) ? v : 'other')

const formatRow = row => ({
  id: row.id,
  name: row.name,
  category: row.category,
  tags: row.tags,
  mime: row.mime,
  bytes: row.bytes,
  created: row.created,
  updated: row.updated,
  url: `/api/ai-assets/${row.id}/file`,
})

export function registerAiAssets(app, db, { directory = join(dataDirectory, 'ai-assets') } = {}) {
  mkdirSync(directory, { recursive: true })
  db.exec(`CREATE TABLE IF NOT EXISTS ai_assets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'other',
    tags TEXT NOT NULL DEFAULT '',
    file TEXT NOT NULL,
    mime TEXT NOT NULL,
    bytes INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ai_assets_updated ON ai_assets(updated DESC);`)

  app.get('/api/ai-assets', req => {
    const q = text(req.query?.q, 80).toLowerCase()
    const category = text(req.query?.category, 24)
    const rows = db.prepare('SELECT id,name,category,tags,mime,bytes,created,updated FROM ai_assets ORDER BY updated DESC LIMIT 500').all()
    const items = rows.filter(row => {
      if (category && category !== 'all' && row.category !== category) return false
      if (q && !row.name.toLowerCase().includes(q) && !row.tags.toLowerCase().includes(q)) return false
      return true
    }).map(formatRow)
    return { items }
  })

  app.post('/api/ai-assets', { bodyLimit: 30 * 1024 * 1024 }, async req => {
    const body = req.body || {}
    const match = typeof body.dataUrl === 'string' && body.dataUrl.match(/^data:image\/[a-z+.-]+;base64,([A-Za-z0-9+/=]+)$/)
    if (!match) throw badRequest('请提供 PNG、JPEG 或 WebP 图片')
    const buffer = Buffer.from(match[1], 'base64')
    if (buffer.length > MAX_BYTES) throw badRequest('图片不能超过 20MB')
    const type = sniffImage(buffer)
    if (!type) throw badRequest('只支持 PNG、JPEG、WebP 图片')
    const id = randomUUID()
    const file = `${id}.${type.ext}`
    const mime = MIME_BY_EXT[type.ext] || 'image/png'
    const name = text(body.name, 100) || '未命名资产'
    const category = pickCategory(body.category)
    const tags = text(body.tags, 200)
    const now = Date.now()
    await writeFile(join(directory, file), buffer)
    db.prepare('INSERT INTO ai_assets (id,name,category,tags,file,mime,bytes,created,updated) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, name, category, tags, file, mime, buffer.length, now, now)
    return formatRow({ id, name, category, tags, mime, bytes: buffer.length, created: now, updated: now })
  })

  app.put('/api/ai-assets/:id', (req, reply) => {
    const cur = db.prepare('SELECT * FROM ai_assets WHERE id=?').get(req.params.id)
    if (!cur) return reply.code(404).send({ error: '资产不存在' })
    const body = req.body || {}
    const name = body.name !== undefined ? (text(body.name, 100) || cur.name) : cur.name
    const category = body.category !== undefined ? pickCategory(body.category) : cur.category
    const tags = body.tags !== undefined ? text(body.tags, 200) : cur.tags
    const now = Date.now()
    db.prepare('UPDATE ai_assets SET name=?,category=?,tags=?,updated=? WHERE id=?')
      .run(name, category, tags, now, cur.id)
    return formatRow({ ...cur, name, category, tags, updated: now })
  })

  app.delete('/api/ai-assets/:id', async req => {
    const cur = db.prepare('SELECT file FROM ai_assets WHERE id=?').get(req.params.id)
    if (!cur) return { deleted: 0 }
    db.prepare('DELETE FROM ai_assets WHERE id=?').run(req.params.id)
    await unlink(join(directory, cur.file)).catch(() => {})
    return { deleted: 1 }
  })

  app.get('/api/ai-assets/:id/file', (req, reply) => {
    const cur = db.prepare('SELECT name,file,mime FROM ai_assets WHERE id=?').get(req.params.id)
    if (!cur) return reply.code(404).send({ error: '资产不存在' })
    const ext = cur.file.split('.').pop() || 'png'
    const downloadName = cur.name.endsWith(`.${ext}`) ? cur.name : `${cur.name}.${ext}`
    return sendFile(req, reply, join(directory, cur.file), {
      type: cur.mime || MIME_BY_EXT[ext] || 'image/png',
      downloadName,
      missing: '资产图片文件已不存在',
    })
  })
}
