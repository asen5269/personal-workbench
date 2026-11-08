// 信息管理费用：计费周期、币种与折算。汇率是手动设置的近似值，保存在浏览器里。

export const CYCLES = [
  { id: 'month', label: '每月', short: '月', months: 1 },
  { id: 'quarter', label: '每季度', short: '季', months: 3 },
  { id: 'half', label: '每半年', short: '半年', months: 6 },
  { id: 'year', label: '每年', short: '年', months: 12 },
  { id: 'once', label: '一次性', short: '次', months: 0 },
]
export const CURRENCIES = [
  { id: 'CNY', label: '人民币', symbol: '¥' },
  { id: 'USD', label: '美元', symbol: '$' },
  { id: 'HKD', label: '港币', symbol: 'HK$' },
  { id: 'EUR', label: '欧元', symbol: '€' },
  { id: 'GBP', label: '英镑', symbol: '£' },
  { id: 'JPY', label: '日元', symbol: 'JP¥' },
]
export const DEFAULT_RATES = { CNY: 1, USD: 7.1, HKD: 0.91, EUR: 7.7, GBP: 9, JPY: 0.047 }
export const CATEGORY_SUGGESTIONS = ['影音娱乐', 'AI 工具', '开发工具', '云服务', '办公效率', '学习', '生活', '其他']
const RATES_KEY = 'workbench-currency-rates'

export const defaultCycle = type => (type === 'domain' ? 'year' : 'month')
export const cycleOf = entry => CYCLES.find(c => c.id === (entry.cycle || defaultCycle(entry.type))) || CYCLES[0]
export const currencyOf = entry => CURRENCIES.find(c => c.id === entry.currency) || CURRENCIES[0]
export const hasPrice = entry => entry.price !== undefined && entry.price !== null && String(entry.price).trim() !== '' && Number.isFinite(Number(entry.price)) && Number(entry.price) >= 0

export function loadRates() {
  try { return { ...DEFAULT_RATES, ...(JSON.parse(localStorage.getItem(RATES_KEY)) || {}), CNY: 1 } } catch { return { ...DEFAULT_RATES } }
}
export function saveRates(rates) {
  localStorage.setItem(RATES_KEY, JSON.stringify(rates))
}

/** 折算成人民币后的每月费用；一次性费用和没填价格的返回 0 */
export function monthlyCost(entry, rates = DEFAULT_RATES) {
  if (!hasPrice(entry)) return 0
  const cycle = cycleOf(entry)
  if (!cycle.months) return 0
  return (Number(entry.price) * (rates[currencyOf(entry).id] ?? 1)) / cycle.months
}
/** 单次扣费折算成人民币 */
export const chargeCost = (entry, rates = DEFAULT_RATES) => (hasPrice(entry) ? Number(entry.price) * (rates[currencyOf(entry).id] ?? 1) : 0)

export function formatMoney(value, symbol = '¥', digits = 2) {
  return symbol + Number(value || 0).toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}
/** 卡片上显示的原价，例如「$20.00 / 月」 */
export function priceLabel(entry) {
  if (!hasPrice(entry)) return ''
  const cycle = cycleOf(entry)
  return `${formatMoney(entry.price, currencyOf(entry).symbol)}${cycle.months ? ' / ' + cycle.short : ' · 一次性'}`
}

/** 按计费周期把续费日推到今天或之后（用于预估下一次扣费） */
export function nextCharge(entry, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.renewal || '')) return null
  const cycle = cycleOf(entry)
  let [y, m, d] = entry.renewal.split('-').map(Number)
  const anchor = d
  const key = () => `${y}-${String(m).padStart(2, '0')}-${String(Math.min(anchor, new Date(y, m, 0).getDate())).padStart(2, '0')}`
  if (!cycle.months) return key()
  let guard = 0
  while (key() < today && guard++ < 600) { m += cycle.months; while (m > 12) { m -= 12; y++ } }
  return key()
}
