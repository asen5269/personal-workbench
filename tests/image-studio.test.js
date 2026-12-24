import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { registerImageStudio, cleanImageRequest } from '../server/lib/image-studio.js'

const config = { baseUrl: 'https://img.example.com/v1/', apiKey: 'sk-test-secret', model: 'gpt-image-2' }
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-png-body')])
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('fake-jpg-body')])
const dataUrl = (buffer, mime = 'image/png') => `data:${mime};base64,${buffer.toString('base64')}`
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

async function setup(t, fetchImpl, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'workbench-images-'))
  const app = Fastify(), db = new Database(':memory:')
  registerImageStudio(app, db, { fetchImpl, directory, ...options })
  await app.ready()
  t.after(() => app.close())
  return { app, db, directory }
}
const generate = (app, payload) => app.inject({ method: 'POST', url: '/api/images/generate', payload })
async function finish(app, id) {
  for (let i = 0; i < 100; i++) {
    const job = (await app.inject('/api/images/jobs/' + id)).json()
    if (job.status !== 'running') return job
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw Error('任务没有结束')
}

test('参数校验：提示词、数量、尺寸、参考图格式', () => {
  assert.throws(() => cleanImageRequest({ prompt: '  ' }), /请先写下/)
  assert.throws(() => cleanImageRequest({ prompt: 'x', n: 11 }), /最多生成 10 张/)
  assert.throws(() => cleanImageRequest({ prompt: 'x', size: '10x10;drop' }), /尺寸/)
  assert.throws(() => cleanImageRequest({ prompt: 'x', outputFormat: 'bmp' }), /输出格式/)
  assert.throws(() => cleanImageRequest({ prompt: 'x', references: ['not-an-image'] }), /参考图格式/)
  assert.throws(() => cleanImageRequest({ prompt: 'x', references: [dataUrl(Buffer.from('plain text'))] }), /只支持 PNG/)
  assert.throws(() => cleanImageRequest({ prompt: 'x', references: Array(6).fill(dataUrl(PNG)) }), /最多 5 张/)
  const ok = cleanImageRequest({ prompt: ' 一只猫 ', n: '2', size: '1024x1024', quality: '', references: [dataUrl(JPG, 'image/jpeg')] })
  assert.equal(ok.prompt, '一只猫')
  assert.equal(ok.n, 2)
  assert.equal(ok.quality, undefined)
  assert.equal(ok.references[0].mime, 'image/jpeg')
})

test('生成：只发送填了的参数，结果存到本机，历史里能看、下载、删除', async t => {
  const calls = []
  const fetchImpl = async (url, options) => { calls.push({ url, options }); return json({ data: [{ b64_json: PNG.toString('base64'), revised_prompt: '一只橘猫坐在窗边' }, { b64_json: PNG.toString('base64') }] }) }
  const { app, db, directory } = await setup(t, fetchImpl)

  const started = await generate(app, { config, prompt: '一只猫', n: 2, size: '1024x1024', quality: 'high', background: '', outputFormat: 'png' })
  assert.equal(started.statusCode, 202)
  const job = await finish(app, started.json().id)
  assert.equal(job.status, 'done')
  assert.equal(job.items.length, 2)

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://img.example.com/v1/images/generations')
  assert.equal(calls[0].options.headers.Authorization, 'Bearer sk-test-secret')
  assert.deepEqual(JSON.parse(calls[0].options.body), { model: 'gpt-image-2', prompt: '一只猫', n: 2, size: '1024x1024', quality: 'high', output_format: 'png' })

  const [first] = job.items
  assert.equal(first.revisedPrompt, '一只橘猫坐在窗边')
  assert.equal(first.mime, 'image/png')
  assert.equal(first.mode, 'generate')
  assert.equal(JSON.stringify(first).includes('sk-test'), false)
  assert.equal(readdirSync(directory).length, 2)

  const list = (await app.inject('/api/images')).json().items
  assert.equal(list.length, 2)
  assert.equal(list.some(item => 'file' in item), false)
  const file = await app.inject(`/api/images/${first.id}/file`)
  assert.equal(file.headers['content-type'], 'image/png')
  assert.deepEqual(file.rawPayload, PNG)
  assert.match((await app.inject(`/api/images/${first.id}/file?download=1`)).headers['content-disposition'], /^attachment; filename\*=UTF-8''.+\.png$/)

  assert.deepEqual((await app.inject({ method: 'DELETE', url: '/api/images/' + first.id })).json(), { deleted: 1 })
  assert.equal(readdirSync(directory).length, 1)
  assert.equal((await app.inject(`/api/images/${first.id}/file`)).statusCode, 404)
  assert.equal(db.prepare('SELECT count(*) AS n FROM gen_images').get().n, 1)
})

test('生成：服务商返回图片地址时下载保存，下载请求不带 API Key', async t => {
  const calls = []
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options })
    if (String(url).endsWith('/images/generations')) return json({ data: [{ url: 'https://cdn.example.com/a.jpg' }] })
    return new Response(JPG, { status: 200, headers: { 'Content-Type': 'image/jpeg' } })
  }
  const { app } = await setup(t, fetchImpl)
  const job = await finish(app, (await generate(app, { config, prompt: '风景' })).json().id)
  assert.equal(job.status, 'done')
  assert.equal(job.items[0].mime, 'image/jpeg')
  assert.equal(calls[1].url, 'https://cdn.example.com/a.jpg')
  assert.equal(calls[1].options.headers, undefined)
})

test('参考图：改走图片编辑接口，一张用 image，多张用 image[]', async t => {
  const calls = []
  const fetchImpl = async (url, options) => { calls.push({ url, body: options.body }); return json({ data: [{ b64_json: PNG.toString('base64') }] }) }
  const { app } = await setup(t, fetchImpl)

  const one = await finish(app, (await generate(app, { config, prompt: '换成夜景', references: [dataUrl(PNG)], size: '1536x1024' })).json().id)
  assert.equal(one.status, 'done')
  assert.equal(one.items[0].mode, 'edit')
  assert.equal(one.items[0].referencesCount, 1)
  assert.equal(calls[0].url, 'https://img.example.com/v1/images/edits')
  assert.ok(calls[0].body instanceof FormData)
  assert.equal(calls[0].body.get('model'), 'gpt-image-2')
  assert.equal(calls[0].body.get('prompt'), '换成夜景')
  assert.equal(calls[0].body.get('size'), '1536x1024')
  assert.equal(calls[0].body.get('quality'), null)
  assert.equal(calls[0].body.getAll('image').length, 1)
  assert.equal(calls[0].body.get('image').type, 'image/png')

  await finish(app, (await generate(app, { config, prompt: '合成', references: [dataUrl(PNG), dataUrl(JPG, 'image/jpeg')] })).json().id)
  assert.equal(calls[1].body.getAll('image[]').length, 2)
  assert.equal(calls[1].body.getAll('image').length, 0)
})

test('错误：配置缺失、服务商报错、返回内容不对、没有图片都给出中文提示，不留下记录', async t => {
  let answer = () => json({ error: { message: 'Incorrect API key' } }, 401)
  const { app, db, directory } = await setup(t, async () => answer())

  const noKey = await generate(app, { config: { ...config, apiKey: '' }, prompt: 'x' })
  assert.equal(noKey.statusCode, 400)
  assert.match(noKey.json().error, /图片生成.*API Key/)
  assert.equal((await generate(app, { config, prompt: '' })).statusCode, 400)

  const bad = await finish(app, (await generate(app, { config, prompt: 'x' })).json().id)
  assert.equal(bad.status, 'failed')
  assert.match(bad.error, /API Key 无效.*Incorrect API key/)

  answer = () => json({ data: [] })
  assert.match((await finish(app, (await generate(app, { config, prompt: 'x' })).json().id)).error, /没有返回图片/)
  answer = () => json({ error: { message: 'model gpt-image-2.6-flare requires size' } })
  assert.match((await finish(app, (await generate(app, { config, prompt: 'x' })).json().id)).error, /model gpt-image-2\.6-flare requires size/)
  answer = () => json({ choices: [{ message: { content: '该模型仅支持文本回复' } }] })
  assert.match((await finish(app, (await generate(app, { config, prompt: 'x' })).json().id)).error, /仅返回文本.*该模型仅支持文本回复/)
  answer = () => json({ data: [{ b64_json: Buffer.from('not an image').toString('base64') }] })
  assert.match((await finish(app, (await generate(app, { config, prompt: 'x' })).json().id)).error, /无法识别/)
  answer = () => { throw new Error('offline') }
  assert.match((await finish(app, (await generate(app, { config, prompt: 'x' })).json().id)).error, /无法连接服务商/)

  assert.equal(db.prepare('SELECT count(*) AS n FROM gen_images').get().n, 0)
  assert.equal(readdirSync(directory).length, 0)
})

test('取消正在生成的任务；超时给出提示', async t => {
  const hang = (url, options) => new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted'))))
  const { app } = await setup(t, hang, { timeout: 80 })
  const timedOut = await finish(app, (await generate(app, { config, prompt: 'x' })).json().id)
  assert.equal(timedOut.status, 'failed')
  assert.match(timedOut.error, /超时/)

  const id = (await generate(app, { config, prompt: 'y' })).json().id
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/images/jobs/' + id })).statusCode, 200)
  // 取消后任务从后端消失，不会留下“已取消”的失败卡片
  assert.equal((await app.inject('/api/images/jobs/' + id)).statusCode, 404)
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/images/jobs/' + id })).statusCode, 404)
  assert.equal((await app.inject('/api/images/jobs/missing')).statusCode, 404)
})

test('任务列表：进行中和失败的在列表里（任何标签页都能恢复），成功的不在，取消和关闭后消失', async t => {
  let answer = (url, options) => new Promise((resolve, reject) => options?.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
  const { app } = await setup(t, async (url, options) => answer(url, options), { timeout: 60000 })
  const list = async () => (await app.inject('/api/images/jobs')).json().items

  assert.deepEqual(await list(), [])
  const running = (await generate(app, { config, prompt: '一只很长的提示词'.repeat(40), n: 3 })).json().id
  const [item] = await list()
  assert.deepEqual([item.id, item.status, item.n, item.error], [running, 'running', 3, ''])
  assert.equal(item.prompt.length, 200)
  assert.equal(typeof item.started, 'number')
  assert.equal(JSON.stringify(item).includes('sk-test'), false)

  // 取消：从列表里消失
  await app.inject({ method: 'DELETE', url: '/api/images/jobs/' + running })
  assert.deepEqual(await list(), [])

  // 失败：留在列表里直到被关闭，列表里有失败原因
  answer = () => json({ error: { message: 'bad key' } }, 401)
  const failed = (await generate(app, { config, prompt: 'bad' })).json().id
  await finish(app, failed)
  const [failedItem] = await list()
  assert.deepEqual([failedItem.id, failedItem.status], [failed, 'failed'])
  assert.match(failedItem.error, /API Key 无效/)
  await app.inject({ method: 'DELETE', url: '/api/images/jobs/' + failed })
  assert.deepEqual(await list(), [])

  // 成功：图片在历史里，不再出现在任务列表里（但按编号仍能查到结果，页面轮询需要）
  answer = () => json({ data: [{ b64_json: PNG.toString('base64') }] })
  const ok = (await generate(app, { config, prompt: 'ok' })).json().id
  assert.equal((await finish(app, ok)).status, 'done')
  assert.deepEqual(await list(), [])
  assert.equal((await app.inject('/api/images')).json().items.length, 1)
})

test('同时进行的任务有上限', async t => {
  const hang = (url, options) => new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted'))))
  const { app } = await setup(t, hang, { timeout: 300 })
  for (let i = 0; i < 3; i++) assert.equal((await generate(app, { config, prompt: 'x' })).statusCode, 202)
  const fourth = await generate(app, { config, prompt: 'x' })
  assert.equal(fourth.statusCode, 429)
  assert.match(fourth.json().error, /最多生成 3 个/)
})

test('打开所在文件夹：按图片编号定位原始文件，不存在的给出提示，跨站请求被拒绝', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'workbench-reveal-'))
  const db = new Database(':memory:')
  const revealed = []
  const app = Fastify()
  registerImageStudio(app, db, { directory, revealFile: async path => { revealed.push(path) } })
  await app.ready()
  t.after(() => app.close())
  db.prepare('INSERT INTO gen_images (id,created,prompt,revised_prompt,model,mode,size,quality,mime,file,bytes,references_count) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('img-1', Date.now(), '猫', '', 'gpt-image-2', 'generate', '', '', 'image/png', 'img-1.png', 4, 0)
  writeFileSync(join(directory, 'img-1.png'), 'fake')

  const ok = await app.inject({ method: 'POST', url: '/api/images/img-1/reveal' })
  assert.equal(ok.statusCode, 200)
  assert.deepEqual(revealed, [join(directory, 'img-1.png')])

  assert.equal((await app.inject({ method: 'POST', url: '/api/images/nope/reveal' })).statusCode, 404)
  const cross = await app.inject({ method: 'POST', url: '/api/images/img-1/reveal', headers: { origin: 'https://evil.example.com' } })
  assert.equal(cross.statusCode, 403)
  db.prepare('UPDATE gen_images SET file=? WHERE id=?').run('missing.png', 'img-1')
  assert.equal((await app.inject({ method: 'POST', url: '/api/images/img-1/reveal' })).statusCode, 410)
  assert.equal(revealed.length, 1)
})
