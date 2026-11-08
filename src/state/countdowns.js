import { reactive } from 'vue'

export const countdownStore = reactive({ items: [], loaded: false, error: '' })

async function api(url, options) {
  const response = await fetch(url, options)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Error(data.error || '操作失败')
  return data
}
let loading
export function loadCountdowns(force = false) {
  if (loading) return loading
  if (countdownStore.loaded && !force) return Promise.resolve()
  loading = api('/api/countdowns')
    .then(items => { countdownStore.items = items; countdownStore.loaded = true; countdownStore.error = '' })
    .catch(error => { countdownStore.error = error.message })
    .finally(() => { loading = null })
  return loading
}
export async function saveCountdown(item) {
  const { id, createdAt, ...fields } = item
  const saved = await api('/api/countdowns' + (id ? '/' + encodeURIComponent(id) : ''), { method: id ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields) })
  const index = countdownStore.items.findIndex(x => x.id === saved.id)
  if (index < 0) countdownStore.items.push(saved)
  else countdownStore.items.splice(index, 1, { ...countdownStore.items[index], ...saved })
  return saved
}
export async function removeCountdown(id) {
  await api('/api/countdowns/' + encodeURIComponent(id), { method: 'DELETE' })
  countdownStore.items = countdownStore.items.filter(x => x.id !== id)
}
