// 早期“转文字”“稿子转写”存笔记时，把 HTML 当成纯文字存进了 content，没有写 contentHtml，
// 笔记编辑器就把 <p>、<em> 这些标签原样显示出来。这里把这种笔记还原成：HTML 放进 contentHtml，content 存纯文字。
const HTML_ONLY = /^<p>[\s\S]*<\/p>$/
const decode = text => text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&')
const htmlToText = html => decode(html.replace(/<\/p>\s*<p>/g, '\n').replace(/<[^>]+>/g, '')).trim()
export function repairNote(note) {
  if (!note || note.contentHtml || typeof note.content !== 'string' || !HTML_ONLY.test(note.content)) return note
  return { ...note, contentHtml: note.content, content: htmlToText(note.content) }
}

export function registerNotes(app, db) {
  db.exec(`CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL, content TEXT NOT NULL, created INTEGER, data TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS notes_created ON notes(created DESC, id);
    CREATE INDEX IF NOT EXISTS notes_category_created ON notes(category, created DESC);
    CREATE TABLE IF NOT EXISTS note_imports (id TEXT PRIMARY KEY);`)
  const clean = n => {
    if (!n || typeof n.id !== 'string' || !n.id || typeof n.title !== 'string' || !n.title.trim()) throw Object.assign(Error('笔记数据无效'), { statusCode: 400 })
    const { updated, ...note } = n
    return repairNote({ ...note, title: n.title.trim(), category: String(n.category || '工作'), content: String(n.content || ''), created: Number.isFinite(n.created) ? n.created : null })
  }
  // 修复已经存进去的这类笔记（HTML 原文保留在 contentHtml 里，不丢内容）
  const broken = db.prepare("SELECT id,data FROM notes WHERE content LIKE '<p>%' AND json_extract(data,'$.contentHtml') IS NULL").all()
  if (broken.length) db.transaction(() => {
    for (const { id, data } of broken) {
      const fixed = repairNote(JSON.parse(data))
      if (fixed.contentHtml) db.prepare('UPDATE notes SET content=?, data=? WHERE id=?').run(fixed.content, JSON.stringify(fixed), id)
    }
  })()
  const insert = db.prepare('INSERT INTO notes VALUES (@id,@title,@category,@content,@created,@data)')
  const row = n => ({ ...n, data: JSON.stringify(n) })
  app.post('/api/notes/import', { bodyLimit: 64 * 1024 * 1024 }, req => {
    if (!Array.isArray(req.body)) throw Object.assign(Error('笔记数据无效'), { statusCode: 400 })
    const notes = req.body.map(clean)
    db.transaction(() => { for (const n of notes) {
      if (db.prepare('SELECT id FROM note_imports WHERE id=?').get(n.id)) continue
      if (!db.prepare('SELECT id FROM notes WHERE id=?').get(n.id)) insert.run(row(n))
      db.prepare('INSERT INTO note_imports VALUES (?)').run(n.id)
    } })()
    return { imported: true }
  })
  app.get('/api/notes', req => {
    const q = req.query, args = [], where = []
    if (q.category) { where.push('category=?'); args.push(q.category) }
    if (q.query) { where.push('instr(lower(title || char(32) || content),lower(?))>0'); args.push(q.query) }
    if (q.start) { where.push('created>=?'); args.push(Number(q.start)) }
    if (q.end) { where.push('created<?'); args.push(Number(q.end)) }
    const filter = where.length ? ' WHERE ' + where.join(' AND ') : ''
    const size = Math.max(1, Math.min(50, Number(q.size) || 10))
    const total = db.prepare('SELECT count(*) AS n FROM notes' + filter).get(...args).n
    const page = Math.max(1, Math.min(Math.ceil(total / size) || 1, Math.floor(Number(q.page) || 1)))
    const select = q.full === '1' ? 'data' : `id,title,category,substr(content,1,240) AS content,created,json_extract(data,'$.cover') AS cover,json_extract(data,'$.pinned') AS pinned`
    const items = db.prepare(`SELECT ${select} FROM notes${filter} ORDER BY created DESC,id LIMIT ? OFFSET ?`).all(...args, size, (page - 1) * size).map(n => q.full === '1' ? JSON.parse(n.data) : { ...n, pinned: !!n.pinned, coverImage: '/api/notes/' + encodeURIComponent(n.id) + '/cover' })
    return { items, total, page, count: db.prepare('SELECT count(*) AS n FROM notes').get().n, categories: db.prepare('SELECT DISTINCT category FROM notes ORDER BY category').all().map(n => n.category) }
  })
  // 日历用：某段时间里写的笔记（只要标题和时间）
  app.get('/api/notes/days', (req, reply) => {
    const start = Number(req.query.start), end = Number(req.query.end)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 100 * 86400000) return reply.code(400).send({ error: '日期范围无效' })
    return db.prepare('SELECT id,title,category,created FROM notes WHERE created>=? AND created<? ORDER BY created LIMIT 1000').all(start, end)
  })
  app.get('/api/notes/:id/cover', (req, reply) => {
    const data = db.prepare("SELECT json_extract(data,'$.coverImage') AS image,json_extract(data,'$.cover') AS cover FROM notes WHERE id=?").get(req.params.id)
    const match = data?.image?.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/s)
    if (match) return reply.header('Cache-Control', 'no-cache').type(match[1]).send(Buffer.from(match[2], 'base64'))
    return reply.redirect('/notes/' + (['mountains','cat','interior','ocean','mountain','city'].includes(data?.cover) ? data.cover : 'mountains') + '.png')
  })
  app.get('/api/notes/:id', (req, reply) => {
    const note = db.prepare('SELECT data FROM notes WHERE id=?').get(req.params.id)
    return note ? JSON.parse(note.data) : reply.code(404).send({ error: '笔记不存在' })
  })
  app.put('/api/notes/:id', { bodyLimit: 64 * 1024 * 1024 }, req => {
    const previous = db.prepare('SELECT created FROM notes WHERE id=?').get(req.params.id)
    const note = clean({ ...req.body, id: req.params.id, created: previous ? previous.created : Date.now() })
    db.prepare('INSERT INTO notes VALUES (@id,@title,@category,@content,@created,@data) ON CONFLICT(id) DO UPDATE SET title=excluded.title,category=excluded.category,content=excluded.content,data=excluded.data').run(row(note))
    return { saved: true }
  })
  app.delete('/api/notes/:id', req => ({ deleted: db.prepare('DELETE FROM notes WHERE id=?').run(req.params.id).changes }))
}
