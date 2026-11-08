import { randomUUID } from 'node:crypto'

// 个人效率小工具的数据：专注记录、习惯打卡、常用短语、壁纸。
//   专注   GET /api/focus?since=  POST /api/focus  DELETE /api/focus/:id
//   习惯   GET /api/habits?from=  POST /api/habits  PUT /api/habits/:id  DELETE /api/habits/:id  PUT /api/habits/:id/checks/:day
//   短语   GET /api/snippets  POST /api/snippets  PUT /api/snippets/:id  DELETE /api/snippets/:id  POST /api/snippets/:id/use
//   壁纸   GET /api/wallpaper  PUT /api/wallpaper（图片原始字节）  DELETE /api/wallpaper  GET /api/wallpaper/bing

const DAY = /^\d{4}-\d{2}-\d{2}$/
const fail = (code, message) => Object.assign(Error(message), { statusCode: code })
const text = (value, max, label) => {
  const s = typeof value === 'string' ? value.trim() : ''
  if (!s || s.length > max) throw fail(400, `请填写 ${max} 字以内的${label}`)
  return s
}
const WALLPAPER_TYPES = { 'image/jpeg': 1, 'image/png': 1, 'image/webp': 1, 'image/avif': 1 }
const MAX_WALLPAPER = 8 * 1024 * 1024

export function cleanHabit(body) {
  const title = text(body?.title, 20, '习惯名称')
  const emoji = typeof body.emoji === 'string' ? [...body.emoji.trim()].slice(0, 2).join('') : ''
  const days = Array.isArray(body.days) ? [...new Set(body.days.map(Number))].filter(d => Number.isInteger(d) && d >= 0 && d <= 6).sort() : [0, 1, 2, 3, 4, 5, 6]
  if (!days.length) throw fail(400, '至少选择一天')
  return { title, emoji, days }
}

export function registerPersonal(app, db, settings) {
  db.exec(`CREATE TABLE IF NOT EXISTS focus_sessions (id TEXT PRIMARY KEY, started INTEGER NOT NULL, ended INTEGER NOT NULL, minutes INTEGER NOT NULL, task_id TEXT, title TEXT NOT NULL DEFAULT '');
    CREATE INDEX IF NOT EXISTS focus_started ON focus_sessions(started);
    CREATE TABLE IF NOT EXISTS habits (id TEXT PRIMARY KEY, data TEXT NOT NULL, position INTEGER NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS habit_checks (habit_id TEXT NOT NULL, day TEXT NOT NULL, PRIMARY KEY (habit_id, day));
    CREATE TABLE IF NOT EXISTS snippets (id TEXT PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL, position INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0);`)

  app.register(async routes => {
    routes.setErrorHandler((error, req, reply) => reply.code(error.statusCode || 500).send({ error: error.statusCode ? error.message : '操作失败，请重试' }))
    routes.addContentTypeParser(Object.keys(WALLPAPER_TYPES), { parseAs: 'buffer', bodyLimit: MAX_WALLPAPER }, (req, body, done) => done(null, body))

    /* 专注 */
    routes.get('/api/focus', req => {
      const since = Number(req.query.since) || Date.now() - 30 * 86400000
      return db.prepare('SELECT id, started, ended, minutes, task_id AS taskId, title FROM focus_sessions WHERE started>=? ORDER BY started DESC LIMIT 2000').all(since)
    })
    routes.post('/api/focus', (req, reply) => {
      const { started, ended, minutes, taskId = null, title = '' } = req.body || {}
      if (!Number.isFinite(started) || !Number.isFinite(ended) || ended <= started || ended > Date.now() + 60000) throw fail(400, '专注时间无效')
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 240) throw fail(400, '专注时长无效')
      const row = { id: randomUUID(), started, ended, minutes, taskId: typeof taskId === 'string' ? taskId.slice(0, 64) : null, title: String(title || '').slice(0, 200) }
      db.prepare('INSERT INTO focus_sessions VALUES (@id,@started,@ended,@minutes,@taskId,@title)').run(row)
      return reply.code(201).send(row)
    })
    routes.delete('/api/focus/:id', req => ({ deleted: db.prepare('DELETE FROM focus_sessions WHERE id=?').run(req.params.id).changes }))

    /* 习惯 */
    const habit = id => db.prepare('SELECT id FROM habits WHERE id=?').get(id)
    routes.get('/api/habits', req => {
      const from = DAY.test(req.query.from || '') ? req.query.from : '0000-00-00'
      return {
        habits: db.prepare('SELECT id, data, created FROM habits ORDER BY position, created').all().map(r => ({ id: r.id, ...JSON.parse(r.data), createdAt: r.created })),
        checks: db.prepare('SELECT habit_id AS habitId, day FROM habit_checks WHERE day>=? ORDER BY day').all(from),
      }
    })
    routes.post('/api/habits', (req, reply) => {
      const data = cleanHabit(req.body), id = randomUUID(), created = Date.now()
      db.prepare('INSERT INTO habits VALUES (?,?,(SELECT coalesce(max(position),-1)+1 FROM habits),?)').run(id, JSON.stringify(data), created)
      return reply.code(201).send({ id, ...data, createdAt: created })
    })
    routes.put('/api/habits/:id', req => {
      const data = cleanHabit(req.body)
      if (!db.prepare('UPDATE habits SET data=? WHERE id=?').run(JSON.stringify(data), req.params.id).changes) throw fail(404, '习惯不存在')
      return { id: req.params.id, ...data }
    })
    routes.delete('/api/habits/:id', req => {
      db.transaction(() => { db.prepare('DELETE FROM habit_checks WHERE habit_id=?').run(req.params.id); db.prepare('DELETE FROM habits WHERE id=?').run(req.params.id) })()
      return { deleted: true }
    })
    routes.put('/api/habits/:id/checks/:day', req => {
      if (!habit(req.params.id)) throw fail(404, '习惯不存在')
      if (!DAY.test(req.params.day)) throw fail(400, '日期无效')
      if (req.body?.done === false) db.prepare('DELETE FROM habit_checks WHERE habit_id=? AND day=?').run(req.params.id, req.params.day)
      else db.prepare('INSERT OR IGNORE INTO habit_checks VALUES (?,?)').run(req.params.id, req.params.day)
      return { done: req.body?.done !== false }
    })

    /* 常用短语 */
    const cleanSnippet = body => ({ title: text(body?.title, 30, '标题'), content: text(body?.content, 5000, '内容') })
    routes.get('/api/snippets', () => db.prepare('SELECT id, title, content, uses FROM snippets ORDER BY position, rowid').all())
    routes.post('/api/snippets', (req, reply) => {
      const s = cleanSnippet(req.body), id = randomUUID()
      db.prepare('INSERT INTO snippets (id,title,content,position) VALUES (?,?,?,(SELECT coalesce(max(position),-1)+1 FROM snippets))').run(id, s.title, s.content)
      return reply.code(201).send({ id, ...s, uses: 0 })
    })
    routes.put('/api/snippets/:id', req => {
      const s = cleanSnippet(req.body)
      if (!db.prepare('UPDATE snippets SET title=?, content=? WHERE id=?').run(s.title, s.content, req.params.id).changes) throw fail(404, '短语不存在')
      return { id: req.params.id, ...s }
    })
    routes.delete('/api/snippets/:id', req => ({ deleted: db.prepare('DELETE FROM snippets WHERE id=?').run(req.params.id).changes }))
    routes.post('/api/snippets/:id/use', req => ({ used: db.prepare('UPDATE snippets SET uses=uses+1 WHERE id=?').run(req.params.id).changes }))

    /* 壁纸：存进数据库，这样会跟着备份走 */
    routes.get('/api/wallpaper', (req, reply) => {
      const w = settings.get('wallpaper')
      if (!w) return reply.code(404).send({ error: '没有设置壁纸' })
      return reply.header('Cache-Control', 'no-cache').type(w.type).send(Buffer.from(w.data, 'base64'))
    })
    routes.put('/api/wallpaper', req => {
      const type = String(req.headers['content-type'] || '').split(';')[0]
      if (!WALLPAPER_TYPES[type] || !Buffer.isBuffer(req.body) || !req.body.length) throw fail(400, '请选择 8MB 以内的 JPG、PNG、WebP 或 AVIF 图片')
      settings.set('wallpaper', { type, data: req.body.toString('base64'), updated: Date.now() })
      return { saved: true }
    })
    routes.delete('/api/wallpaper', () => { db.prepare("DELETE FROM app_settings WHERE key='wallpaper'").run(); return { deleted: true } })
    let bing = null
    routes.get('/api/wallpaper/bing', async () => {
      if (bing && Date.now() - bing.at < 3 * 3600000) return bing.data
      const response = await fetch('https://www.bing.com/HPImageArchive.aspx?format=js&idx=0&n=1&mkt=zh-CN', { signal: AbortSignal.timeout(10000) }).catch(() => null)
      const image = response?.ok ? (await response.json().catch(() => null))?.images?.[0] : null
      if (!image?.url) throw fail(502, '必应每日一图暂时无法获取')
      const data = { url: 'https://www.bing.com' + image.url.replace(/&rf=[^&]*/, ''), title: image.title || '', copyright: image.copyright || '' }
      bing = { at: Date.now(), data }
      return data
    })
  })
}
