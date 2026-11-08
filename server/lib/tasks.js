import { randomUUID } from 'node:crypto'
import { isDay, localDay, nextOccurrence, REPEAT_RULES, LIMITS } from '../../src/utils/task-rules.js'

// 待办任务 API。字段含义见 src/utils/task-rules.js 顶部说明。
//   GET    /api/tasks                 未完成 + 最近 7 天完成的任务
//   GET    /api/tasks/done?before=&limit=   已完成记录，按完成时间倒序分页
//   POST   /api/tasks                 新建（restore: true 时按原 id 恢复刚删除的任务）
//   PATCH  /api/tasks/:id             修改内容字段（完成状态走 /done）
//   POST   /api/tasks/:id/done        { done, today } 完成或恢复；重复任务完成时生成下一次
//   DELETE /api/tasks/:id             删除，返回被删任务以便撤销
//   POST   /api/tasks/rename-list     { from, to } 重命名清单，to 为空表示移出清单

const VERSION = 2
const RECENT_DONE = 7 * 86400000
const bad = message => Object.assign(Error(message), { statusCode: 400 })
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const ID = /^[\w-]{1,64}$/

/** 校验并整理内容字段。input 里没出现的字段沿用 previous。 */
export function cleanTask(input, previous = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('任务数据无效')
  const has = key => Object.hasOwn(input, key)
  const pick = (key, fallback) => (has(key) ? input[key] : previous[key] ?? fallback)
  const title = pick('title'), note = pick('note', ''), list = pick('list', ''), important = pick('important', false)
  const plannedOn = pick('plannedOn') || null, deadline = pick('deadline') || null, repeat = pick('repeat') || null, checklist = pick('checklist', [])
  const time = plannedOn ? pick('time') || null : null // 去掉安排日期时，时间一并清空
  if (typeof title !== 'string' || !title.trim() || title.trim().length > LIMITS.title) throw bad(`标题需为 1–${LIMITS.title} 字`)
  if (typeof note !== 'string' || note.length > LIMITS.note) throw bad(`备注最多 ${LIMITS.note} 字`)
  if (typeof list !== 'string' || list.trim().length > LIMITS.list || /[#＃]/.test(list)) throw bad(`清单名最多 ${LIMITS.list} 字，且不能包含 #`)
  if (typeof important !== 'boolean') throw bad('重要标记无效')
  if (plannedOn && !isDay(plannedOn)) throw bad('安排日期无效')
  if (deadline && !isDay(deadline)) throw bad('截止日期无效')
  if (time && (typeof time !== 'string' || !TIME.test(time))) throw bad('时间无效')
  if (repeat && (typeof repeat !== 'object' || !Object.hasOwn(REPEAT_RULES, repeat.rule) || (repeat.day != null && !(Number.isInteger(repeat.day) && repeat.day >= 1 && repeat.day <= 31)))) throw bad('重复规则无效')
  if (repeat && !plannedOn && !deadline) throw bad('重复任务需要先安排日期或截止日期')
  if (!Array.isArray(checklist) || checklist.length > LIMITS.checklist) throw bad(`步骤最多 ${LIMITS.checklist} 项`)
  const steps = checklist.map(step => {
    if (!step || typeof step.title !== 'string' || !step.title.trim() || step.title.trim().length > LIMITS.title || typeof step.done !== 'boolean') throw bad('每个步骤都需要填写内容')
    return { id: typeof step.id === 'string' && ID.test(step.id) ? step.id : randomUUID(), title: step.title.trim(), done: step.done }
  })
  let cleanRepeat = null
  if (repeat) {
    cleanRepeat = { rule: repeat.rule }
    if (repeat.rule === 'monthly' || repeat.rule === 'yearly') {
      // 每月/每年按「几号」锚定，避免 1 月 31 日 → 2 月 28 日之后一路漂到 28 日
      const dateMoved = has('plannedOn') || has('deadline')
      const day = (has('repeat') && repeat.day) || (!dateMoved && previous.repeat?.day) || Number((plannedOn || deadline).slice(8))
      cleanRepeat.day = day
    }
  }
  return { title: title.trim(), note, list: list.trim(), important, plannedOn, time, deadline, repeat: cleanRepeat, checklist: steps }
}

/** 旧版任务（status / priority / dueDate / category / subtasks）转成新结构。 */
export function upgradeLegacy(old, today = localDay()) {
  const now = Date.now(), done = old.status === 'done'
  const steps = (Array.isArray(old.subtasks) ? old.subtasks : [])
    .filter(s => s && typeof s.title === 'string' && s.title.trim())
    .slice(0, LIMITS.checklist)
    .map(s => ({ id: randomUUID(), title: s.title.trim().slice(0, LIMITS.title), done: !!s.done }))
  return {
    v: VERSION,
    id: String(old.id),
    title: String(old.title || '').trim().slice(0, LIMITS.title) || '未命名任务',
    note: typeof old.notes === 'string' ? old.notes.slice(0, LIMITS.note) : '',
    list: typeof old.category === 'string' ? old.category.replace(/[#＃]/g, '').trim().slice(0, LIMITS.list) : '',
    important: Number(old.priority) > 0,
    plannedOn: old.status === 'doing' ? today : null, // 「进行中」等同于今天要做
    time: null,
    deadline: isDay(old.dueDate) ? old.dueDate : null,
    repeat: null,
    checklist: steps,
    createdAt: Number(old.createdAt) || now,
    updatedAt: Number(old.updatedAt) || now,
    doneAt: done ? Number(old.completedAt) || Number(old.updatedAt) || now : null,
    prevId: null,
    nextId: null,
  }
}

/** 把旧格式任务升级到当前版本，并让 done_at 列与数据一致（启动时、从备份恢复后调用）。 */
export function upgradeTasks(db) {
  const write = db.prepare('UPDATE tasks SET data=?, done_at=? WHERE id=?')
  db.transaction(() => {
    for (const row of db.prepare('SELECT id, data, done_at FROM tasks').all()) {
      let task
      try { task = JSON.parse(row.data) } catch { continue }
      if (task.v !== VERSION) task = upgradeLegacy(task)
      else if ((task.doneAt ?? null) === row.done_at) continue
      write.run(JSON.stringify(task), task.doneAt ?? null, row.id)
    }
  })()
}

export function registerTasks(app, db) {
  db.exec('CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, data TEXT NOT NULL)')
  if (!db.prepare('PRAGMA table_info(tasks)').all().some(column => column.name === 'done_at')) db.exec('ALTER TABLE tasks ADD COLUMN done_at INTEGER')
  db.exec('CREATE INDEX IF NOT EXISTS tasks_done_at ON tasks(done_at)')

  const write = db.prepare('INSERT INTO tasks (id, data, done_at) VALUES (@id, @data, @doneAt) ON CONFLICT(id) DO UPDATE SET data=excluded.data, done_at=excluded.done_at')
  const save = task => { write.run({ id: task.id, data: JSON.stringify(task), doneAt: task.doneAt }); return task }
  const get = id => { const row = db.prepare('SELECT data FROM tasks WHERE id=?').get(id); return row && JSON.parse(row.data) }
  const remove = id => db.prepare('DELETE FROM tasks WHERE id=?').run(id).changes

  upgradeTasks(db)

  function create(body) {
    const now = Date.now(), restore = body?.restore === true
    if (restore && (typeof body.id !== 'string' || !ID.test(body.id))) throw bad('无法恢复：任务编号无效')
    if (restore && get(body.id)) throw bad('任务已存在')
    const fields = cleanTask(body)
    return save({
      v: VERSION,
      id: restore ? body.id : randomUUID(),
      ...fields,
      createdAt: restore && Number.isFinite(body.createdAt) ? body.createdAt : now,
      updatedAt: now,
      doneAt: restore && Number.isFinite(body.doneAt) ? body.doneAt : null,
      prevId: restore && typeof body.prevId === 'string' ? body.prevId : null,
      nextId: null,
    })
  }

  const setDone = db.transaction((task, done, today) => {
    if (!done) {
      if (!task.doneAt) return { task }
      let removedId = null
      const next = task.nextId && get(task.nextId)
      // 撤销完成时，顺手收回刚生成、还没动过的下一次
      if (next && !next.doneAt && next.updatedAt === next.createdAt) { remove(next.id); removedId = next.id }
      return { task: save({ ...task, doneAt: null, nextId: null, updatedAt: Date.now() }), removedId }
    }
    if (task.doneAt) return { task }
    const now = Date.now()
    let next = null
    const dates = nextOccurrence(task, today)
    if (dates) {
      next = save({ ...task, ...dates, id: randomUUID(), checklist: task.checklist.map(s => ({ ...s, done: false })), createdAt: now, updatedAt: now, doneAt: null, prevId: task.id, nextId: null })
    }
    return { task: save({ ...task, doneAt: now, nextId: next?.id || null, updatedAt: now }), next }
  })

  app.register(async routes => {
    routes.setErrorHandler((error, req, reply) => reply.code(error.statusCode || 500).send({ error: error.statusCode ? error.message : '任务保存失败' }))
    routes.get('/api/tasks', () =>
      db.prepare('SELECT data FROM tasks WHERE done_at IS NULL OR done_at >= ? ORDER BY rowid').all(Date.now() - RECENT_DONE).map(row => JSON.parse(row.data)))
    routes.get('/api/tasks/done', req => {
      const before = Number(req.query.before) || Date.now() + 1, limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200)
      const rows = db.prepare('SELECT data FROM tasks WHERE done_at IS NOT NULL AND done_at < ? ORDER BY done_at DESC LIMIT ?').all(before, limit + 1)
      return { items: rows.slice(0, limit).map(row => JSON.parse(row.data)), more: rows.length > limit }
    })
    routes.post('/api/tasks', (req, reply) => reply.code(201).send(create(req.body)))
    routes.post('/api/tasks/rename-list', req => {
      const { from, to = '' } = req.body || {}
      if (typeof from !== 'string' || !from.trim()) throw bad('请指定清单')
      if (typeof to !== 'string' || to.trim().length > LIMITS.list || /[#＃]/.test(to)) throw bad(`清单名最多 ${LIMITS.list} 字，且不能包含 #`)
      const now = Date.now()
      let changed = 0
      db.transaction(() => {
        for (const row of db.prepare('SELECT data FROM tasks').all()) {
          const task = JSON.parse(row.data)
          if (task.list === from) { save({ ...task, list: to.trim(), updatedAt: now }); changed++ }
        }
      })()
      return { changed }
    })
    routes.patch('/api/tasks/:id', (req, reply) => {
      const previous = get(req.params.id)
      if (!previous) return reply.code(404).send({ error: '任务不存在或已删除' })
      return save({ ...previous, ...cleanTask(req.body, previous), updatedAt: Date.now() })
    })
    routes.post('/api/tasks/:id/done', (req, reply) => {
      const task = get(req.params.id)
      if (!task) return reply.code(404).send({ error: '任务不存在或已删除' })
      const { done, today } = req.body || {}
      if (typeof done !== 'boolean') throw bad('完成状态无效')
      return setDone(task, done, isDay(today) ? today : localDay())
    })
    routes.delete('/api/tasks/:id', (req, reply) => {
      const task = get(req.params.id)
      if (!task) return reply.code(404).send({ error: '任务不存在或已删除' })
      remove(task.id)
      return { deleted: task }
    })
  })
}
