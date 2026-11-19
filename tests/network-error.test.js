import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describeNetworkError, connectError } from '../server/lib/network-error.js'
import { registerImageStudio } from '../server/lib/image-studio.js'

// 一个刚关掉的端口：连上去一定是“连接被拒绝”
const closedPort = () => new Promise(resolve => { const server = net.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)) }) })
const withCause = (code, message = 'x') => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(message), { code }) })

test('常见网络错误码翻译成中文原因', () => {
  assert.match(describeNetworkError(withCause('ENOTFOUND')).reason, /域名解析失败/)
  assert.match(describeNetworkError(withCause('ECONNREFUSED')).reason, /连接被拒绝/)
  assert.match(describeNetworkError(withCause('ETIMEDOUT')).reason, /连接超时.*代理/)
  assert.match(describeNetworkError(withCause('UND_ERR_CONNECT_TIMEOUT')).reason, /连接超时/)
  assert.match(describeNetworkError(withCause('UNABLE_TO_VERIFY_LEAF_SIGNATURE')).reason, /证书/)
  assert.match(describeNetworkError(withCause('ERR_SSL_WRONG_VERSION_NUMBER')).reason, /https/)
  assert.equal(describeNetworkError(withCause('ENOTFOUND')).code, 'ENOTFOUND')
  assert.match(describeNetworkError(Object.assign(new Error('t'), { name: 'TimeoutError' })).reason, /超时/)
})

test('认不出的错误：原样带上错误码和英文信息，方便定位', () => {
  const { code, reason } = describeNetworkError(withCause('EWEIRD', 'something odd'))
  assert.equal(code, 'EWEIRD')
  assert.equal(reason, 'EWEIRD something odd')
  assert.equal(describeNetworkError(new Error('')).reason, '未知网络错误')
})

test('连不上服务商的错误带上主机名和原因', () => {
  const error = connectError(withCause('ENOTFOUND'), 'https://api.example.invalid/v1/images/generations')
  assert.equal(error.statusCode, 502)
  assert.match(error.message, /^无法连接服务商（api\.example\.invalid）：域名解析失败/)
  assert.match(connectError(new Error('boom'), 'not a url').message, /^无法连接服务商：boom$/)
})

test('真实的 fetch 错误：端口没人监听 → 连接被拒绝；API Key 里有中文 → 提示检查 Key', async () => {
  const port = await closedPort()
  let refused
  try { await fetch(`http://127.0.0.1:${port}/v1/images/generations`, { signal: AbortSignal.timeout(5000) }) } catch (error) { refused = error }
  assert.match(connectError(refused, `http://127.0.0.1:${port}/v1`).message, new RegExp(`127\\.0\\.0\\.1:${port}.*连接被拒绝`))

  let header
  try { await fetch(`http://127.0.0.1:${port}/`, { headers: { Authorization: 'Bearer 密钥' } }) } catch (error) { header = error }
  assert.match(describeNetworkError(header).reason, /API Key/)

  // fetch 禁止访问的受限端口（如 1、25、6000）
  let blocked
  try { await fetch('http://127.0.0.1:1/') } catch (error) { blocked = error }
  assert.match(describeNetworkError(blocked).reason, /受限端口/)
})

test('图片生成：连不上时任务的失败原因里有主机名和真正的原因（不再是笼统的“无法连接”）', async t => {
  const app = Fastify()
  registerImageStudio(app, new Database(':memory:'), { directory: mkdtempSync(join(tmpdir(), 'workbench-net-')) })
  await app.ready()
  t.after(() => app.close())
  const port = await closedPort()
  const config = { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-test-secret', model: 'm' }
  const { id } = (await app.inject({ method: 'POST', url: '/api/images/generate', payload: { config, prompt: '猫' } })).json()
  let job
  for (let i = 0; i < 100; i++) { job = (await app.inject('/api/images/jobs/' + id)).json(); if (job.status !== 'running') break; await new Promise(r => setTimeout(r, 20)) }
  assert.equal(job.status, 'failed')
  assert.match(job.error, new RegExp(`^无法连接服务商（127\\.0\\.0\\.1:${port}）：连接被拒绝`))
  assert.equal(job.error.includes('sk-test'), false)
})
