import { mkdir, readdir, stat, unlink, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate'
import { httpError as fail } from './http-error.js'

// 数据备份与恢复。
//   备份文件是一个 zip：manifest.json（来源、时间、各表行数）+ workbench.db（数据库快照）。
//   浏览器里的偏好（主题、名称 Logo、天气城市、总览布局等）由前端同步到 app_settings 表，随数据库一起备份。
//   资料库的文件本体与书架里的电子书不在备份里（前者在磁盘文件夹，后者在浏览器 IndexedDB）。
//
//   GET    /api/backup                 备份列表与备份目录
//   POST   /api/backup                 立即备份一份到备份目录
//   GET    /api/backup/export          下载一份新的备份
//   GET    /api/backup/files/:name     下载备份目录里的某个备份
//   DELETE /api/backup/files/:name     删除备份目录里的某个备份
//   POST   /api/backup/restore         上传备份文件（zip 或 .db）恢复
//   POST   /api/backup/restore/:name   用备份目录里的某个备份恢复
//   GET    /api/settings/client        浏览器偏好
//   PUT    /api/settings/client        保存浏览器偏好

const NAME = /^workbench-(auto|manual|before-restore)-\d{8}-\d{6}\.zip$/
const KEEP = { auto: 14, manual: Infinity, 'before-restore': 5 }
// 资料库和发布工作区的记录必须与本机素材、会话和任务一致，恢复时保留当前的，避免重放投稿
const SKIP_RESTORE = new Set(['library_items', 'publisher_assets', 'publisher_works', 'publisher_accounts', 'publisher_jobs', 'gen_images', 'gen_videos'])
// 至少要有其中一张表才认为是工作台的数据库
const KNOWN = ['entries', 'notes', 'tasks', 'bookmarks']
const pad = n => String(n).padStart(2, '0')
const stamp = d => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
const dayOf = time => { const d = new Date(time); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }

export function registerSettings(db) {
  db.exec('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  return {
    get(key) { const row = db.prepare('SELECT value FROM app_settings WHERE key=?').get(key); try { return row ? JSON.parse(row.value) : null } catch { return null } },
    set(key, value) { db.prepare('INSERT INTO app_settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value)) },
  }
}

export function registerBackup(app, db, { directory, settings = registerSettings(db), afterRestore = () => {}, auto = true } = {}) {
  const tables = (schema = 'main') => db.prepare(`SELECT name FROM ${schema}.sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`).all().map(r => r.name)
  const columns = (schema, table) => db.prepare(`PRAGMA ${schema}.table_info("${table.replaceAll('"', '""')}")`).all().map(c => c.name)
  const quote = name => `"${name.replaceAll('"', '""')}"`

  async function snapshot(kind) {
    await mkdir(directory, { recursive: true })
    const temp = join(directory, `.snapshot-${randomUUID()}.db`)
    try {
      await db.backup(temp)
      const created = Date.now()
      const counts = Object.fromEntries(tables().map(t => [t, db.prepare(`SELECT count(*) AS n FROM ${quote(t)}`).get().n]))
      const manifest = { app: 'personal-workbench', format: 1, kind, created, tables: counts }
      const zip = zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest, null, 2)), 'workbench.db': await readFile(temp) }, { level: 6 })
      return { zip, manifest, name: `workbench-${kind}-${stamp(new Date(created))}.zip` }
    } finally { await rm(temp, { force: true }) }
  }

  async function list() {
    await mkdir(directory, { recursive: true })
    const names = (await readdir(directory)).filter(name => NAME.test(name))
    const items = await Promise.all(names.map(async name => {
      const info = await stat(join(directory, name))
      const [, kind, date, time] = name.match(/^workbench-(.+)-(\d{8})-(\d{6})\.zip$/)
      const created = new Date(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6), +time.slice(0, 2), +time.slice(2, 4), +time.slice(4)).getTime()
      return { name, kind, size: info.size, created }
    }))
    return items.sort((a, b) => b.created - a.created || b.name.localeCompare(a.name))
  }

  async function prune() {
    const seen = {}
    for (const item of await list()) {
      seen[item.kind] = (seen[item.kind] || 0) + 1
      if (seen[item.kind] > KEEP[item.kind]) await unlink(join(directory, item.name)).catch(() => {})
    }
  }

  let writing = Promise.resolve()
  function save(kind) {
    const job = writing.catch(() => {}).then(async () => {
      const { zip, name } = await snapshot(kind)
      await writeFile(join(directory, name), zip)
      await prune()
      return (await list()).find(item => item.name === name)
    })
    writing = job
    return job
  }

  async function autoBackup() {
    const today = dayOf(Date.now())
    if (!(await list()).some(item => item.kind === 'auto' && dayOf(item.created) === today)) await save('auto')
  }

  function extract(buffer) {
    const bytes = new Uint8Array(buffer)
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
      let files
      try { files = unzipSync(bytes) } catch { throw fail(400, '备份文件无法解压，可能已损坏') }
      let manifest
      try { manifest = JSON.parse(strFromU8(files['manifest.json'])) } catch { throw fail(400, '这不是工作台的备份文件') }
      if (manifest?.app !== 'personal-workbench' || !files['workbench.db']) throw fail(400, '这不是工作台的备份文件')
      return files['workbench.db']
    }
    if (Buffer.from(bytes.subarray(0, 16)).toString('latin1') === 'SQLite format 3\0') return bytes
    throw fail(400, '请选择工作台导出的 .zip 备份或 workbench.db 文件')
  }

  async function restore(buffer) {
    const data = extract(buffer)
    await mkdir(directory, { recursive: true })
    const temp = join(directory, `.restore-${randomUUID()}.db`)
    await writeFile(temp, data)
    try {
      const check = new Database(temp, { readonly: true, fileMustExist: true })
      try {
        if (check.pragma('integrity_check', { simple: true }) !== 'ok') throw fail(400, '备份里的数据库已损坏')
        const names = check.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name)
        if (!KNOWN.some(name => names.includes(name))) throw fail(400, '这个数据库不是工作台的数据')
      } catch (error) { throw error.statusCode ? error : fail(400, '备份里的数据库无法读取') }
      finally { check.close() }

      await save('before-restore') // 恢复前先把当前数据存一份，恢复错了还能回去
      const counts = {}
      db.prepare('ATTACH DATABASE ? AS restore_src').run(temp)
      try {
        const current = new Set(tables())
        const incoming = new Set(tables('restore_src'))
        db.transaction(() => {
          // 旧备份里的主密码无法解锁后来添加的客户档案。
          if (incoming.has('app_settings') && !incoming.has('customers') && current.has('customers')) {
            db.exec('DELETE FROM customers; DELETE FROM customer_tags')
          }
          for (const table of incoming) {
            if (SKIP_RESTORE.has(table) || !current.has(table)) continue
            const source = new Set(columns('restore_src', table))
            const shared = columns('main', table).filter(c => source.has(c)).map(quote).join(',')
            if (!shared) continue
            db.exec(`DELETE FROM main.${quote(table)}`)
            counts[table] = db.prepare(`INSERT INTO main.${quote(table)} (${shared}) SELECT ${shared} FROM restore_src.${quote(table)}`).run().changes
          }
        })()
      } catch (error) { throw error.statusCode ? error : fail(400, '恢复失败，当前数据没有改动：' + error.message) }
      finally { db.exec('DETACH DATABASE restore_src') }
      afterRestore()
      return counts
    } finally { await rm(temp, { force: true }) }
  }

  const named = name => { if (!NAME.test(name)) throw fail(404, '备份不存在'); return join(directory, name) }
  const send = (reply, name, zip) => reply.header('Content-Type', 'application/zip').header('Content-Disposition', `attachment; filename="${name}"`).send(Buffer.from(zip))

  app.register(async routes => {
    routes.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 1024 * 1024 * 1024 }, (req, body, done) => done(null, body))
    routes.setErrorHandler((error, req, reply) => {
      if (!error.statusCode) req.log.error(error)
      reply.code(error.statusCode || 500).send({ error: error.statusCode ? error.message : '备份操作失败：' + error.message })
    })
    routes.get('/api/backup', async () => ({ items: await list(), directory }))
    routes.post('/api/backup', async () => save('manual'))
    routes.get('/api/backup/export', async (req, reply) => {
      const { zip, manifest } = await snapshot('export')
      return send(reply, `workbench-backup-${stamp(new Date(manifest.created))}.zip`, zip)
    })
    routes.get('/api/backup/files/:name', async (req, reply) => send(reply, req.params.name, await readFile(named(req.params.name)).catch(() => { throw fail(404, '备份不存在') })))
    routes.delete('/api/backup/files/:name', async req => { await unlink(named(req.params.name)).catch(() => { throw fail(404, '备份不存在') }); return { deleted: true } })
    routes.post('/api/backup/restore', async req => {
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw fail(400, '请选择备份文件')
      return { restored: await restore(req.body) }
    })
    routes.post('/api/backup/restore/:name', async req => ({ restored: await restore(await readFile(named(req.params.name)).catch(() => { throw fail(404, '备份不存在') })) }))
    routes.get('/api/settings/client', () => settings.get('client') || {})
    routes.put('/api/settings/client', { bodyLimit: 8 * 1024 * 1024 }, req => {
      const body = req.body
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.values(body).some(v => typeof v !== 'string')) throw fail(400, '偏好数据无效')
      settings.set('client', body)
      return { saved: true }
    })
  })

  if (auto) {
    const run = () => autoBackup().catch(error => app.log.error(error, '自动备份失败'))
    setTimeout(run, 60000).unref()
    setInterval(run, 3600000).unref()
  }
  return { save, list, restore, autoBackup }
}
