import { reactive, computed } from 'vue'
import { router } from '../router.js'
import { protect, vault } from './vault.js'
import { isSealed } from '../utils/vault.js'
import { promptUnlock } from '../utils/unlock-prompt.js'

// 信息管理的记录。总览、日历、提醒、命令面板都从这里读。
export const records = reactive({ items: [], loaded: false, error: '' })

async function api(url, options) {
  const response = await fetch(url, options)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Object.assign(Error(data.error || '操作失败'), { status: response.status })
  return data
}
const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

let pending
export function loadRecords() {
  pending ||= api('/api/entries')
    .then(items => { records.items = items; records.loaded = true; records.error = '' })
    .catch(error => { records.error = error.message })
    .finally(() => { pending = null })
  return pending
}

/** 所有标签和用到它的记录数，按使用次数排 */
export const allTags = computed(() => {
  const counts = new Map()
  for (const item of records.items) for (const tag of item.tags || []) counts.set(tag, (counts.get(tag) || 0) + 1)
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
})
export const tagOf = item => item?.tags?.[0] || ''

/** 保存一条记录：密码字段在浏览器里加密后再提交。返回记录 id。 */
export async function saveRecord(form, id) {
  const fields = []
  for (const field of form.fields) {
    let value = field.value || ''
    if (field.kind === 'secret' && value && !isSealed(value) && vault.meta) {
      if (!vault.unlocked) await promptUnlock('输入主密码，加密保存这条记录里的密码')
      value = await protect(value)
    }
    fields.push({ ...field, value })
  }
  const result = await api('/api/entries' + (id ? '/' + id : ''), json(id ? 'PUT' : 'POST', { ...form, fields }))
  await loadRecords()
  return id || result.id
}
export async function removeRecord(id) {
  await api('/api/entries/' + id, { method: 'DELETE' })
  await loadRecords()
}
export async function setFavorite(id, favorite) {
  const item = records.items.find(x => x.id === id)
  if (item) { if (favorite) item.favorite = true; else delete item.favorite }
  try { await api(`/api/entries/${id}/favorite`, json('PUT', { favorite })) } catch (error) { await loadRecords(); throw error }
}

// —— 跳转 ——
const clean = query => Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== ''))
/** 打开信息管理页；query 可以有 tag / fav / id / edit / new */
export const openInfo = (query = {}) => router.push({ name: 'info', query: clean(query) })
export const openRecord = (id, edit = false) => openInfo({ id, edit: edit ? '1' : undefined })
export const newRecord = () => openInfo({ new: '1' })
