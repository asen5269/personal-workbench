import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import sharp from 'sharp'
import { registerPet } from '../server/lib/pet.js'
import { registerPetStudio, basePrompt, cleanStudioConfig, friendlyError } from '../server/lib/pet-studio.js'
import { SPRITE_HEIGHT, contentBox, gridSprite, loadRaw, retimeOrder, stillSprite } from '../server/lib/pet-sprites.js'

const config = { baseUrl: 'https://img.example.com/v1/', apiKey: 'sk-test-secret', model: 'gpt-image-2.6' }
const json = data => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })

// 假角色：透明底上的一块不透明色块；宫格图 4 个格子各一块
const blob = (width, height) => sharp({ create: { width, height, channels: 4, background: { r: 90, g: 100, b: 120, alpha: 1 } } }).png().toBuffer()
async function still(size = 1024) {
  return sharp({ create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: await blob(500, 700), left: 262, top: 200 }]).png().toBuffer()
}
async function grid(size = 1536) {
  const half = size / 2, piece = await blob(300, 500)
  return sharp({ create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => ({ input: piece, left: x * half + 200, top: y * half + 180 }))).png().toBuffer()
}
// 走路 12 帧：2368×1776，4 列 3 行，每格 592×592
async function grid12() {
  const piece = await blob(200, 460)
  const cells = []
  for (let y = 0; y < 3; y++) for (let x = 0; x < 4; x++) cells.push({ input: piece, left: x * 592 + 196, top: y * 592 + 100 })
  return sharp({ create: { width: 2368, height: 1776, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite(cells).png().toBuffer()
}

/** 模拟图片接口：提示词里写了宫格就返回 4 宫格，否则返回单张；singleGrid 为 true 时宫格也只给单张 */
function mockProvider({ singleGrid = false, delay = 0, slowGrid = 0, dropSleepGrid = false, noTwelve = false } = {}) {
  const calls = []
  const fetchImpl = async (url, options) => {
    const prompt = options.body instanceof FormData ? options.body.get('prompt') : JSON.parse(options.body).prompt
    const body = options.body instanceof FormData ? Object.fromEntries(options.body.entries()) : JSON.parse(options.body)
    calls.push({ url, prompt, size: body.size, edit: url.endsWith('/images/edits'), auth: options.headers.Authorization })
    if (delay) await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, delay)
      options.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(Object.assign(Error('aborted'), { name: 'AbortError' })) })
    })
    if (prompt.includes('TWELVE separate copies')) return json({ data: [{ b64_json: (singleGrid || noTwelve ? await grid() : await grid12()).toString('base64') }] })
    const isGrid = prompt.includes('FOUR separate copies')
    if (dropSleepGrid && prompt.includes('curled up asleep')) throw new TypeError('terminated')
    if (slowGrid && isGrid && prompt.includes('curled up asleep')) await new Promise(resolve => setTimeout(resolve, slowGrid))
    const image = isGrid && !singleGrid ? await grid() : await still()
    return json({ data: [{ b64_json: image.toString('base64') }] })
  }
  return { fetchImpl, calls }
}

async function setup(t, provider) {
  const directory = await mkdtemp(join(tmpdir(), 'pet-studio-'))
  const app = Fastify({ bodyLimit: 40 * 1024 * 1024 })
  const petStore = registerPet(app, { directory: join(directory, 'pet') })
  registerPetStudio(app, { petStore, fetchImpl: provider.fetchImpl, directory: join(directory, 'studio') })
  await app.ready()
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }) })
  return { app, directory }
}
async function finish(app, id) {
  for (let i = 0; i < 400; i++) {
    const job = (await app.inject(`/api/pet-studio/jobs/${id}`)).json()
    if (job.status !== 'running') return job
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw Error('没有生成完')
}
const create = (app, payload) => app.inject({ method: 'POST', url: '/api/pet-studio/jobs', payload: { config, ...payload } })

test('接口配置和提示词', () => {
  assert.throws(() => cleanStudioConfig({ ...config, model: 'gpt-image-2' }), /不支持透明背景/)
  assert.equal(cleanStudioConfig(config).baseUrl, 'https://img.example.com/v1')
  assert.match(basePrompt({ description: '一只英短蓝猫' }), /^一只英短蓝猫[\s\S]*transparent background/)
  assert.match(basePrompt({ description: '', photo: true }), /reference photo[\s\S]*photorealistic/)
  assert.match(basePrompt({ description: '换成橘色', parent: true }), /^Modify the character[\s\S]*换成橘色/)
  assert.equal(friendlyError(new TypeError('terminated')), '和服务商的连接中断了，可以重做这个动作')
  assert.match(friendlyError(new TypeError('fetch failed')), /连不上服务商/)
  assert.equal(friendlyError(Error('服务商报错：额度不足')), '服务商报错：额度不足')
})

test('每个动作做好就能看到；连接中断的动作给出中文提示', async t => {
  const provider = mockProvider({ slowGrid: 400 })
  const { app } = await setup(t, provider)
  const { id } = (await create(app, { description: '一只小猫' })).json()
  // 睡觉动画还在生成时，其他 5 个动作已经拼好
  let during
  for (let i = 0; i < 300; i++) {
    during = (await app.inject(`/api/pet-studio/jobs/${id}`)).json()
    if (during.status !== 'running' || Object.keys(during.outputs).length >= 5) break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(during.status, 'running')
  assert.deepEqual(Object.keys(during.outputs).sort(), ['dance', 'drag', 'happy', 'idle', 'walk'])
  const job = await finish(app, id)
  assert.equal(job.status, 'done')
  assert.equal(job.outputs.sleep.frames, 10)
  // 先拼好的动作最后不会再拼一遍（预览不用重新加载）
  assert.equal(job.outputs.happy.url, during.outputs.happy.url)

  const dropped = mockProvider({ dropSleepGrid: true })
  const second = await setup(t, dropped)
  const broken = await finish(second.app, (await create(second.app, { description: '一只小狗' })).json().id)
  assert.equal(broken.status, 'partial')
  assert.equal(broken.steps.find(step => step.key === 'sleepGrid').error, '和服务商的连接中断了，可以重做这个动作')
  assert.equal(broken.outputs.sleep.frames, 1)
  assert.equal(broken.steps.find(step => step.key === 'compose').status, 'done')
})

test('说一句话：生成 6 个动作，换上桌宠', async t => {
  const provider = mockProvider()
  const { app } = await setup(t, provider)

  assert.equal((await create(app, { description: '' })).statusCode, 400)
  const started = await create(app, { description: '一只英短蓝猫' })
  assert.equal(started.statusCode, 202, started.body)
  assert.equal(started.json().status, 'running')
  // 同时只能跑一只
  assert.equal((await create(app, { description: '再来一只' })).statusCode, 429)

  const job = await finish(app, started.json().id)
  assert.equal(job.status, 'done', job.error)
  assert.deepEqual(Object.keys(job.outputs).sort(), ['dance', 'drag', 'happy', 'idle', 'sleep', 'walk'])
  // 走路 12 帧（一张 4×3 的图），自动排成 24 帧/秒的一秒循环；待机、睡觉还是 4 帧宫格
  assert.deepEqual([job.outputs.idle.frames, job.outputs.walk.frames, job.outputs.sleep.frames, job.outputs.happy.frames], [14, 24, 10, 1])
  assert.equal(job.outputs.walk.fps, 24)
  assert.equal(provider.calls.find(call => call.prompt.includes('TWELVE')).size, '2368x1776')
  // 第一张文字生成，其余都以图改图保持同一个角色；Key 不写进记录
  assert.equal(provider.calls.length, 8)
  assert.equal(provider.calls[0].edit, false)
  assert.ok(provider.calls.slice(1).every(call => call.edit))
  assert.ok(provider.calls.every(call => call.auth === 'Bearer sk-test-secret'))
  assert.doesNotMatch(JSON.stringify((await app.inject('/api/pet-studio/jobs')).json()), /sk-test-secret/)

  const image = await app.inject(job.outputs.walk.url)
  assert.equal(image.headers['content-type'], 'image/png')
  const meta = await sharp(image.rawPayload).metadata()
  assert.equal(meta.height, SPRITE_HEIGHT)
  assert.equal((await app.inject(`/api/pet-studio/jobs/${job.id}/files/job.json`)).statusCode, 404)

  const applied = await app.inject({ method: 'POST', url: `/api/pet-studio/jobs/${job.id}/apply`, payload: {} })
  assert.equal(applied.statusCode, 200, applied.body)
  const slots = applied.json().pet.slots
  assert.deepEqual([slots.idle.frames, slots.idle.fps, slots.walk.frames, slots.walk.fps], [14, 4, 24, 24])
  assert.match(slots.idle.prompt, /一只英短蓝猫/)
  assert.match(slots.idle.promptNote, /桌宠工坊/)
  assert.ok(applied.json().job.applied)

  // 只重做一个动作
  provider.calls.length = 0
  const redo = await app.inject({ method: 'POST', url: `/api/pet-studio/jobs/${job.id}/redo`, payload: { config, slot: 'happy' } })
  assert.equal(redo.statusCode, 202, redo.body)
  const redone = await finish(app, job.id)
  assert.equal(redone.status, 'done')
  assert.equal(provider.calls.length, 1)
  assert.notEqual(redone.outputs.happy.url, job.outputs.happy.url)
  assert.equal(redone.outputs.walk.url, job.outputs.walk.url)

  // 在这一只基础上修改：以它的待机图为参考
  provider.calls.length = 0
  const child = await create(app, { description: '换成橘色', parentId: job.id })
  assert.equal(child.statusCode, 202, child.body)
  await finish(app, child.json().id)
  assert.ok(provider.calls[0].edit)
  assert.match(provider.calls[0].prompt, /^Modify the character/)

  assert.equal((await app.inject({ method: 'DELETE', url: `/api/pet-studio/jobs/${job.id}` })).statusCode, 200)
  assert.equal((await app.inject(`/api/pet-studio/jobs/${job.id}`)).statusCode, 404)
})

test('上传照片；宫格画不出来时用静态图代替', async t => {
  const provider = mockProvider({ singleGrid: true })
  const { app, directory } = await setup(t, provider)
  const photo = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: 'gray' } }).jpeg().toBuffer()
  assert.equal((await create(app, { description: '', photo: 'data:image/png;base64,' + Buffer.from('nope').toString('base64') })).statusCode, 400)
  const started = await create(app, { description: '', photo: `data:image/jpeg;base64,${photo.toString('base64')}` })
  assert.equal(started.statusCode, 202, started.body)
  const job = await finish(app, started.json().id)
  assert.equal(job.status, 'done')
  assert.ok(provider.calls[0].edit)
  assert.match(provider.calls[0].prompt, /reference photo/)
  // 待机、睡觉宫格各试 2 次；走路试 12 帧 2 次 + 4 帧 1 次；然后放弃。再加 1 张形象 + 4 张静态
  assert.equal(provider.calls.length, 12)
  assert.ok(provider.calls.some(call => call.prompt.startsWith('IMPORTANT')))
  assert.deepEqual([job.outputs.idle.frames, job.outputs.walk.frames, job.outputs.sleep.frames], [1, 1, 1])
  assert.ok(job.steps.find(step => step.key === 'walkGrid').warn)
  // 照片缩到 1536 以内存成 PNG
  const saved = await sharp(join(directory, 'studio', job.id, 'photo.png')).metadata()
  assert.deepEqual([saved.format, saved.width], ['png', 1536])
})

test('生成中可以停止，已经生成的形象保留', async t => {
  const provider = mockProvider({ delay: 60 })
  const { app } = await setup(t, provider)
  const { id } = (await create(app, { description: '一只小狗' })).json()
  // 等形象生成好、开始做其他动作时停止
  for (let i = 0; i < 200; i++) {
    const job = (await app.inject(`/api/pet-studio/jobs/${id}`)).json()
    if (job.base) break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.deepEqual((await app.inject({ method: 'DELETE', url: `/api/pet-studio/jobs/${id}` })).json(), { ok: true, stopped: true })
  const job = await finish(app, id)
  assert.equal(job.status, 'cancelled')
  assert.ok(job.outputs.idle)
  assert.ok(job.steps.some(step => step.error === '已停止'))
  // 停止后可以再发新的
  assert.equal((await create(app, { description: '再来' })).statusCode, 202)
  await finish(app, (await app.inject('/api/pet-studio/jobs')).json().items.at(-1).id)
})

test('瘦高的角色（站着的人）：躺下睡觉、走路不会被压成一条', async () => {
  const canvas = (w, h, pieces) => sharp({ create: { width: w, height: h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite(pieces).png().toBuffer()
  // 站着：220×1000；躺着：970×430
  const standing = await canvas(1024, 1024, [{ input: await blob(220, 1000), left: 400, top: 12 }])
  const lying = await canvas(1024, 1024, [{ input: await blob(970, 430), left: 27, top: 500 }])
  const reference = contentBox(await loadRaw(standing))
  const idle = await stillSprite(standing, reference, 1)
  const sleep = await stillSprite(lying, reference, 0.62, { maxLength: 1 })
  const idleMeta = await sharp(idle.buffer).metadata(), sleepMeta = await sharp(sleep.buffer).metadata()
  assert.equal(idleMeta.height, SPRITE_HEIGHT)
  assert.equal(sleepMeta.height, SPRITE_HEIGHT)
  // 躺着的画布比站着的宽；躺着的长度和站着的身高差不多（不会比站着还长）
  assert.ok(sleepMeta.width > idleMeta.width * 3, `${sleepMeta.width} vs ${idleMeta.width}`)
  const standBox = contentBox(await loadRaw(idle.buffer)), lieBox = contentBox(await loadRaw(sleep.buffer))
  assert.ok(Math.abs(lieBox.width - standBox.height) <= 2, `${lieBox.width} vs ${standBox.height}`)
  assert.ok(lieBox.height > SPRITE_HEIGHT * 0.3, String(lieBox.height))
  // 走路的 4 帧：比站着宽一些也完整放下，高度接近站着
  const walk = await gridSprite(await grid(), reference, 0.94, { anchor: 'union' })
  const walkMeta = await sharp(walk.buffer).metadata()
  const frameWidth = walkMeta.width / walk.frames
  const frame = contentBox(await loadRaw(walk.buffer, { left: 0, top: 0, width: frameWidth, height: SPRITE_HEIGHT }))
  assert.ok(frame.height > standBox.height * 0.9, `${frame.height} vs ${standBox.height}`)
})

test('走路 12 帧画不对时退回 4 帧', async t => {
  const provider = mockProvider({ noTwelve: true })
  const { app } = await setup(t, provider)
  const job = await finish(app, (await create(app, { description: '一只小猫' })).json().id)
  assert.equal(job.status, 'done')
  assert.deepEqual([job.outputs.walk.frames, job.outputs.walk.fps], [4, 6])
  assert.match(job.steps.find(step => step.key === 'walkGrid').warn, /12 帧没画对/)
  assert.equal(provider.calls.filter(call => call.prompt.includes('TWELVE')).length, 2)
})

test('走路节奏：几乎一样的帧少停，总长不变；按上半身对齐不前后晃', async () => {
  const order = retimeOrder([0.1, 0.001, 0.001, 0.1, 0.3, 0.02, 0.2, 0.1, 0.1, 0.06, 0.25, 0.05], { ticks: 24 })
  assert.equal(order.length, 24)
  assert.ok(order.every((frame, i) => i === 0 || frame >= order[i - 1]), '帧号按顺序')
  assert.ok(order.filter(frame => frame === 5).length > order.filter(frame => frame === 12).length, '变化大的多停')
  assert.ok(order.filter(frame => frame === 2 || frame === 3).length <= 2, '几乎一样的帧最多各停一格')
  assert.deepEqual(retimeOrder([1, 1, 1, 1, 1, 1], { ticks: 12 }), [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6])

  // 4 格里人站的位置各不一样（左右差 120 像素）：按上半身对齐后，每帧上半身中心一样
  const piece = await sharp({ create: { width: 120, height: 400, channels: 4, background: { r: 90, g: 100, b: 120, alpha: 1 } } }).png().toBuffer()
  const cells = [[0, 0, 60], [1, 0, 180], [0, 1, 100], [1, 1, 300]].map(([x, y, offset]) => ({ input: piece, left: x * 512 + offset, top: y * 512 + 60 }))
  const sheet = await sharp({ create: { width: 1024, height: 1024, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite(cells).png().toBuffer()
  const reference = { left: 0, top: 0, width: 120, height: 400 }
  const result = await gridSprite(sheet, reference, 1, { anchor: 'torso', retime: { ticks: 8 } })
  assert.deepEqual([result.frames, result.fps], [8, 8])
  const meta = await sharp(result.buffer).metadata(), width = meta.width / 8
  const lefts = []
  for (let i = 0; i < 8; i++) lefts.push(contentBox(await loadRaw(result.buffer, { left: i * width, top: 0, width, height: meta.height })).left)
  assert.equal(new Set(lefts).size, 1, lefts.join(','))
})
