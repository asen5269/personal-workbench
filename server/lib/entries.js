import { customerCipher } from './customers.js'
import { badRequest as fail } from './http-error.js'
// 信息管理：完全自定义的账号密码记录。
//   一条记录 = 名称 + 任意多个字段（自己起名，分文本 / 密码 / 网址）+ 标签 + 收藏 + 富文本备注，
//   到期日和费用是可选的，填了才会进续费提醒、日历和支出统计。
//   密码字段可以用主密码在浏览器里加密，服务端只保存密文，格式为 enc:v1:<iv>:<密文>。
//   设置主密码后，服务端拒绝再写入明文密码。
//
//   GET    /api/entries         全部记录
//   POST   /api/entries         新建
//   PUT    /api/entries/:id     修改
//   DELETE /api/entries/:id     删除
//   GET    /api/vault           主密码的盐与校验串（未设置时为 null）
//   PUT    /api/vault           设置或更换主密码：{ vault, entries: [{ id, secrets: { 字段id: 密文 } }] } 一次写入

import { KIND_IDS, LIMITS, cleanTag, secretFields, upgradeLegacy } from '../../src/utils/record-fields.js'

export const CYCLES = ['month', 'quarter', 'half', 'year', 'once']
export const CURRENCIES = ['CNY', 'USD', 'HKD', 'EUR', 'GBP', 'JPY']
const SEALED = /^enc:v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/
const DAY = /^\d{4}-\d{2}-\d{2}$/
const FIELD_ID = /^[A-Za-z0-9_-]{1,16}$/

export function cleanEntry(body, { sealed }) {
  const input = body && typeof body === 'object' ? body : {}
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, LIMITS.name) : ''
  if (!name) throw fail('请填写名称')
  const data = { name }

  if (input.fields !== undefined && !Array.isArray(input.fields)) throw fail('字段格式无效')
  const fields = input.fields || []
  if (fields.length > LIMITS.fields) throw fail(`字段最多 ${LIMITS.fields} 个`)
  const ids = new Set()
  data.fields = fields.map(raw => {
    if (!raw || typeof raw !== 'object' || !FIELD_ID.test(raw.id) || ids.has(raw.id)) throw fail('字段格式无效')
    ids.add(raw.id)
    if (!KIND_IDS.includes(raw.kind)) throw fail('字段类型无效')
    if (raw.value !== undefined && raw.value !== null && typeof raw.value !== 'string') throw fail('字段内容无效')
    const value = raw.value || ''
    if (value.length > LIMITS.value) throw fail('字段内容太长')
    const label = String(raw.label ?? '').trim().slice(0, LIMITS.label) || '未命名字段'
    if (raw.kind === 'secret' && sealed && value && !SEALED.test(value)) throw fail('已开启密码加密，请先解锁再保存密码')
    if (raw.kind !== 'secret' && SEALED.test(value)) throw fail(`「${label}」不是密码字段，不能保存密文`)
    return { id: raw.id, label, kind: raw.kind, value, ...(raw.multiline ? { multiline: true } : {}) }
  })

  if (input.tags !== undefined && !Array.isArray(input.tags)) throw fail('标签格式无效')
  data.tags = [...new Set((input.tags || []).map(cleanTag).filter(Boolean))]
  if (data.tags.length > LIMITS.tags) throw fail(`标签最多 ${LIMITS.tags} 个`)
  if (input.favorite) data.favorite = true

  if (input.notes !== undefined && input.notes !== null) {
    if (typeof input.notes !== 'string') throw fail('备注格式无效')
    if (input.notes.length > LIMITS.notes) throw fail('备注太大了（图片过多），请删掉一些图片')
    if (input.notes) data.notes = input.notes
  }
  if (input.renewal) {
    if (!DAY.test(input.renewal)) throw fail('到期日期格式无效')
    data.renewal = input.renewal
  }
  if (input.price !== undefined && input.price !== null && input.price !== '') {
    const price = Number(input.price)
    if (!Number.isFinite(price) || price < 0 || price > 1e9) throw fail('费用无效')
    if (input.cycle && !CYCLES.includes(input.cycle)) throw fail('计费周期无效')
    if (input.currency && !CURRENCIES.includes(input.currency)) throw fail('币种无效')
    Object.assign(data, { price, cycle: input.cycle || 'month', currency: input.currency || 'CNY' })
  }
  return data
}

/** 把旧格式（账号订阅 / 服务器 / 域名的固定字段）的记录转成自由字段；启动时和恢复备份后调用 */
export function upgradeEntries(db) {
  db.exec('CREATE TABLE IF NOT EXISTS entries (id INTEGER PRIMARY KEY, type TEXT NOT NULL, data TEXT NOT NULL)')
  const update = db.prepare("UPDATE entries SET type='item', data=? WHERE id=?")
  db.transaction(() => {
    for (const row of db.prepare('SELECT * FROM entries').all()) {
      const next = upgradeLegacy(row.type, JSON.parse(row.data))
      if (next) update.run(JSON.stringify(next), row.id)
    }
  })()
  // 上一版做过的「类型」表，已经不用了
  db.exec('DROP TABLE IF EXISTS record_types')
}

const validVault = v => v && typeof v === 'object' && v.v === 1 && typeof v.salt === 'string' && Number.isInteger(v.iterations) && v.iterations >= 100000 && SEALED.test(v.check || '')

export function registerEntries(app, db, settings) {
  upgradeEntries(db)
  const sealed = () => !!settings.get('vault')
  const row = x => ({ id: x.id, ...JSON.parse(x.data) })
  const bad = (reply, error) => reply.code(error.statusCode || 500).send({ error: error.message })
  const limit = { bodyLimit: 16 * 1024 * 1024 }

  app.get('/api/entries', () => db.prepare('SELECT * FROM entries ORDER BY id DESC').all().map(row))
  app.post('/api/entries', limit, (req, reply) => {
    let data
    try { data = cleanEntry(req.body, { sealed: sealed() }) } catch (error) { return bad(reply, error) }
    const now = Date.now()
    const result = db.prepare("INSERT INTO entries (type,data) VALUES ('item',?)").run(JSON.stringify({ ...data, created: now, updated: now }))
    return { id: Number(result.lastInsertRowid) }
  })
  app.put('/api/entries/:id', limit, (req, reply) => {
    let data
    try { data = cleanEntry(req.body, { sealed: sealed() }) } catch (error) { return bad(reply, error) }
    const old = db.prepare('SELECT data FROM entries WHERE id=?').get(req.params.id)
    if (!old) return reply.code(404).send({ error: '记录不存在' })
    const { created } = JSON.parse(old.data)
    db.prepare('UPDATE entries SET data=? WHERE id=?').run(JSON.stringify({ ...data, ...(created ? { created } : {}), updated: Date.now() }), req.params.id)
    return { updated: 1 }
  })
  // 只切换收藏，不改更新时间
  app.put('/api/entries/:id/favorite', (req, reply) => {
    const old = db.prepare('SELECT data FROM entries WHERE id=?').get(req.params.id)
    if (!old) return reply.code(404).send({ error: '记录不存在' })
    const data = JSON.parse(old.data)
    if (req.body?.favorite) data.favorite = true
    else delete data.favorite
    db.prepare('UPDATE entries SET data=? WHERE id=?').run(JSON.stringify(data), req.params.id)
    return { favorite: !!data.favorite }
  })
  app.delete('/api/entries/:id', req => ({ deleted: db.prepare('DELETE FROM entries WHERE id=?').run(req.params.id).changes }))

  app.get('/api/vault', () => ({ vault: settings.get('vault') }))
  app.put('/api/vault', (req, reply) => {
    const { vault, entries, customerIdentities = [], previousCheck } = req.body || {}
    if (previousCheck !== undefined && previousCheck !== (settings.get('vault')?.check ?? null)) {
      return reply.code(409).send({ error: '主密码已变更，请重新打开设置' })
    }
    const hasCustomers = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'customers' AND type = 'table'").get()
    const identities = hasCustomers ? db.prepare("SELECT id, identity FROM customers WHERE identity <> ''").all() : []
    const incoming = new Map(Array.isArray(customerIdentities) ? customerIdentities.map(item => [item?.id, item]) : [])
    if (incoming.size !== identities.length || identities.some(({ id, identity }) => {
      const update = incoming.get(id)
      return update?.previous !== identity || typeof update?.identity !== 'string' || !customerCipher.test(update.identity)
    })) return reply.code(409).send({ error: '客户身份证号已变动，请重试' })
    if (!validVault(vault) || !Array.isArray(entries)) return reply.code(400).send({ error: '加密数据无效' })
    const all = new Map(db.prepare('SELECT * FROM entries').all().map(x => [x.id, row(x)]))
    const updates = new Map()
    for (const { id, secrets } of entries) {
      const entry = all.get(Number(id))
      if (!entry || !secrets || typeof secrets !== 'object') return reply.code(400).send({ error: '加密数据无效' })
      const allowed = new Set(secretFields(entry).map(f => f.id))
      for (const [fieldId, value] of Object.entries(secrets)) if (!allowed.has(fieldId) || (value && !SEALED.test(value))) return reply.code(400).send({ error: '加密数据无效' })
      updates.set(entry.id, { ...entry, fields: entry.fields.map(f => (Object.hasOwn(secrets, f.id) ? { ...f, value: secrets[f.id] } : f)) })
    }
    // 写入后所有密码都必须是密文，否则说明前端漏加密了某一条
    for (const entry of all.values()) {
      const next = updates.get(entry.id) || entry
      if (secretFields(next).some(f => f.value && !SEALED.test(f.value))) return reply.code(400).send({ error: `「${entry.name}」的密码没有加密，请重试` })
    }
    const save = db.prepare('UPDATE entries SET data=? WHERE id=?')
    db.transaction(() => {
      for (const { id, ...data } of updates.values()) save.run(JSON.stringify(data), id)
      if (identities.length) {
        const saveIdentity = db.prepare('UPDATE customers SET identity = ? WHERE id = ?')
        for (const { id } of identities) saveIdentity.run(incoming.get(id).identity, id)
      }
      settings.set('vault', vault)
    })()
    return { saved: updates.size }
  })
}
