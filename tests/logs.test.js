import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import { registerLogs, redactText } from '../server/lib/logs.js'

test('logs module redacts sensitive tokens, records API errors and client logs, and supports filtering and clearing', async t => {
  assert.equal(redactText('https://x.test?token=secret123&a=1'), 'https://x.test?token=***&a=1')
  assert.equal(redactText('Bearer abcdefgh123456'), 'Bearer ***')
  assert.equal(redactText('key=sk-1234567890abcdef'), 'key=sk-***')

  const directory = await mkdtemp(join(tmpdir(), 'workbench-logs-'))
  const app = Fastify()
  registerLogs(app, { directory })
  app.get('/api/boom', async () => { throw Object.assign(new Error('模拟故障 sk-secretkey99999'), { statusCode: 500 }) })
  await app.ready()
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }) })

  await app.inject('/api/boom?token=abc')
  await app.inject({
    method: 'POST',
    url: '/api/logs/client',
    payload: { level: 'error', source: 'frontend', message: '组件渲染异常', detail: { route: '/media/works' } },
  })

  const all = (await app.inject('/api/logs')).json()
  assert.ok(all.env.node)
  assert.equal(all.items.length, 2)
  const apiErr = all.items.find(i => i.source === 'api')
  assert.ok(apiErr)
  assert.equal(apiErr.level, 'error')
  assert.ok(!apiErr.message.includes('secretkey99999'))
  assert.ok(!apiErr.message.includes('token=abc'))

  const feOnly = (await app.inject('/api/logs?source=frontend')).json()
  assert.equal(feOnly.items.length, 1)
  assert.equal(feOnly.items[0].message, '组件渲染异常')

  await app.inject({ method: 'DELETE', url: '/api/logs' })
  const empty = (await app.inject('/api/logs')).json()
  assert.equal(empty.items.length, 0)
})
