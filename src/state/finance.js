// 金融行情共享状态：金融看板页与总览小卡片共用同一份行情缓存与涨跌配色偏好。
import { ref, watch } from 'vue'

export const MARKET_TABS = [
  { id: 'all', label: '全部自选' },
  { id: 'cn', label: 'A股', tag: 'A股', color: '#e11d48' },
  { id: 'hk', label: '港股', tag: '港股', color: '#7c3aed' },
  { id: 'us', label: '美股', tag: '美股', color: '#2563eb' },
  { id: 'crypto', label: '加密货币', tag: '加密', color: '#d97706' },
]

export const MARKET_META = Object.fromEntries(MARKET_TABS.filter(m => m.id !== 'all').map(m => [m.id, m]))

const COLOR_KEY = 'workbench-finance-color-scheme'
// 'cn' = 红涨绿跌（国内习惯），'us' = 绿涨红跌（美股/加密习惯）
export const colorScheme = ref((() => {
  try { return localStorage.getItem(COLOR_KEY) === 'us' ? 'us' : 'cn' } catch { return 'cn' }
})())
watch(colorScheme, v => { try { localStorage.setItem(COLOR_KEY, v) } catch {} })

export const financeData = ref({ indices: [], watchlist: [], updatedAt: 0, sources: {} })
export const financeLoading = ref(false)
export const financeError = ref('')

let inflight = null

async function reqJson(url, options) {
  const res = await fetch(url, options)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `请求失败（${res.status}）`)
  return data
}

export async function loadFinance({ refresh = false } = {}) {
  if (inflight && !refresh) return inflight
  financeLoading.value = true
  financeError.value = ''
  inflight = reqJson('/api/finance/overview' + (refresh ? '?refresh=1' : ''))
    .then(data => {
      financeData.value = data
      return data
    })
    .catch(err => {
      financeError.value = err.message || '行情暂时无法读取'
      throw err
    })
    .finally(() => {
      financeLoading.value = false
      inflight = null
    })
  return inflight
}

export const searchFinance = (q, market = 'all') =>
  reqJson(`/api/finance/search?q=${encodeURIComponent(q)}&market=${encodeURIComponent(market)}`)

export const fetchFinanceHistory = ({ market, symbol, secid = '', days = 180, interval = '1d' }) =>
  reqJson(`/api/finance/history?market=${encodeURIComponent(market)}&symbol=${encodeURIComponent(symbol)}&secid=${encodeURIComponent(secid)}&days=${days}&interval=${encodeURIComponent(interval)}`)

export async function addWatchlistItem(payload) {
  const item = await reqJson('/api/finance/watchlist', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  await loadFinance({ refresh: true })
  return item
}

export async function updateWatchlistItem(id, patch) {
  const item = await reqJson(`/api/finance/watchlist/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
  await loadFinance()
  return item
}

export async function removeWatchlistItem(id) {
  await reqJson(`/api/finance/watchlist/${encodeURIComponent(id)}`, { method: 'DELETE' })
  financeData.value = {
    ...financeData.value,
    watchlist: financeData.value.watchlist.filter(i => i.id !== id),
  }
}

export function displayCode(item) {
  if (!item?.symbol) return ''
  if (item.market === 'crypto') return item.symbol.replace(/USDT$/, '/USDT')
  return item.symbol.replace(/^(sh|sz|bj|hk|us)/i, '').toUpperCase()
}

export function currencySign(currency) {
  if (currency === 'CNY') return '¥'
  if (currency === 'HKD') return 'HK$'
  return '$'
}

export function fmtPrice(value, market = 'cn') {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—'
  const v = Number(value)
  if (market === 'crypto') {
    if (v >= 1000) return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    if (v >= 1) return v.toFixed(3).replace(/0$/, '')
    if (v >= 0.01) return v.toFixed(4)
    return v.toPrecision(4)
  }
  return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export function fmtSigned(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—'
  const v = Number(value)
  const prefix = v > 0 ? '+' : ''
  return `${prefix}${v.toFixed(digits)}`
}

export function fmtPct(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—'
  const v = Number(value)
  return `${v > 0 ? '+' : ''}${v.toFixed(2)}%`
}

export function fmtVol(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value)) || Number(value) <= 0) return '—'
  const v = Number(value)
  if (v >= 1e8) return (v / 1e8).toFixed(2) + '亿'
  if (v >= 1e4) return (v / 1e4).toFixed(1) + '万'
  return Math.round(v).toLocaleString('en-US')
}

export function trendClass(val) {
  const n = Number(val)
  if (!Number.isFinite(n) || n === 0) return 'is-flat'
  const up = n > 0
  if (colorScheme.value === 'us') return up ? 'is-green' : 'is-red'
  return up ? 'is-red' : 'is-green'
}
