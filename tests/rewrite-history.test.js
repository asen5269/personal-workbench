import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Readable } from 'node:stream'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { registerRewrite } from '../server/lib/rewrite.js'
import { registerRewriteHistory } from '../server/lib/rewrite-history.js'

const config = { baseUrl: 'https://llm.example.com/v1', apiKey: 'sk-secret-key', model: 'm' }
const sse = (...parts) => parts.map(part => `data: ${typeof part === 'string' ? part : JSON.stringify(part)}\n\n`).join('')
const delta = content => ({ choices: [{ delta: { content } }] })
const ok = (...pieces) => async () => ({ ok: true, status: 200, body: Readable.from([Buffer.from(sse(...pieces.map(delta), '[DONE]'))]) })

async function setup(t, fetchImpl = ok('结果', '正文')) {
  const app = Fastify(), db = new Database(':memory:')
  registerRewrite(app, { fetchImpl, connectTimeout: 500, idleTimeout: 500, history: registerRewriteHistory(app, db) })
  await app.ready()
  t.after(() => { app.close(); db.close() })
  return { app, db }
}
const post = (app, payload) => app.inject({ method: 'POST', url: '/api/rewrite', payload: { config, ...payload } })
const list = async app => (await app.inject('/api/rewrite/history')).json()

test('转写完成后自动记一条历史，列表只有摘要，详情有完整的原稿、设置和结果', async t => {
  const { app } = await setup(t)
  const response = await post(app, { text: '这是原稿内容', title: '沈亢 #影视解说', mode: 'rewrite', platform: 'xiaohongshu', style: '专业干练', length: 'short', extra: '开头换成提问' })
  assert.equal(response.statusCode, 200)
  const { items, limit } = await list(app)
  assert.equal(limit, 100)
  assert.equal(items.length, 1)
  const [item] = items
  assert.deepEqual({ mode: item.mode, platform: item.platform, style: item.style, lengthId: item.lengthId, title: item.title, custom: item.custom }, { mode: 'rewrite', platform: 'xiaohongshu', style: '专业干练', lengthId: 'short', title: '沈亢 #影视解说', custom: false })
  assert.equal(item.preview, '结果正文')
  assert.equal(item.sourceLength, 6)
  assert.equal(item.source, undefined)
  assert.equal(item.result, undefined)
  const full = (await app.inject('/api/rewrite/history/' + item.id)).json()
  assert.equal(full.source, '这是原稿内容')
  assert.equal(full.result, '结果正文')
  assert.equal(full.extra, '开头换成提问')
  assert.equal(full.lengthId, 'short')
  // 密钥不进历史
  assert.doesNotMatch(JSON.stringify(full) + JSON.stringify(items), /sk-secret-key/)
})

test('整理、提炼没有平台和风格；想法出稿没有来源标题；用过自定义提示词会标出来', async t => {
  const { app } = await setup(t)
  await post(app, { text: '原稿', mode: 'clean', platform: 'wechat', style: '幽默轻松', length: 'long', title: '某视频' })
  await post(app, { text: '一个想法', mode: 'create', platform: 'douyin', style: '口语亲切', length: 'medium', title: '上一次带来的旧标题', systemPrompt: '我自己的提示词' })
  const { items } = await list(app)
  const [create, clean] = items
  assert.deepEqual([clean.mode, clean.platform, clean.style, clean.lengthId, clean.title], ['clean', null, null, null, '某视频'])
  assert.deepEqual([create.mode, create.platform, create.style, create.lengthId, create.title, create.custom], ['create', 'douyin', '口语亲切', 'medium', null, true])
  // 自定义提示词的内容不保存
  assert.doesNotMatch(JSON.stringify((await app.inject('/api/rewrite/history/' + create.id)).json()), /我自己的提示词/)
})

test('失败、没有内容、被拒绝的请求都不记历史', async t => {
  const failing = await setup(t, async () => { throw new Error('ECONNREFUSED') })
  await post(failing.app, { text: '稿子' })
  const empty = await setup(t, async () => ({ ok: true, status: 200, body: Readable.from([Buffer.from(sse('[DONE]'))]) }))
  await post(empty.app, { text: '稿子' })
  const broken = await setup(t, async () => ({ ok: true, status: 200, body: Readable.from([Buffer.from(sse(delta('前半'), { error: { message: '限流' } }))]) }))
  await post(broken.app, { text: '稿子' })
  const rejected = await setup(t)
  await post(rejected.app, { text: '   ' })
  await post(rejected.app, { text: '稿子', mode: 'nope' })
  for (const { app } of [failing, empty, broken, rejected]) assert.equal((await list(app)).items.length, 0)
})

test('最多保留最近 100 条，最新的排在前面；可以删除一条或清空', async t => {
  const { app, db } = await setup(t)
  for (let i = 0; i < 103; i++) await post(app, { text: `原稿${i}`, mode: 'outline' })
  const { items } = await list(app)
  assert.equal(items.length, 100)
  assert.equal(db.prepare('SELECT count(*) AS n FROM rewrite_history').get().n, 100)
  assert.equal(items[0].sourceHead, '原稿102')
  assert.equal(items.at(-1).sourceHead, '原稿3')
  assert.deepEqual((await app.inject({ method: 'DELETE', url: '/api/rewrite/history/' + items[0].id })).json(), { deleted: 1 })
  assert.equal((await list(app)).items.length, 99)
  assert.equal((await app.inject('/api/rewrite/history/' + items[0].id)).statusCode, 404)
  assert.deepEqual((await app.inject({ method: 'DELETE', url: '/api/rewrite/history' })).json(), { deleted: 99 })
  assert.equal((await list(app)).items.length, 0)
})

test('没有配置历史时转写照常工作', async t => {
  const app = Fastify()
  registerRewrite(app, { fetchImpl: ok('好'), connectTimeout: 500, idleTimeout: 500 })
  await app.ready()
  t.after(() => app.close())
  const response = await post(app, { text: '稿子' })
  assert.deepEqual(response.body.trim().split('\n').map(line => JSON.parse(line)), [{ delta: '好' }, { done: true }])
})
