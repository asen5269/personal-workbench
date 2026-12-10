import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, stat, unlink, rm } from 'node:fs/promises'
import { join, extname, basename, isAbsolute } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { createPublisherRuntime } from './publisher-runtime.js'
import { dataDirectory } from './app-paths.js'
import { httpError as fail } from './http-error.js'
import { foreignOriginError } from './local-origin.js'
import { cleanConfig, upstreamError } from './rewrite.js'

export const publisherPlatforms = [
  { id: 'douyin', name: '抖音', kinds: ['video', 'note'], safeFillKinds: ['video'], titleLimit: 30 },
  { id: 'xiaohongshu', name: '小红书', kinds: ['video', 'note'], titleLimit: 20 },
  { id: 'kuaishou', name: '快手', kinds: ['video', 'note'], titleLimit: 30 },
  { id: 'bilibili', name: 'B站', kinds: ['video'], titleLimit: 80 },
  { id: 'tencent', name: '微信视频号', kinds: ['video'], draftKinds: ['video'], safeFillKinds: ['video'], titleLimit: 1000 },
  { id: 'wechat', name: '公众号', kinds: ['article'], draftKinds: ['article'], titleLimit: 64 },
]
const field = (value, max) => { if (typeof value !== 'string' || value.length > max || value.includes('\0')) throw fail(400, '字段格式或长度无效'); return value.trim() }
const activeStates = ['queued', 'running', 'waiting_user', 'submitting']
const MAX_ASSET = 2 * 1024 ** 3

export function registerPublisher(app, db, { directory = join(dataDirectory, 'publisher'), runtime = createPublisherRuntime(directory), maxAssetSize = MAX_ASSET } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS publisher_assets (id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, created INTEGER NOT NULL, source_path TEXT NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS publisher_works (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS publisher_accounts (id TEXT PRIMARY KEY, platform TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS publisher_jobs (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, work_id TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL, message TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS publisher_account_metrics (account_id TEXT NOT NULL, day TEXT NOT NULL, followers INTEGER, gain INTEGER, loss INTEGER, updated INTEGER NOT NULL, PRIMARY KEY (account_id, day));
    CREATE TABLE IF NOT EXISTS publisher_item_metrics (account_id TEXT NOT NULL, item_id TEXT NOT NULL, platform TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL DEFAULT '', published_at TEXT NOT NULL DEFAULT '', views INTEGER NOT NULL DEFAULT 0, likes INTEGER NOT NULL DEFAULT 0, comments INTEGER NOT NULL DEFAULT 0, favorites INTEGER NOT NULL DEFAULT 0, shares INTEGER NOT NULL DEFAULT 0, extra TEXT NOT NULL DEFAULT '{}', updated INTEGER NOT NULL, PRIMARY KEY (account_id, item_id));
  `)
  if (!db.prepare('PRAGMA table_info(publisher_assets)').all().some(col => col.name === 'source_path')) {
    db.exec("ALTER TABLE publisher_assets ADD COLUMN source_path TEXT NOT NULL DEFAULT ''")
  }
  const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
  function saveMetrics(a, metrics) {
    if (!metrics || typeof metrics !== 'object') return
    const now = Date.now()
    const upFan = db.prepare(`INSERT INTO publisher_account_metrics (account_id, day, followers, gain, loss, updated) VALUES (?,?,?,?,?,?) ON CONFLICT(account_id, day) DO UPDATE SET followers=COALESCE(excluded.followers, followers), gain=COALESCE(excluded.gain, gain), loss=COALESCE(excluded.loss, loss), updated=excluded.updated`)
    const upItem = db.prepare(`INSERT INTO publisher_item_metrics (account_id, item_id, platform, title, url, published_at, views, likes, comments, favorites, shares, extra, updated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(account_id, item_id) DO UPDATE SET title=excluded.title, url=excluded.url, published_at=excluded.published_at, views=excluded.views, likes=excluded.likes, comments=excluded.comments, favorites=excluded.favorites, shares=excluded.shares, extra=excluded.extra, updated=excluded.updated`)
    db.transaction(() => {
      if (typeof metrics.followers === 'number' && Number.isFinite(metrics.followers)) {
        upFan.run(a.id, todayStr(), Math.round(metrics.followers), null, null, now)
      }
      for (const h of metrics.history || []) {
        if (!h?.day || typeof h.followers !== 'number') continue
        upFan.run(a.id, String(h.day).slice(0, 10), Math.round(h.followers), h.gain ?? null, h.loss ?? null, now)
      }
      for (const it of metrics.items || []) {
        if (!it?.id) continue
        upItem.run(a.id, String(it.id).slice(0, 120), a.platform, String(it.title || '').slice(0, 200), /^https:\/\//.test(it.url || '') ? it.url : '', String(it.publishedAt || '').slice(0, 40), Number(it.views) || 0, Number(it.likes) || 0, Number(it.comments) || 0, Number(it.favorites) || 0, Number(it.shares) || 0, JSON.stringify(it.extra || {}), now)
      }
    })()
  }
  const enrichAccount = a => {
    const latest = db.prepare('SELECT followers, updated FROM publisher_account_metrics WHERE account_id=? ORDER BY day DESC LIMIT 1').get(a.id)
    return { ...a, followers: latest?.followers ?? null, metricsUpdated: latest?.updated ?? null }
  }
  const asset = id => db.prepare('SELECT * FROM publisher_assets WHERE id=?').get(id)
  const account = id => db.prepare('SELECT * FROM publisher_accounts WHERE id=?').get(id)
  const workFromRow = row => row && { id: row.id, ...JSON.parse(row.data), updated: row.updated }
  const work = id => workFromRow(db.prepare('SELECT * FROM publisher_works WHERE id=?').get(id))
  const job = id => db.prepare('SELECT * FROM publisher_jobs WHERE id=?').get(id)
  const assetPath = item => item.source_path ? item.source_path : join(directory, 'assets', item.id + extname(item.name).toLowerCase())
  const publicJob = row => { const { data, ...rest } = row; const snapshot = JSON.parse(data); return { ...rest, title: snapshot.title || '', platform: snapshot.platform || account(row.account_id)?.platform || '', accountName: snapshot.accountName || account(row.account_id)?.name || '', mode: snapshot.mode, result: snapshot.result } }
  function update(id, status, message, result) {
    const row = job(id)
    if (!row) return
    const data = JSON.parse(row.data)
    if (result) data.result = { status: result.status, url: /^https:\/\//.test(result.url || '') ? result.url : undefined }
    db.prepare('UPDATE publisher_jobs SET status=?,message=?,data=?,updated=? WHERE id=?').run(status, String(message || '').slice(0,1000), JSON.stringify(data), Date.now(), id)
    app.recordLog?.({
      level: status === 'failed' ? 'error' : status === 'unknown' ? 'warn' : 'info',
      source: 'publisher',
      message: `[${data.platform || 'unknown'}/${row.action}${data.mode ? ':' + data.mode : ''}] ${status} - ${message || ''}`,
      detail: { jobId: id, platform: data.platform, accountName: data.accountName, action: row.action, mode: data.mode, status },
    })
  }
  // 队列永不随重启或恢复备份重新发布。
  db.prepare("UPDATE publisher_jobs SET status=CASE WHEN status='queued' THEN 'cancelled' WHEN action<>'publish' THEN 'failed' ELSE 'unknown' END,message='服务已重启，请先核对平台原记录',updated=? WHERE status IN ('queued','running','waiting_user','submitting')").run(Date.now())
  db.prepare("UPDATE publisher_accounts SET status='unchecked' WHERE status='working'").run()
  let pumping = false, closing = false
  const installing = { status: 'idle', message: '' }
  const emit = id => event => {
    if (event.type === 'stage' && ['running','waiting_user','submitting'].includes(event.status)) update(id, event.status, event.message)
  }
  async function pump() {
    if (pumping || closing) return
    pumping = true
    try {
      let row
      while (!closing && (row = db.prepare("SELECT * FROM publisher_jobs WHERE status='queued' ORDER BY created,rowid LIMIT 1").get())) {
        const a = account(row.account_id), snapshot = JSON.parse(row.data)
        if (!a) { update(row.id, 'failed', '账号已移除'); continue }
        update(row.id, 'running', row.action === 'login' ? '请在弹出的浏览器中登录' : '启动发布浏览器')
        db.prepare("UPDATE publisher_accounts SET status='working' WHERE id=?").run(a.id)
        try {
          const files = []
          const seenFileIds = new Set()
          const coverIds = Object.values(snapshot.covers || {}).filter(Boolean)
          for (const id of [...(snapshot.assets || []), ...(snapshot.cover ? [snapshot.cover] : []), ...coverIds]) {
            if (seenFileIds.has(id)) continue
            seenFileIds.add(id)
            const item = asset(id)
            if (!item || !(await stat(assetPath(item)).catch(() => null))?.isFile()) {
              throw Error(item?.source_path ? `原文件已移动或删除，请重新选择（${item.name}）` : '作品文件已丢失，请重新导入')
            }
            files.push({ ...item, path: assetPath(item) })
          }
          const result = await runtime.execute({ ...snapshot, id: row.id, action: row.action, account: a, files }, emit(row.id))
          if (row.action !== 'publish') {
            const ready = result.status === 'ready'
            if (row.action === 'sync' && ready && result.metrics) saveMetrics(a, result.metrics)
            db.prepare('UPDATE publisher_accounts SET status=?,updated=? WHERE id=?').run(ready ? 'ready' : 'expired', Date.now(), a.id)
            update(row.id, ready ? 'complete' : 'failed', result.message || (ready ? (row.action === 'sync' ? '账号数据已同步' : '账号登录状态已验证') : '操作未完成，请重试'))
          } else {
            const allowed = ['submitted','draft','filled','published','unknown','failed']
            const status = allowed.includes(result.status) ? result.status : 'unknown'
            if (status === 'filled') db.prepare('UPDATE publisher_accounts SET status=?,updated=? WHERE id=?').run('ready', Date.now(), a.id)
            update(row.id, status, result.message || '执行结束，请核对平台作品记录', result)
          }
        } catch (error) {
          update(row.id, row.action === 'publish' && ['submitting','waiting_user'].includes(job(row.id)?.status) ? 'unknown' : 'failed', error.message)
        } finally {
          db.prepare("UPDATE publisher_accounts SET status='unchecked' WHERE id=? AND status='working'").run(a.id)
        }
      }
    } finally { pumping = false }
  }
  function enqueue(a, action, data = {}, workId = '') {
    const id = randomUUID(), now = Date.now()
    db.prepare('INSERT INTO publisher_jobs VALUES (?,?,?,?,?,?,?,?,?)').run(id, a.id, workId, action, 'queued', JSON.stringify({ ...data, platform: a.platform, accountName: a.name }), '等待执行', now, now)
    return id
  }
  app.addHook('onClose', async () => { closing = true; runtime.close?.() })
  app.register(async routes => {
    await mkdir(join(directory, 'assets'), { recursive: true, mode: 0o700 })
    routes.addContentTypeParser('application/octet-stream', (req, payload, done) => done(null, payload))
    routes.setErrorHandler((error, req, reply) => {
      if (!error.statusCode) req.log.error(error)
      reply.code(error.statusCode || 500).send({ error: error.statusCode ? error.message : '自媒体操作失败，请检查文件与引擎状态' })
    })
    // 浏览器页面不能跨源调用本地账号及发布接口。
    routes.addHook('onRequest', async req => {
      const message = foreignOriginError(req)
      if (message) throw fail(403, message)
    })
    routes.get('/api/publisher', async () => ({
      platforms: publisherPlatforms, engine: await runtime.status().then(engine=>({ ...engine, installation: installing.status!=='idle'?installing:engine.installation || installing })),
      accounts: db.prepare('SELECT * FROM publisher_accounts ORDER BY updated DESC').all().map(enrichAccount),
      works: db.prepare('SELECT * FROM publisher_works ORDER BY updated DESC LIMIT 300').all().map(workFromRow),
      jobs: db.prepare('SELECT * FROM publisher_jobs ORDER BY created DESC,rowid DESC LIMIT 200').all().map(publicJob),
      assets: db.prepare('SELECT * FROM publisher_assets ORDER BY created DESC').all(),
    }))
    routes.get('/api/publisher/metrics', async () => {
      const accounts = db.prepare('SELECT * FROM publisher_accounts ORDER BY updated DESC').all().map(a => {
        const history = db.prepare('SELECT day, followers, gain, loss, updated FROM publisher_account_metrics WHERE account_id=? ORDER BY day DESC LIMIT 14').all(a.id).reverse()
        const latest = history.at(-1)
        const itemSummary = db.prepare('SELECT count(*) AS count, COALESCE(SUM(views),0) AS views, COALESCE(SUM(likes),0) AS likes, COALESCE(SUM(comments),0) AS comments, COALESCE(SUM(favorites),0) AS favorites, COALESCE(SUM(shares),0) AS shares FROM publisher_item_metrics WHERE account_id=?').get(a.id)
        return { ...a, followers: latest?.followers ?? null, metricsUpdated: latest?.updated ?? null, history, stats: itemSummary }
      })
      const items = db.prepare(`SELECT m.*, a.name AS account_name FROM publisher_item_metrics m LEFT JOIN publisher_accounts a ON a.id = m.account_id ORDER BY m.views DESC, m.updated DESC LIMIT 200`).all().map(r => ({
        accountId: r.account_id, accountName: r.account_name || '', itemId: r.item_id, platform: r.platform, title: r.title, url: r.url,
        publishedAt: r.published_at, views: r.views, likes: r.likes, comments: r.comments, favorites: r.favorites, shares: r.shares,
        extra: (() => { try { return JSON.parse(r.extra || '{}') } catch { return {} } })(), updated: r.updated,
      }))
      const totals = accounts.reduce((acc, a) => {
        if (typeof a.followers === 'number') acc.followers += a.followers
        acc.views += a.stats?.views || 0
        acc.likes += a.stats?.likes || 0
        acc.comments += a.stats?.comments || 0
        acc.favorites += a.stats?.favorites || 0
        acc.shares += a.stats?.shares || 0
        return acc
      }, { followers: 0, views: 0, likes: 0, comments: 0, favorites: 0, shares: 0 })
      return { totals, accounts, items }
    })
    routes.post('/api/publisher/metrics/sync', async (req, reply) => {
      const st = await runtime.status()
      if (!(st.chromeFill?.ready ?? st.ready)) throw fail(409, '未检测到本机 Chrome 或 Edge 浏览器')
      const supported = new Set(publisherPlatforms.filter(p => p.safeFillKinds?.length).map(p => p.id))
      const targets = db.prepare('SELECT * FROM publisher_accounts ORDER BY updated DESC').all().filter(a => supported.has(a.platform))
      if (!targets.length) throw fail(400, '请先添加抖音或微信视频号账号')
      const jobs = []
      for (const a of targets) {
        if (db.prepare("SELECT id FROM publisher_jobs WHERE account_id=? AND status IN ('queued','running','waiting_user','submitting')").get(a.id)) continue
        jobs.push(enqueue(a, 'sync', { driver: 'chrome' }))
      }
      if (!jobs.length) throw fail(409, '这些账号已有任务正在执行，请稍候')
      void pump()
      return reply.code(202).send({ jobs })
    })
    routes.post('/api/publisher/cover-plan', async (req, reply) => {
      let config
      try { config = cleanConfig(req.body?.config) }
      catch (error) { return reply.code(error.statusCode || 400).send({ error: error.message }) }
      const b = req.body || {}
      const title = typeof b.title === 'string' ? b.title.trim().slice(0, 300) : ''
      const desc = typeof b.description === 'string' ? b.description.trim().slice(0, 1200) : ''
      const tags = typeof b.tags === 'string' ? b.tags.trim().slice(0, 200) : ''
      const extra = typeof b.extra === 'string' ? b.extra.trim().slice(0, 300) : ''
      const styleDesc = typeof b.styleDesc === 'string' ? b.styleDesc.trim().slice(0, 400) : ''
      const includeText = b.includeText !== false
      if (!title && !desc && !extra) throw fail(400, '请先填写作品标题或简介')

      const system = `你是平面美术与封面视觉设计师。请根据作品主题，输出严格 JSON 格式的封面构图与排版方案：
{
  "mainTitle": "3-6字简短醒目封面主标题",
  "subTitle": "5-10字补充副标题（可为空）",
  "scenePrompt": "100-160字纯视觉美术描述：写清画面主体、服饰与器物细节、背景环境、构图景别、光影色调与色彩对比${includeText ? '，并为下方预留标题排版空间' : '，画面干净纯粹，不含任何文字、数字或水印'}"
}
仅输出 JSON，客观描述视觉构图与美学元素。`

      const user = [
        title ? `主题：${title}` : '',
        desc ? `背景概要：${desc.slice(0, 600)}` : '',
        tags ? `标签：${tags}` : '',
        styleDesc ? `视觉画风：${styleDesc}` : '',
        extra ? `补充要求：${extra}` : '',
        `文字模式：${includeText ? '画面带中文标题（主标+副标）' : '纯画面无文字底图'}`,
      ].filter(Boolean).join('\n')

      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 45000)
      try {
        const res = await fetch(config.endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
          body: JSON.stringify({ model: config.model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], temperature: 0.7, stream: false }),
          signal: controller.signal,
        })
        if (!res.ok) {
          const err = await upstreamError(res)
          if (/content policy|网络安全策略|safety|moderation/i.test(err.message)) {
            throw fail(502, '上游模型内容安全策略拦截了当前作品标题或简介中的敏感词（如历史/政治人物或冲突词汇），请删减简介敏感词后重试，或直接手写画面描述')
          }
          throw err
        }
        const data = await res.json()
        const raw = String(data?.choices?.[0]?.message?.content || '').trim()
        const m = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
        const jsonStr = m ? m[1].trim() : raw
        const s = jsonStr.indexOf('{'), e = jsonStr.lastIndexOf('}')
        if (s < 0 || e <= s) throw fail(502, '语言模型未返回有效的封面方案 JSON')
        const parsed = JSON.parse(jsonStr.slice(s, e + 1))
        return {
          mainTitle: String(parsed.mainTitle || '').trim().slice(0, 20),
          subTitle: String(parsed.subTitle || '').trim().slice(0, 30),
          scenePrompt: String(parsed.scenePrompt || '').trim().slice(0, 600),
        }
      } catch (err) {
        if (err.statusCode) throw err
        throw fail(502, controller.signal.aborted ? '封面策划请求超时' : err.message || '封面策划失败')
      } finally {
        clearTimeout(timer)
      }
    })
    routes.post('/api/publisher/engine/install', async (req, reply) => {
      if (installing.status === 'running' || pumping) throw fail(409, '引擎安装或发布任务正在运行')
      installing.status = 'running'
      if ((await runtime.status()).installation?.status === 'running') { installing.status='idle'; throw fail(409, '发布引擎已在安装，请等待完成') }
      installing.message = '正在下载引擎、Python 依赖与浏览器，首次安装可能需要数分钟'
      void runtime.install(event => { if (event.message) installing.message = String(event.message).slice(0,500) })
        .then(() => { installing.status = 'complete'; installing.message = '发布引擎已就绪' })
        .catch(error => { installing.status = 'failed'; installing.message = error.message })
      return reply.code(202).send({ status: 'running' })
    })
    routes.post('/api/publisher/assets', { bodyLimit: maxAssetSize }, async req => {
      if (Number(req.headers['content-length']) > maxAssetSize) throw fail(413, '单个文件最大 2GB')
      const name = field(req.query.name, 200)
      if (!name || /[\\/\x00-\x1f]/.test(name) || req.headers['content-type']?.split(';')[0] !== 'application/octet-stream') throw fail(400, '请选择本地文件')
      const ext = extname(name).toLowerCase()
      const type = ['.mp4','.mov','.webm','.m4v'].includes(ext) ? 'video' : ['.png','.jpg','.jpeg','.webp'].includes(ext) ? 'image' : ''
      if (!type) throw fail(400, '支持 MP4、MOV、WebM、M4V 视频和 PNG、JPG、WebP 图片')
      const item = { id: randomUUID(), name, type, size: 0, created: Date.now(), source_path: '' }
      try {
        await pipeline(req.body, new Transform({ transform(chunk, encoding, done) { item.size += chunk.length; done(item.size > maxAssetSize ? fail(413,'单个文件最大 2GB') : null, chunk) } }), createWriteStream(assetPath(item), { flags: 'wx', mode: 0o600 }))
        if (!item.size) throw fail(400, '文件内容为空')
        db.prepare('INSERT INTO publisher_assets (id,name,type,size,created,source_path) VALUES (?,?,?,?,?,?)').run(item.id,name,type,item.size,item.created,'')
        return item
      } catch (error) { await unlink(assetPath(item)).catch(() => {}); throw error }
    })
    // 直接关联本机原文件路径（零复制、不重复占用磁盘空间）
    routes.post('/api/publisher/assets/link', async req => {
      const filePath = field(req.body?.path, 2000)
      if (!filePath || !isAbsolute(filePath)) throw fail(400, '请提供有效的本地文件绝对路径')
      const name = basename(filePath)
      const ext = extname(name).toLowerCase()
      const type = ['.mp4','.mov','.webm','.m4v'].includes(ext) ? 'video' : ['.png','.jpg','.jpeg','.webp'].includes(ext) ? 'image' : ''
      if (!type) throw fail(400, '支持 MP4、MOV、WebM、M4V 视频和 PNG、JPG、WebP 图片')
      const info = await stat(filePath).catch(() => null)
      if (!info?.isFile()) throw fail(404, '找不到该本地文件，请确认文件未被移动或删除')
      if (!info.size) throw fail(400, '文件内容为空')
      if (info.size > maxAssetSize) throw fail(413, '单个文件最大 2GB')
      const existing = db.prepare('SELECT * FROM publisher_assets WHERE source_path=?').get(filePath)
      if (existing) {
        const now = Date.now()
        db.prepare('UPDATE publisher_assets SET name=?,type=?,size=?,created=? WHERE id=?').run(name, type, info.size, now, existing.id)
        return { ...existing, name, type, size: info.size, created: now }
      }
      const item = { id: randomUUID(), name, type, size: info.size, created: Date.now(), source_path: filePath }
      db.prepare('INSERT INTO publisher_assets (id,name,type,size,created,source_path) VALUES (?,?,?,?,?,?)').run(item.id, item.name, item.type, item.size, item.created, item.source_path)
      return item
    })
    const ASSET_MIMES = {
      '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
      '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
    }
    routes.get('/api/publisher/assets/:id', async (req, reply) => {
      const item = asset(req.params.id)
      if (!item) throw fail(404, '素材不存在')
      const file = assetPath(item)
      const info = await stat(file).catch(() => null)
      if (!info?.isFile()) throw fail(410, item.source_path ? '原文件已移动或删除，请重新选择' : '素材文件已丢失')
      const mime = ASSET_MIMES[extname(item.name).toLowerCase()] || 'application/octet-stream'
      reply.header('Content-Type', mime).header('Accept-Ranges', 'bytes')
      if (req.query?.download === '1') {
        reply.header('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(item.name))
      }
      const range = typeof req.headers.range === 'string' && req.headers.range.match(/^bytes=(\d*)-(\d*)$/)
      if (!range) {
        return reply.header('Content-Length', info.size).send(createReadStream(file))
      }
      if (!range[1] && !range[2]) {
        return reply.code(416).header('Content-Range', `bytes */${info.size}`).send()
      }
      const start = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2]))
      const end = range[1] && range[2] ? Math.min(info.size - 1, Number(range[2])) : info.size - 1
      if (start > end || start >= info.size) {
        return reply.code(416).header('Content-Range', `bytes */${info.size}`).send()
      }
      return reply
        .code(206)
        .header('Content-Range', `bytes ${start}-${end}/${info.size}`)
        .header('Content-Length', end - start + 1)
        .send(createReadStream(file, { start, end }))
    })
    routes.delete('/api/publisher/assets/:id', async req => {
      const item = asset(req.params.id)
      if (!item) throw fail(404, '素材不存在')
      const inUse = db.prepare('SELECT data FROM publisher_works UNION ALL SELECT data FROM publisher_jobs').all().some(row => { const data=JSON.parse(row.data); return data.cover === item.id || data.assets?.includes(item.id) || Object.values(data.covers || {}).includes(item.id) })
      if (inUse) throw fail(409, '素材已被作品或发布记录引用')
      // 仅删除内部拷贝的副本，引用本机原路径的素材绝不删除用户原文件
      if (!item.source_path) await unlink(assetPath(item)).catch(() => {})
      db.prepare('DELETE FROM publisher_assets WHERE id=?').run(item.id)
      return { deleted: true }
    })
    routes.post('/api/publisher/accounts', req => {
      const platform = publisherPlatforms.find(p => p.id === req.body?.platform), name = field(req.body?.name,60)
      if (!platform || !name) throw fail(400,'请选择平台并填写账号名称')
      const id=randomUUID()
      db.prepare('INSERT INTO publisher_accounts VALUES (?,?,?,?,?)').run(id,platform.id,name,'unchecked',Date.now())
      return account(id)
    })
    routes.post('/api/publisher/accounts/:id/:action', async (req, reply) => {
      const a = account(req.params.id), action = req.params.action
      if (!a || !['login','check','sync'].includes(action)) throw fail(404,'账号或操作不存在')
      const platform = publisherPlatforms.find(p => p.id === a.platform)
      const st = await runtime.status()
      // 抖音、微信视频号优先统一走本机 Chrome 会话，保证「扫码登录 / 安全填表 / 数据同步」共用同一登录态
      const useChrome = req.body?.driver !== 'python' && (action === 'sync' || req.body?.driver === 'chrome' || (Boolean(platform?.safeFillKinds?.length) && Boolean(st.chromeFill?.ready)))
      if (useChrome) {
        if (!platform?.safeFillKinds?.length) throw fail(400, (platform?.name || '该平台') + (action === 'sync' ? '暂不支持数据同步（目前支持抖音、微信视频号）' : '暂不支持 Chrome 安全登录'))
        if (!(st.chromeFill?.ready ?? st.ready)) throw fail(409, '未检测到本机 Chrome 或 Edge 浏览器')
      } else if (!st.ready || installing.status === 'running') {
        throw fail(409,'请先完成发布引擎安装')
      }
      if (db.prepare("SELECT id FROM publisher_jobs WHERE account_id=? AND status IN ('queued','running','waiting_user','submitting')").get(a.id)) throw fail(409,'该账号已有任务，请等待完成')
      const id = enqueue(a, action, useChrome ? { driver: 'chrome' } : {}); void pump()
      return reply.code(202).send({id})
    })
    routes.delete('/api/publisher/accounts/:id', async req => {
      const a = account(req.params.id)
      if (!a) throw fail(404,'账号不存在')
      if (db.prepare("SELECT id FROM publisher_jobs WHERE account_id=? AND status IN ('queued','running','waiting_user','submitting')").get(a.id)) throw fail(409,'请先等待该账号任务结束')
      await rm(join(directory, 'sessions', a.id), { recursive:true, force:true })
      await rm(join(directory, 'cdp-profiles', a.id), { recursive:true, force:true })
      db.prepare('DELETE FROM publisher_account_metrics WHERE account_id=?').run(a.id)
      db.prepare('DELETE FROM publisher_item_metrics WHERE account_id=?').run(a.id)
      db.prepare('DELETE FROM publisher_accounts WHERE id=?').run(a.id)
      return {deleted:true}
    })
    function saveWork(req) {
      const body = req.body || {}, kind = body.kind
      if (!['video','note','article'].includes(kind)) throw fail(400,'作品类型无效')
      const title = field(body.title,1000), description = field(body.description ?? '',20000)
      if (!title) throw fail(400,'请填写标题')
      const assets = Array.isArray(body.assets) ? [...new Set(body.assets)] : []
      const cover = body.cover || ''
      const covers = {}
      if (body.covers && typeof body.covers === 'object') {
        for (const ratio of ['3:4', '4:3', '16:9']) {
          const cid = body.covers[ratio]
          if (!cid) continue
          if (typeof cid !== 'string' || asset(cid)?.type !== 'image') throw fail(400, `${ratio} 封面必须为图片`)
          covers[ratio] = cid
        }
      }
      const isDraft = body.draft === true
      if (assets.length > 18 || assets.some(id => typeof id !== 'string' || !asset(id))) throw fail(400,'作品素材无效')
      if (kind === 'video' && ((!isDraft && assets.length !== 1) || (assets.length && (assets.length !== 1 || asset(assets[0]).type !== 'video')))) throw fail(400,'请选择一个视频')
      if (kind === 'note' && ((!isDraft && !assets.length) || assets.some(id => asset(id).type !== 'image'))) throw fail(400,'图文作品需要图片')
      if (kind === 'article' && (!description || assets.some(id => asset(id).type !== 'image'))) throw fail(400,'请填写文章正文，配图须为图片')
      if (cover && asset(cover)?.type !== 'image') throw fail(400,'封面必须为图片')
      const primaryCover = cover || covers['3:4'] || covers['4:3'] || covers['16:9'] || ''
      const tags = Array.isArray(body.tags) ? body.tags.map(t=>field(t,40)).filter(Boolean) : []
      if (tags.length > 10) throw fail(400,'最多 10 个话题')
      const overrides = {}
      for (const p of publisherPlatforms) {
        const value=body.overrides?.[p.id]
        if (value) overrides[p.id]={ title:field(value.title ?? '',p.titleLimit), description:field(value.description ?? '',20000) }
      }
      const id=req.params.id || randomUUID()
      if(req.params.id && !work(id))throw fail(404,'作品不存在')
      const bilibiliCategory=field(body.bilibiliCategory ?? '',100), bilibiliSource=field(body.bilibiliSource ?? '',1000)
      const data={kind,title,description,assets,cover:primaryCover,covers,tags,overrides,bilibiliCategory,bilibiliSource,bilibiliCopyright:body.bilibiliCopyright==='reprint'?'reprint':'original'}
      db.prepare('INSERT INTO publisher_works VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated=excluded.updated').run(id,JSON.stringify(data),Date.now())
      return work(id)
    }
    routes.post('/api/publisher/works',saveWork)
    routes.put('/api/publisher/works/:id',saveWork)
    routes.delete('/api/publisher/works/:id',req=>{
      if(db.prepare("SELECT id FROM publisher_jobs WHERE work_id=? AND status IN ('queued','running','waiting_user','submitting')").get(req.params.id))throw fail(409,'作品正在分发')
      return {deleted:db.prepare('DELETE FROM publisher_works WHERE id=?').run(req.params.id).changes}
    })
    routes.post('/api/publisher/works/:id/publish',async(req,reply)=>{
      const mode=req.body?.mode??'publish'
      if(!['publish','draft','fill'].includes(mode))throw fail(400,'分发操作无效')
      const st=await runtime.status()
      if(mode==='fill'){
        if(!(st.chromeFill?.ready??st.ready))throw fail(409,'未检测到本机 Chrome 或 Edge 浏览器，无法使用安全填表')
      }else if(!st.ready||installing.status==='running'){
        throw fail(409,'请先安装发布引擎')
      }
      const w=work(req.params.id), ids=req.body?.accounts
      if(!w)throw fail(404,'作品不存在')
      if(w.kind==='video'&&(w.assets.length!==1||asset(w.assets[0])?.type!=='video'))throw fail(400,'请先在作品编辑页上传或关联视频素材')
      if(w.kind==='note'&&(!w.assets.length||w.assets.some(id=>asset(id)?.type!=='image')))throw fail(400,'图文作品需要先添加至少一张图片')
      if(!Array.isArray(ids)||!ids.length||ids.length>10||new Set(ids).size!==ids.length)throw fail(400,'请选择 1–10 个账号')
      const selected=ids.map(account)
      for(const a of selected){
        if(!a)throw fail(400,'账号不存在')
        const p=publisherPlatforms.find(p=>p.id===a.platform)
        if(!p.kinds.includes(w.kind))throw fail(400,p.name+'不支持此作品类型')
        if(mode==='draft'&&!p.draftKinds?.includes(w.kind))throw fail(400,p.name+'暂不支持同步此作品到草稿箱')
        if(mode==='fill'&&!p.safeFillKinds?.includes(w.kind))throw fail(400,p.name+'暂不支持安全填表（目前支持抖音、微信视频号视频）')
        if(mode!=='fill'&&a.status!=='ready')throw fail(409,a.name+'需要先检查登录状态')
        const title=w.overrides?.[a.platform]?.title||w.title
        if([...title].length>p.titleLimit)throw fail(400,p.name+'标题最多 '+p.titleLimit+' 字，请设置平台标题')
        if(a.platform==='wechat'&&!w.cover)throw fail(400,'公众号文章需要封面')
        if(a.platform==='bilibili'){
          if(!w.tags.length)throw fail(400,'B站投稿至少填写一个话题')
          if(!w.bilibiliCategory?.includes('/'))throw fail(400,'请在平台设置中填写B站分区，例如：科技/计算机技术')
          if(w.bilibiliCopyright==='reprint'&&!w.bilibiliSource)throw fail(400,'B站转载作品需要填写来源')
        }
        if(db.prepare("SELECT id FROM publisher_jobs WHERE work_id=? AND account_id=? AND action='publish' AND status NOT IN ('failed','cancelled')").get(w.id,a.id))throw fail(409,a.name+'已有分发记录，请先在发布中心核对，避免重复发布')
      }
      const jobs=db.transaction(()=>selected.map(a=>enqueue(a,'publish',{...w,title:w.overrides?.[a.platform]?.title||w.title,description:w.overrides?.[a.platform]?.description||w.description,mode,...(mode==='fill'?{driver:'chrome'}:{})},w.id)))()
      void pump()
      return reply.code(202).send({jobs})
    })
    routes.post('/api/publisher/jobs/:id/cancel',req=>{
      const row=job(req.params.id)
      if(!row||!activeStates.includes(row.status))throw fail(409,'任务已结束')
      if(row.status==='queued')update(row.id,'cancelled','已取消')
      else if(!runtime.stop?.(row.id))throw fail(409,'进程已结束，请刷新查看结果')
      return {cancelled:true}
    })
    routes.post('/api/publisher/jobs/:id/resolve',req=>{
      const row=job(req.params.id)
      if(!row||!['unknown','submitted','filled'].includes(row.status))throw fail(409,'此任务不需要人工核对')
      const status=req.body?.status
      if(!['published','failed','draft'].includes(status) || (status==='draft' && JSON.parse(row.data).mode!=='draft'))throw fail(400,'请选择已发布或确认未发布')
      update(row.id,status,status==='published'?'用户已在平台确认发布':status==='draft'?'用户已在平台确认草稿保存':'用户已在平台确认未发布，可重新分发')
      return {resolved:true}
    })
  })
  return { pump }
}
