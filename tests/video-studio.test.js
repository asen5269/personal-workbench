import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { registerVideoStudio, cleanVideoRequest } from '../server/lib/video-studio.js'

const config = { baseUrl: 'https://video.example.com/v1/', apiKey: 'sk-test-secret', model: 'sora-2' }
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-png-body')])
const MP4 = Buffer.from('0123456789abcdefghij')
const dataUrl = buffer => `data:image/png;base64,${buffer.toString('base64')}`
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

async function setup(t, fetchImpl) {
  const directory = mkdtempSync(join(tmpdir(), 'workbench-videos-'))
  const app = Fastify(), db = new Database(':memory:')
  registerVideoStudio(app, db, { fetchImpl, directory })
  await app.ready()
  t.after(() => app.close())
  return { app, db, directory }
}
const generate = (app, payload) => app.inject({ method: 'POST', url: '/api/videos/generate', payload })
const sync = (app, id, body = { config }) => app.inject({ method: 'POST', url: `/api/videos/${id}/sync`, payload: body })

test('参数校验：提示词、分辨率、时长、参考图', () => {
  assert.throws(() => cleanVideoRequest({ prompt: '' }), /请先写下/)
  assert.throws(() => cleanVideoRequest({ prompt: 'x', size: '720p' }), /分辨率/)
  assert.throws(() => cleanVideoRequest({ prompt: 'x', seconds: '8s' }), /时长/)
  assert.throws(() => cleanVideoRequest({ prompt: 'x', reference: 'nope' }), /参考图格式/)
  assert.throws(() => cleanVideoRequest({ prompt: 'x', reference: `data:image/png;base64,${Buffer.from('text').toString('base64')}` }), /只支持 PNG/)
  const ok = cleanVideoRequest({ prompt: ' 海边日落 ', size: '1280x720', seconds: 8, reference: dataUrl(PNG) })
  assert.deepEqual([ok.prompt, ok.size, ok.seconds, ok.reference.mime], ['海边日落', '1280x720', '8', 'image/png'])
  assert.deepEqual(Object.values(cleanVideoRequest({ prompt: 'x' })).slice(1), [undefined, undefined, null])
})

test('完整流程：创建 → 排队 → 生成中 → 完成后下载视频和封面 → 播放（支持 Range）→ 删除', async t => {
  const calls = []
  let remote = { id: 'video_abc', status: 'queued', progress: 0, model: 'sora-2', seconds: '8', size: '1280x720' }
  const fetchImpl = async (url, options = {}) => {
    url = String(url)
    calls.push({ method: options.method || 'GET', url, options })
    if (url === 'https://video.example.com/v1/videos' && options.method === 'POST') return json(remote)
    if (url === 'https://video.example.com/v1/videos/video_abc') return json(remote)
    if (url === 'https://video.example.com/v1/videos/video_abc/content') return new Response(MP4, { status: 200, headers: { 'Content-Type': 'video/mp4' } })
    if (url === 'https://video.example.com/v1/videos/video_abc/content?variant=thumbnail') return new Response(PNG, { status: 200, headers: { 'Content-Type': 'image/webp' } })
    return json({ error: { message: 'unexpected ' + url } }, 500)
  }
  const { app, db, directory } = await setup(t, fetchImpl)

  const created = await generate(app, { config, prompt: '海边日落', size: '1280x720', seconds: '8', reference: dataUrl(PNG) })
  assert.equal(created.statusCode, 201)
  const item = created.json()
  assert.equal(item.status, 'queued')
  assert.equal(item.hasReference, true)
  assert.equal(item.hasFile, false)
  assert.equal(JSON.stringify(item).includes('video_abc'), false)
  const body = calls[0].options.body
  assert.ok(body instanceof FormData)
  assert.deepEqual([body.get('model'), body.get('prompt'), body.get('size'), body.get('seconds')], ['sora-2', '海边日落', '1280x720', '8'])
  assert.equal(body.get('input_reference').type, 'image/png')
  assert.equal(calls[0].options.headers.Authorization, 'Bearer sk-test-secret')

  remote = { ...remote, status: 'in_progress', progress: 37 }
  const progressing = (await sync(app, item.id)).json()
  assert.equal(progressing.status, 'in_progress')
  assert.equal(progressing.progress, 37)

  remote = { ...remote, status: 'completed', progress: 100 }
  const done = (await sync(app, item.id)).json()
  assert.equal(done.status, 'completed')
  assert.equal(done.hasFile, true)
  assert.equal(done.hasThumb, true)
  assert.equal(done.bytes, MP4.length)
  assert.deepEqual(readdirSync(directory).sort(), [`${item.id}.mp4`, `${item.id}.thumb.webp`].sort())
  assert.deepEqual(readFileSync(join(directory, `${item.id}.mp4`)), MP4)

  const file = await app.inject(`/api/videos/${item.id}/file`)
  assert.equal(file.headers['content-type'], 'video/mp4')
  assert.deepEqual(file.rawPayload, MP4)
  const part = await app.inject({ url: `/api/videos/${item.id}/file`, headers: { range: 'bytes=2-5' } })
  assert.equal(part.statusCode, 206)
  assert.equal(part.headers['content-range'], 'bytes 2-5/20')
  assert.equal(part.body, '2345')
  assert.equal((await app.inject(`/api/videos/${item.id}/thumbnail`)).headers['content-type'], 'image/webp')

  // 已完成的任务再 sync 不会再请求服务商
  const before = calls.length
  assert.equal((await sync(app, item.id)).json().status, 'completed')
  assert.equal(calls.length, before)

  assert.equal((await app.inject('/api/videos')).json().items.length, 1)
  assert.deepEqual((await app.inject({ method: 'DELETE', url: '/api/videos/' + item.id })).json(), { deleted: 1 })
  assert.equal(readdirSync(directory).length, 0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM gen_videos').get().n, 0)
  assert.equal((await app.inject(`/api/videos/${item.id}/file`)).statusCode, 404)
})

test('生成失败：记录服务商给的原因；任务已过期（404）也标为失败', async t => {
  let answer = { id: 'v1', status: 'queued' }
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') return json(answer)
    return answer.status === 'gone' ? json({ error: { message: 'not found' } }, 404) : json(answer)
  }
  const { app } = await setup(t, fetchImpl)

  const first = (await generate(app, { config, prompt: 'x' })).json()
  answer = { id: 'v1', status: 'failed', error: { code: 'moderation_blocked', message: '内容未通过审核' } }
  const failed = (await sync(app, first.id)).json()
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error, '内容未通过审核')

  answer = { id: 'v2', status: 'queued' }
  const second = (await generate(app, { config, prompt: 'y' })).json()
  answer = { id: 'v2', status: 'gone' }
  const gone = (await sync(app, second.id)).json()
  assert.equal(gone.status, 'failed')
  assert.match(gone.error, /已经找不到/)
})

test('临时错误不改变任务状态：服务商报错、网络断开时页面下次再查', async t => {
  let mode = 'ok'
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') return json({ id: 'v1', status: 'in_progress', progress: 10 })
    if (mode === 'down') throw new Error('offline')
    if (mode === 'busy') return json({ error: { message: 'rate limited' } }, 429)
    if (url.includes('/content')) return new Response('', { status: 500 })
    return json({ id: 'v1', status: 'completed' })
  }
  const { app } = await setup(t, fetchImpl)
  const item = (await generate(app, { config, prompt: 'x' })).json()

  mode = 'down'
  const offline = await sync(app, item.id)
  assert.equal(offline.statusCode, 502)
  assert.match(offline.json().error, /无法连接服务商/)
  assert.equal(offline.json().item.status, 'in_progress')

  mode = 'busy'
  const busy = await sync(app, item.id)
  assert.equal(busy.statusCode, 502)
  assert.match(busy.json().error, /请求太频繁/)

  // 服务商说完成了但下载失败：状态停在“下载中”，下次 sync 直接重试下载
  mode = 'ok'
  const stuck = await sync(app, item.id)
  assert.equal(stuck.statusCode, 502)
  assert.equal(stuck.json().item.status, 'downloading')
  assert.equal((await app.inject('/api/videos')).json().items[0].status, 'downloading')
})

test('错误：缺少配置、服务商创建失败、没有返回任务编号', async t => {
  let answer = () => json({ error: { message: 'bad key' } }, 401)
  const { app, db } = await setup(t, async () => answer())

  const noModel = await generate(app, { config: { ...config, model: '' }, prompt: 'x' })
  assert.equal(noModel.statusCode, 400)
  assert.match(noModel.json().error, /视频生成.*模型名称/)
  assert.equal((await generate(app, { config, prompt: '' })).statusCode, 400)
  assert.equal((await generate(app, { config, prompt: 'x' })).statusCode, 502)
  answer = () => json({ status: 'queued' })
  assert.match((await generate(app, { config, prompt: 'x' })).json().error, /任务编号/)
  assert.equal(db.prepare('SELECT count(*) AS n FROM gen_videos').get().n, 0)
  assert.equal((await sync(app, 'missing')).statusCode, 404)
})
