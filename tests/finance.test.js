import assert from 'node:assert/strict'
import { test } from 'node:test'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { registerFinance, normalizeSymbol, deriveSecid, parseTencentQuotes } from '../server/lib/finance.js'

test('normalizeSymbol and deriveSecid cover CN/HK/US/Crypto markets', () => {
  assert.equal(normalizeSymbol('cn', '600519'), 'sh600519')
  assert.equal(normalizeSymbol('cn', '300750'), 'sz300750')
  assert.equal(normalizeSymbol('hk', '700'), 'hk00700')
  assert.equal(normalizeSymbol('us', 'nvda'), 'usNVDA')
  assert.equal(normalizeSymbol('crypto', 'btc'), 'BTCUSDT')
  assert.equal(deriveSecid('cn', 'sh600519'), '1.600519')
  assert.equal(deriveSecid('hk', 'hk00700'), '116.00700')
  assert.equal(deriveSecid('us', 'usNVDA'), '105.NVDA')
})

test('parseTencentQuotes extracts fields cleanly', () => {
  const sample = 'v_sh000001="1~上证指数~000001~3653.22~3674.49~3644.20~546740435~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20261201~-21.27~-0.58~3667.18~3640.41~0~546740435";'
  const map = parseTencentQuotes(sample)
  const q = map.get('sh000001')
  assert.equal(q.name, '上证指数')
  assert.equal(q.price, 3653.22)
  assert.equal(q.change, -21.27)
  assert.equal(q.changePercent, -0.58)
})

test('finance routes aggregate quotes, manage watchlist holdings, and serve history', async t => {
  const db = new Database(':memory:')
  const app = Fastify()
  const mockFetch = async url => {
    const u = String(url)
    if (u.includes('qt.gtimg.cn')) {
      const body = [
        'v_sh000001="1~SSE~000001~3650.00~3600.00~3610.00~100000~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~2026~50.00~1.39~3660.00~3605.00~0~100000";',
        'v_usNVDA="200~NVDA~NVDA.OQ~150.00~145.00~146.00~500000~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~2026~5.00~3.45~152.00~145.50~0~500000";',
      ].join('\n')
      return new Response(Buffer.from(body, 'utf8'), { status: 200 })
    }
    if (u.includes('ticker/24hr')) {
      return new Response(JSON.stringify([
        { symbol: 'BTCUSDT', lastPrice: '61000.00', prevClosePrice: '60000.00', openPrice: '60000.00', highPrice: '62000.00', lowPrice: '59500.00', priceChange: '1000.00', priceChangePercent: '1.67', quoteVolume: '123456789' },
      ]), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (u.includes('binance.vision/api/v3/klines')) {
      return new Response(JSON.stringify([
        [1795737600000, '60000', '61500', '59500', '61000', '1200'],
      ]), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (u.includes('searchapi.eastmoney.com')) {
      return new Response(JSON.stringify({
        QuotationCodeTable: { Data: [{ Code: '600519', Name: '贵州茅台', QuoteID: '1.600519', Classify: 'AStock', SecurityTypeName: '沪A' }] },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response('{}', { status: 404 })
  }

  registerFinance(app, db, { fetchImpl: mockFetch, cacheTtlMs: 60_000 })
  await app.ready()
  t.after(async () => { await app.close(); db.close() })

  const ov = (await app.inject({ method: 'GET', url: '/api/finance/overview' })).json()
  assert.ok(ov.indices.length >= 6)
  assert.equal(ov.indices.find(i => i.symbol === 'sh000001').price, 3650)
  assert.equal(ov.watchlist.find(i => i.symbol === 'BTCUSDT').price, 61000)

  // 更新持仓并校验市值与盈亏计算
  const nvda = ov.watchlist.find(i => i.symbol === 'usNVDA')
  const upd = await app.inject({ method: 'PUT', url: `/api/finance/watchlist/${nvda.id}`, payload: { shares: 10, cost: 120, pinned: 1 } })
  assert.equal(upd.statusCode, 200)
  const ov2 = (await app.inject({ method: 'GET', url: '/api/finance/overview' })).json()
  const nvda2 = ov2.watchlist.find(i => i.symbol === 'usNVDA')
  assert.equal(nvda2.marketValue, 1500)
  assert.equal(nvda2.pnl, 300)
  assert.equal(nvda2.pnlPercent, 25)

  // 添加与删除自选
  const added = await app.inject({ method: 'POST', url: '/api/finance/watchlist', payload: { market: 'crypto', symbol: 'DOGE', name: 'Dogecoin' } })
  assert.equal(added.statusCode, 200)
  assert.equal(added.json().symbol, 'DOGEUSDT')
  const del = await app.inject({ method: 'DELETE', url: `/api/finance/watchlist/${added.json().id}` })
  assert.equal(del.json().deleted, 1)

  // 搜索与多周期历史走势
  const searchRes = (await app.inject({ method: 'GET', url: '/api/finance/search?q=茅台&market=cn' })).json()
  assert.equal(searchRes.items[0].symbol, 'sh600519')
  const histRes = (await app.inject({ method: 'GET', url: '/api/finance/history?market=crypto&symbol=BTCUSDT&days=30&interval=15m' })).json()
  assert.equal(histRes.interval, '15m')
  assert.equal(histRes.points.length, 1)
  assert.equal(histRes.points[0].close, 61000)
})
