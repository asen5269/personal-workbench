import assert from 'node:assert/strict'
import { test } from 'node:test'

// 简易内存 localStorage 垫片（Node 离线测试环境）
const store = new Map()
globalThis.localStorage = {
  getItem: k => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: k => store.delete(k),
  clear: () => store.clear(),
}

const {
  MODEL_KINDS,
  readModelPool,
  listModelEntries,
  listEnabledModels,
  readModelConfig,
  isConfigured,
  upsertModelConfig,
  setModelEnabled,
  setDefaultModel,
  deleteModelConfig,
} = await import('../src/state/model-config.js')

test('migrates legacy single-object config transparently', () => {
  store.clear()
  localStorage.setItem(MODEL_KINDS.chat.key, JSON.stringify({
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-old',
    model: 'gpt-4o-mini',
  }))
  const pool = readModelPool('chat')
  assert.equal(pool.items.length, 1)
  assert.equal(pool.items[0].enabled, true)
  const cfg = readModelConfig('chat')
  assert.equal(cfg.model, 'gpt-4o-mini')
  assert.equal(cfg.apiKey, 'sk-old')
})

test('chat models support multiple entries but at most one enabled at a time', () => {
  store.clear()
  const a = upsertModelConfig('chat', { label: '主力', baseUrl: 'https://a.test/v1', apiKey: 'sk-a', model: 'gpt-4.1', enabled: true })
  const b = upsertModelConfig('chat', { label: '备用', baseUrl: 'https://b.test/v1', apiKey: 'sk-b', model: 'deepseek-chat', enabled: false })
  assert.equal(listModelEntries('chat').length, 2)
  assert.equal(readModelConfig('chat').id, a.id)

  // 启用 b 时，a 自动被禁用
  setModelEnabled('chat', b.id, true)
  const entries = listModelEntries('chat')
  assert.equal(entries.find(e => e.id === a.id).enabled, false)
  assert.equal(entries.find(e => e.id === b.id).enabled, true)
  assert.equal(readModelConfig('chat').model, 'deepseek-chat')

  // 禁用 b 后，所有文本模型均停用
  setModelEnabled('chat', b.id, false)
  assert.equal(isConfigured(readModelConfig('chat')), false)
})

test('image and video models allow multiple enabled entries, default selection, and per-id lookup', () => {
  store.clear()
  upsertModelConfig('chat', { baseUrl: 'https://chat.test/v1', apiKey: 'sk-chat', model: 'gpt-4.1', enabled: true })
  const img1 = upsertModelConfig('image', { label: '沿用主力', model: 'gpt-image-2.6', inherit: true, enabled: true })
  const img2 = upsertModelConfig('image', { label: '独立渠道', baseUrl: 'https://img.test/v1', apiKey: 'sk-img', model: 'gpt-image-2', inherit: false, enabled: true })

  const enabled = listEnabledModels('image')
  assert.equal(enabled.length, 2)
  // 默认返回 img1，且继承了语言模型的 baseUrl 与 apiKey
  const def = readModelConfig('image')
  assert.equal(def.id, img1.id)
  assert.equal(def.baseUrl, 'https://chat.test/v1')
  assert.equal(def.apiKey, 'sk-chat')

  // 按指定 ID 选择 img2
  const picked = readModelConfig('image', img2.id)
  assert.equal(picked.id, img2.id)
  assert.equal(picked.baseUrl, 'https://img.test/v1')

  // 切换默认模型为 img2
  setDefaultModel('image', img2.id)
  assert.equal(readModelConfig('image').id, img2.id)

  // 禁用 img2 后自动回退到 img1
  setModelEnabled('image', img2.id, false)
  assert.equal(listEnabledModels('image').length, 1)
  assert.equal(readModelConfig('image').id, img1.id)

  // 删除 img1
  deleteModelConfig('image', img1.id)
  assert.equal(listEnabledModels('image').length, 0)
  assert.equal(isConfigured(readModelConfig('image')), false)
})
