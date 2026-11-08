// 信息管理的记录：名称 + 任意多个自定义字段 + 标签 + 富文本备注，到期日和费用是可选的。服务端和浏览器共用这份规则。
//   字段 { id, label, kind, value, multiline? }，kind 只决定怎么显示：文本、密码（隐藏、可加密）、网址。

export const FIELD_KINDS = [
  { id: 'text', label: '文本' },
  { id: 'secret', label: '密码' },
  { id: 'url', label: '网址' },
]
export const KIND_IDS = FIELD_KINDS.map(k => k.id)

/** 表单里一键添加的常用字段 */
export const QUICK_FIELDS = [
  { label: '账号', kind: 'text' },
  { label: '密码', kind: 'secret' },
  { label: '邮箱', kind: 'text' },
  { label: '手机号', kind: 'text' },
  { label: '网址', kind: 'url' },
  { label: '主机地址', kind: 'text' },
  { label: '密钥', kind: 'secret', multiline: true },
  { label: '恢复码', kind: 'secret', multiline: true },
]

export const LIMITS = { fields: 60, label: 30, value: 20000, tags: 20, tag: 20, name: 200, notes: 8 * 1024 * 1024 }
export const newFieldId = () => Math.random().toString(36).slice(2, 10)
export const secretFields = entry => (Array.isArray(entry?.fields) ? entry.fields.filter(f => f.kind === 'secret') : [])
export const cleanTag = tag => String(tag ?? '').trim().replace(/\s+/g, ' ').slice(0, LIMITS.tag)

/** 富文本备注里的纯文字（搜索、列表摘要用） */
export const htmlText = html => String(html || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()

/** 以前按「账号订阅 / 服务器 / 域名」固定字段保存的记录，转成自由字段（恢复旧备份时用） */
const LEGACY = [
  ['username', '账号', 'text'], ['password', '密码', 'secret'], ['url', '网址', 'url'], ['provider', '服务商', 'text'],
  ['host', '主机地址', 'text'], ['key', '登录密钥', 'secret', true], ['spec', '配置信息', 'text', true], ['autoRenew', '自动续费', 'text'],
]
const LEGACY_TAGS = { account: '账号订阅', server: '服务器', domain: '域名' }
export function upgradeLegacy(type, data) {
  if (Array.isArray(data.fields)) return null
  const fields = []
  for (const [key, label, kind, multiline] of LEGACY) {
    if (data[key] === undefined || data[key] === null || data[key] === '') continue
    fields.push({ id: newFieldId(), label, kind, value: String(data[key]), ...(multiline ? { multiline: true } : {}) })
  }
  const tags = [LEGACY_TAGS[type], data.category].map(cleanTag).filter(Boolean)
  const notes = typeof data.notes === 'string' ? data.notes : ''
  const next = { name: String(data.name || '未命名'), fields, tags: [...new Set(tags)], notes }
  for (const key of ['renewal', 'price', 'cycle', 'currency', 'created', 'updated']) if (data[key] !== undefined && data[key] !== '') next[key] = data[key]
  return next
}

/** 0 ~ n-1 的均匀随机整数（用 crypto，不用 Math.random） */
function randomIndex(n) {
  const r = new Uint32Array(1), limit = Math.floor(2 ** 32 / n) * n
  do crypto.getRandomValues(r); while (r[0] >= limit)
  return r[0] % n
}
/** 生成随机密码：每种选中的字符至少出现一次，再打乱顺序 */
export function generatePassword({ length = 20, upper = true, lower = true, digits = true, symbols = true } = {}) {
  const sets = [upper && 'ABCDEFGHJKLMNPQRSTUVWXYZ', lower && 'abcdefghijkmnopqrstuvwxyz', digits && '23456789', symbols && '!@#$%^&*-_=+?'].filter(Boolean)
  if (!sets.length) sets.push('abcdefghijkmnopqrstuvwxyz')
  const all = sets.join(''), size = Math.max(sets.length, Math.min(128, length))
  const out = sets.map(chars => chars[randomIndex(chars.length)])
  while (out.length < size) out.push(all[randomIndex(all.length)])
  for (let i = out.length - 1; i > 0; i--) { const j = randomIndex(i + 1); [out[i], out[j]] = [out[j], out[i]] }
  return out.join('')
}
