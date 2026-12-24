// 模型配置（OpenAI 协议）：支持为语言模型、图片模型、视频模型分别配置多个条目。
// - 语言模型（chat）：可保存多个配置，但同时最多启用 1 个（开启一个会自动禁用其他，也可全部禁用）。
// - 图片模型（image）、视频模型（video）：可保存并同时启用多个，支持设置默认项，并在各使用页面随时下拉切换。
// - 只保存在当前浏览器的 localStorage，不同步到服务器；沿用以前的存储键，自动无损迁移旧的单条配置。
import { ref } from 'vue'

export const MODEL_KINDS = {
  chat: { key: 'workbench-openai', label: '语言模型', usage: '稿子转写、优化提示词、反推提示词、字幕整理', placeholder: 'gpt-4o-mini', suggestions: ['gpt-4o-mini', 'gpt-4.1', 'deepseek-chat', 'qwen-plus'] },
  image: { key: 'workbench-image-api', label: '图片模型', usage: '图片生成、桌宠工坊、画布图片卡、作品封面', placeholder: 'gpt-image-2', suggestions: ['gpt-image-2', 'gpt-image-2.6', 'gpt-image-2.6-flare'], hint: '调用 /images/generations，带参考图时用 /images/edits' },
  video: { key: 'workbench-video-api', label: '视频模型', usage: '视频生成、画布视频卡', placeholder: 'sora-2', suggestions: ['sora-2', 'sora-2-pro'], hint: '调用 /videos（Sora 协议：创建、查询进度、下载）' },
}
export const KIND_ORDER = ['chat', 'image', 'video']

/** 每次保存加一。页面用它当依赖，设置里改完配置，打开着的页面会马上用上新配置。 */
export const modelConfigRevision = ref(0)

const empty = () => ({ baseUrl: '', apiKey: '', model: '', inherit: false })
const makeId = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `m_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`)

function normalizeEntry(kind, raw, fallbackId) {
  if (!raw || typeof raw !== 'object') return null
  const model = typeof raw.model === 'string' ? raw.model.trim() : ''
  const baseUrl = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : ''
  const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : ''
  const inherit = kind !== 'chat' && raw.inherit === true
  if (!model && !baseUrl && !apiKey) return null
  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : fallbackId,
    label: typeof raw.label === 'string' ? raw.label.trim().slice(0, 40) : '',
    baseUrl: inherit ? '' : baseUrl,
    apiKey: inherit ? '' : apiKey,
    model,
    inherit,
    enabled: raw.enabled !== false,
  }
}

/** 读取某类模型的全部条目（自动兼容旧单条对象格式） */
export function readModelPool(kind) {
  try {
    const raw = JSON.parse(localStorage.getItem(MODEL_KINDS[kind].key))
    if (!raw || typeof raw !== 'object') return { items: [], activeId: '' }
    let items = []
    let activeId = ''
    if (Array.isArray(raw.items)) {
      items = raw.items.map((item, i) => normalizeEntry(kind, item, `legacy-${kind}-${i}`)).filter(Boolean)
      activeId = typeof raw.activeId === 'string' ? raw.activeId : ''
    } else {
      // 旧版单条格式迁移
      const migrated = normalizeEntry(kind, raw, `legacy-${kind}-0`)
      if (migrated) {
        items = [migrated]
        activeId = migrated.id
      }
    }
    // 语言模型保证同时最多启用 1 个
    if (kind === 'chat') {
      let picked = false
      for (const item of items) {
        if (item.enabled) {
          if (!picked) { picked = true; activeId = item.id }
          else item.enabled = false
        }
      }
      if (!picked) activeId = ''
    } else if (activeId && !items.some(i => i.id === activeId)) {
      activeId = items.find(i => i.enabled)?.id || items[0]?.id || ''
    } else if (!activeId && items.length) {
      activeId = items.find(i => i.enabled)?.id || items[0].id
    }
    return { items, activeId }
  } catch {
    return { items: [], activeId: '' }
  }
}

function writeModelPool(kind, pool) {
  const payload = {
    version: 2,
    activeId: pool.activeId || '',
    items: pool.items.map(item => ({
      id: item.id,
      ...(item.label ? { label: item.label } : {}),
      ...(item.inherit ? { inherit: true } : { baseUrl: item.baseUrl, apiKey: item.apiKey }),
      model: item.model,
      enabled: Boolean(item.enabled),
    })),
  }
  if (!payload.items.length) localStorage.removeItem(MODEL_KINDS[kind].key)
  else localStorage.setItem(MODEL_KINDS[kind].key, JSON.stringify(payload))
  modelConfigRevision.value++
  scheduleMcpModelSync()
}

let mcpSyncTimer = null
export function collectEnabledModelsSnapshot() {
  const pick = kind => listEnabledModels(kind).map(item => ({
    id: item.id,
    label: item.label || item.model,
    baseUrl: item.effective.baseUrl,
    apiKey: item.effective.apiKey,
    model: item.effective.model,
    isDefault: Boolean(item.isDefault),
  }))
  return { chat: pick('chat'), image: pick('image'), video: pick('video') }
}

export async function syncModelsToMcpExpose() {
  if (typeof fetch === 'undefined' || typeof window === 'undefined') return null
  try {
    const res = await fetch('/api/mcp/expose/models', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(collectEnabledModelsSnapshot()),
    })
    return res.ok ? await res.json() : null
  } catch {
    return null
  }
}

function scheduleMcpModelSync() {
  if (typeof window === 'undefined') return
  clearTimeout(mcpSyncTimer)
  mcpSyncTimer = setTimeout(() => { syncModelsToMcpExpose() }, 250)
}

export const isMcpUrl = url => /^mcp:\/\/[a-z0-9][a-z0-9_-]{0,47}$/i.test(String(url || '').trim())
export const isConfigured = config => Boolean(config && config.baseUrl && config.model && (config.apiKey || isMcpUrl(config.baseUrl)))

function resolveEntry(kind, entry, chatEffective) {
  if (!entry) return empty()
  const baseUrl = entry.inherit ? (chatEffective?.baseUrl || '') : entry.baseUrl
  const mcp = isMcpUrl(baseUrl)
  const apiKey = entry.inherit ? (chatEffective?.apiKey || '') : (entry.apiKey || (mcp ? 'mcp' : ''))
  let host = ''
  try { host = baseUrl ? (mcp ? `MCP · ${baseUrl.replace(/^mcp:\/\//i, '')}` : new URL(baseUrl).host) : '' } catch {}
  const effective = { id: entry.id, label: entry.label, baseUrl, apiKey, model: entry.model }
  const configured = isConfigured(effective)
  const broken = Boolean(entry.inherit && entry.model && !isConfigured(chatEffective))
  const displayName = entry.label ? `${entry.label} (${entry.model})` : entry.model
  return {
    ...entry,
    effective,
    configured,
    broken,
    host,
    source: entry.inherit ? '沿用语言模型' : host,
    displayName,
  }
}

/** 列出某类模型的全部已保存条目（附带解析后的有效配置与状态） */
export function listModelEntries(kind) {
  const pool = readModelPool(kind)
  const chatEffective = kind === 'chat' ? null : readModelConfig('chat')
  return pool.items.map(item => ({
    ...resolveEntry(kind, item, chatEffective),
    isDefault: pool.activeId === item.id,
  }))
}

/** 列出某类模型中已启用且配置完整的可用条目（供页面下拉选择器使用） */
export function listEnabledModels(kind) {
  return listModelEntries(kind).filter(item => item.enabled && item.configured)
}

/** 兼容旧调用：读取默认/指定条目的原始存储内容 */
export function readStoredConfig(kind, id = '') {
  const pool = readModelPool(kind)
  const target = (id && pool.items.find(i => i.id === id))
    || (pool.activeId && pool.items.find(i => i.id === pool.activeId))
    || pool.items.find(i => i.enabled)
    || pool.items[0]
  return target ? { ...target } : empty()
}

/** 实际调用接口用的配置：
 * - chat：只返回当前唯一启用的语言模型（全部禁用时返回空对象）
 * - image / video：优先按传入 id 匹配已启用项，否则返回默认项或第一条已启用项
 */
export function readModelConfig(kind, id = '') {
  const pool = readModelPool(kind)
  if (kind === 'chat') {
    const active = pool.items.find(i => i.enabled)
    return active ? { id: active.id, label: active.label, baseUrl: active.baseUrl, apiKey: active.apiKey, model: active.model } : { baseUrl: '', apiKey: '', model: '' }
  }
  const chat = readModelConfig('chat')
  const enabled = pool.items.filter(i => i.enabled)
  if (!enabled.length) return { baseUrl: '', apiKey: '', model: '' }
  const picked = (id && enabled.find(i => i.id === id))
    || enabled.find(i => i.id === pool.activeId)
    || enabled[0]
  const resolved = resolveEntry(kind, picked, chat)
  return resolved.effective
}

/** 检查并整理表单，返回 { config } 或 { error } */
export function validateModelConfig(kind, form) {
  const model = String(form.model || '').trim()
  const label = String(form.label || '').trim().slice(0, 40)
  const inherit = kind !== 'chat' && Boolean(form.inherit)
  const enabled = form.enabled !== false
  const id = typeof form.id === 'string' && form.id.trim() ? form.id.trim() : ''
  if (!model || model.length > 100) return { error: '请填写模型名称' }
  if (inherit) return { config: { id, label, baseUrl: '', apiKey: '', model, inherit: true, enabled } }
  const baseUrl = String(form.baseUrl || '').trim().replace(/\/+$/, '')
  if (isMcpUrl(baseUrl)) {
    const apiKey = String(form.apiKey || '').trim() || 'mcp'
    return { config: { id, label, baseUrl, apiKey, model, inherit: false, enabled } }
  }
  try {
    const url = new URL(baseUrl)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error()
  } catch { return { error: '请填写有效的 HTTP / HTTPS 接口地址（或 mcp://<服务ID>），不含查询参数或账号密码' } }
  const apiKey = String(form.apiKey || '').trim()
  if (!apiKey) return { error: '请填写 API Key' }
  return { config: { id, label, baseUrl, apiKey, model, inherit: false, enabled } }
}

/** 新增或更新某条模型配置 */
export function upsertModelConfig(kind, config) {
  const pool = readModelPool(kind)
  const isNew = !config.id || !pool.items.some(i => i.id === config.id)
  const id = isNew ? makeId() : config.id
  let enabled = config.enabled !== false
  // 语言模型：如果是第一条默认启用；若启用新/改条目，则互斥关闭其他条目
  if (kind === 'chat') {
    if (isNew && pool.items.length === 0) enabled = true
    if (enabled) pool.items.forEach(i => { i.enabled = false })
  }
  const entry = {
    id,
    label: config.label || '',
    baseUrl: config.inherit ? '' : config.baseUrl,
    apiKey: config.inherit ? '' : config.apiKey,
    model: config.model,
    inherit: kind !== 'chat' && Boolean(config.inherit),
    enabled,
  }
  if (isNew) pool.items.push(entry)
  else pool.items = pool.items.map(i => (i.id === id ? entry : i))

  if (kind === 'chat') {
    pool.activeId = pool.items.find(i => i.enabled)?.id || ''
  } else if (!pool.activeId || (isNew && pool.items.length === 1)) {
    pool.activeId = id
  }
  writeModelPool(kind, pool)
  return entry
}

/** 启用或禁用某条模型（语言模型启用某条时自动禁用其他条） */
export function setModelEnabled(kind, id, enabled) {
  const pool = readModelPool(kind)
  const target = pool.items.find(i => i.id === id)
  if (!target) return
  if (kind === 'chat') {
    pool.items.forEach(i => { i.enabled = i.id === id ? Boolean(enabled) : false })
    pool.activeId = enabled ? id : ''
  } else {
    target.enabled = Boolean(enabled)
    if (!target.enabled && pool.activeId === id) {
      pool.activeId = pool.items.find(i => i.enabled)?.id || ''
    } else if (target.enabled && !pool.activeId) {
      pool.activeId = id
    }
  }
  writeModelPool(kind, pool)
}

/** 设置图片 / 视频的默认模型 */
export function setDefaultModel(kind, id) {
  const pool = readModelPool(kind)
  const target = pool.items.find(i => i.id === id)
  if (!target) return
  if (kind === 'chat') {
    setModelEnabled('chat', id, true)
    return
  }
  target.enabled = true
  pool.activeId = id
  writeModelPool(kind, pool)
}

/** 删除某条模型配置 */
export function deleteModelConfig(kind, id) {
  const pool = readModelPool(kind)
  pool.items = pool.items.filter(i => i.id !== id)
  if (pool.activeId === id) {
    pool.activeId = pool.items.find(i => i.enabled)?.id || ''
  }
  writeModelPool(kind, pool)
}

// 向后兼容旧 API
export function saveModelConfig(kind, config) {
  return upsertModelConfig(kind, config)
}

export function clearModelConfig(kind) {
  localStorage.removeItem(MODEL_KINDS[kind].key)
  modelConfigRevision.value++
}

// 别的窗口（桌面端的灵动岛、另一个标签页）改了配置，这里也跟着刷新
if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (KIND_ORDER.some(kind => MODEL_KINDS[kind].key === event.key)) modelConfigRevision.value++
  })
}
