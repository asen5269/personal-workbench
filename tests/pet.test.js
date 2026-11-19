import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import sharp from 'sharp'
import { registerPet, normalizeManifest } from '../server/lib/pet.js'
import {
  DROWSY_AFTER, PET_MAX_HEIGHT, assetBox, chooseNext, clampSize, displayHeight, fall, finishedJobs, floorY, jobBubble, pickAsset, resolveMode, shouldFlip, stepToward, walkRange,
} from '../src/utils/pet-brain.js'

function multipart(file, fields = {}) {
  const boundary = 'pet-test-boundary', parts = []
  for (const [name, value] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`))
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), file.buffer, Buffer.from('\r\n'))
  parts.push(Buffer.from(`--${boundary}--\r\n`))
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } }
}

test('桌宠素材：上传、改帧数、换格式、删除', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pet-'))
  const app = Fastify()
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }) })
  registerPet(app, { directory })

  assert.deepEqual((await app.inject('/api/pet')).json(), { slots: {} })
  assert.equal((await app.inject('/api/pet/files/idle')).statusCode, 404)
  assert.equal((await app.inject({ method: 'PUT', url: '/api/pet/slots/unknown', ...multipart({ name: 'a.png', buffer: Buffer.from('x') }) })).statusCode, 404)

  const png = await sharp({ create: { width: 120, height: 40, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0 } } }).png().toBuffer()
  const uploaded = await app.inject({ method: 'PUT', url: '/api/pet/slots/walk', ...multipart({ name: 'walk.png', buffer: png }, { frames: 3, fps: 12 }) })
  assert.equal(uploaded.statusCode, 200, uploaded.body)
  const walk = uploaded.json().slots.walk
  assert.equal(walk.frames, 3)
  assert.equal(walk.fps, 12)
  assert.match(walk.url, /^\/api\/pet\/files\/walk\?v=\d+$/)

  const file = await app.inject(walk.url)
  assert.equal(file.statusCode, 200)
  assert.equal(file.headers['content-type'], 'image/png')
  assert.equal(file.rawPayload.length, png.length)

  const patched = await app.inject({ method: 'PATCH', url: '/api/pet/slots/walk', payload: { frames: 999, fps: 0 } })
  assert.deepEqual([patched.json().slots.walk.frames, patched.json().slots.walk.fps], [60, 1])
  assert.equal((await app.inject({ method: 'PATCH', url: '/api/pet/slots/idle', payload: { frames: 2 } })).statusCode, 404)

  // 记下生成提示词：只改提示词不换版本号（桌宠不用重新加载图片），控制字符被去掉、换行保留
  const version = patched.json().slots.walk.version
  const prompted = (await app.inject({ method: 'PATCH', url: '/api/pet/slots/walk', payload: { prompt: '一只猫\n走路\u0007', promptNote: '以待机图为参考' } })).json().slots.walk
  assert.equal(prompted.prompt, '一只猫\n走路')
  assert.equal(prompted.promptNote, '以待机图为参考')
  assert.equal(prompted.version, version)
  // 清空提示词时来源说明一起去掉
  const cleared = (await app.inject({ method: 'PATCH', url: '/api/pet/slots/walk', payload: { prompt: '' } })).json().slots.walk
  assert.equal(cleared.prompt, undefined)
  assert.equal(cleared.promptNote, undefined)
  // 上传时可以一起带提示词；之后再换图没带提示词，旧提示词就不再保留
  const withPrompt = (await app.inject({ method: 'PUT', url: '/api/pet/slots/walk', ...multipart({ name: 'walk.png', buffer: png }, { prompt: '新提示词' }) })).json().slots.walk
  assert.equal(withPrompt.prompt, '新提示词')
  assert.equal(withPrompt.frames, 60)

  // 不是图片的文件被拒绝
  const bad = await app.inject({ method: 'PUT', url: '/api/pet/slots/idle', ...multipart({ name: 'x.png', buffer: Buffer.from('<script>alert(1)</script>') }) })
  assert.equal(bad.statusCode, 400)

  // 换成 GIF：旧的 PNG 文件被删掉，帧数沿用
  const gif = await sharp({ create: { width: 10, height: 10, channels: 4, background: 'blue' } }).gif().toBuffer()
  const replaced = (await app.inject({ method: 'PUT', url: '/api/pet/slots/walk', ...multipart({ name: 'walk.gif', buffer: gif }) })).json()
  assert.equal(replaced.slots.walk.frames, 60)
  assert.deepEqual((await readdir(directory)).filter(name => name.startsWith('walk')), ['walk.gif'])
  assert.equal((await app.inject(replaced.slots.walk.url)).headers['content-type'], 'image/gif')

  const removed = (await app.inject({ method: 'DELETE', url: '/api/pet/slots/walk' })).json()
  assert.deepEqual(removed, { slots: {} })
  assert.deepEqual((await readdir(directory)).filter(name => name.startsWith('walk')), [])
})

test('清单只保留认识的动作和安全的文件名', () => {
  const manifest = normalizeManifest({ slots: {
    idle: { file: 'idle.png', mime: 'image/png', frames: 4, fps: 10, version: 1 },
    walk: { file: '../../etc/passwd', frames: 1 },
    other: { file: 'other.png' },
  } })
  assert.deepEqual(Object.keys(manifest.slots), ['idle'])
})

test('待机结束后：犯困了会睡、能走就走、走的距离不会太短', () => {
  const seq = values => { let i = 0; return () => values[i++ % values.length] }
  assert.equal(chooseNext({ rng: seq([0.1, 0.5]), walk: true, quietFor: DROWSY_AFTER, x: 100, range: [0, 1000] }).mode, 'sleep')
  const walking = chooseNext({ rng: seq([0.5, 0.101, 0.5]), walk: true, quietFor: 0, x: 100, range: [0, 1000] })
  assert.equal(walking.mode, 'walk')
  assert.ok(Math.abs(walking.target - 100) >= 60 && walking.target >= 0 && walking.target <= 1000)
  assert.equal(chooseNext({ rng: seq([0.5]), walk: false, quietFor: 0, x: 100, range: [0, 1000] }).mode, 'idle')
  // 屏幕太窄就不走
  assert.equal(chooseNext({ rng: seq([0.5]), walk: true, quietFor: 0, x: 10, range: [0, 40] }).mode, 'idle')
})

test('走路、下落和地面', () => {
  assert.deepEqual(stepToward(0, 100, 50, 1000), { x: 50, arrived: false })
  assert.deepEqual(stepToward(90, 100, 50, 1000), { x: 100, arrived: true })
  assert.deepEqual(stepToward(100, 0, 50, 1000), { x: 50, arrived: false })
  let state = { y: 0, velocity: 0, landed: false }
  for (let i = 0; i < 100 && !state.landed; i++) state = fall(state.y, state.velocity, 500, 50)
  assert.deepEqual(state, { y: 500, velocity: 0, landed: true })
  assert.equal(floorY([0, 25, 1440, 875], 270), 630)
  assert.deepEqual(walkRange([0, 0, 1440, 900], 260, 100), [-80, 1260])
})

test('动作优先级和素材选择', () => {
  const base = { base: 'walk', dragging: false, falling: false, happy: false, manualSleep: false, dancing: false }
  assert.equal(resolveMode(base), 'walk')
  assert.equal(resolveMode({ ...base, dancing: true }), 'dance')
  assert.equal(resolveMode({ ...base, dancing: true, manualSleep: true }), 'sleep')
  assert.equal(resolveMode({ ...base, base: 'sleep', dancing: true }), 'dance')
  assert.equal(resolveMode({ ...base, happy: true, manualSleep: true }), 'happy')
  assert.equal(resolveMode({ ...base, dragging: true, happy: true }), 'drag')
  // 鼠标停在身上：走路暂停成待机，其他动作不受影响
  assert.equal(resolveMode({ ...base, hovered: true }), 'idle')
  assert.equal(resolveMode({ ...base, base: 'sleep', hovered: true }), 'sleep')
  assert.equal(resolveMode({ ...base, hovered: true, dancing: true }), 'dance')
  const slots = { idle: { url: 'i' }, walk: { url: 'w' } }
  assert.equal(pickAsset(slots, 'walk').url, 'w')
  assert.equal(pickAsset(slots, 'sleep').url, 'i')
  assert.equal(pickAsset({}, 'sleep'), null)
})

test('尺寸、序列帧比例和翻转', () => {
  assert.equal(clampSize(10), 64)
  assert.equal(clampSize('abc'), 96)
  assert.deepEqual(assetBox({ width: 400, height: 100 }, 4, 100), { width: 100, height: 100 })
  // 很宽的素材：最宽 340，高度跟着缩
  assert.deepEqual(assetBox({ width: 400, height: 100 }, 1, 100), { width: 340, height: 85 })
  assert.deepEqual(assetBox(null, 1, 80), { width: 80, height: 80 })
  // 一般宠物（猫，单帧 303×400）：大小就是高度
  assert.equal(displayHeight({ width: 303 * 14, height: 400 }, 14, 160), 160)
  // 站着的人（单帧 90×400）：按面积放大，不超过上限；所有动作用同一个高度
  const tall = displayHeight({ width: 90 * 14, height: 400 }, 14, 160)
  assert.ok(tall > 160 * 1.6 && tall <= PET_MAX_HEIGHT, String(tall))
  assert.equal(displayHeight({ width: 90, height: 400 }, 1, 64), Math.round(64 * Math.sqrt(0.75 / 0.225)))
  const person = assetBox({ width: 90 * 4, height: 400 }, 4, 160, tall)
  assert.ok(Math.abs(person.height - tall) <= 1 && person.width === Math.round(tall * 0.225), JSON.stringify(person))
  assert.equal(displayHeight(null, 1, 120), 120)
  assert.equal(shouldFlip('right', 'right'), false)
  assert.equal(shouldFlip('right', 'left'), true)
  assert.equal(shouldFlip('left', 'right'), true)
})

test('只有亲眼看着结束的后台任务才报喜', () => {
  const previous = new Map([['image:1', 'running'], ['video:2', 'done'], ['music', 'running'], ['publish:3', 'running']])
  const list = [
    { id: 'image:1', kind: 'image', status: 'done', subtitle: '已生成 2 张' },
    { id: 'video:2', kind: 'video', status: 'done' },
    { id: 'music', kind: 'music', status: 'done' },
    { id: 'publish:3', kind: 'publish', status: 'failed', subtitle: '登录失效' },
    { id: 'image:4', kind: 'image', status: 'done' },
  ]
  assert.deepEqual(finishedJobs(previous, list).map(item => item.id), ['image:1', 'publish:3'])
  assert.deepEqual(jobBubble(list[0]), { title: '图片生成完成啦', body: '已生成 2 张', mood: 'happy' })
  assert.equal(jobBubble(list[3]).mood, 'sad')
})
