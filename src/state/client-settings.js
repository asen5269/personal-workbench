// 浏览器里的偏好（主题、名称 Logo、天气城市、总览布局、提醒设置等）同步到服务端，
// 这样它们会随数据库一起进入备份；从备份恢复后再写回浏览器。
// API Key 之类的敏感配置不同步。

const KEYS = [
  'workbench-theme', 'workbench-branding', 'workbench-note-categories',
  'workbench-weather-location', 'workbench-overview-layout', 'workbench-reminders', 'workbench-currency-rates',
  'workbench-wallpaper', 'workbench-search-engine', 'workbench-island-settings', 'workbench-pet-settings',
  'bookshelf-reading', 'bookshelf-settings',
]

function collect() {
  const data = {}
  try { for (const key of KEYS) { const value = localStorage.getItem(key); if (value !== null) data[key] = value } } catch {}
  return data
}

let last = ''
export async function syncClientSettings() {
  const data = collect(), text = JSON.stringify(data)
  if (text === last) return
  const response = await fetch('/api/settings/client', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: text })
  if (response.ok) last = text
}

/** 从服务端取回偏好写进浏览器（恢复备份之后调用），返回写入的项数 */
export async function applyClientSettings() {
  const response = await fetch('/api/settings/client')
  if (!response.ok) return 0
  const data = await response.json().catch(() => null)
  if (!data) return 0
  let count = 0
  try { for (const key of KEYS) if (typeof data[key] === 'string') { localStorage.setItem(key, data[key]); count++ } } catch {}
  last = JSON.stringify(collect())
  return count
}

export function startClientSettingsSync() {
  const run = () => syncClientSettings().catch(() => {})
  setTimeout(run, 3000)
  setInterval(run, 5 * 60 * 1000)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') run() })
}
