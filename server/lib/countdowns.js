import { randomUUID } from 'node:crypto'

// 倒数日 / 纪念日。
//   GET /api/countdowns   POST /api/countdowns   PUT /api/countdowns/:id   DELETE /api/countdowns/:id
const DAY = /^\d{4}-\d{2}-\d{2}$/
const REPEATS = ['none', 'yearly', 'monthly']
const fail = message => Object.assign(Error(message), { statusCode: 400 })

export function cleanCountdown(body) {
  const title = typeof body?.title === 'string' ? body.title.trim() : ''
  if (!title || title.length > 40) throw fail('请填写 40 字以内的名称')
  if (!DAY.test(body.date || '') || Number.isNaN(new Date(body.date + 'T00:00:00').getTime())) throw fail('请选择日期')
  const repeat = body.repeat || 'none'
  if (!REPEATS.includes(repeat)) throw fail('重复方式无效')
  return { title, date: body.date, repeat, pinned: body.pinned === true, remind: body.remind !== false }
}

export function registerCountdowns(app, db) {
  db.exec('CREATE TABLE IF NOT EXISTS countdowns (id TEXT PRIMARY KEY, data TEXT NOT NULL, created INTEGER NOT NULL)')
  const all = () => db.prepare('SELECT id, data, created FROM countdowns ORDER BY created').all().map(r => ({ id: r.id, ...JSON.parse(r.data), createdAt: r.created }))
  const handle = fn => (req, reply) => { try { return fn(req, reply) } catch (error) { return reply.code(error.statusCode || 500).send({ error: error.message }) } }
  app.get('/api/countdowns', all)
  app.post('/api/countdowns', handle((req, reply) => {
    const item = cleanCountdown(req.body), id = randomUUID(), created = Date.now()
    db.prepare('INSERT INTO countdowns VALUES (?,?,?)').run(id, JSON.stringify(item), created)
    return reply.code(201).send({ id, ...item, createdAt: created })
  }))
  app.put('/api/countdowns/:id', handle((req, reply) => {
    const item = cleanCountdown(req.body)
    if (!db.prepare('UPDATE countdowns SET data=? WHERE id=?').run(JSON.stringify(item), req.params.id).changes) return reply.code(404).send({ error: '倒数日不存在' })
    return { id: req.params.id, ...item }
  }))
  app.delete('/api/countdowns/:id', req => ({ deleted: db.prepare('DELETE FROM countdowns WHERE id=?').run(req.params.id).changes }))
}
