// Repository: auto-trade orders and settings.
//
// Storage backend (no database, so no always-on compute cost):
//   - On Netlify/serverless: Netlify Blobs. One blob per trade, keyed
//     `trade:<tradeDate>:<symbol>` (Strategy 1) or
//     `trade:<tradeDate>:<strategy>:<symbol>` (other strategies), which also gives the
//     one-trade-per-stock-per-day-per-strategy guard via an atomic `onlyIfNew`
//     write. Settings are `setting:<key>`. After market close each finished day's
//     trades are stored together in one blob `archive:<date>`, then that day's
//     per-trade blobs are deleted.
//   - Locally: a JSON map on disk (server/data/trades.json).
//
// Trade records keep the snake_case shape the UI and service already use.

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { TRENDING_FILE, IS_SERVERLESS } from '../config/index.js'

const BLOB_STORE = 'stocksense'
const LOCAL_FILE = join(dirname(TRENDING_FILE), 'trades.json')
const TRADE_PREFIX = 'trade:'
const SETTING_PREFIX = 'setting:'
const OPEN_SCAN_DAYS = 4 // look back this many days for OPEN trades (covers weekends)

// Strategy 1 predates strategy tagging, so it keeps the original key: existing
// trades and the one-trade-per-stock-per-day guard stay valid. Every other
// strategy gets its own key, so strategies never block each other on a stock.
const LEGACY_STRATEGY = 'strategy1'
const tradeKey = (tradeDate, symbol, strategy) =>
  strategy && strategy !== LEGACY_STRATEGY
    ? `${TRADE_PREFIX}${tradeDate}:${strategy}:${symbol}`
    : `${TRADE_PREFIX}${tradeDate}:${symbol}`

// Fresh store per call: a cached store holds a request-scoped token that expires
// on warm Lambdas. Strong consistency so reads see writes from previous runs;
// legacy (v1) functions may lack the 'uncachedEdgeURL' it needs, so reads fall
// back to the default (eventual) consistency when Blobs reports that.
async function blobStore() {
  const { getStore } = await import('@netlify/blobs')
  return {
    strong: getStore({ name: BLOB_STORE, consistency: 'strong' }),
    eventual: getStore({ name: BLOB_STORE })
  }
}

const needsFallback = (err) => /uncachedEdgeURL/i.test(err?.message || '')

async function readLocal() {
  try {
    return JSON.parse(await readFile(LOCAL_FILE, 'utf8')) || {}
  } catch {
    return {}
  }
}

async function writeLocal(map) {
  await mkdir(dirname(LOCAL_FILE), { recursive: true })
  await writeFile(LOCAL_FILE, JSON.stringify(map, null, 2), 'utf8')
}

// The local file is read, changed and rewritten whole, so two overlapping runs could overwrite
// each other (or read a half-written file). Run every local access one at a time.
let localQueue = Promise.resolve()
const serial = (fn) => {
  const run = localQueue.then(fn)
  localQueue = run.catch(() => {})
  return run
}

// Minimal key/value backend: get, set, setIfNew (returns boolean), list(prefix) -> keys.
async function backend() {
  if (IS_SERVERLESS) {
    const { strong, eventual } = await blobStore()
    const read = async (fn) => {
      try {
        return await fn(strong)
      } catch (err) {
        if (!needsFallback(err)) throw err
        return fn(eventual)
      }
    }
    return {
      get: async (key) => (await read((s) => s.get(key, { type: 'json' }))) ?? null,
      set: (key, value) => eventual.setJSON(key, value),
      // Atomic: @netlify/blobs >= 10 enforces onlyIfNew on the server (412 -> modified: false).
      setIfNew: async (key, value) => {
        const res = await eventual.setJSON(key, value, { onlyIfNew: true })
        return res && typeof res === 'object' ? res.modified !== false : true
      },
      // Atomic read-modify-write: fn(current) returns the next value, or undefined to leave it
      // unchanged. Writes only if the entry is unchanged since read (etag match), retrying on a
      // lost race. Returns true when fn's value was written.
      update: async (key, fn) => {
        for (let i = 0; i < 5; i++) {
          const cur = await read((s) => s.getWithMetadata(key, { type: 'json' }))
          const next = fn(cur?.data ?? null)
          if (next === undefined) return false
          const res = cur
            ? await eventual.setJSON(key, next, { onlyIfMatch: cur.etag })
            : await eventual.setJSON(key, next, { onlyIfNew: true })
          if (res?.modified !== false) return true
        }
        return false
      },
      list: async (prefix) => (await read((s) => s.list({ prefix }))).blobs.map((b) => b.key),
      del: (key) => eventual.delete(key)
    }
  }
  return {
    get: (key) => serial(async () => (await readLocal())[key] ?? null),
    set: (key, value) =>
      serial(async () => {
        const map = await readLocal()
        map[key] = value
        await writeLocal(map)
      }),
    setIfNew: (key, value) =>
      serial(async () => {
        const map = await readLocal()
        if (key in map) return false
        map[key] = value
        await writeLocal(map)
        return true
      }),
    update: (key, fn) =>
      serial(async () => {
        const map = await readLocal()
        const next = fn(map[key] ?? null)
        if (next === undefined) return false
        map[key] = next
        await writeLocal(map)
        return true
      }),
    list: (prefix) => serial(async () => Object.keys(await readLocal()).filter((k) => k.startsWith(prefix))),
    del: (key) =>
      serial(async () => {
        const map = await readLocal()
        delete map[key]
        await writeLocal(map)
      })
  }
}

// One blob per trading day holding all of that day's trades (array).
const ARCHIVE_PREFIX = 'archive:'

// A trade id is its storage key.
// Trades reserved by this process. Blobs reads can be stale right after a write on serverless, so
// updates fall back to this copy instead of failing with "Trade not found".
const reserved = new Map()

async function loadTrade(kv, id) {
  return (await kv.get(id)) ?? reserved.get(id) ?? null
}

async function updateTrade(id, patch) {
  const kv = await backend()
  const trade = await loadTrade(kv, id)
  if (!trade) throw new Error(`Trade not found: ${id}`)
  const next = { ...trade, ...patch }
  await kv.set(id, next)
  if (reserved.has(id)) reserved.set(id, next)
}

async function readTrades(kv, keys) {
  return (await Promise.all(keys.map((k) => kv.get(k)))).filter(Boolean)
}

// Reserve (trade_date, symbol). Returns the new trade id, or null when a trade
// for that symbol already exists today (atomic, guards against concurrent runs).
export async function reserveTrade(t) {
  const kv = await backend()
  const id = tradeKey(t.tradeDate, t.symbol, t.strategy)
  const record = {
    id,
    seq: Date.now(),
    trade_date: t.tradeDate,
    symbol: t.symbol,
    instrument_key: t.instrumentKey,
    mode: t.mode,
    strategy: t.strategy ?? null,
    status: 'PENDING',
    qty: t.qty,
    entry_price: t.entryPrice,
    entry_order_id: null,
    entry_time: new Date().toISOString(),
    sl_price: t.slPrice,
    target_price: t.targetPrice,
    exit_price: null,
    exit_order_id: null,
    exit_time: null,
    exit_reason: null,
    pnl: null,
    signal: t.signal ?? null,
    error: null
  }
  const created = await kv.setIfNew(id, record)
  if (created) reserved.set(id, record)
  return created ? id : null
}

export async function markEntry(id, { status, entryOrderId, entryPrice, qty, error, slOrderId, targetOrderId }) {
  const kv = await backend()
  const trade = await loadTrade(kv, id)
  if (!trade) throw new Error(`Trade not found: ${id}`)
  const next = {
    ...trade,
    status,
    entry_order_id: entryOrderId ?? null,
    entry_price: entryPrice ?? trade.entry_price,
    qty: qty ?? trade.qty,
    sl_order_id: slOrderId ?? trade.sl_order_id ?? null,
    target_order_id: targetOrderId ?? trade.target_order_id ?? null,
    error: error ?? null
  }
  await kv.set(id, next)
  reserved.set(id, next)
}

// Broker-side stop-loss / target order ids (null clears one).
export async function setProtectiveOrders(id, { slOrderId, targetOrderId }) {
  await updateTrade(id, { sl_order_id: slOrderId ?? null, target_order_id: targetOrderId ?? null })
}

export async function setExitOrder(id, exitOrderId) {
  await updateTrade(id, { exit_order_id: exitOrderId ?? null })
}

export async function markExit(id, { exitPrice, exitOrderId, reason, pnl, error }) {
  await updateTrade(id, {
    status: 'CLOSED',
    exit_price: exitPrice,
    exit_order_id: exitOrderId ?? null,
    exit_reason: reason,
    exit_time: new Date().toISOString(),
    pnl,
    error: error ?? null
  })
}

function recentDates(days) {
  const out = []
  const now = Date.now()
  for (let i = 0; i < days; i++) {
    // IST date (UTC+5:30), matching the trade_date written by the service.
    out.push(new Date(now + 5.5 * 3600e3 - i * 86400e3).toISOString().slice(0, 10))
  }
  return out
}

export async function listOpenTrades() {
  const kv = await backend()
  const keys = (
    await Promise.all(recentDates(OPEN_SCAN_DAYS).map((d) => kv.list(`${TRADE_PREFIX}${d}:`)))
  ).flat()
  const trades = await readTrades(kv, keys)
  return trades.filter((t) => t.status === 'OPEN').sort((a, b) => a.seq - b.seq)
}

// Trades stuck in PENDING (the run died between reserving and confirming entry).
export async function listPendingTrades() {
  const kv = await backend()
  const keys = (
    await Promise.all(recentDates(OPEN_SCAN_DAYS).map((d) => kv.list(`${TRADE_PREFIX}${d}:`)))
  ).flat()
  return (await readTrades(kv, keys)).filter((t) => t.status === 'PENDING')
}

// Trades that count toward a strategy's daily limit. Untagged trades (made before
// strategies existed) belong to Strategy 1. Omit `strategy` to count all of them.
export async function countTradesForDate(tradeDate, strategy) {
  const kv = await backend()
  const trades = await readTrades(kv, await kv.list(`${TRADE_PREFIX}${tradeDate}:`))
  return trades.filter(
    (t) =>
      ['PENDING', 'OPEN', 'CLOSED'].includes(t.status) &&
      (!strategy || (t.strategy || LEGACY_STRATEGY) === strategy)
  ).length
}

// Symbols a strategy already holds a trade record for today (any status, since the reserved
// record blocks a second trade for that symbol).
export async function listTradedSymbols(tradeDate, strategy) {
  const kv = await backend()
  const trades = await readTrades(kv, await kv.list(`${TRADE_PREFIX}${tradeDate}:`))
  return new Set(trades.filter((t) => (t.strategy || LEGACY_STRATEGY) === strategy).map((t) => t.symbol))
}

// True when trade `id` is among the first `max` active trades (PENDING/OPEN/CLOSED, ordered by
// reservation time) of its strategy and day. A cheap backstop behind the atomic slot claim.
export async function isWithinDailyLimit(id, tradeDate, strategy, max) {
  const kv = await backend()
  const trades = await readTrades(kv, await kv.list(`${TRADE_PREFIX}${tradeDate}:`))
  const active = trades
    .filter((t) => ['PENDING', 'OPEN', 'CLOSED'].includes(t.status) && (t.strategy || LEGACY_STRATEGY) === strategy)
    .sort((a, b) => a.seq - b.seq || (a.id < b.id ? -1 : 1))
  const rank = active.findIndex((t) => t.id === id)
  // A listing that does not yet show the just-reserved trade (stale list) says nothing about the
  // limit; the atomic slot claim already enforced it, so only reject on a real out-of-range rank.
  return rank === -1 || rank < max
}

// Atomic daily-limit slots: one small key per strategy per day per slot number, claimed with a
// conditional write (onlyIfNew), so concurrent runs cannot exceed `max`. Returns the slot key or null.
export async function claimTradeSlot(tradeDate, strategy, max) {
  const kv = await backend()
  for (let n = 1; n <= max; n++) {
    const key = `${SETTING_PREFIX}slot:${tradeDate}:${strategy || LEGACY_STRATEGY}:${n}`
    if (await kv.setIfNew(key, { at: Date.now() })) return key
  }
  return null
}

// Slots leak when a run dies after claiming one (or a trade is rejected without releasing it).
// Active trades are reserved before their slot is claimed, so slots beyond the active count are
// stale: drop them so they stop blocking new entries.
export async function reconcileTradeSlots(tradeDate, strategy) {
  const kv = await backend()
  const id = strategy || LEGACY_STRATEGY
  const prefix = `${SETTING_PREFIX}slot:${tradeDate}:${id}:`
  const keys = (await kv.list(prefix)).sort()
  const active = await countTradesForDate(tradeDate, id)
  const stale = keys.slice(active)
  await Promise.all(stale.map((k) => kv.del(k)))
  return stale.length
}

export async function releaseTradeSlot(key) {
  if (!key) return
  const kv = await backend()
  await kv.del(key)
}

export async function listTrades(limit = 200) {
  const kv = await backend()
  const live = await readTrades(kv, await kv.list(TRADE_PREFIX))
  let archived = []
  if (IS_SERVERLESS) {
    const days = await Promise.all((await kv.list(ARCHIVE_PREFIX)).map((k) => kv.get(k)))
    archived = days.flat().filter(Boolean)
  }
  return [...live, ...archived].sort((a, b) => b.seq - a.seq).slice(0, limit)
}

// After market close: store each finished day's trades in one blob
// (`archive:<date>`, an array of all that day's trades), then delete that day's
// per-trade blobs. The day blob is written first so a failure never loses a trade.
// Days with a PENDING/OPEN trade are left for the next run.
// Serverless only; locally trades already live in one JSON file.
export async function archiveFinishedTrades() {
  if (!IS_SERVERLESS) return 0
  const kv = await backend()
  const byDate = new Map()
  for (const key of await kv.list(TRADE_PREFIX)) {
    const date = key.split(':')[1]
    if (!byDate.has(date)) byDate.set(date, [])
    byDate.get(date).push(key)
  }
  let moved = 0
  for (const [date, keys] of byDate) {
    const trades = await readTrades(kv, keys)
    if (trades.some((t) => t.status === 'PENDING' || t.status === 'OPEN')) continue
    const dayKey = `${ARCHIVE_PREFIX}${date}`
    const existing = (await kv.get(dayKey)) || []
    const ids = new Set(existing.map((t) => t.id))
    await kv.set(dayKey, [...existing, ...trades.filter((t) => !ids.has(t.id))])
    await Promise.all(keys.map((k) => kv.del(k)))
    moved += keys.length
  }
  // Daily-limit slot keys are only needed on their own trading day.
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  const slotPrefix = `${SETTING_PREFIX}slot:`
  const staleSlots = (await kv.list(slotPrefix)).filter((k) => k.slice(slotPrefix.length, slotPrefix.length + 10) < today)
  await Promise.all(staleSlots.map((k) => kv.del(k)))
  return moved
}

// Atomic run lock: a second caller gets null while an unexpired lock is held. Returns this
// caller's token (pass it to releaseRunLock). A lock older than ttlMs is treated as dead.
export async function acquireRunLock(ttlMs) {
  const kv = await backend()
  const token = Math.random().toString(36).slice(2) + Date.now().toString(36)
  const won = await kv.update(`${SETTING_PREFIX}run_lock`, (cur) =>
    cur?.token && Date.now() - cur.at < ttlMs ? undefined : { at: Date.now(), token }
  )
  return won ? token : null
}

export async function releaseRunLock(token) {
  const kv = await backend()
  await kv.update(`${SETTING_PREFIX}run_lock`, (cur) => (cur?.token === token ? { at: 0, token: null } : undefined))
}

export async function getSetting(key) {
  const kv = await backend()
  return (await kv.get(`${SETTING_PREFIX}${key}`)) ?? null
}

export async function setSetting(key, value) {
  const kv = await backend()
  await kv.set(`${SETTING_PREFIX}${key}`, value)
}
