import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { imageModelCaps, checkImageRequest, STANDARD_SIZES } from '../src/utils/image-models.js'
import { registerImageStudio } from '../server/lib/image-studio.js'

test('按模型名识别能力：2.6 全部支持，2.5 没有 GIF / SVG / 复杂度，2 没有超高质量和透明，1 系列只有固定尺寸', () => {
  const c26 = imageModelCaps('gpt-image-2.6-flare')
  assert.equal(c26.family, '2.6')
  assert.deepEqual([c26.complexity, c26.transparent, c26.flexibleSize], [true, true, true])
  assert.ok(c26.formats.includes('gif') && c26.formats.includes('svg'))
  assert.ok(c26.qualities.includes('xhigh') && c26.qualities.includes('max'))

  const c25 = imageModelCaps('gpt-image-2.5-sunburst-2026-09-08')
  assert.equal(c25.family, '2.5')
  assert.deepEqual([c25.complexity, c25.transparent], [false, true])
  assert.deepEqual(c25.formats, ['', 'png', 'jpeg', 'webp'])
  assert.ok(c25.qualities.includes('max'))

  const c2 = imageModelCaps('gpt-image-2-2026-04-21')
  assert.equal(c2.family, '2')
  assert.deepEqual(c2.qualities, ['auto', 'low', 'medium', 'high'])
  assert.deepEqual([c2.complexity, c2.transparent, c2.flexibleSize], [false, false, true])

  for (const name of ['gpt-image-1', 'gpt-image-1.5', 'gpt-image-1-mini']) {
    const old = imageModelCaps(name)
    assert.equal(old.family, '1', name)
    assert.equal(old.flexibleSize, false)
    assert.deepEqual(old.ratios, ['auto', '1:1', '3:2', '2:3'])
    assert.deepEqual(old.tiers, ['1k'])
  }
})

test('名字不区分大小写；版本号比较是数值（2.10 之类不会被当成 2.1）；认不出的按完整能力显示', () => {
  assert.equal(imageModelCaps('GPT-IMAGE-2.6-Sunburst').family, '2.6')
  assert.equal(imageModelCaps('openai/gpt-image-2.5-flare').family, '2.5')
  assert.equal(imageModelCaps('gpt-image-3').family, '2.6')
  for (const name of ['nano-banana', 'my-gateway-image', '', undefined, 'dall-e-3', 'chatgpt-image-latest']) {
    const caps = imageModelCaps(name)
    assert.equal(caps.family, 'custom', String(name))
    assert.equal(caps.known, false)
    assert.ok(caps.formats.includes('svg') && caps.complexity && caps.flexibleSize)
  }
})

test('请求检查：模型明确不支持的参数给出中文说明，没填的参数不检查，认不出的模型不限制', () => {
  // 透明背景只拦截 JPEG；GIF、SVG 交给服务商判断（实测 2.6 上 GIF 是 1 位透明）
  assert.equal(checkImageRequest('gpt-image-2.6-flare', { size: '1536x864', quality: 'max', outputFormat: 'gif', complexity: 'low', background: 'transparent' }), '')
  assert.equal(checkImageRequest('gpt-image-2.6-flare', { outputFormat: 'svg', background: 'transparent' }), '')
  assert.equal(checkImageRequest('gpt-image-2.6-flare', { outputFormat: 'png', background: 'transparent' }), '')
  assert.equal(checkImageRequest('gpt-image-2.6-flare', { outputFormat: 'jpeg', background: 'transparent' }), '透明背景不支持 JPEG 输出，请改用 PNG、WebP、GIF 动图、SVG 矢量图')
  assert.equal(checkImageRequest('gpt-image-2.5-flare', { outputFormat: 'jpeg', background: 'transparent' }), '透明背景不支持 JPEG 输出，请改用 PNG、WebP')
  assert.equal(checkImageRequest('gpt-image-2.6-flare', { quality: 'max', outputFormat: 'svg', complexity: 'low' }), '')
  assert.match(checkImageRequest('gpt-image-2.5-flare', { outputFormat: 'gif' }), /gpt-image-2.5 系列不支持输出GIF 动图（需要 gpt-image-2.6 系列）/)
  assert.match(checkImageRequest('gpt-image-2.5-flare', { outputFormat: 'svg' }), /SVG/)
  assert.match(checkImageRequest('gpt-image-2.5-flare', { complexity: 'high' }), /不支持复杂度/)
  assert.equal(checkImageRequest('gpt-image-2.5-flare', { quality: 'xhigh', background: 'transparent', outputFormat: 'webp' }), '')
  assert.match(checkImageRequest('gpt-image-2', { quality: 'xhigh' }), /不支持“xhigh”质量（超高和最高需要 gpt-image-2.5 及以上）/)
  assert.equal(checkImageRequest('gpt-image-2', { quality: 'high', size: '3840x2160' }), '')
  assert.match(checkImageRequest('gpt-image-2', { background: 'transparent' }), /不支持透明背景/)
  assert.equal(checkImageRequest('gpt-image-1', { background: 'transparent', outputFormat: 'png' }), '')
  assert.match(checkImageRequest('gpt-image-1.5', { size: '1792x1024' }), /只支持 1024x1024、1536x1024、1024x1536 三种固定尺寸/)
  for (const size of STANDARD_SIZES) assert.equal(checkImageRequest('gpt-image-1', { size }), '')
  assert.equal(checkImageRequest('gpt-image-1', { size: 'auto' }), '')
  assert.equal(checkImageRequest('gpt-image-2', {}), '')
  assert.match(checkImageRequest('some-gateway-model', { outputFormat: 'jpeg', background: 'transparent' }), /不支持 JPEG/)
  assert.equal(checkImageRequest('some-gateway-model', { outputFormat: 'svg', quality: 'max', complexity: 'high', size: '3840x2160' }), '')
})

test('接口：按配置的模型拒绝不支持的参数，请求不会发给服务商', async t => {
  const calls = []
  const app = Fastify()
  registerImageStudio(app, new Database(':memory:'), { directory: mkdtempSync(join(tmpdir(), 'workbench-models-')), fetchImpl: async (...args) => { calls.push(args); return new Response('{}', { status: 500 }) } })
  await app.ready()
  t.after(() => app.close())
  const generate = (model, payload) => app.inject({ method: 'POST', url: '/api/images/generate', payload: { config: { baseUrl: 'https://img.example.com/v1', apiKey: 'sk-test-secret', model }, prompt: '猫', ...payload } })

  for (const [model, payload, message] of [
    ['gpt-image-2', { outputFormat: 'gif' }, /gpt-image-2不支持输出GIF 动图/],
    ['gpt-image-2.5-flare', { outputFormat: 'svg' }, /不支持输出SVG 矢量图/],
    ['gpt-image-2.5-flare', { complexity: 'low' }, /不支持复杂度/],
    ['gpt-image-2', { quality: 'max' }, /不支持“max”质量/],
    ['gpt-image-1', { size: '1536x864' }, /只支持 1024x1024、1536x1024、1024x1536/],
  ]) {
    const response = await generate(model, payload)
    assert.equal(response.statusCode, 400, model)
    assert.match(response.json().error, message)
  }
  assert.equal(calls.length, 0)
  assert.equal((await generate('gpt-image-2.6-flare', { outputFormat: 'gif', complexity: 'low' })).statusCode, 202)
})
