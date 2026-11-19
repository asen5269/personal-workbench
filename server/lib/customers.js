import { randomUUID } from 'node:crypto'
import { badRequest as invalid } from './http-error.js'

export const customerCipher = /^enc:v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/
const field = (value, limit) => {
  if (typeof value !== 'string') return ''
  const result = value.trim()
  if (result.length > limit) throw invalid('字段内容太长')
  return result
}
const contacts = (value, clean) => {
  if (!Array.isArray(value) || value.length > 5) throw invalid('每种联系方式最多填写 5 项')
  return value.map(clean).filter(Boolean)
}
const phoneKey = value => value.replace(/[\s()-]/g, '').replace(/^(?:\+86|0086)(?=1\d{10}$)/, '')
const wechatKey = value => value.toLowerCase()

export function registerCustomers(app, db, settings) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY, data TEXT NOT NULL, identity TEXT NOT NULL DEFAULT '',
      updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS customer_tags (
      id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE
    );
  `)
  const list = db.prepare('SELECT * FROM customers ORDER BY updated DESC, id')
  const get = db.prepare('SELECT * FROM customers WHERE id = ?')
  const tags = db.prepare('SELECT * FROM customer_tags ORDER BY name')
  const publicRow = row => {
    const { wechats, ...data } = JSON.parse(row.data)
    return { id: row.id, ...data, wechats: wechats.map(({ account, qr }) => ({ account, hasQr: !!qr })), updated: row.updated }
  }

  app.get('/api/customers', () => ({ customers: list.all().map(publicRow), tags: tags.all() }))
  app.get('/api/customer-identities', () => db.prepare("SELECT id, identity FROM customers WHERE identity <> ''").all())
  app.get('/api/customers/:id', (req, reply) => {
    const row = get.get(req.params.id)
    if (!row) return reply.code(404).send({ error: '客户档案不存在' })
    return { id: row.id, ...JSON.parse(row.data), updated: row.updated, identity: row.identity }
  })

  function save(req, reply) {
    try {
      const body = req.body || {}
      const old = req.params.id ? get.get(req.params.id) : null
      if (req.params.id && !old) return reply.code(404).send({ error: '客户档案不存在' })
      const name = field(body.name, 100)
      const phones = contacts(body.phones, value => field(value, 40))
      const wechats = contacts(body.wechats, item => {
        const account = field(item?.account, 100)
        const qr = field(item?.qr, 720_000)
        if (qr && !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(qr)) throw invalid('二维码图片格式无效')
        return account || qr ? { account, qr } : null
      })
      if (!name && !phones.length && !wechats.some(item => item.account)) throw invalid('请填写姓名、手机号或微信号')
      const tagIds = [...new Set(Array.isArray(body.tagIds) ? body.tagIds : [])]
      const known = new Set(tags.all().map(tag => tag.id))
      if (tagIds.length > 30 || tagIds.some(id => !known.has(id))) throw invalid('标签已变动，请刷新列表后重试')
      const identity = body.identity === undefined ? old?.identity || '' : field(body.identity, 300)
      if (body.identity !== undefined && (identity || old?.identity)) {
        const vault = settings.get('vault')
        if (!vault || (identity && !customerCipher.test(identity))) throw invalid('请先设置并解锁主密码，再保存身份证号')
        if (body.vaultCheck !== vault.check) return reply.code(409).send({ error: '主密码已变更，请重新解锁后保存' })
      }
      const phoneKeys = new Set(phones.map(phoneKey).filter(Boolean))
      const wechatKeys = new Set(wechats.map(item => wechatKey(item.account)).filter(Boolean))
      if (!body.allowDuplicate && (phoneKeys.size || wechatKeys.size)) {
        const duplicates = []
        for (const row of list.iterate()) {
          if (row.id === old?.id) continue
          const existing = publicRow(row)
          if (existing.phones.some(phone => phoneKeys.has(phoneKey(phone))) ||
              existing.wechats.some(item => wechatKeys.has(wechatKey(item.account)))) {
            duplicates.push({ id: row.id, name: existing.name || existing.phones[0] || existing.wechats.find(item => item.account)?.account })
            if (duplicates.length === 5) break
          }
        }
        if (duplicates.length) return reply.code(409).send({ error: '已有客户使用相同的手机号或微信号', duplicates })
      }
      const data = JSON.stringify({ name, phones, wechats, tagIds, source: field(body.source, 60),
        sourceDetail: field(body.sourceDetail, 200), notes: field(body.notes, 5000) })
      const id = old?.id || randomUUID()
      db.prepare(`INSERT INTO customers (id, data, identity, updated) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET data = excluded.data, identity = excluded.identity, updated = excluded.updated`)
        .run(id, data, identity, Date.now())
      return { id }
    } catch (error) {
      if (error.statusCode === 400) return reply.code(400).send({ error: error.message })
      throw error
    }
  }

  const limit = { bodyLimit: 4 * 1024 * 1024 }
  app.post('/api/customers', limit, save)
  app.put('/api/customers/:id', limit, save)
  app.delete('/api/customers/:id', req => ({ deleted: db.prepare('DELETE FROM customers WHERE id = ?').run(req.params.id).changes }))

  function saveTag(req, reply) {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
    if (!name || name.length > 40) return reply.code(400).send({ error: '标签名称须为 1 至 40 个字符' })
    const id = req.params.id
    const existing = db.prepare('SELECT id FROM customer_tags WHERE name = ?').get(name)
    if (existing) {
      if (!id || id === existing.id) return { id: existing.id, name }
      return reply.code(409).send({ error: '已有同名标签' })
    }
    if (id) {
      if (!db.prepare('UPDATE customer_tags SET name = ? WHERE id = ?').run(name, id).changes) {
        return reply.code(404).send({ error: '标签不存在' })
      }
      return { id, name }
    }
    const newId = randomUUID()
    db.prepare('INSERT INTO customer_tags VALUES (?, ?)').run(newId, name)
    return { id: newId, name }
  }
  app.post('/api/customer-tags', saveTag)
  app.put('/api/customer-tags/:id', saveTag)
}
