import { Readable } from 'node:stream'
import { sendLocalMedia } from './media-response.js'

// 自媒体解析与素材代理路由
//   POST /api/parse      解析作品链接并记录历史
//   GET  /api/media/:id  代理或发送本地解析素材（支持 Range 与下载）
export function registerParseRoutes(app, db, { parseMedia, prepareMedia, platformReferer, history }) {
  app.post('/api/parse', async (req, reply) => {
    const input = String(req.body?.input || '').trim()
    if (!input || input.length > 4000) {
      return reply.code(400).send({ error: '请输入作品链接或分享内容' })
    }
    const original = req.body?.quality === 'original'
    try {
      const parsed = await parseMedia(input)
      const data = await prepareMedia(parsed, {
        original,
        referer: platformReferer(parsed.platform),
      })
      const id = history.record(data, data, original ? 'original' : 'standard')
      return history.data(id)
    } catch (error) {
      return reply.code(502).send({ error: error.message, quality_report: error.qualityReport })
    }
  })

  app.get('/api/media/:id', async (req, reply) => {
    const asset = db.prepare('SELECT * FROM parse_media WHERE id=?').get(req.params.id)
    if (!asset) return reply.code(404).send({ error: '素材已失效，请重新解析' })
    if (asset.path) return sendLocalMedia(req, reply, asset.path)

    try {
      const headers = { 'User-Agent': 'Mozilla/5.0', Referer: asset.referer }
      if (req.headers.range) headers.Range = req.headers.range
      const response = await fetch(asset.url, { headers, signal: AbortSignal.timeout(30000) })
      if (!response.ok) return reply.code(502).send({ error: '素材获取失败' })
      for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
        if (response.headers.has(h)) reply.header(h, response.headers.get(h))
      }
      if (req.query.download) {
        const ext = req.query.download === 'video' ? 'mp4' : 'jpg'
        reply.header('Content-Disposition', `attachment; filename="media.${ext}"`)
      }
      return reply.code(response.status).send(Readable.fromWeb(response.body))
    } catch {
      return reply.code(502).send({ error: '素材获取失败' })
    }
  })
}
