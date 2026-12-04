// Service layer: top gainers / losers computed from Upstox market quotes. Used as
// the fallback when NSE blocks the request (it returns 403/503 for datacenter IPs).
//
// Upstox has no gainers/losers endpoint, so we load the NSE equity instruments
// (public file, cached), fetch quotes for all of them in batches, rank by % change
// against the previous close, and map the top rows to the same shape as the NSE
// source in trendingService.js.

import { gunzipSync } from 'node:zlib'
import { getSetting } from '../repositories/tradeRepository.js'

const INSTRUMENTS_URL = 'https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz'
const QUOTES_URL = 'https://api.upstox.com/v2/market-quote/quotes'
const TOKEN_KEY = 'upstox_access_token'
const BATCH_SIZE = 500
const PARALLEL_BATCHES = 3
const TOP_COUNT = 20
const INSTRUMENTS_TTL_MS = 12 * 60 * 60 * 1000
const TIMEOUT_MS = 20000

// Series covered by NSE's "All Securities" list. SME series (SM/ST) are not in it.
// Rights entitlements such as BONLON-RE trade in the BE series.
const SERIES = new Set(['EQ', 'BE', 'BZ'])

let instrumentsCache = { at: 0, list: null }

// NSE price bands (%) are fixed steps; Upstox only gives the circuit prices, so
// derive the band from them and snap to the nearest step (null when no band).
const PRICE_BANDS = [2, 5, 10, 20]
function derivePriceBand(upper, prevClose) {
  if (!(upper > 0) || !(prevClose > 0)) return null
  const pct = ((upper - prevClose) / prevClose) * 100
  const band = PRICE_BANDS.find((b) => Math.abs(pct - b) <= 1.5)
  return band ? String(band) : null
}

async function getAccessToken() {
  return (await getSetting(TOKEN_KEY)) || process.env.UPSTOX_ACCESS_TOKEN || null
}

async function loadInstruments() {
  if (instrumentsCache.list && Date.now() - instrumentsCache.at < INSTRUMENTS_TTL_MS) {
    return instrumentsCache.list
  }
  const res = await fetch(INSTRUMENTS_URL, { signal: AbortSignal.timeout(60000) })
  if (!res.ok) throw new Error(`Upstox instruments responded with status ${res.status}`)
  const all = JSON.parse(gunzipSync(Buffer.from(await res.arrayBuffer())).toString())
  const list = all.filter((i) => i.segment === 'NSE_EQ' && SERIES.has(i.instrument_type))
  instrumentsCache = { at: Date.now(), list }
  return list
}

async function fetchQuotes(token, instruments) {
  const keys = instruments.map((i) => i.instrument_key).join(',')
  const res = await fetch(`${QUOTES_URL}?instrument_key=${encodeURIComponent(keys)}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS)
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data?.status === 'error') {
    throw new Error(data?.errors?.[0]?.message || `Upstox quotes responded with status ${res.status}`)
  }
  return Object.values(data?.data || {})
}

// Map an Upstox quote + its instrument into the trending stock shape.
function toStock(quote, instrument) {
  const ltp = quote?.last_price
  const change = quote?.net_change
  const prevClose = ltp - change
  const vwap = Number(quote?.average_price) || null
  const volume = Number(quote?.volume) || 0
  return {
    symbol: instrument?.trading_symbol,
    series: instrument?.instrument_type,
    ltp,
    open: quote?.ohlc?.open ?? null,
    high: quote?.ohlc?.high ?? null,
    low: quote?.ohlc?.low ?? null,
    prevClose: Number(prevClose.toFixed(2)),
    change: Number(change.toFixed(2)),
    percentChange: Number(((change / prevClose) * 100).toFixed(2)),
    volume,
    // ₹ lakh, the unit the UI expects (volume x average price / 1e5).
    turnover: vwap ? Math.round((volume * vwap) / 1e5) : null,
    lowerCircuit: quote?.lower_circuit_limit ?? null,
    upperCircuit: quote?.upper_circuit_limit ?? null,
    priceBand: derivePriceBand(quote?.upper_circuit_limit, prevClose),
    vwap,
    marketCap: null,
    isin: instrument?.isin || null
  }
}

// Top gainers / losers across all NSE equity securities, in the same response
// shape as `getTrendingStocks` in trendingService.js.
export async function getUpstoxTrendingStocks(type = 'gainers') {
  const token = await getAccessToken()
  if (!token) throw new Error('Upstox access token is not available.')

  const instruments = await loadInstruments()
  const bySymbolKey = new Map(instruments.map((i) => [i.instrument_key, i]))

  const batches = []
  for (let i = 0; i < instruments.length; i += BATCH_SIZE) batches.push(instruments.slice(i, i + BATCH_SIZE))

  const stocks = []
  for (let i = 0; i < batches.length; i += PARALLEL_BATCHES) {
    const results = await Promise.all(batches.slice(i, i + PARALLEL_BATCHES).map((b) => fetchQuotes(token, b)))
    for (const quotes of results) {
      for (const q of quotes) {
        const instrument = bySymbolKey.get(q?.instrument_token)
        if (!instrument || !(q?.last_price > 0) || !(q.last_price - q.net_change > 0)) continue
        stocks.push(toStock(q, instrument))
      }
    }
  }

  stocks.sort((a, b) => (type === 'losers' ? a.percentChange - b.percentChange : b.percentChange - a.percentChange))
  const top = stocks.slice(0, TOP_COUNT)

  return {
    source: 'live',
    provider: 'upstox',
    type,
    timestamp: new Date().toISOString(),
    count: top.length,
    stocks: top
  }
}
