import { randomUUID } from 'node:crypto'
import { DOMParser } from '@xmldom/xmldom'

// 信息流：热榜（知乎、微博、B 站）与任意 RSS / Atom 订阅。结果在内存里缓存 10 分钟。
//   GET    /api/feeds                 订阅列表
//   GET    /api/feeds/presets         可添加的热榜与推荐 RSS
//   POST   /api/feeds                 { kind, name?, url? } 添加
//   PUT    /api/feeds/order           [id...] 排序
//   DELETE /api/feeds/:id             删除
//   GET    /api/feeds/:id/items       最新条目（?refresh=1 跳过缓存）

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'
const TTL = 10 * 60 * 1000, LIMIT = 20, MAX_BYTES = 5 * 1024 * 1024
const fail = (code, message) => Object.assign(Error(message), { statusCode: code })
const heat = n => (n >= 10000 ? (n / 10000).toFixed(n >= 100000 ? 0 : 1) + ' 万' : String(n))

export const BUILTINS = {
  zhihu: {
    name: '知乎热榜',
    async load(get) {
      const data = await get('https://api.zhihu.com/topstory/hot-list?limit=30', 'json')
      return (data.data || []).map(row => {
        const t = row.target || {}, id = String(t.url || '').match(/questions\/(\d+)/)?.[1]
        return { title: t.title, url: id ? `https://www.zhihu.com/question/${id}` : t.url, meta: row.detail_text || '' }
      })
    },
  },
  weibo: {
    name: '微博热搜',
    async load(get) {
      const data = await get('https://weibo.com/ajax/statuses/hot_band', 'json', { Referer: 'https://weibo.com/' })
      return (data.data?.band_list || []).filter(row => row.word && !row.is_ad).map(row => ({
        title: row.word, url: `https://s.weibo.com/weibo?q=${encodeURIComponent('#' + row.word + '#')}`, meta: [row.label_name, row.num ? heat(row.num) : ''].filter(Boolean).join(' · '),
      }))
    },
  },
  bilibili: {
    name: 'B站热门',
    async load(get) {
      const data = await get('https://api.bilibili.com/x/web-interface/popular?ps=30', 'json', { Referer: 'https://www.bilibili.com/' })
      return (data.data?.list || []).map(v => ({ title: v.title, url: `https://www.bilibili.com/video/${v.bvid}`, meta: `${v.owner?.name || ''} · ${heat(v.stat?.view || 0)} 播放` }))
    },
  },
}
export const SUGGESTED_RSS = [
  { name: '少数派', url: 'https://sspai.com/feed' },
  { name: 'IT之家', url: 'https://www.ithome.com/rss/' },
  { name: 'Hacker News', url: 'https://hnrss.org/frontpage' },
]

async function get(url, as, headers = {}) {
  const response = await fetch(url, { headers: { 'User-Agent': UA, Accept: as === 'json' ? 'application/json' : 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*', ...headers }, signal: AbortSignal.timeout(10000), redirect: 'follow' })
  if (!response.ok) throw fail(502, `来源返回 ${response.status}`)
  const length = Number(response.headers.get('content-length') || 0)
  if (length > MAX_BYTES) throw fail(502, '订阅内容太大')
  const text = await response.text()
  if (text.length > MAX_BYTES) throw fail(502, '订阅内容太大')
  if (as !== 'json') return text
  try { return JSON.parse(text) } catch { throw fail(502, '来源返回的不是有效数据') }
}

const textOf = (node, tag) => {
  const el = node.getElementsByTagName(tag)[0]
  return el ? String(el.textContent || '').replace(/\s+/g, ' ').trim() : ''
}
/** 解析 RSS 2.0 / RSS 1.0 / Atom */
export function parseFeed(xml) {
  const errors = []
  const doc = new DOMParser({ onError: (level, message) => { if (level === 'fatalError') errors.push(message) } }).parseFromString(xml, 'text/xml')
  if (errors.length || !doc?.documentElement) throw fail(502, '不是有效的 RSS / Atom 订阅')
  const root = doc.documentElement, atom = root.localName === 'feed'
  const nodes = [...root.getElementsByTagName(atom ? 'entry' : 'item')]
  if (!nodes.length && !['rss', 'feed', 'RDF'].includes(root.localName)) throw fail(502, '不是有效的 RSS / Atom 订阅')
  const title = textOf(root, 'title')
  const items = nodes.slice(0, LIMIT).map(node => {
    let url = textOf(node, 'link')
    if (atom || !url) {
      const links = [...node.getElementsByTagName('link')]
      url = (links.find(l => (l.getAttribute('rel') || 'alternate') === 'alternate') || links[0])?.getAttribute('href') || url
    }
    const date = textOf(node, 'pubDate') || textOf(node, 'updated') || textOf(node, 'published') || textOf(node, 'dc:date')
    const time = date ? Date.parse(date) : NaN
    return { title: textOf(node, 'title').replace(/<[^>]+>/g, ''), url, time: Number.isFinite(time) ? time : null }
  }).filter(item => item.title && /^https?:\/\//.test(item.url || ''))
  return { title, items }
}

function checkUrl(value) {
  let url
  try { url = new URL(String(value || '').trim()) } catch { throw fail(400, '请输入有效的订阅地址') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw fail(400, '只支持 http / https 订阅地址')
  return url.href
}

export function registerFeeds(app, db, { fetchText = get } = {}) {
  const fresh = !db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='feeds'").get()
  db.exec('CREATE TABLE IF NOT EXISTS feeds (id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL DEFAULT \'\', position INTEGER NOT NULL)')
  const insert = db.prepare('INSERT INTO feeds VALUES (?,?,?,?,(SELECT coalesce(max(position),-1)+1 FROM feeds))')
  if (fresh) for (const kind of ['zhihu', 'weibo', 'bilibili']) insert.run(randomUUID(), kind, BUILTINS[kind].name, '')
  const list = () => db.prepare('SELECT id, kind, name, url FROM feeds ORDER BY position, id').all()
  const cache = new Map()

  app.register(async routes => {
    routes.setErrorHandler((error, req, reply) => reply.code(error.statusCode || 500).send({ error: error.statusCode ? error.message : '订阅读取失败' }))
    routes.get('/api/feeds', list)
    routes.get('/api/feeds/presets', () => ({ builtins: Object.entries(BUILTINS).map(([kind, b]) => ({ kind, name: b.name })), rss: SUGGESTED_RSS }))
    routes.post('/api/feeds', async (req, reply) => {
      const { kind = 'rss', name, url } = req.body || {}
      if (kind !== 'rss') {
        if (!BUILTINS[kind]) throw fail(400, '不支持的来源')
        if (list().some(f => f.kind === kind)) throw fail(409, '已经添加过了')
        const id = randomUUID()
        insert.run(id, kind, BUILTINS[kind].name, '')
        return reply.code(201).send({ id, kind, name: BUILTINS[kind].name, url: '' })
      }
      const href = checkUrl(url)
      if (list().some(f => f.url === href)) throw fail(409, '这个订阅已经添加过了')
      const parsed = parseFeed(await fetchText(href, 'text')) // 先读一次，确认地址可用
      const label = String(name || '').trim().slice(0, 20) || parsed.title.slice(0, 20) || new URL(href).hostname
      const id = randomUUID()
      insert.run(id, 'rss', label, href)
      cache.set(id, { at: Date.now(), items: parsed.items })
      return reply.code(201).send({ id, kind: 'rss', name: label, url: href })
    })
    routes.put('/api/feeds/order', req => {
      if (!Array.isArray(req.body) || req.body.some(id => typeof id !== 'string')) throw fail(400, '排序无效')
      db.transaction(() => req.body.forEach((id, i) => db.prepare('UPDATE feeds SET position=? WHERE id=?').run(i, id)))()
      return { saved: true }
    })
    routes.delete('/api/feeds/:id', req => { cache.delete(req.params.id); return { deleted: db.prepare('DELETE FROM feeds WHERE id=?').run(req.params.id).changes } })
    routes.get('/api/feeds/:id/items', async req => {
      const feed = db.prepare('SELECT * FROM feeds WHERE id=?').get(req.params.id)
      if (!feed) throw fail(404, '订阅不存在')
      const hit = cache.get(feed.id)
      if (hit && req.query.refresh !== '1' && Date.now() - hit.at < TTL) return { items: hit.items, fetchedAt: hit.at }
      try {
        const items = feed.kind === 'rss' ? parseFeed(await fetchText(feed.url, 'text')).items : (await BUILTINS[feed.kind].load(fetchText)).filter(i => i.title && i.url).slice(0, LIMIT)
        const entry = { at: Date.now(), items }
        cache.set(feed.id, entry)
        return { items, fetchedAt: entry.at }
      } catch (error) {
        if (hit) return { items: hit.items, fetchedAt: hit.at, stale: true } // 拉取失败时先给旧数据
        throw error.statusCode ? error : fail(502, error.name === 'TimeoutError' ? '来源响应超时' : '来源暂时无法访问')
      }
    })
  })
}
