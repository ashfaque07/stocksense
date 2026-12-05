// Service layer: top gainers / losers computed from Upstox market quotes.
// Upstox has no gainers/losers endpoint, so we quote every NSE equity (instrument
// list cached in memory) and rank by % change vs the previous close.

import { gunzipSync } from 'node:zlib'
import { getSetting } from '../repositories/tradeRepository.js'

const INSTRUMENTS_URL = 'https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz'
const TOKEN_KEY = 'upstox_access_token'
const QUOTE_BATCH = 500
const TOP_N = 20
const INSTRUMENT_TTL_MS = 12 * 60 * 60 * 1000

let instrumentCache = { at: 0, list: [] }

const round2 = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(Number(v).toFixed(2)) : null)

async function getAccessToken() {
  return (await getSetting(TOKEN_KEY)) || process.env.UPSTOX_ACCESS_TOKEN || null
}

async function loadInstruments() {
  if (instrumentCache.list.length && Date.now() - instrumentCache.at < INSTRUMENT_TTL_MS) {
    return instrumentCache.list
  }
  const res = await fetch(INSTRUMENTS_URL, { signal: AbortSignal.timeout(30000) })
  if (!res.ok) throw new Error(`Upstox instruments HTTP ${res.status}`)
  const rows = JSON.parse(gunzipSync(Buffer.from(await res.arrayBuffer())).toString('utf8'))
  const list = rows
    .filter((r) => r.segment === 'NSE_EQ' && r.instrument_type === 'EQ')
    .map((r) => ({ key: r.instrument_key, symbol: r.trading_symbol, isin: r.isin || null }))
  instrumentCache = { at: Date.now(), list }
  return list
}

async function fetchQuotes(token, keys) {
  // Market data needs no static IP, so call Upstox directly (only orders use the relay).
  const headers = { Accept: 'application/json', Authorization: `Bearer ${token}` }
  const url = `https://api.upstox.com/v2/market-quote/quotes?instrument_key=${encodeURIComponent(keys.join(','))}`
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) })
  const json = await res.json().catch(() => ({}))
  if (!res.ok || json?.status === 'error') {
    throw new Error(json?.errors?.[0]?.message || `Upstox quotes HTTP ${res.status}`)
  }
  return Object.values(json?.data || {})
}

// Returns rows shaped like the NSE-derived stock objects used by trendingService.
export async function fetchUpstoxMovers(type) {
  const token = await getAccessToken()
  if (!token) throw new Error('Upstox access token not available.')

  const instruments = await loadInstruments()
  const byKey = new Map(instruments.map((i) => [i.key, i]))
  const keys = instruments.map((i) => i.key)

  const quotes = []
  for (let i = 0; i < keys.length; i += QUOTE_BATCH) {
    quotes.push(...(await fetchQuotes(token, keys.slice(i, i + QUOTE_BATCH))))
  }

  const stocks = []
  for (const q of quotes) {
    const inst = byKey.get(q.instrument_token)
    const ltp = Number(q.last_price)
    if (!inst || !(ltp > 0)) continue
    const change = Number(q.net_change) || 0
    const prevClose = ltp - change
    if (!(prevClose > 0)) continue
    const volume = Number(q.volume) || 0
    const pct = Number(((change / prevClose) * 100).toFixed(2))
    const upper = Number(q.upper_circuit_limit)
    const bandPct = upper > 0 ? ((upper - prevClose) / prevClose) * 100 : null
    const band = bandPct == null ? null : [2, 5, 10, 20].find((b) => Math.abs(bandPct - b) < 1.5) ?? null
    stocks.push({
      symbol: inst.symbol,
      series: 'EQ',
      ltp,
      open: q.ohlc?.open ?? null,
      high: q.ohlc?.high ?? null,
      low: q.ohlc?.low ?? null,
      prevClose: Number(prevClose.toFixed(2)),
      // NSE's `net_price` carries the percent change (same as perChange), so mirror it.
      change: pct,
      percentChange: pct,
      volume,
      // Traded value (VWAP x volume) in rupees lakh, like NSE's turnover.
      turnover: ((Number(q.average_price) || ltp) * volume) / 1e5,
      lowerCircuit: round2(q.lower_circuit_limit),
      upperCircuit: round2(q.upper_circuit_limit),
      priceBand: band == null ? null : String(band),
      vwap: q.average_price || null,
      marketCap: null,
      isin: inst.isin
    })
  }

  const sign = type === 'losers' ? 1 : -1
  stocks.sort((a, b) => sign * (a.percentChange - b.percentChange))
  return stocks.slice(0, TOP_N)
}

