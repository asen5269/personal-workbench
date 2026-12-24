import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { registerCanvas, cleanCanvas, MAX_NODES } from '../server/lib/canvas.js'

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-png-body')])
const dataUrl = (buffer, mime = 'image/png') => `data:${mime};base64,${buffer.toString('base64')}`
const node = (id, extra = {}) => ({ id, type: 'text', position: { x: 10, y: 20 }, data: { text: '你好' }, ...extra })

async function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'workbench-canvas-'))
  const app = Fastify(), db = new Database(':memory:')
  registerCanvas(app, db, { directory })
  await app.ready()
  t.after(() => app.close())
  return { app, db, directory }
}
const put = (app, id, payload) => app.inject({ method: 'PUT', url: '/api/canvases/' + id, payload })

test('校验：卡片类型、位置、数量、重复编号', () => {
  assert.throws(() => cleanCanvas({ nodes: [node('a', { type: 'audio' })], edges: [] }), /卡片类型/)
  assert.throws(() => cleanCanvas({ nodes: [node('a', { position: { x: NaN, y: 0 } })], edges: [] }), /位置/)
  assert.throws(() => cleanCanvas({ nodes: [node('a'), node('a')], edges: [] }), /重复/)
  assert.throws(() => cleanCanvas({ nodes: Array.from({ length: MAX_NODES + 1 }, (_, i) => node('n' + i)), edges: [] }), /最多/)
  assert.throws(() => cleanCanvas({ nodes: 'x', edges: [] }), /无效/)
})

test('清理：丢弃未知字段、两端缺失的连线，补默认视口和标题', () => {
  const clean = cleanCanvas({
    nodes: [node('a', { data: { text: 'hi', evil: '<script>' } }), node('b')],
    edges: [{ id: 'e1', source: 'a', target: 'b' }, { id: 'e2', source: 'a', target: 'gone' }],
    viewport: { x: 'bad' },
  })
  assert.deepEqual(clean.nodes[0].data, { text: 'hi', color: '' })
  assert.deepEqual(clean.edges.map(e => e.id), ['e1'])
  assert.deepEqual(clean.viewport, { x: 0, y: 0, zoom: 1 })
  assert.equal(clean.title, '未命名画布')
})

test('保存、读取、列表、删除', async t => {
  const { app } = await setup(t)
  const body = { title: '灵感板', nodes: [node('a'), node('b', { type: 'note', data: { noteId: 'n1', title: '周报' } })], edges: [{ id: 'e', source: 'a', target: 'b' }], viewport: { x: 5, y: 6, zoom: 1.5 } }
  assert.equal((await put(app, 'c1', body)).statusCode, 200)
  const got = (await app.inject('/api/canvases/c1')).json()
  assert.equal(got.title, '灵感板')
  assert.equal(got.nodes.length, 2)
  assert.deepEqual(got.viewport, { x: 5, y: 6, zoom: 1.5 })
  const list = (await app.inject('/api/canvases')).json().items
  assert.equal(list.length, 1)
  assert.equal(list[0].nodes, 2)
  assert.equal(list[0].edges, 1)
  assert.equal(list[0].cover, '')
  assert.equal((await put(app, 'c1', { ...body, title: '改名' })).statusCode, 200)
  assert.equal((await app.inject('/api/canvases/c1')).json().title, '改名')
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/canvases/c1' })).json().deleted, 1)
  assert.equal((await app.inject('/api/canvases/c1')).statusCode, 404)
})

test('画布编号只允许字母数字下划线', async t => {
  const { app } = await setup(t)
  assert.equal((await put(app, 'a.b', { nodes: [], edges: [] })).statusCode, 400)
})

test('图片：上传、读取、被两张画布引用时删除一张不清理文件', async t => {
  const { app, directory } = await setup(t)
  assert.equal((await app.inject({ method: 'POST', url: '/api/canvases/assets', payload: { dataUrl: dataUrl(Buffer.from('plain text')) } })).statusCode, 400)
  const upload = (await app.inject({ method: 'POST', url: '/api/canvases/assets', payload: { dataUrl: dataUrl(PNG) } })).json()
  assert.match(upload.name, /\.png$/)
  assert.ok(existsSync(join(directory, upload.name)))
  const read = await app.inject(upload.url)
  assert.equal(read.statusCode, 200)
  assert.equal(read.headers['content-type'], 'image/png')
  assert.equal((await app.inject('/api/canvases/assets/..%2F..%2Fetc%2Fpasswd')).statusCode, 404)

  const image = { id: 'i', type: 'image', position: { x: 0, y: 0 }, data: { source: 'asset', ref: upload.name } }
  await put(app, 'c1', { nodes: [image], edges: [] })
  await put(app, 'c2', { nodes: [image], edges: [] })
  await app.inject({ method: 'DELETE', url: '/api/canvases/c1' })
  assert.ok(existsSync(join(directory, upload.name)))
  await app.inject({ method: 'DELETE', url: '/api/canvases/c2' })
  assert.ok(!existsSync(join(directory, upload.name)))
})

test('图片卡：旧格式转成结果列表，参数越界时回到默认值', () => {
  const old = cleanCanvas({ nodes: [{ id: 'i', type: 'image', position: { x: 0, y: 0 }, data: { source: 'asset', ref: 'abc.png', caption: 'x' } }], edges: [] })
  assert.deepEqual(old.nodes[0].data.results, [{ source: 'asset', ref: 'abc.png' }])
  const clean = cleanCanvas({ nodes: [{ id: 'i', type: 'image', position: { x: 0, y: 0 }, data: { prompt: '猫', ratio: '16:9', tier: '8k', n: 99, active: 7, results: [{ source: 'ai', ref: 'r1' }, { source: 'bad', ref: '' }, { source: 'ai', ref: 'r2' }], jobId: 'j1' } }], edges: [] }).nodes[0].data
  assert.equal(clean.ratio, '16:9')
  assert.equal(clean.tier, '1k')
  assert.equal(clean.n, 1)
  assert.deepEqual(clean.results.map(r => r.ref), ['r1', 'r2'])
  assert.equal(clean.active, 0)
  assert.equal(clean.jobId, 'j1')
  assert.equal(cleanCanvas({ nodes: [{ id: 'i', type: 'image', position: { x: 0, y: 0 }, data: { ratio: '16:0' } }], edges: [] }).nodes[0].data.ratio, 'auto')
})

test('视频卡：保留提示词、分辨率、时长、数量、模型与多版本结果，非法值回到默认', () => {
  const ok = cleanCanvas({ nodes: [{ id: 'v', type: 'video', position: { x: 0, y: 0 }, data: { prompt: '海边', size: '720x1280', seconds: '12', n: 3, videoId: 'vid', modelId: 'mv-1', evil: 1 } }], edges: [] }).nodes[0].data
  assert.deepEqual(ok, { prompt: '海边', size: '720x1280', seconds: '12', n: 3, videoId: 'vid', results: ['vid'], active: 0, modelId: 'mv-1' })
  const multi = cleanCanvas({ nodes: [{ id: 'v2', type: 'video', position: { x: 0, y: 0 }, data: { results: ['v-new', 'v-old', 'v-new'], active: 1 } }], edges: [] }).nodes[0].data
  assert.deepEqual(multi.results, ['v-new', 'v-old'])
  assert.equal(multi.active, 1)
  assert.equal(multi.videoId, 'v-old')
  const bad = cleanCanvas({ nodes: [{ id: 'v', type: 'video', position: { x: 0, y: 0 }, data: { size: 'big', seconds: 'long', n: 9 } }], edges: [] }).nodes[0].data
  assert.equal(bad.size, '1280x720')
  assert.equal(bad.seconds, '8')
  assert.equal(bad.n, 1)
})

test('图片卡：保留自定义模型 modelId、批次标记、视图模式与 editSelf 标志', () => {
  const clean = cleanCanvas({
    nodes: [{
      id: 'i', type: 'image', position: { x: 0, y: 0 },
      data: { prompt: '猫', modelId: 'img-custom-2', view: 'grid', editSelf: true, results: [{ source: 'ai', ref: 'a', batch: 'b1' }, { source: 'ai', ref: 'b', batch: 'b1' }] },
    }],
    edges: [],
  }).nodes[0].data
  assert.equal(clean.modelId, 'img-custom-2')
  assert.equal(clean.view, 'grid')
  assert.equal(clean.editSelf, true)
  assert.deepEqual(clean.results.map(r => r.batch), ['b1', 'b1'])
})

test('视频卡：保留 batches 映射与视图模式，自动清理不存在的批次键', () => {
  const clean = cleanCanvas({
    nodes: [{
      id: 'v', type: 'video', position: { x: 0, y: 0 },
      data: { results: ['v1', 'v2'], batches: { v1: 'b1', v2: 'b1', ghost: 'b0' }, view: 'grid' },
    }],
    edges: [],
  }).nodes[0].data
  assert.equal(clean.view, 'grid')
  assert.deepEqual(clean.batches, { v1: 'b1', v2: 'b1' })
})

test('图片卡的上传结果被引用时，删除画布才清理文件', async t => {
  const { app, directory } = await setup(t)
  const upload = (await app.inject({ method: 'POST', url: '/api/canvases/assets', payload: { dataUrl: dataUrl(PNG) } })).json()
  const image = { id: 'i', type: 'image', position: { x: 0, y: 0 }, data: { results: [{ source: 'ai', ref: 'ai-1' }, { source: 'asset', ref: upload.name }] } }
  await put(app, 'c1', { nodes: [image], edges: [] })
  assert.ok(existsSync(join(directory, upload.name)))
  await app.inject({ method: 'DELETE', url: '/api/canvases/c1' })
  assert.ok(!existsSync(join(directory, upload.name)))
})

test('画布列表封面取第一张有结果的图片卡（支持 AI 图和上传图）', async t => {
  const { app } = await setup(t)
  await put(app, 'c-ai', {
    title: 'AI 图',
    nodes: [
      node('t1'),
      { id: 'i0', type: 'image', position: { x: 0, y: 0 }, data: { results: [] } },
      { id: 'i1', type: 'image', position: { x: 10, y: 0 }, data: { results: [{ source: 'ai', ref: 'img-1' }, { source: 'ai', ref: 'img-2' }], active: 1 } },
    ],
    edges: [],
  })
  await put(app, 'c-asset', {
    title: '上传图',
    nodes: [{ id: 'i2', type: 'image', position: { x: 0, y: 0 }, data: { results: [{ source: 'asset', ref: 'a.png' }] } }],
    edges: [],
  })
  const items = (await app.inject('/api/canvases')).json().items
  const byId = Object.fromEntries(items.map(i => [i.id, i]))
  assert.equal(byId['c-ai'].cover, '/api/images/img-2/file')
  assert.equal(byId['c-asset'].cover, '/api/canvases/assets/a.png')
})

test('卡片自定义标题与图片文件名保留', () => {
  const clean = cleanCanvas({
    nodes: [
      node('t1', { data: { text: '文案', label: '分镜一提示词' } }),
      { id: 'i1', type: 'image', position: { x: 0, y: 0 }, data: { label: '  主角定妆照  ', results: [{ source: 'asset', ref: 'a.png', name: '角色设定.png' }] } },
      { id: 'v1', type: 'video', position: { x: 0, y: 0 }, data: { label: '开场镜头', prompt: '推镜' } },
    ],
    edges: [],
  })
  assert.equal(clean.nodes[0].data.label, '分镜一提示词')
  assert.equal(clean.nodes[1].data.label, '主角定妆照')
  assert.equal(clean.nodes[1].data.results[0].name, '角色设定.png')
  assert.equal(clean.nodes[2].data.label, '开场镜头')
})
