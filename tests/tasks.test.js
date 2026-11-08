import test from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { registerTasks } from '../server/lib/tasks.js'
import { localDay, isDay, advance, nextOccurrence, buildGroups, viewCounts, dateBadges, parseQuickAdd } from '../src/utils/task-rules.js'

const TODAY = '2026-11-08' // 周日
async function server(seed) {
  const db = new Database(':memory:'), app = Fastify()
  if (seed) seed(db)
  registerTasks(app, db)
  const call = async (method, url, payload) => { const r = await app.inject({ method, url, payload }); return { status: r.statusCode, body: r.json() } }
  return { db, app, call, close: async () => { await app.close(); db.close() } }
}

test('dates use the local calendar and reject impossible days', () => {
  assert.equal(localDay(new Date(2026, 10, 7, 0, 1)), '2026-11-07')
  assert.ok(isDay('2028-02-29'))
  for (const bad of ['2026-02-30', '2026-13-01', '26-11-08', '2026-1-8', null]) assert.equal(isDay(bad), false)
})

test('repeat rules skip weekends, keep the month anchor and never land in the past', () => {
  assert.equal(advance('2026-11-06', { rule: 'weekdays' }), '2026-11-09')
  assert.equal(advance('2026-01-31', { rule: 'monthly', day: 31 }), '2026-02-28')
  assert.equal(advance('2026-02-28', { rule: 'monthly', day: 31 }), '2026-03-31')
  assert.equal(advance('2028-02-29', { rule: 'yearly', day: 29 }), '2029-02-28')
  assert.deepEqual(nextOccurrence({ plannedOn: '2026-11-01', deadline: '2026-11-03', repeat: { rule: 'daily' } }, TODAY), { plannedOn: '2026-11-09', deadline: '2026-11-11' })
  assert.deepEqual(nextOccurrence({ plannedOn: null, deadline: '2026-11-08', repeat: { rule: 'weekly' } }, TODAY), { plannedOn: null, deadline: '2026-11-15' })
  assert.equal(nextOccurrence({ plannedOn: TODAY, repeat: null }, TODAY), null)
})

test('views: planned dates roll into today, only deadlines go overdue', () => {
  const t = (id, fields) => ({ id, title: id, important: false, time: null, plannedOn: null, deadline: null, list: '', checklist: [], doneAt: null, createdAt: 1, ...fields })
  const tasks = [
    t('late-plan', { plannedOn: '2026-11-05' }),
    t('late-deadline', { deadline: '2026-11-07' }),
    t('today-timed', { plannedOn: TODAY, time: '09:00' }),
    t('today-star', { plannedOn: TODAY, important: true }),
    t('friday', { deadline: '2026-11-13', list: '工作' }),
    t('far', { plannedOn: '2026-12-20', list: '工作' }),
    t('loose', {}),
    t('finished', { plannedOn: TODAY, doneAt: 5 }),
  ]
  const today = buildGroups('today', tasks, TODAY)
  assert.deepEqual(today.map(g => [g.key, g.tasks.map(x => x.id)]), [['overdue', ['late-deadline']], ['today', ['today-star', 'today-timed', 'late-plan']]])
  assert.deepEqual(buildGroups('upcoming', tasks, TODAY).map(g => g.key), ['2026-11-13', '2026-12-99'])
  assert.deepEqual(buildGroups('inbox', tasks, TODAY)[0].tasks.map(x => x.id), ['loose'])
  assert.deepEqual(buildGroups('list:工作', tasks, TODAY).map(g => g.key), ['later'])
  assert.deepEqual(buildGroups('today', tasks, TODAY, new Set(['finished']))[1].tasks.map(x => x.id).includes('finished'), true)
  assert.deepEqual(viewCounts(tasks, TODAY), { today: 4, overdue: 1, upcoming: 2, inbox: 1, important: 1, lists: { 工作: 2 } })
  assert.deepEqual(dateBadges(tasks[1], TODAY), [{ kind: 'overdue', text: '逾期 1 天' }])
  assert.deepEqual(dateBadges(tasks[0], TODAY), [{ kind: 'today', text: '原定11月5日' }])
  assert.deepEqual(dateBadges(tasks[2], TODAY), [{ kind: 'today', text: '今天 09:00' }])
})

test('quick add understands dates, times, deadlines, lists, importance and repeats', () => {
  const p = text => parseQuickAdd(text, TODAY)
  assert.deepEqual(p('明天下午3点 给客户回电话 #工作 !'), { title: '给客户回电话', plannedOn: '2026-11-09', time: '15:00', deadline: null, list: '工作', important: true, repeat: null })
  assert.equal(p('周五前交周报').deadline, '2026-11-13')
  assert.equal(p('周五前交周报').title, '交周报')
  assert.equal(p('下周三 体检').plannedOn, '2026-11-11')
  assert.deepEqual(p('每月15号 还信用卡').repeat, { rule: 'monthly', day: 15 })
  assert.equal(p('每月15号 还信用卡').plannedOn, '2026-11-15')
  assert.equal(p('今晚 八点半 看电影').time, '20:30')
  assert.equal(p('5号 交房租').plannedOn, '2026-12-05')
  assert.equal(p('每天 背单词 明天开始').plannedOn, '2026-11-09')
  assert.deepEqual(p('买 2 斤苹果'), { title: '买 2 斤苹果', plannedOn: null, time: null, deadline: null, list: '', important: false, repeat: null })
})

test('task lifecycle: create, edit, complete a repeat, undo, delete and restore', async () => {
  const { call, db, close } = await server()
  try {
    let r = await call('POST', '/api/tasks', { title: '  周报  ', plannedOn: TODAY, time: '09:30', repeat: { rule: 'weekly' }, checklist: [{ title: '汇总', done: true }] })
    assert.equal(r.status, 201)
    const task = r.body
    assert.equal(task.title, '周报')
    assert.equal(task.checklist[0].done, true)
    assert.ok(task.checklist[0].id)

    r = await call('PATCH', `/api/tasks/${task.id}`, { note: '发给组长', id: 'fake', createdAt: 0, doneAt: 1 })
    assert.equal(r.body.id, task.id)
    assert.equal(r.body.createdAt, task.createdAt)
    assert.equal(r.body.doneAt, null)
    assert.equal(r.body.time, '09:30')
    r = await call('PATCH', `/api/tasks/${task.id}`, { plannedOn: null, repeat: null })
    assert.equal(r.body.time, null, '去掉安排日期时间一并清空')
    await call('PATCH', `/api/tasks/${task.id}`, { plannedOn: TODAY, repeat: { rule: 'weekly' } })

    r = await call('POST', `/api/tasks/${task.id}/done`, { done: true, today: TODAY })
    assert.ok(r.body.task.doneAt)
    assert.equal(r.body.next.plannedOn, '2026-11-15')
    assert.equal(r.body.next.checklist[0].done, false)
    assert.equal(r.body.task.nextId, r.body.next.id)
    assert.equal(db.prepare('SELECT done_at FROM tasks WHERE id=?').get(task.id).done_at, r.body.task.doneAt)

    r = await call('POST', `/api/tasks/${task.id}/done`, { done: false })
    assert.equal(r.body.task.doneAt, null)
    assert.ok(r.body.removedId, '撤销完成时收回自动生成的下一次')
    assert.equal((await call('GET', '/api/tasks')).body.length, 1)

    r = await call('DELETE', `/api/tasks/${task.id}`)
    assert.equal(r.body.deleted.id, task.id)
    assert.deepEqual((await call('GET', '/api/tasks')).body, [])
    r = await call('POST', '/api/tasks', { ...r.body.deleted, restore: true })
    assert.equal(r.body.id, task.id)
    assert.equal(r.body.createdAt, task.createdAt)
    assert.equal((await call('POST', '/api/tasks', { ...r.body, restore: true })).status, 400)
    assert.equal((await call('PATCH', '/api/tasks/missing', { title: 'x' })).status, 404)
  } finally { await close() }
})

test('done log pages by completion time and lists can be renamed', async () => {
  const { call, close } = await server()
  try {
    const ids = []
    for (const title of ['一', '二', '三']) ids.push((await call('POST', '/api/tasks', { title, list: '家务' })).body.id)
    for (const id of ids) { await call('POST', `/api/tasks/${id}/done`, { done: true }); await new Promise(r => setTimeout(r, 3)) }
    let r = await call('GET', '/api/tasks/done?limit=2')
    assert.deepEqual(r.body.items.map(t => t.title), ['三', '二'])
    assert.equal(r.body.more, true)
    r = await call('GET', `/api/tasks/done?limit=2&before=${r.body.items[1].doneAt}`)
    assert.deepEqual(r.body.items.map(t => t.title), ['一'])
    assert.equal(r.body.more, false)
    assert.equal((await call('POST', '/api/tasks/rename-list', { from: '家务', to: '家里' })).body.changed, 3)
    assert.ok((await call('GET', '/api/tasks')).body.every(t => t.list === '家里'))
  } finally { await close() }
})

test('invalid input never creates tasks', async () => {
  const { call, close } = await server()
  try {
    for (const payload of [
      { title: ' ' }, { title: 'x', plannedOn: '2026-02-30' }, { title: 'x', deadline: 'tomorrow' }, { title: 'x', plannedOn: TODAY, time: '25:00' },
      { title: 'x', important: 'yes' }, { title: 'x', list: '#工作' }, { title: 'x', list: 'x'.repeat(21) }, { title: 'x', repeat: { rule: 'daily' } },
      { title: 'x', plannedOn: TODAY, repeat: { rule: 'hourly' } }, { title: 'x', checklist: [{ title: '', done: false }] }, { title: 'x', note: 'x'.repeat(5001) },
    ]) assert.equal((await call('POST', '/api/tasks', payload)).status, 400, JSON.stringify(payload))
    assert.deepEqual((await call('GET', '/api/tasks')).body, [])
  } finally { await close() }
})

test('old-format tasks are upgraded in place on startup', async () => {
  const old = { id: 'legacy', title: '旧任务', status: 'doing', priority: 2, dueDate: '2026-11-20', category: '工作', notes: '备注', subtasks: [{ title: '子项', done: true }], createdAt: 100, updatedAt: 200, completedAt: null }
  const { call, close } = await server(db => {
    db.exec('CREATE TABLE tasks (id TEXT PRIMARY KEY, data TEXT NOT NULL)')
    db.prepare('INSERT INTO tasks VALUES (?,?)').run(old.id, JSON.stringify(old))
    db.prepare('INSERT INTO tasks VALUES (?,?)').run('legacy-done', JSON.stringify({ ...old, id: 'legacy-done', status: 'done', completedAt: Date.now() }))
  })
  try {
    const [task, done] = (await call('GET', '/api/tasks')).body
    assert.equal(task.v, 2)
    assert.equal(task.note, '备注')
    assert.equal(task.list, '工作')
    assert.equal(task.important, true)
    assert.equal(task.deadline, '2026-11-20')
    assert.equal(task.plannedOn, localDay())
    assert.equal(task.checklist[0].title, '子项')
    assert.equal(task.createdAt, 100)
    assert.ok(done.doneAt)
  } finally { await close() }
})
