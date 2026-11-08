import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { registerBackup, registerSettings } from '../server/lib/backup.js'
import { registerEntries } from '../server/lib/entries.js'
import { registerTasks, upgradeTasks } from '../server/lib/tasks.js'
import { registerNotes } from '../server/lib/notes.js'
import { registerCountdowns } from '../server/lib/countdowns.js'
import { registerSearch } from '../server/lib/search.js'
import { registerFeeds, parseFeed } from '../server/lib/feeds.js'
import { nextDate, describe, occurrencesBetween, sortCountdowns } from '../src/utils/countdown.js'
import { monthlyCost, nextCharge, priceLabel } from '../src/utils/money.js'
import { normalizeLayout } from '../src/state/overview-layout.js'
import { registerPersonal } from '../server/lib/personal.js'
import { streak, recentDays, rate } from '../src/utils/habits.js'
import { resolveSearch } from '../src/utils/search-engines.js'
import { dailyMinutes } from '../src/state/focus.js'

const SEALED = 'enc:v1:AAAAAAAAAAAAAAAA:BBBBBBBB'
async function server() {
  const directory = await mkdtemp(join(tmpdir(), 'workbench-test-'))
  const db = new Database(':memory:'), app = Fastify()
  const settings = registerSettings(db)
  registerNotes(app, db)
  registerTasks(app, db)
  registerEntries(app, db, settings)
  registerCountdowns(app, db)
  registerSearch(app, db)
  registerPersonal(app, db, settings)
  registerFeeds(app, db, { fetchText: async () => '<rss><channel><title>测试源</title><item><title>第一条</title><link>https://example.com/1</link></item></channel></rss>' })
  const backup = registerBackup(app, db, { directory: join(directory, 'backups'), settings, afterRestore: () => upgradeTasks(db), auto: false })
  await app.ready()
  const call = async (method, url, payload, headers) => { const r = await app.inject({ method, url, payload, headers }); let body; try { body = r.json() } catch { body = r.rawPayload } return { status: r.statusCode, body, raw: r.rawPayload, headers: r.headers } }
  return { db, call, backup, directory, close: async () => { await app.close(); db.close(); await rm(directory, { recursive: true, force: true }) } }
}

test('backup exports a zip and restore brings the data back', async () => {
  const { call, backup, directory, close } = await server()
  try {
    await call('POST', '/api/entries', { type: 'account', name: 'Netflix', price: 68, cycle: 'month' })
    await call('POST', '/api/tasks', { title: '交周报' })
    await call('PUT', '/api/settings/client', { 'workbench-theme': '"blue"' })
    const exported = await call('GET', '/api/backup/export')
    assert.equal(exported.status, 200)
    assert.equal(exported.headers['content-type'], 'application/zip')
    assert.equal(exported.raw.subarray(0, 2).toString(), 'PK')

    await call('POST', '/api/entries', { type: 'server', name: '多出来的' })
    await call('PUT', '/api/settings/client', { 'workbench-theme': '"night"' })
    const r = await call('POST', '/api/backup/restore', exported.raw, { 'content-type': 'application/octet-stream' })
    assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.equal(r.body.restored.entries, 1)
    assert.deepEqual((await call('GET', '/api/entries')).body.map(e => e.name), ['Netflix'])
    assert.equal((await call('GET', '/api/tasks')).body[0].title, '交周报')
    assert.equal((await call('GET', '/api/settings/client')).body['workbench-theme'], '"blue"')
    // 恢复前自动存了一份，里面还有「多出来的」
    const list = (await call('GET', '/api/backup')).body.items
    assert.equal(list[0].kind, 'before-restore')
    await call('POST', '/api/backup/restore/' + list[0].name)
    assert.equal((await call('GET', '/api/entries')).body.length, 2)

    assert.equal((await call('POST', '/api/backup/restore', Buffer.from('hello world'), { 'content-type': 'application/octet-stream' })).status, 400)
    assert.equal((await call('GET', '/api/backup/files/..%2Fsecret.zip')).status, 404)
    const saved = await backup.save('manual')
    assert.ok((await readdir(join(directory, 'backups'))).includes(saved.name))
    assert.ok((await readFile(join(directory, 'backups', saved.name))).length > 100)
  } finally { await close() }
})

test('once a master password is set, plaintext passwords are refused', async () => {
  const { call, close } = await server()
  try {
    const pw = (value) => [{ id: 'f1', label: '账号', kind: 'text', value: 'me' }, { id: 'f2', label: '密码', kind: 'secret', value }]
    const { body: { id } } = await call('POST', '/api/entries', { name: 'GitHub', fields: pw('hunter2') })
    await call('POST', '/api/entries', { name: 'example.com', fields: [{ id: 'a', label: '注册商', kind: 'text', value: '阿里云' }] })
    const vault = { v: 1, salt: 'c2FsdA==', iterations: 600000, check: SEALED }
    assert.equal((await call('PUT', '/api/vault', { vault, entries: [] })).status, 400, '漏掉明文密码时拒绝')
    assert.equal((await call('PUT', '/api/vault', { vault, entries: [{ id, secrets: { f2: 'plain' } }] })).status, 400)
    assert.equal((await call('PUT', '/api/vault', { vault, entries: [{ id, secrets: { f1: SEALED, f2: SEALED } }] })).status, 400, '不能加密非密码字段')
    assert.equal((await call('PUT', '/api/vault', { vault, entries: [{ id, secrets: { f2: SEALED } }] })).body.saved, 1)
    assert.deepEqual((await call('GET', '/api/vault')).body.vault, vault)
    const saved = (await call('GET', '/api/entries')).body.find(e => e.id === id)
    assert.equal(saved.fields[1].value, SEALED)
    assert.equal(saved.fields[0].value, 'me')
    assert.equal((await call('PUT', `/api/entries/${id}`, { name: 'GitHub', fields: pw('again') })).status, 400)
    assert.equal((await call('PUT', `/api/entries/${id}`, { name: 'GitHub', fields: pw(SEALED), cycle: 'year', currency: 'USD', price: '20' })).status, 200)
    assert.equal((await call('POST', '/api/entries', { name: 'x', price: 1, cycle: 'weekly' })).status, 400)
    assert.equal((await call('POST', '/api/entries', { name: 'x', price: -1 })).status, 400)
    assert.equal((await call('POST', '/api/entries', { name: 'x', fields: [{ id: 'a', label: '备注', kind: 'text', value: SEALED }] })).status, 400, '普通字段不能存密文')
  } finally { await close() }
})

test('search finds content across modules but never passwords', async () => {
  const { call, close } = await server()
  try {
    await call('POST', '/api/entries', { name: 'Cloudflare', tags: ['云服务'], fields: [{ id: 'u', label: '账号', kind: 'text', value: 'me@example.com' }, { id: 'p', label: '密码', kind: 'secret', value: 'secretword' }] })
    await call('POST', '/api/tasks', { title: '续费 Cloudflare 域名' })
    await call('PUT', '/api/notes/n1', { id: 'n1', title: '部署笔记', content: '<p>先在 <b>Cloudflare</b> 配置 DNS</p>', category: '工作' })
    await call('POST', '/api/countdowns', { title: 'Cloudflare 年费', date: '2026-12-01', repeat: 'yearly' })
    const { body } = await call('GET', '/api/search?q=cloudflare')
    assert.deepEqual(body.groups.map(g => g.kind), ['task', 'note', 'entry', 'countdown'])
    assert.match(body.groups[1].items[0].detail, /Cloudflare 配置 DNS/)
    assert.deepEqual((await call('GET', '/api/search?q=secretword')).body.groups, [])
  } finally { await close() }
})

test('countdowns and feeds validate input', async () => {
  const { call, close } = await server()
  try {
    assert.equal((await call('POST', '/api/countdowns', { title: '', date: '2026-01-01' })).status, 400)
    assert.equal((await call('POST', '/api/countdowns', { title: 'x', date: 'soon' })).status, 400)
    const created = (await call('POST', '/api/countdowns', { title: '生日', date: '1990-03-15', repeat: 'yearly' })).body
    assert.equal((await call('PUT', '/api/countdowns/' + created.id, { ...created, pinned: true })).body.pinned, true)
    const feeds = (await call('GET', '/api/feeds')).body
    assert.deepEqual(feeds.map(f => f.kind), ['zhihu', 'weibo', 'bilibili'])
    assert.equal((await call('POST', '/api/feeds', { kind: 'zhihu' })).status, 409)
    assert.equal((await call('POST', '/api/feeds', { kind: 'rss', url: 'file:///etc/passwd' })).status, 400)
    const rss = (await call('POST', '/api/feeds', { kind: 'rss', url: 'https://example.com/feed' })).body
    assert.equal(rss.name, '测试源')
    assert.equal((await call('GET', `/api/feeds/${rss.id}/items`)).body.items[0].title, '第一条')
  } finally { await close() }
})

test('feed parser reads RSS and Atom', () => {
  const atom = parseFeed('<feed xmlns="http://www.w3.org/2005/Atom"><title>A</title><entry><title>Hi</title><link rel="alternate" href="https://a.com/1"/><updated>2026-11-01T00:00:00Z</updated></entry></feed>')
  assert.deepEqual(atom.items, [{ title: 'Hi', url: 'https://a.com/1', time: Date.parse('2026-11-01T00:00:00Z') }])
  assert.throws(() => parseFeed('<html><body>not a feed</body></html>'))
})

test('countdown dates repeat yearly and monthly', () => {
  const today = '2026-11-08'
  assert.equal(nextDate({ date: '1990-03-15', repeat: 'yearly' }, today), '2027-03-15')
  assert.equal(nextDate({ date: '2024-02-29', repeat: 'yearly' }, today), '2027-02-28')
  assert.equal(nextDate({ date: '2026-01-31', repeat: 'monthly' }, today), '2026-11-30')
  assert.equal(nextDate({ date: '2026-11-10', repeat: 'monthly' }, today), '2026-11-10')
  assert.deepEqual(describe({ date: '2026-11-01', repeat: 'none' }, today), { date: '2026-11-01', days: -7, past: true, number: '7', unit: '天', text: '已经' })
  assert.equal(describe({ date: '2020-11-08', repeat: 'yearly' }, today).text, '第 6 周年 · 就是今天')
  assert.deepEqual(occurrencesBetween({ date: '2026-01-15', repeat: 'monthly' }, '2026-11-01', '2027-01-31'), ['2026-11-15', '2026-12-15', '2027-01-15'])
  assert.deepEqual(sortCountdowns([{ id: 'a', date: '2026-11-01', repeat: 'none' }, { id: 'b', date: '2026-12-01', repeat: 'none' }, { id: 'c', date: '2026-11-20', repeat: 'none' }], today).map(x => x.item.id), ['c', 'b', 'a'])
})

test('money: cycles, currencies and next charge', () => {
  const rates = { CNY: 1, USD: 7 }
  assert.equal(monthlyCost({ type: 'account', price: 120, cycle: 'year' }, rates), 10)
  assert.equal(monthlyCost({ type: 'account', price: 20, currency: 'USD' }, rates), 140)
  assert.equal(monthlyCost({ type: 'domain', price: 60 }, rates), 5, '域名默认按年')
  assert.equal(monthlyCost({ type: 'account', price: 99, cycle: 'once' }, rates), 0)
  assert.equal(priceLabel({ type: 'account', price: 20, currency: 'USD' }), '$20.00 / 月')
  assert.equal(nextCharge({ type: 'account', renewal: '2026-01-31', cycle: 'month' }, '2026-11-08'), '2026-11-30')
  assert.equal(nextCharge({ type: 'account', renewal: '2025-12-01', cycle: 'quarter' }, '2026-11-08'), '2026-12-01')
})

test('overview layout drops unknown cards and adds new ones', () => {
  const layout = normalizeLayout({ v: 2, strip: [], left: ['notes', 'ghost', 'notes'], right: ['tasks'], bottom: [], hidden: ['hub'] })
  assert.deepEqual(layout.left, ['websearch', 'notes'])
  assert.deepEqual(layout.strip, ['habits', 'focus', 'countdown', 'feed'])
  assert.deepEqual(layout.right, ['snippets', 'knowledge', 'tools', 'tasks'])
  assert.deepEqual(layout.hidden, ['hub'])
  // 最早的布局没有小卡片区：原来在左右列的小卡片挪进去，隐藏的保持隐藏
  const old = normalizeLayout({ left: ['tasks', 'habits', 'notes', 'feed'], right: ['countdown', 'tools'], bottom: ['hub'], hidden: ['focus'] })
  assert.deepEqual(old.strip, ['habits', 'notes', 'countdown', 'feed'])
  assert.deepEqual(old.left, ['websearch', 'tasks'])
  assert.deepEqual(old.right, ['snippets', 'knowledge', 'tools'])
  assert.deepEqual(old.hidden, ['focus'])
  // 上一版已有小卡片区：信息流接到后面
  const v1 = normalizeLayout({ strip: ['focus', 'habits', 'notes', 'countdown'], left: ['websearch', 'tasks', 'feed'], right: ['snippets'], bottom: ['hub'], hidden: [] })
  assert.deepEqual(v1.strip, ['focus', 'habits', 'notes', 'countdown', 'feed'])
  assert.deepEqual(v1.left, ['websearch', 'tasks'])
  assert.equal(v1.v, 2)
})

test('vault: master password encrypts, rejects wrong passwords and never stores plaintext', async () => {
  const { createVault, openVault, seal, unseal, isSealed } = await import('../src/utils/vault.js')
  const { key, vault } = await createVault('correct horse')
  const sealed = await seal(key, 'hunter2')
  assert.ok(isSealed(sealed) && !sealed.includes('hunter2'))
  assert.notEqual(await seal(key, 'hunter2'), sealed, '每次加密的 IV 不同')
  assert.equal(await unseal(await openVault(vault, 'correct horse'), sealed), 'hunter2')
  await assert.rejects(openVault(vault, 'wrong'), /主密码不正确/)
  assert.match(sealed, /^enc:v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/, '格式与服务端校验一致')
})

test('focus sessions, habits, snippets and wallpaper endpoints', async () => {
  const { call, close } = await server()
  try {
    const now = Date.now()
    assert.equal((await call('POST', '/api/focus', { started: now - 1500000, ended: now, minutes: 25, title: '写周报' })).status, 201)
    assert.equal((await call('POST', '/api/focus', { started: now, ended: now - 1, minutes: 25 })).status, 400)
    assert.equal((await call('GET', '/api/focus')).body[0].title, '写周报')

    const habit = (await call('POST', '/api/habits', { title: '跑步', emoji: '🏃', days: [1, 3, 5] })).body
    assert.deepEqual(habit.days, [1, 3, 5])
    assert.equal((await call('POST', '/api/habits', { title: 'x', days: [] })).status, 400)
    await call('PUT', `/api/habits/${habit.id}/checks/2026-11-06`, { done: true })
    await call('PUT', `/api/habits/${habit.id}/checks/2026-11-06`, { done: true })
    assert.deepEqual((await call('GET', '/api/habits?from=2026-11-01')).body.checks, [{ habitId: habit.id, day: '2026-11-06' }])
    await call('PUT', `/api/habits/${habit.id}/checks/2026-11-06`, { done: false })
    assert.deepEqual((await call('GET', '/api/habits')).body.checks, [])
    assert.equal((await call('PUT', '/api/habits/missing/checks/2026-11-06', {})).status, 404)

    const snippet = (await call('POST', '/api/snippets', { title: '发票抬头', content: '某某科技有限公司\n税号 123' })).body
    await call('POST', `/api/snippets/${snippet.id}/use`)
    assert.equal((await call('GET', '/api/snippets')).body[0].uses, 1)
    assert.equal((await call('GET', '/api/search?q=税号')).body.groups[0].kind, 'snippet')

    assert.equal((await call('GET', '/api/wallpaper')).status, 404)
    const png = Buffer.from('89504e470d0a1a0a', 'hex')
    assert.equal((await call('PUT', '/api/wallpaper', png, { 'content-type': 'image/png' })).status, 200)
    const got = await call('GET', '/api/wallpaper')
    assert.equal(got.headers['content-type'], 'image/png')
    assert.deepEqual(got.raw, png)
    assert.equal((await call('PUT', '/api/wallpaper', 'hi', { 'content-type': 'text/plain' })).status, 400)
  } finally { await close() }
})

test('habit streaks skip rest days and tolerate an unchecked today', () => {
  const habit = { days: [1, 3, 5] } // 周一三五；2026-11-08 是周日
  const done = new Set(['2026-11-06', '2026-11-04', '2026-11-02', '2026-10-28'])
  assert.equal(streak(habit, done, '2026-11-08'), 3)
  assert.equal(streak({ days: [0, 1, 2, 3, 4, 5, 6] }, new Set(['2026-11-07']), '2026-11-08'), 1, '今天没打不算断')
  assert.equal(streak({ days: [0, 1, 2, 3, 4, 5, 6] }, new Set(['2026-11-06']), '2026-11-08'), 0)
  assert.deepEqual(recentDays(habit, done, '2026-11-08', 3).map(d => [d.day, d.done, d.scheduled]), [['2026-11-06', true, true], ['2026-11-07', false, false], ['2026-11-08', false, false]])
  assert.ok(rate(habit, done, '2026-11-08', 14) > 0.5)
})

test('web search prefixes, URLs and focus totals', () => {
  assert.equal(resolveSearch('gh vue router', 'baidu').url, 'https://github.com/search?q=vue%20router')
  assert.equal(resolveSearch('天气', 'bing').url, 'https://cn.bing.com/search?q=%E5%A4%A9%E6%B0%94')
  assert.equal(resolveSearch('gh', 'baidu').engine.id, 'baidu', '只有前缀没有内容时按普通搜索')
  assert.equal(resolveSearch('example.com/docs', 'baidu').url, 'https://example.com/docs')
  assert.equal(resolveSearch('3.14 是什么', 'baidu').engine.id, 'baidu')
  const t = new Date('2026-11-08T10:00:00').getTime()
  const days = dailyMinutes([{ started: t, minutes: 25 }, { started: t - 86400000, minutes: 45 }, { started: t - 30 * 86400000, minutes: 99 }], '2026-11-08', 3)
  assert.deepEqual(days.map(d => [d.day, d.minutes]), [['2026-11-06', 0], ['2026-11-07', 45], ['2026-11-08', 25]])
})

test('entries: free-form fields, tags, favorites and legacy records', async () => {
  const { db, call, close } = await server()
  try {
    assert.equal((await call('POST', '/api/entries', { name: '' })).status, 400)
    assert.equal((await call('POST', '/api/entries', { name: 'x', fields: [{ id: 'a', label: 'a', kind: 'weird', value: '' }] })).status, 400)
    assert.equal((await call('POST', '/api/entries', { name: 'x', fields: [{ id: 'a', label: 'a', kind: 'text' }, { id: 'a', label: 'b', kind: 'text' }] })).status, 400, '字段 id 不能重复')
    assert.equal((await call('POST', '/api/entries', { name: 'x', renewal: 'soon' })).status, 400)
    const { body: { id } } = await call('POST', '/api/entries', {
      name: 'OpenAI', tags: ['AI 工具', ' AI 工具 ', '工作'], favorite: true, stray: 'dropped', notes: '<p>备注</p>', renewal: '2027-01-01',
      fields: [{ id: 'k', label: '  API Key ', kind: 'secret', value: 'sk-test', multiline: true }, { id: 'u', label: '', kind: 'url', value: 'https://openai.com' }],
    })
    let entry = (await call('GET', '/api/entries')).body.find(e => e.id === id)
    assert.deepEqual(entry.tags, ['AI 工具', '工作'])
    assert.equal(entry.fields[0].label, 'API Key')
    assert.equal(entry.fields[0].multiline, true)
    assert.equal(entry.fields[1].label, '未命名字段')
    assert.equal(entry.stray, undefined)
    assert.equal(entry.price, undefined)
    assert.ok(entry.favorite && entry.created && entry.updated)
    await call('PUT', `/api/entries/${id}/favorite`, { favorite: false })
    entry = (await call('GET', '/api/entries')).body.find(e => e.id === id)
    assert.equal(entry.favorite, undefined)
    assert.equal(entry.fields.length, 2, '切换收藏不动其他内容')
    const search = (await call('GET', '/api/search?q=openai')).body.groups.find(g => g.kind === 'entry')
    assert.equal(search.items[0].title, 'OpenAI')
    assert.equal((await call('GET', '/api/search?q=sk-test')).body.groups.length, 0, '不搜密码字段')
    assert.equal((await call('GET', '/api/search?q=工作')).body.groups[0].items[0].id, id, '能搜标签')

    // 旧格式（账号订阅 / 服务器）的记录会被转成自由字段
    db.prepare("INSERT INTO entries (type,data) VALUES ('server', ?)").run(JSON.stringify({ name: 'ECS', host: '10.0.0.8', password: 'pw', key: 'ssh-rsa', price: 99, cycle: 'month', renewal: '2027-02-01', notes: '旧备注' }))
    const { upgradeEntries } = await import('../server/lib/entries.js')
    upgradeEntries(db)
    const ecs = (await call('GET', '/api/entries')).body.find(e => e.name === 'ECS')
    assert.deepEqual(ecs.fields.map(f => [f.label, f.kind, f.value]), [['密码', 'secret', 'pw'], ['主机地址', 'text', '10.0.0.8'], ['登录密钥', 'secret', 'ssh-rsa']])
    assert.deepEqual(ecs.tags, ['服务器'])
    assert.equal(ecs.price, 99)
    assert.equal(ecs.renewal, '2027-02-01')
  } finally { await close() }
})

test('password generator uses every chosen character set', async () => {
  const { generatePassword } = await import('../src/utils/record-fields.js')
  const pw = generatePassword({ length: 24 })
  assert.equal(pw.length, 24)
  assert.match(pw, /[A-Z]/); assert.match(pw, /[a-z]/); assert.match(pw, /[0-9]/); assert.match(pw, /[^A-Za-z0-9]/)
  assert.match(generatePassword({ length: 12, upper: false, symbols: false }), /^[a-z0-9]{12}$/)
  assert.notEqual(generatePassword(), generatePassword())
})

test('palette: picks the dominant wallpaper color and builds readable accents', async () => {
  const { dominantColor, accentFromColor, accentFromPixels, rgbToOklch } = await import('../src/utils/palette.js')
  const px = (rgb, n) => Array.from({ length: n }, () => [...rgb, 255]).flat()
  // 大片浅灰底上，面积大的蓝色胜过面积小的橙色
  const mixed = Uint8ClampedArray.from([...px([240, 240, 240], 500), ...px([60, 140, 250], 80), ...px([250, 120, 90], 40)])
  assert.deepEqual(dominantColor(mixed), [60, 140, 250])
  // 几乎没有颜色的图片取不到主色
  assert.equal(accentFromPixels(Uint8ClampedArray.from(px([128, 128, 130], 300))), null)
  // 生成的浅色强调色亮度固定，在白底上可读；深色版更亮
  const { light, dark } = accentFromColor([255, 180, 150])
  const L = hex => rgbToOklch(hex.match(/\w\w/g).map(h => parseInt(h, 16)))[0]
  assert.ok(Math.abs(L(light) - 0.56) < 0.01 && L(dark) > L(light))
  assert.match(light, /^#[0-9a-f]{6}$/)
})
