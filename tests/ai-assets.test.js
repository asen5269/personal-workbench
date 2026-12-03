import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { registerAiAssets } from '../server/lib/ai-assets.js'
import { registerCanvas } from '../server/lib/canvas.js'

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-png-asset')])
const dataUrl = (buffer, mime = 'image/png') => `data:${mime};base64,${buffer.toString('base64')}`

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'workbench-ai-assets-'))
  const app = Fastify(), db = new Database(':memory:')
  registerAiAssets(app, db, { directory: join(dir, 'ai-assets') })
  registerCanvas(app, db, { directory: join(dir, 'canvas') })
  await app.ready()
  t.after(() => app.close())
  return { app, db, dir }
}

test('资产库：上传、筛选、修改、读取文件、删除与画布 library 引用兼容', async t => {
  const { app, dir } = await setup(t)

  // 非图片数据拒绝
  const bad = await app.inject({ method: 'POST', url: '/api/ai-assets', payload: { name: '坏文件', dataUrl: dataUrl(Buffer.from('hello')) } })
  assert.equal(bad.statusCode, 400)

  // 上传资产
  const created = (await app.inject({
    method: 'POST',
    url: '/api/ai-assets',
    payload: { name: '蓝猫-写实', category: 'character', tags: '猫, 写实', dataUrl: dataUrl(PNG) },
  })).json()
  assert.ok(created.id)
  assert.equal(created.name, '蓝猫-写实')
  assert.equal(created.category, 'character')
  assert.equal(created.url, `/api/ai-assets/${created.id}/file`)
  assert.ok(existsSync(join(dir, 'ai-assets', `${created.id}.png`)))

  // 读取文件
  const fileRes = await app.inject(created.url)
  assert.equal(fileRes.statusCode, 200)
  assert.equal(fileRes.headers['content-type'], 'image/png')

  // 列表搜索与分类筛选
  const listChar = (await app.inject('/api/ai-assets?category=character&q=%E8%93%9D%E7%8C%AB')).json().items
  assert.equal(listChar.length, 1)
  const listScene = (await app.inject('/api/ai-assets?category=scene')).json().items
  assert.equal(listScene.length, 0)

  // 修改名称与分类
  const updated = (await app.inject({
    method: 'PUT',
    url: `/api/ai-assets/${created.id}`,
    payload: { name: '蓝猫三视图', category: 'prop', tags: '三视图' },
  })).json()
  assert.equal(updated.name, '蓝猫三视图')
  assert.equal(updated.category, 'prop')

  // 画布支持 source: 'library' 引用并能提取封面
  const putCanvas = await app.inject({
    method: 'PUT',
    url: '/api/canvases/c-lib',
    payload: {
      title: '测试资产库画布',
      nodes: [{ id: 'n1', type: 'image', position: { x: 0, y: 0 }, data: { label: '蓝猫三视图', results: [{ source: 'library', ref: created.id, name: '蓝猫三视图' }] } }],
      edges: [],
    },
  })
  assert.equal(putCanvas.statusCode, 200)
  const canvases = (await app.inject('/api/canvases')).json().items
  assert.equal(canvases[0].cover, `/api/ai-assets/${created.id}/file`)

  // 删除资产并清理文件
  const del = (await app.inject({ method: 'DELETE', url: `/api/ai-assets/${created.id}` })).json()
  assert.equal(del.deleted, 1)
  assert.ok(!existsSync(join(dir, 'ai-assets', `${created.id}.png`)))
})
