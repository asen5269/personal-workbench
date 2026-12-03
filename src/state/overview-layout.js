import { reactive, watch } from 'vue'

// 总览的卡片布局：小卡片区（一行放多张）、左列、右列、底部通栏，以及隐藏的卡片。保存在浏览器里，并随备份同步。
export const OVERVIEW_CARDS = [
  { id: 'websearch', name: '网页搜索' },
  { id: 'tasks', name: '今日待办' },
  { id: 'habits', name: '习惯打卡' },
  { id: 'snippets', name: '常用短语' },
  { id: 'notes', name: '每日笔记' },
  { id: 'feed', name: '信息流' },
  { id: 'countdown', name: '倒数日' },
  { id: 'knowledge', name: '最近阅读与资料' },
  { id: 'tools', name: '常用工具' },
  { id: 'hub', name: '信息管理汇总' },
  { id: 'media', name: '自媒体数据' },
  { id: 'finance', name: '金融看板' },
]
export const COLUMNS = [
  { id: 'strip', name: '小卡片区' },
  { id: 'left', name: '左列' },
  { id: 'right', name: '右列' },
  { id: 'bottom', name: '底部通栏' },
  { id: 'hidden', name: '不显示' },
]
const KEY = 'workbench-overview-layout'
// 习惯打卡、倒数日默认不显示（可在「自定义总览」里重新加回来）。番茄专注已移除，旧布局里的它会被丢掉
const RETIRED = ['habits', 'countdown']
const DEFAULT = { strip: ['media', 'finance', 'notes', 'feed'], left: ['websearch', 'tasks'], right: ['snippets', 'knowledge', 'tools'], bottom: ['hub'], hidden: [...RETIRED] }
const VERSION = 3

/** 旧版布局升级：v2 把默认属于小卡片区的卡片挪进去（接在已有的后面），隐藏的保持隐藏；v3 把上面三张卡片放进「不显示」 */
function migrate(value) {
  if (!value || typeof value !== 'object' || value.v >= VERSION) return value
  let out = value
  if (!(value.v >= 2)) {
    const hidden = Array.isArray(value.hidden) ? value.hidden : []
    const strip = Array.isArray(value.strip) ? [...value.strip] : []
    for (const id of DEFAULT.strip) if (!hidden.includes(id) && !strip.includes(id)) strip.push(id)
    out = { ...value, strip }
    for (const column of ['left', 'right', 'bottom']) if (Array.isArray(value[column])) out[column] = value[column].filter(id => !strip.includes(id))
  }
  out = { ...out }
  for (const column of ['strip', 'left', 'right', 'bottom']) if (Array.isArray(out[column])) out[column] = out[column].filter(id => !RETIRED.includes(id))
  const hidden = Array.isArray(out.hidden) ? out.hidden : []
  out.hidden = [...hidden, ...RETIRED.filter(id => !hidden.includes(id))]
  return out
}

export function normalizeLayout(value) {
  value = migrate(value)
  const known = new Set(OVERVIEW_CARDS.map(c => c.id)), seen = new Set(), out = {}
  for (const { id: column } of COLUMNS) {
    const list = Array.isArray(value?.[column]) ? value[column] : []
    out[column] = list.filter(id => known.has(id) && !seen.has(id) && seen.add(id))
  }
  // 新卡片放到默认位置附近：插在默认顺序里它前面那张卡片之后
  for (const { id: column } of COLUMNS) DEFAULT[column].forEach((id, index) => {
    if (seen.has(id)) return
    seen.add(id)
    const before = DEFAULT[column].slice(0, index).reverse().find(x => out[column].includes(x))
    out[column].splice(before ? out[column].indexOf(before) + 1 : 0, 0, id)
  })
  out.v = VERSION
  return out
}

function read() { try { return JSON.parse(localStorage.getItem(KEY)) } catch { return null } }
export const overviewLayout = reactive(normalizeLayout(read() || DEFAULT))
watch(overviewLayout, value => { try { localStorage.setItem(KEY, JSON.stringify(value)) } catch {} }, { deep: true })

export function resetLayout() { Object.assign(overviewLayout, normalizeLayout(DEFAULT)) }
export function moveCard(id, column, index) {
  for (const { id: c } of COLUMNS) { const at = overviewLayout[c].indexOf(id); if (at >= 0) overviewLayout[c].splice(at, 1) }
  const list = overviewLayout[column]
  list.splice(index === undefined ? list.length : Math.max(0, Math.min(index, list.length)), 0, id)
}
