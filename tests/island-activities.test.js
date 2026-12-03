import test from 'node:test'
import assert from 'node:assert/strict'
import { reactive } from 'vue'
import { activities, registerActivitySource, runActivityAction } from '../src/state/activities.js'

test('活动按优先级排序，并且不暴露内部 source 字段', () => {
  const offLow = registerActivitySource('low', { describe: () => ({ id: 'low', priority: 10 }) })
  const offHigh = registerActivitySource('high', { describe: () => [{ id: 'h1', priority: 90 }, { id: 'h2', priority: 50 }] })
  const offNone = registerActivitySource('none', { describe: () => null })
  assert.deepEqual(activities.value.map(item => item.id), ['h1', 'h2', 'low'])
  assert.ok(activities.value.every(item => !('source' in item)))
  offLow(); offHigh(); offNone()
  assert.deepEqual(activities.value, [])
})

test('describe 读取的响应式数据变化后活动列表自动更新', () => {
  const data = reactive({ n: 1 })
  const off = registerActivitySource('reactive', { describe: () => data.n ? { id: 'r', title: 'n=' + data.n } : null })
  assert.equal(activities.value[0].title, 'n=1')
  data.n = 2
  assert.equal(activities.value[0].title, 'n=2')
  data.n = 0
  assert.equal(activities.value.length, 0)
  off()
})

test('操作只会分发给声明该活动的来源，未知活动被忽略', async () => {
  const calls = []
  const off = registerActivitySource('runner', {
    describe: () => [{ id: 'runner:1', priority: 1 }],
    run: (action, activity) => calls.push([action, activity.id, 'source' in activity]),
  })
  const offOther = registerActivitySource('other', { describe: () => ({ id: 'other', priority: 1 }), run: () => calls.push('wrong') })
  await runActivityAction('runner:1', 'cancel')
  await runActivityAction('missing', 'cancel')
  assert.deepEqual(calls, [['cancel', 'runner:1', false]])
  off(); offOther()
})

test('重复注销不会报错', () => {
  const off = registerActivitySource('twice', { describe: () => null })
  off()
  assert.doesNotThrow(off)
})

test('转写任务追踪：进度、完成后短暂保留、取消后移除', async () => {
  const { trackTranscribeJob } = await import('../src/state/transcribe-jobs.js')
  const responses = {
    done: [{ status: 'running', stage: '提取音频', extract: 0.5 }, { status: 'running', stage: '识别语音', done: 1, total: 2 }, { status: 'done', stage: '完成' }],
    gone: [{ status: 'running', stage: '提取音频', extract: 0 }, { status: 'cancelled' }],
  }
  const original = globalThis.fetch
  globalThis.fetch = async url => {
    const id = String(url).split('/').pop()
    return { ok: true, json: async () => responses[id].shift() }
  }
  const find = id => activities.value.find(item => item.id === 'transcribe:' + id)
  try {
    trackTranscribeJob('done', '标题 #话题')
    trackTranscribeJob('gone')
    assert.equal(find('done').detail, '标题')
    assert.equal(find('done').actions[0].id, 'cancel')
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(find('done').progress, 0.15)
    await new Promise(resolve => setTimeout(resolve, 1100))
    assert.ok(Math.abs(find('done').progress - 0.65) < 1e-9)
    assert.equal(find('gone'), undefined)
    await new Promise(resolve => setTimeout(resolve, 1000))
    assert.equal(find('done').status, 'done')
    assert.equal(find('done').progress, 1)
    assert.equal(find('done').actions[0].id, 'open')
  } finally {
    globalThis.fetch = original
  }
})

test('提醒进岛：同时最多 5 条，点“查看”执行跳转并移除，忽略只移除', async () => {
  const { islandNotices, pushIslandNotice, runIslandNotice } = await import('../src/state/island-notices.js')
  let opened = 0
  const first = pushIslandNotice('待办 · 09:30', '写周报', () => { opened++ })
  assert.equal(islandNotices.get(first).title, '待办 · 09:30')
  runIslandNotice(first, 'open')
  assert.equal(opened, 1)
  assert.equal(islandNotices.has(first), false)

  const second = pushIslandNotice('提醒', '内容', () => { opened++ })
  runIslandNotice(second, 'dismiss')
  assert.equal(opened, 1)
  assert.equal(islandNotices.has(second), false)

  for (let i = 0; i < 8; i++) pushIslandNotice('n' + i, '')
  assert.equal(islandNotices.size, 5)
  assert.deepEqual([...islandNotices.values()].map(item => item.title), ['n3', 'n4', 'n5', 'n6', 'n7'])
  for (const id of [...islandNotices.keys()]) runIslandNotice(id, 'dismiss')
})

test('灵动岛设置：默认全部开启，未登记的类型也显示', async () => {
  globalThis.localStorage = { getItem: () => null, setItem: () => {} }
  const { islandSettings, islandKindEnabled, ISLAND_KINDS } = await import('../src/state/island-settings.js')
  assert.equal(islandSettings.enabled, true)
  assert.equal(islandSettings.pinned, false)
  assert.ok(ISLAND_KINDS.every(([kind]) => islandKindEnabled(kind)))
  assert.equal(islandKindEnabled('future-kind'), true)
  islandSettings.kinds.download = false
  assert.equal(islandKindEnabled('download'), false)
})

test('图片、视频、发布任务整理成岛上的活动', async () => {
  const { imageActivity, videoActivity, publishActivity } = await import('../src/state/island-server-jobs.js')
  const image = imageActivity({ id: 'a', status: 'running', n: 2, prompt: '一只在雨里奔跑的小狗，油画风格，背景是黄昏的街道和路灯' })
  assert.equal(image.id, 'image:a')
  assert.equal(image.subtitle, '正在生成 2 张')
  assert.equal(image.actions[0].id, 'cancel')
  assert.ok(image.detail.length <= 28)
  assert.equal(imageActivity({ id: 'b', status: 'failed', error: '额度不足' }).actions[0].id, 'dismiss')

  assert.equal(videoActivity({ id: 'v', status: 'in_progress', progress: 40 }).progress, 0.4)
  assert.equal(videoActivity({ id: 'v', status: 'queued', progress: 0 }).progress, null)
  assert.equal(videoActivity({ id: 'v', status: 'completed', progress: 100 }).status, 'done')
  assert.equal(videoActivity({ id: 'v', status: 'failed', error: '审核未通过' }).subtitle, '审核未通过')

  const waiting = publishActivity({ id: 'p', status: 'waiting_user', message: '请完成验证', accountName: '号一', title: '标题' })
  assert.equal(waiting.status, 'running')
  assert.equal(waiting.priority, 75)
  assert.equal(waiting.title, '发布 · 号一')
  assert.equal(waiting.actions[0].id, 'cancel')
  assert.equal(publishActivity({ id: 'p', status: 'published' }).status, 'done')
  assert.equal(publishActivity({ id: 'p', status: 'unknown' }).status, 'failed')
})

test('服务端任务监视：进行中显示，结束后保留提示，消失的图片任务按详情判断', async () => {
  const { createWatcher, videoActivity, imageActivity } = await import('../src/state/island-server-jobs.js')
  let rows = [{ key: 'v1', active: true, activity: videoActivity({ id: 'v1', status: 'in_progress', progress: 10 }) }]
  const video = createWatcher(async () => rows)
  assert.equal(await video.poll(), true)
  assert.equal(video.state.items.get('v1').status, 'running')
  rows = [{ key: 'v1', active: false, activity: videoActivity({ id: 'v1', status: 'completed', progress: 100 }) }]
  assert.equal(await video.poll(), false)
  assert.equal(video.state.items.get('v1').status, 'done')
  // 不是本次运行里见过的结束任务，不会凭空出现
  rows = [{ key: 'old', active: false, activity: videoActivity({ id: 'old', status: 'completed' }) }]
  await video.poll()
  assert.equal(video.state.items.has('old'), false)

  let list = [{ key: 'i1', active: true, activity: imageActivity({ id: 'i1', status: 'running', n: 1, prompt: 'x' }) }]
  const finals = { i1: { id: 'image:i1', status: 'done' }, i2: null }
  const image = createWatcher(async () => list, async id => finals[id])
  await image.poll()
  list = []
  await image.poll()
  assert.equal(image.state.items.get('i1').status, 'done')
  list = [{ key: 'i2', active: true, activity: imageActivity({ id: 'i2', status: 'running', n: 1, prompt: 'y' }) }]
  await image.poll()
  list = []
  await image.poll()
  assert.equal(image.state.items.has('i2'), false)
})

test('页面任务：运行中可停止，结束后可查看并在一段时间后消失', async () => {
  const { startIslandTask } = await import('../src/state/island-tasks.js')
  let cancelled = 0
  const task = startIslandTask({ kind: 'rewrite', title: 'AI 改写', route: 'rewrite', cancel: () => { cancelled++ } })
  const find = () => activities.value.find(item => item.kind === 'rewrite')
  assert.equal(find().actions[0].id, 'cancel')
  task.update({ subtitle: '已生成 10 字' })
  assert.equal(find().subtitle, '已生成 10 字')
  await runActivityAction(find().id, 'cancel')
  assert.equal(cancelled, 1)
  task.done('已生成 20 字')
  assert.equal(find().status, 'done')
  assert.equal(find().actions[0].id, 'open')
  task.close()
  assert.equal(find(), undefined)
})

test('页面提交任务后可以立刻刷新岛上的服务端任务；未启动时调用无害', async () => {
  const { refreshServerJobs } = await import('../src/state/island-server-jobs.js')
  assert.doesNotThrow(() => refreshServerJobs())
})

test('服务端任务：提交后立即刷新就能出现，不用等下一次定时查询', async () => {
  const { startServerJobSources, refreshServerJobs } = await import('../src/state/island-server-jobs.js')
  let images = []
  const original = globalThis.fetch
  globalThis.fetch = async url => {
    const body = String(url).startsWith('/api/images/jobs') ? { items: images }
      : String(url).startsWith('/api/videos') ? { items: [] } : { jobs: [] }
    return { ok: true, json: async () => body }
  }
  const stop = startServerJobSources()
  try {
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(activities.value.some(item => item.kind === 'image'), false)
    images = [{ id: 'job1', status: 'running', n: 1, prompt: '一只狗' }]
    refreshServerJobs()                  // 页面刚提交任务
    await new Promise(resolve => setTimeout(resolve, 50))
    const image = activities.value.find(item => item.kind === 'image')
    assert.equal(image?.id, 'image:job1')
    assert.equal(image.status, 'running')
  } finally {
    stop(); globalThis.fetch = original
  }
})

test('快捷菜单：只保留认识的页面，去重，最多 7 个，空的用默认', async () => {
  const { normalizeDock, dockEntries, DEFAULT_DOCK, DOCK_MAX } = await import('../src/state/island-dock.js')
  assert.deepEqual(normalizeDock(undefined), DEFAULT_DOCK)
  assert.deepEqual(normalizeDock([]), DEFAULT_DOCK)
  assert.deepEqual(normalizeDock(['nope', 'x']), DEFAULT_DOCK)
  assert.deepEqual(normalizeDock(['notes', 'notes', 'ghost', 'library']), ['notes', 'library'])
  const all = ['overview', 'tasks', 'calendar', 'notes', 'library', 'bookshelf', 'parse', 'rewrite']
  assert.equal(normalizeDock(all).length, DOCK_MAX)
  assert.deepEqual(dockEntries(['library']).map(item => item.label), ['资料库'])
})

test('快捷菜单里的页面都是真实存在的路由', async () => {
  const { readFile } = await import('node:fs/promises')
  const { DOCK_ITEMS, DOCK_ACTIONS } = await import('../src/state/island-dock.js')
  const router = await readFile(new URL('../src/router.js', import.meta.url), 'utf8')
  for (const { id } of DOCK_ITEMS.filter(item => !DOCK_ACTIONS.includes(item.id))) assert.ok(router.includes(`['${id}',`), `路由 ${id} 不存在`)
})

test('快捷菜单图标：每个页面都有一个系统色，并且有对应的字形', async () => {
  const { readFile } = await import('node:fs/promises')
  const { DOCK_ITEMS } = await import('../src/state/island-dock.js')
  const glyphs = await readFile(new URL('../src/components/IslandGlyph.vue', import.meta.url), 'utf8')
  for (const item of DOCK_ITEMS) {
    assert.match(item.color, /^#[0-9a-f]{6}$/i, item.id)
    assert.ok(item.id === 'calendar' || glyphs.includes(`name === '${item.id}'`), `缺少 ${item.id} 的字形`)
  }
})

test('今天概览：待办数量、逾期、下一项带时间的待办和最近的倒数日', async () => {
  const { buildGlance } = await import('../src/utils/island-glance.js')
  const tasks = [
    { id: '1', title: '交周报', plannedOn: '2026-11-18', time: '15:30' },
    { id: '2', title: '早会', plannedOn: '2026-11-18', time: '09:00' },
    { id: '3', title: '买菜', plannedOn: '2026-11-18' },
    { id: '4', title: '续费域名', deadline: '2026-11-16' },
    { id: '5', title: '下周的事', plannedOn: '2026-11-25' },
    { id: '6', title: '已完成', plannedOn: '2026-11-18', doneAt: 1 },
  ]
  const countdowns = [{ id: 'c', title: '生日', date: '2026-11-23', repeat: 'none' }, { id: 'd', title: '太远', date: '2027-03-01', repeat: 'none' }]
  const lines = buildGlance({ tasks, countdowns, today: '2026-11-18', nowTime: '10:20' })
  assert.deepEqual(lines, [
    { text: '今天 4 项待办，1 项已逾期', route: 'tasks' },
    { text: '下一项 15:30 交周报', route: 'tasks' },
    { text: '距「生日」还有 5 天', route: 'calendar' },
  ])
  // 没有待办、倒数日就是今天
  assert.deepEqual(buildGlance({ tasks: [], countdowns: [{ id: 'c', title: '生日', date: '2026-11-18', repeat: 'none' }], today: '2026-11-18' }), [
    { text: '今天没有待办', route: 'tasks' }, { text: '今天是「生日」', route: 'calendar' },
  ])
  assert.deepEqual(buildGlance({ today: '2026-11-18' }), [{ text: '今天没有待办', route: 'tasks' }])
})

test('任务完成后的结果：缩略图和复制链接', async () => {
  const { videoActivity, publishActivity } = await import('../src/state/island-server-jobs.js')
  assert.equal(videoActivity({ id: 'v1', status: 'completed', hasThumb: 1 }).cover, '/api/videos/v1/thumbnail')
  assert.equal(videoActivity({ id: 'v1', status: 'completed', hasThumb: 0 }).cover, '')
  assert.equal(videoActivity({ id: 'v1', status: 'in_progress', hasThumb: 1 }).cover, '')
  const done = publishActivity({ id: 'p', status: 'published', accountName: '号一', result: { status: 'published', url: 'https://example.com/work/1' } })
  assert.equal(done.extra.url, 'https://example.com/work/1')
  assert.deepEqual(done.actions.map(a => [a.id, !!a.primary]), [['copy', true], ['open', false]])
  // 没有链接或不是 https：只有“查看”
  assert.deepEqual(publishActivity({ id: 'p', status: 'published', result: { url: 'javascript:alert(1)' } }).actions.map(a => a.id), ['open'])
  assert.equal(publishActivity({ id: 'p', status: 'published' }).extra, undefined)
})

test('拖入音视频提取字幕：转写完成后自动存成笔记并提醒', async () => {
  const { saveTranscriptNote } = await import('../src/state/transcribe-jobs.js')
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, options) => { calls.push([url, options?.method, JSON.parse(options.body)]); return { ok: true, json: async () => ({}) } }
  try {
    await saveTranscriptNote({ result: { duration: 125, lines: [{ text: '大家好。' }, { text: '今天聊聊 <灵动岛>！' }] } }, '访谈')
    const [url, method, note] = calls[0]
    assert.match(url, /^\/api\/notes\//)
    assert.equal(method, 'PUT')
    assert.equal(note.title, '转写 · 访谈')
    assert.equal(note.category, '转写稿')
    assert.match(note.content, /访谈 · 语音转写，02:05/)
    assert.ok(note.contentHtml.includes('&lt;灵动岛&gt;'))
    await assert.rejects(() => saveTranscriptNote({ result: { lines: [] } }, 'x'), /没有识别出文字/)
  } finally { globalThis.fetch = original }
})
