import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { registerImageStudio, cleanImageRequest } from '../server/lib/image-studio.js'
import { sniffResult } from '../server/lib/send-file.js'

const config = { baseUrl: 'https://img.example.com/v1/', apiKey: 'sk-test-secret', model: 'gpt-image-2.6-flare' }
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-png-body')])
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.from('fake-gif-frames')])
const SVG = Buffer.from('<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#8ecfa5"/></svg>')
const dataUrl = buffer => `data:image/png;base64,${buffer.toString('base64')}`
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
const result = buffer => json({ data: [{ b64_json: buffer.toString('base64') }] })

async function setup(t, fetchImpl) {
  const directory = mkdtempSync(join(tmpdir(), 'workbench-formats-'))
  const app = Fastify()
  registerImageStudio(app, new Database(':memory:'), { fetchImpl, directory })
  await app.ready()
  t.after(() => app.close())
  return { app, directory }
}
const generate = (app, payload) => app.inject({ method: 'POST', url: '/api/images/generate', payload: { config, ...payload } })
async function finish(app, id) {
  for (let i = 0; i < 100; i++) {
    const job = (await app.inject('/api/images/jobs/' + id)).json()
    if (job.status !== 'running') return job
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw Error('任务没有结束')
}

test('格式识别：位图、GIF、SVG 都认；SVG 里有脚本、外部内容标记为不安全；其他内容不认', () => {
  assert.equal(sniffResult(PNG).mime, 'image/png')
  assert.deepEqual(sniffResult(GIF), { mime: 'image/gif', ext: 'gif' })
  assert.deepEqual(sniffResult(Buffer.from('GIF87a....')), { mime: 'image/gif', ext: 'gif' })
  assert.deepEqual(sniffResult(SVG), { mime: 'image/svg+xml', ext: 'svg', unsafe: false })
  assert.equal(sniffResult(Buffer.from('<svg viewBox="0 0 1 1"/>')).ext, 'svg')
  assert.equal(sniffResult(Buffer.from('﻿  <!-- c --><svg></svg>')).ext, 'svg')
  for (const bad of ['<svg><script>alert(1)</script></svg>', '<svg onload="x()"></svg>', '<svg><a href="javascript:x()"/></svg>', '<svg><foreignObject/></svg>', '<svg><iframe/></svg>']) assert.equal(sniffResult(Buffer.from(bad)).unsafe, true, bad)
  assert.equal(sniffResult(Buffer.from('<html><svg></svg></html>')), null)
  assert.equal(sniffResult(Buffer.from('plain text')), null)
})

test('参数校验：数量最多 10，GIF 帧数和时长范围，SVG 只能 1 张且不能带参考图，复杂度取值', () => {
  assert.equal(cleanImageRequest({ prompt: 'x', n: 10 }).n, 10)
  assert.throws(() => cleanImageRequest({ prompt: 'x', n: 11 }), /最多生成 10 张/)
  assert.equal(cleanImageRequest({ prompt: 'x', quality: 'xhigh' }).quality, 'xhigh')
  assert.equal(cleanImageRequest({ prompt: 'x', quality: 'max' }).quality, 'max')
  assert.equal(cleanImageRequest({ prompt: 'x', complexity: 'low' }).complexity, 'low')
  assert.throws(() => cleanImageRequest({ prompt: 'x', complexity: 'extreme' }), /复杂度/)
  assert.throws(() => cleanImageRequest({ prompt: 'x', outputFormat: 'gif', frameCount: 1 }), /帧数要在 2 到 16/)
  assert.throws(() => cleanImageRequest({ prompt: 'x', outputFormat: 'gif', frameCount: 17 }), /帧数/)
  assert.throws(() => cleanImageRequest({ prompt: 'x', outputFormat: 'gif', frameDurationMs: 10 }), /每帧时长要在 20 到 2000/)
  assert.throws(() => cleanImageRequest({ prompt: 'x', outputFormat: 'gif', frameDurationMs: 2001 }), /每帧时长/)
  assert.throws(() => cleanImageRequest({ prompt: 'x', outputFormat: 'svg', n: 2 }), /SVG.*只能生成 1 张/)
  assert.throws(() => cleanImageRequest({ prompt: 'x', outputFormat: 'svg', references: [dataUrl(PNG)] }), /只能用文字生成/)
  assert.throws(() => cleanImageRequest({ prompt: 'x', outputFormat: 'svg', svgModel: 'bad model;rm' }), /SVG 编写模型/)
  const gif = cleanImageRequest({ prompt: 'x', outputFormat: 'gif', frameCount: '6', frameDurationMs: 120 })
  assert.deepEqual([gif.frameCount, gif.frameDurationMs], [6, 120])
  // 帧数和时长只对 GIF 有意义，其他格式即使传了也不发
  const png = cleanImageRequest({ prompt: 'x', outputFormat: 'png', frameCount: 6, frameDurationMs: 120 })
  assert.deepEqual([png.frameCount, png.frameDurationMs], [undefined, undefined])
})

test('GIF：请求里带帧数、时长、复杂度和质量；结果存成 .gif 并按 image/gif 提供', async t => {
  const calls = []
  const { app, directory } = await setup(t, async (url, options) => { calls.push({ url, body: JSON.parse(options.body) }); return result(GIF) })
  const started = await generate(app, { prompt: '一盏灯笼摇摆', outputFormat: 'gif', frameCount: 12, frameDurationMs: 120, complexity: 'medium', quality: 'max', size: '1024x1024' })
  assert.equal(started.statusCode, 202)
  const job = await finish(app, started.json().id)
  assert.equal(job.status, 'done')
  assert.deepEqual(calls[0].body, { model: 'gpt-image-2.6-flare', prompt: '一盏灯笼摇摆', n: 1, size: '1024x1024', quality: 'max', output_format: 'gif', complexity: 'medium', frame_count: 12, frame_duration_ms: 120 })
  assert.equal(calls[0].url, 'https://img.example.com/v1/images/generations')
  assert.equal(job.items[0].mime, 'image/gif')
  assert.ok(readdirSync(directory)[0].endsWith('.gif'))
  const file = await app.inject(`/api/images/${job.items[0].id}/file`)
  assert.equal(file.headers['content-type'], 'image/gif')
  assert.deepEqual(file.rawPayload, GIF)
  assert.match((await app.inject(`/api/images/${job.items[0].id}/file?download=1`)).headers['content-disposition'], /\.gif$/)
})

test('GIF 带参考图：走图片编辑接口，帧数和时长作为表单字段', async t => {
  const calls = []
  const { app } = await setup(t, async (url, options) => { calls.push({ url, body: options.body }); return result(GIF) })
  const job = await finish(app, (await generate(app, { prompt: '让它动起来', outputFormat: 'gif', frameCount: 8, references: [dataUrl(PNG)] })).json().id)
  assert.equal(job.status, 'done')
  assert.equal(calls[0].url, 'https://img.example.com/v1/images/edits')
  assert.ok(calls[0].body instanceof FormData)
  assert.equal(calls[0].body.get('output_format'), 'gif')
  assert.equal(calls[0].body.get('frame_count'), '8')
  assert.equal(calls[0].body.get('frame_duration_ms'), null)
  assert.equal(job.items[0].mode, 'edit')
})

test('SVG：只走生成接口、n 固定为 1，可带 svg.model；结果存成 .svg，文件响应带沙箱安全头', async t => {
  const calls = []
  const { app } = await setup(t, async (url, options) => { calls.push({ url, body: JSON.parse(options.body) }); return result(SVG) })
  const job = await finish(app, (await generate(app, { prompt: '面包图标', outputFormat: 'svg', svgModel: 'gpt-5.5', quality: 'high' })).json().id)
  assert.equal(job.status, 'done')
  assert.deepEqual(calls[0].body, { model: 'gpt-image-2.6-flare', prompt: '面包图标', n: 1, quality: 'high', output_format: 'svg', svg: { model: 'gpt-5.5' } })
  assert.equal(job.items[0].mime, 'image/svg+xml')
  const file = await app.inject(`/api/images/${job.items[0].id}/file`)
  assert.equal(file.headers['content-type'], 'image/svg+xml')
  assert.match(file.headers['content-security-policy'], /^sandbox;/)
  assert.match(file.headers['content-security-policy'], /default-src 'none'/)
  assert.equal(file.headers['x-content-type-options'], 'nosniff')
  assert.equal(file.body, SVG.toString())

  // 不填 svg.model 时不发 svg 对象
  await finish(app, (await generate(app, { prompt: '再来一个', outputFormat: 'svg' })).json().id)
  assert.equal('svg' in calls[1].body, false)

  // 位图文件不带这个头
  const other = await setup(t, async () => result(PNG))
  const png = await finish(other.app, (await generate(other.app, { prompt: 'p' })).json().id)
  assert.equal((await other.app.inject(`/api/images/${png.items[0].id}/file`)).headers['content-security-policy'], undefined)
})

test('SVG 含脚本或外部内容：当成无效结果丢弃，不留下文件；校验不通过的 SVG 请求直接 400', async t => {
  const evil = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>fetch("/api/tasks")</script></svg>')
  const { app, directory } = await setup(t, async () => result(evil))
  const job = await finish(app, (await generate(app, { prompt: 'x', outputFormat: 'svg' })).json().id)
  assert.equal(job.status, 'failed')
  assert.match(job.error, /含有脚本或外部内容，已丢弃/)
  assert.equal(readdirSync(directory).length, 0)

  assert.equal((await generate(app, { prompt: 'x', outputFormat: 'svg', n: 3 })).statusCode, 400)
  const withReference = await generate(app, { prompt: 'x', outputFormat: 'svg', references: [dataUrl(PNG)] })
  assert.equal(withReference.statusCode, 400)
  assert.match(withReference.json().error, /只能用文字生成/)
})

test('超高、最高质量原样发给服务商；数量最多 10', async t => {
  const calls = []
  const { app } = await setup(t, async (url, options) => { calls.push(JSON.parse(options.body)); return json({ data: Array.from({ length: calls[calls.length - 1].n }, () => ({ b64_json: PNG.toString('base64') })) }) })
  const job = await finish(app, (await generate(app, { prompt: 'x', quality: 'xhigh', n: 10 })).json().id)
  assert.equal(job.status, 'done')
  assert.equal(job.items.length, 10)
  assert.equal(calls[0].quality, 'xhigh')
  assert.equal(calls[0].n, 10)
})
