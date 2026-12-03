// 金融行情模块：聚合免费公开接口，支持 A股、港股、美股、加密货币实时行情、搜索、历史 K 线与个人自选/持仓管理。
//   GET    /api/finance/overview         全局核心指数 + 自选实时行情（10s 内存缓存，?refresh=1 强刷）
//   GET    /api/finance/search           跨市场标的搜索（?q=&market=all|cn|hk|us|crypto）
//   GET    /api/finance/history          日 K 线历史走势（?market=&symbol=&secid=&days=60）
//   POST   /api/finance/watchlist        添加自选
//   PUT    /api/finance/watchlist/:id    更新持仓数量、成本价、置顶状态
//   DELETE /api/finance/watchlist/:id    删除自选
import { randomUUID } from 'node:crypto'
import { badRequest } from './http-error.js'

export const FINANCE_MARKETS = ['cn', 'hk', 'us', 'crypto']

export const DEFAULT_INDICES = [
  { market: 'cn', symbol: 'sh000001', secid: '1.000001', name: '上证指数', currency: 'CNY' },
  { market: 'cn', symbol: 'sz399006', secid: '0.399006', name: '创业板指', currency: 'CNY' },
  { market: 'hk', symbol: 'hkHSI', secid: '100.HSI', name: '恒生指数', currency: 'HKD' },
  { market: 'hk', symbol: 'hkHSTECH', secid: '124.HSTECH', name: '恒生科技', currency: 'HKD' },
  { market: 'us', symbol: 'usIXIC', secid: '100.NDX', name: '纳斯达克', currency: 'USD' },
  { market: 'us', symbol: 'usINX', secid: '100.SPX', name: '标普500', currency: 'USD' },
  { market: 'crypto', symbol: 'BTCUSDT', secid: '', name: '比特币 BTC', currency: 'USD' },
]

const SEED_WATCHLIST = [
  { market: 'cn', symbol: 'sh600519', secid: '1.600519', name: '贵州茅台', pinned: 1 },
  { market: 'cn', symbol: 'sz300750', secid: '0.300750', name: '宁德时代', pinned: 0 },
  { market: 'hk', symbol: 'hk00700', secid: '116.00700', name: '腾讯控股', pinned: 1 },
  { market: 'hk', symbol: 'hk01810', secid: '116.01810', name: '小米集团-W', pinned: 0 },
  { market: 'us', symbol: 'usNVDA', secid: '105.NVDA', name: '英伟达', pinned: 1 },
  { market: 'us', symbol: 'usAAPL', secid: '105.AAPL', name: '苹果', pinned: 0 },
  { market: 'crypto', symbol: 'BTCUSDT', secid: '', name: 'Bitcoin (BTC)', pinned: 1 },
  { market: 'crypto', symbol: 'ETHUSDT', secid: '', name: 'Ethereum (ETH)', pinned: 1 },
  { market: 'crypto', symbol: 'SOLUSDT', secid: '', name: 'Solana (SOL)', pinned: 0 },
]

const POPULAR_CRYPTO = [
  ['BTC', 'Bitcoin'], ['ETH', 'Ethereum'], ['SOL', 'Solana'], ['BNB', 'BNB'],
  ['XRP', 'XRP'], ['DOGE', 'Dogecoin'], ['ADA', 'Cardano'], ['TRX', 'TRON'],
  ['AVAX', 'Avalanche'], ['SUI', 'Sui'], ['TON', 'Toncoin'], ['LINK', 'Chainlink'],
  ['DOT', 'Polkadot'], ['LTC', 'Litecoin'], ['BCH', 'Bitcoin Cash'], ['UNI', 'Uniswap'],
  ['PEPE', 'Pepe'], ['SHIB', 'Shiba Inu'], ['APT', 'Aptos'], ['ARB', 'Arbitrum'],
  ['OP', 'Optimism'], ['NEAR', 'NEAR Protocol'], ['FIL', 'Filecoin'], ['ATOM', 'Cosmos'],
  ['AAVE', 'Aave'], ['HBAR', 'Hedera'], ['XLM', 'Stellar'], ['ETC', 'Ethereum Classic'],
]

const CURRENCY_BY_MARKET = { cn: 'CNY', hk: 'HKD', us: 'USD', crypto: 'USD' }
const gbkDecoder = new TextDecoder('gbk')
const text = (v, max = 80) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : null }

export function normalizeSymbol(market, raw) {
  const s = text(raw, 40).replace(/\s+/g, '')
  if (!s) return ''
  if (market === 'cn') {
    const m = s.toLowerCase().match(/^(sh|sz|bj)?(\d{6})$/)
    if (!m) return ''
    const code = m[2]
    const prefix = m[1] || (code.startsWith('6') || code.startsWith('9') ? 'sh' : code.startsWith('8') || code.startsWith('4') ? 'bj' : 'sz')
    return prefix + code
  }
  if (market === 'hk') {
    const clean = s.replace(/^hk/i, '').toUpperCase()
    if (/^[A-Z]+$/.test(clean)) return 'hk' + clean
    if (/^\d{1,5}$/.test(clean)) return 'hk' + clean.padStart(5, '0')
    return ''
  }
  if (market === 'us') {
    const clean = s.replace(/^us/i, '').replace(/\.[A-Z]+$/i, '').toUpperCase()
    return /^[A-Z0-9.-]{1,12}$/.test(clean) ? 'us' + clean : ''
  }
  if (market === 'crypto') {
    const clean = s.toUpperCase().replace(/[^A-Z0-9]/g, '')
    if (!clean) return ''
    return clean.endsWith('USDT') ? clean : clean + 'USDT'
  }
  return ''
}

export function deriveSecid(market, symbol, explicit = '') {
  if (explicit && /^\d+\.[A-Za-z0-9._-]+$/.test(explicit)) return explicit
  if (market === 'cn') {
    const code = symbol.replace(/^(sh|sz|bj)/i, '')
    if (symbol.startsWith('sh')) return `1.${code}`
    return `0.${code}`
  }
  if (market === 'hk') {
    const code = symbol.replace(/^hk/i, '')
    if (code === 'HSI') return '100.HSI'
    if (code === 'HSTECH') return '124.HSTECH'
    return `116.${code}`
  }
  if (market === 'us') {
    const code = symbol.replace(/^us/i, '')
    if (code === 'IXIC') return '100.NDX'
    if (code === 'INX') return '100.SPX'
    if (code === 'DJI') return '100.DJIA'
    return `105.${code}`
  }
  return ''
}

export function parseTencentQuotes(rawText) {
  const map = new Map()
  for (const line of String(rawText || '').split('\n')) {
    const m = line.trim().match(/^v_([^=]+)="([^"]*)";?$/)
    if (!m || !m[2]) continue
    const key = m[1]
    const f = m[2].split('~')
    if (f.length < 35) continue
    const price = num(f[3])
    const prevClose = num(f[4])
    const open = num(f[5])
    const change = num(f[31]) ?? (price !== null && prevClose ? +(price - prevClose).toFixed(4) : 0)
    const changePercent = num(f[32]) ?? (price !== null && prevClose ? +(((price - prevClose) / prevClose) * 100).toFixed(2) : 0)
    const high = num(f[33])
    const low = num(f[34])
    const volume = num(f[36]) ?? num(f[6]) ?? 0
    map.set(key, {
      name: (f[1] || '').trim(),
      price,
      prevClose,
      open,
      high,
      low,
      change,
      changePercent,
      volume,
      updatedAt: Date.now(),
    })
  }
  return map
}

export function createFinanceClient({ fetchImpl = fetch, timeoutMs = 6000 } = {}) {
  const headers = { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' }

  async function fetchTencent(symbols) {
    if (!symbols.length) return new Map()
    const unique = [...new Set(symbols)]
    const url = `https://qt.gtimg.cn/q=${encodeURIComponent(unique.join(','))}`
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) throw new Error(`Tencent quote HTTP ${res.status}`)
    const buf = await res.arrayBuffer()
    return parseTencentQuotes(gbkDecoder.decode(buf))
  }

  async function fetchBinance(symbols) {
    if (!symbols.length) return new Map()
    const unique = [...new Set(symbols)]
    const qs = encodeURIComponent(JSON.stringify(unique))
    const url = `https://data-api.binance.vision/api/v3/ticker/24hr?symbols=${qs}`
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) throw new Error(`Binance HTTP ${res.status}`)
    const list = await res.json()
    const map = new Map()
    for (const row of Array.isArray(list) ? list : []) {
      map.set(row.symbol, {
        price: num(row.lastPrice),
        prevClose: num(row.prevClosePrice),
        open: num(row.openPrice),
        high: num(row.highPrice),
        low: num(row.lowPrice),
        change: num(row.priceChange),
        changePercent: num(row.priceChangePercent),
        volume: num(row.quoteVolume) ?? num(row.volume) ?? 0,
        updatedAt: Date.now(),
      })
    }
    return map
  }

  async function fetchOkxFallback(symbols) {
    const map = new Map()
    await Promise.all(
      [...new Set(symbols)].map(async sym => {
        const base = sym.replace(/USDT$/, '')
        const url = `https://www.okx.com/api/v5/market/ticker?instId=${encodeURIComponent(`${base}-USDT`)}`
        const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
        if (!res.ok) return
        const json = await res.json()
        const row = json?.data?.[0]
        if (!row) return
        const price = num(row.last)
        const open = num(row.open24h)
        const change = price !== null && open !== null ? +(price - open).toFixed(6) : 0
        const changePercent = price !== null && open ? +(((price - open) / open) * 100).toFixed(2) : 0
        map.set(sym, {
          price,
          prevClose: open,
          open,
          high: num(row.high24h),
          low: num(row.low24h),
          change,
          changePercent,
          volume: num(row.volCcy24h) ?? 0,
          updatedAt: Date.now(),
        })
      }),
    )
    return map
  }

  async function fetchCrypto(symbols) {
    if (!symbols.length) return { map: new Map(), source: 'binance' }
    try {
      return { map: await fetchBinance(symbols), source: 'binance' }
    } catch {
      try {
        return { map: await fetchOkxFallback(symbols), source: 'okx' }
      } catch {
        return { map: new Map(), source: 'unavailable' }
      }
    }
  }

  async function searchStocks(q, marketFilter = 'all') {
    if (!q) return []
    const url = `https://searchapi.eastmoney.com/api/suggest/get?input=${encodeURIComponent(q)}&type=14&count=12`
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return []
    const json = await res.json()
    const rows = json?.QuotationCodeTable?.Data || []
    const out = []
    for (const r of rows) {
      let market = ''
      if (r.Classify === 'AStock' || r.Classify === 'Index') market = 'cn'
      else if (r.Classify === 'HK') market = 'hk'
      else if (r.Classify === 'UsStock') market = 'us'
      if (!market) continue
      if (marketFilter !== 'all' && market !== marketFilter) continue
      const prefix = market === 'cn' ? (String(r.QuoteID || '').startsWith('1.') ? 'sh' : String(r.MarketType) === '0' ? 'sz' : 'sz') : ''
      const symbol = normalizeSymbol(market, market === 'cn' ? `${prefix}${r.Code}` : r.Code)
      if (!symbol) continue
      out.push({
        market,
        symbol,
        secid: r.QuoteID || deriveSecid(market, symbol),
        name: r.Name || r.Code,
        tag: r.SecurityTypeName || market.toUpperCase(),
        currency: CURRENCY_BY_MARKET[market],
      })
    }
    return out
  }

  function searchCrypto(q) {
    const kw = text(q, 32).toUpperCase()
    const matched = POPULAR_CRYPTO
      .filter(([sym, title]) => !kw || sym.includes(kw) || title.toUpperCase().includes(kw))
      .slice(0, 10)
      .map(([sym, title]) => ({
        market: 'crypto',
        symbol: `${sym}USDT`,
        secid: '',
        name: `${title} (${sym})`,
        tag: '加密货币',
        currency: 'USD',
      }))
    if (kw && /^[A-Z0-9]{2,10}$/.test(kw)) {
      const target = kw.endsWith('USDT') ? kw : `${kw}USDT`
      if (!matched.some(m => m.symbol === target)) {
        const base = target.replace(/USDT$/, '')
        matched.unshift({ market: 'crypto', symbol: target, secid: '', name: `${base} (${base})`, tag: '加密货币', currency: 'USD' })
      }
    }
    return matched
  }

  const KLT_BY_INTERVAL = { '15m': 15, '1h': 60, '1d': 101, '1w': 102, '1M': 103 }
  const formatCryptoTime = (ts, interval) => {
    const d = new Date(ts)
    const pad = n => String(n).padStart(2, '0')
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    return ['15m', '1h'].includes(interval) ? `${date} ${pad(d.getHours())}:${pad(d.getMinutes())}` : date
  }

  async function fetchHistory({ market, symbol, secid, days = 180, interval = '1d' }) {
    const iv = KLT_BY_INTERVAL[interval] ? interval : '1d'
    const limit = Math.max(20, Math.min(360, Number(days) || 180))
    if (market === 'crypto') {
      const url = `https://data-api.binance.vision/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(iv)}&limit=${limit}`
      const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
      if (!res.ok) throw new Error(`Binance kline HTTP ${res.status}`)
      const rows = await res.json()
      return (Array.isArray(rows) ? rows : []).map(r => ({
        date: formatCryptoTime(r[0], iv),
        open: num(r[1]),
        high: num(r[2]),
        low: num(r[3]),
        close: num(r[4]),
        volume: num(r[5]),
      }))
    }
    const klt = KLT_BY_INTERVAL[iv]
    const candidates = [deriveSecid(market, symbol, secid)]
    // 美股纳斯达克/纽交所 secid 前缀可能是 105 或 106 或 107，自动回退尝试
    if (market === 'us' && !secid) {
      const ticker = symbol.replace(/^us/i, '')
      candidates.push(`106.${ticker}`, `107.${ticker}`)
    }
    for (const sid of [...new Set(candidates.filter(Boolean))]) {
      const url = `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${encodeURIComponent(sid)}&fields1=f1,f2,f3&fields2=f51,f52,f53,f54,f55,f56&klt=${klt}&fqt=1&end=20500101&lmt=${limit}`
      const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
      if (!res.ok) continue
      const json = await res.json()
      const klines = json?.data?.klines
      if (Array.isArray(klines) && klines.length) {
        return klines.map(line => {
          const [date, open, close, high, low, volume] = String(line).split(',')
          return { date, open: num(open), close: num(close), high: num(high), low: num(low), volume: num(volume) }
        })
      }
    }
    return []
  }

  return { fetchTencent, fetchCrypto, searchStocks, searchCrypto, fetchHistory }
}

export function registerFinance(app, db, { fetchImpl = fetch, cacheTtlMs = 10_000 } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS finance_watchlist (
    id TEXT PRIMARY KEY,
    market TEXT NOT NULL,
    symbol TEXT NOT NULL,
    secid TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    shares REAL NOT NULL DEFAULT 0,
    cost REAL NOT NULL DEFAULT 0,
    pinned INTEGER NOT NULL DEFAULT 0,
    sort INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL,
    UNIQUE(market, symbol)
  );`)

  const count = db.prepare('SELECT COUNT(*) AS c FROM finance_watchlist').get().c
  if (count === 0) {
    const insert = db.prepare('INSERT OR IGNORE INTO finance_watchlist (id,market,symbol,secid,name,shares,cost,pinned,sort,created) VALUES (?,?,?,?,?,?,?,?,?,?)')
    const now = Date.now()
    SEED_WATCHLIST.forEach((item, idx) => {
      insert.run(randomUUID(), item.market, item.symbol, item.secid, item.name, 0, 0, item.pinned, idx, now)
    })
  }

  const client = createFinanceClient({ fetchImpl })
  let cache = { at: 0, quotes: new Map(), sources: { stock: 'tencent', crypto: 'binance' } }

  async function getQuotes(items, force = false) {
    const now = Date.now()
    const keys = items.map(i => `${i.market}:${i.symbol}`)
    const allCached = !force && (now - cache.at) < cacheTtlMs && keys.every(k => cache.quotes.has(k))
    if (allCached) return cache

    const stockSyms = items.filter(i => i.market !== 'crypto').map(i => i.symbol)
    const cryptoSyms = items.filter(i => i.market === 'crypto').map(i => i.symbol)
    const nextQuotes = new Map(force ? [] : cache.quotes)
    const sources = { stock: 'tencent', crypto: 'binance' }

    const [stockRes, cryptoRes] = await Promise.all([
      stockSyms.length
        ? client.fetchTencent(stockSyms).catch(() => { sources.stock = 'unavailable'; return new Map() })
        : Promise.resolve(new Map()),
      cryptoSyms.length
        ? client.fetchCrypto(cryptoSyms)
        : Promise.resolve({ map: new Map(), source: 'binance' }),
    ])
    sources.crypto = cryptoRes.source

    for (const item of items) {
      if (item.market === 'crypto') {
        const q = cryptoRes.map.get(item.symbol)
        if (q) nextQuotes.set(`crypto:${item.symbol}`, q)
      } else {
        const q = stockRes.get(item.symbol)
        if (q) nextQuotes.set(`${item.market}:${item.symbol}`, q)
      }
    }
    cache = { at: Date.now(), quotes: nextQuotes, sources }
    return cache
  }

  function enrichItem(item, quoteMap) {
    const q = quoteMap.get(`${item.market}:${item.symbol}`) || null
    const price = q?.price ?? null
    const shares = Number(item.shares) || 0
    const cost = Number(item.cost) || 0
    const marketValue = shares > 0 && price !== null ? +(shares * price).toFixed(2) : 0
    const costValue = shares > 0 && cost > 0 ? +(shares * cost).toFixed(2) : 0
    const pnl = shares > 0 && cost > 0 && price !== null ? +(marketValue - costValue).toFixed(2) : null
    const pnlPercent = pnl !== null && costValue > 0 ? +((pnl / costValue) * 100).toFixed(2) : null
    return {
      ...item,
      secid: deriveSecid(item.market, item.symbol, item.secid),
      currency: item.currency || CURRENCY_BY_MARKET[item.market] || 'USD',
      name: item.name || q?.name || item.symbol,
      price,
      prevClose: q?.prevClose ?? null,
      open: q?.open ?? null,
      high: q?.high ?? null,
      low: q?.low ?? null,
      change: q?.change ?? null,
      changePercent: q?.changePercent ?? null,
      volume: q?.volume ?? null,
      marketValue,
      pnl,
      pnlPercent,
    }
  }

  app.get('/api/finance/overview', async req => {
    const force = req.query?.refresh === '1'
    const watchlistRows = db.prepare('SELECT * FROM finance_watchlist ORDER BY pinned DESC, sort ASC, created DESC').all()
    const allTargets = [...DEFAULT_INDICES, ...watchlistRows]
    const snap = await getQuotes(allTargets, force)
    const indices = DEFAULT_INDICES.map(item => enrichItem(item, snap.quotes))
    const watchlist = watchlistRows.map(item => enrichItem(item, snap.quotes))
    return { indices, watchlist, updatedAt: snap.at, sources: snap.sources }
  })

  app.get('/api/finance/search', async req => {
    const q = text(req.query?.q, 40)
    const market = FINANCE_MARKETS.includes(req.query?.market) ? req.query.market : 'all'
    if (market === 'crypto') return { items: client.searchCrypto(q) }
    const [stocks, cryptos] = await Promise.all([
      q ? client.searchStocks(q, market).catch(() => []) : Promise.resolve([]),
      market === 'all' ? Promise.resolve(q ? client.searchCrypto(q).slice(0, 4) : []) : Promise.resolve([]),
    ])
    return { items: [...stocks, ...cryptos] }
  })

  app.get('/api/finance/history', async req => {
    const market = text(req.query?.market, 16)
    if (!FINANCE_MARKETS.includes(market)) throw badRequest('不支持的市场类型')
    const symbol = normalizeSymbol(market, req.query?.symbol)
    if (!symbol) throw badRequest('标的代码格式不正确')
    const secid = text(req.query?.secid, 40)
    const days = Number(req.query?.days) || 180
    const interval = text(req.query?.interval, 8) || '1d'
    const points = await client.fetchHistory({ market, symbol, secid, days, interval }).catch(() => [])
    return { market, symbol, interval, points }
  })

  app.post('/api/finance/watchlist', req => {
    const body = req.body || {}
    const market = text(body.market, 16)
    if (!FINANCE_MARKETS.includes(market)) throw badRequest('请选择正确的市场（A股/港股/美股/加密货币）')
    const symbol = normalizeSymbol(market, body.symbol)
    if (!symbol) throw badRequest('标的代码格式不正确')
    const name = text(body.name, 80) || symbol
    const secid = deriveSecid(market, symbol, text(body.secid, 40))
    const shares = Math.max(0, Number(body.shares) || 0)
    const cost = Math.max(0, Number(body.cost) || 0)
    const pinned = body.pinned ? 1 : 0
    const existing = db.prepare('SELECT * FROM finance_watchlist WHERE market=? AND symbol=?').get(market, symbol)
    if (existing) {
      db.prepare('UPDATE finance_watchlist SET name=?,secid=?,shares=?,cost=?,pinned=? WHERE id=?')
        .run(name, secid, shares || existing.shares, cost || existing.cost, pinned || existing.pinned, existing.id)
      return db.prepare('SELECT * FROM finance_watchlist WHERE id=?').get(existing.id)
    }
    const id = randomUUID()
    const maxSort = db.prepare('SELECT COALESCE(MAX(sort), 0) AS s FROM finance_watchlist').get().s
    db.prepare('INSERT INTO finance_watchlist (id,market,symbol,secid,name,shares,cost,pinned,sort,created) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(id, market, symbol, secid, name, shares, cost, pinned, maxSort + 1, Date.now())
    cache.at = 0
    return db.prepare('SELECT * FROM finance_watchlist WHERE id=?').get(id)
  })

  app.put('/api/finance/watchlist/:id', (req, reply) => {
    const cur = db.prepare('SELECT * FROM finance_watchlist WHERE id=?').get(req.params.id)
    if (!cur) return reply.code(404).send({ error: '自选记录不存在' })
    const body = req.body || {}
    const name = body.name !== undefined ? (text(body.name, 80) || cur.name) : cur.name
    const shares = body.shares !== undefined ? Math.max(0, Number(body.shares) || 0) : cur.shares
    const cost = body.cost !== undefined ? Math.max(0, Number(body.cost) || 0) : cur.cost
    const pinned = body.pinned !== undefined ? (body.pinned ? 1 : 0) : cur.pinned
    db.prepare('UPDATE finance_watchlist SET name=?,shares=?,cost=?,pinned=? WHERE id=?').run(name, shares, cost, pinned, cur.id)
    return db.prepare('SELECT * FROM finance_watchlist WHERE id=?').get(cur.id)
  })

  app.delete('/api/finance/watchlist/:id', req => {
    const info = db.prepare('DELETE FROM finance_watchlist WHERE id=?').run(req.params.id)
    return { deleted: info.changes }
  })
}
