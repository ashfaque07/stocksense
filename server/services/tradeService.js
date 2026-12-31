// Service layer: auto trading driven by the trending gainers snapshot.
//
// Strategies (src/strategies/) are independent. Each one has its own pick()
// rules, so each decides for itself which gainers to buy. Every strategy that is
// not pending runs on every cycle, with its own daily trade limit and its own
// trade records (a stock may be traded once a day per strategy).
// Sizing: floor(capital / price) shares, MIS (intraday) market order.
// Exits (checked on every run, for all strategies): stop-loss, target, or 15:15
// IST square-off.
// Paper mode (default) records trades without calling the broker. A strategy
// places real orders only when ALL of these hold: the server is in live mode
// (AUTO_TRADE_MODE=live), the strategy is liveCapable, and it was set to "live"
// in Settings. A strategy set to "off" makes no new entries (open trades still exit).

import { AUTO_TRADE, NSE_BASE, NSE_PATHS } from '../config/index.js'
import { fetchNseJson } from './nseClient.js'
import { getAlertSettings, sendEntryAlert } from './alertService.js'
import { readTrending, loadHolidays, isMarketOpen, istMinutes, istHolidayKey } from './trendingService.js'
import { STRATEGIES } from '../../src/strategies/index.js'
import {
  placeMarketOrder,
  placeStopLossOrder,
  placeLimitSellOrder,
  getOrderStatus,
  getOrdersByTag,
  cancelOrder,
  getIntradayMarginPerShare
} from './upstoxClient.js'
import {
  reserveTrade,
  markEntry,
  setExitOrder,
  setProtectiveOrders,
  listPendingTrades,
  markExit,
  listOpenTrades,
  countTradesForDate,
  listTradedSymbols,
  isWithinDailyLimit,
  acquireRunLock,
  releaseRunLock,
  claimTradeSlot,
  releaseTradeSlot,
  reconcileTradeSlots,
  listTrades,
  archiveFinishedTrades,
  getSetting,
  setSetting
} from '../repositories/tradeRepository.js'
import { log } from './loggerService.js'

const TOKEN_KEY = 'upstox_access_token'
// Strategies that trade: every one whose pick rules are defined. Each picks on
// its own and is limited on its own, so they never block each other.
const ACTIVE_STRATEGIES = STRATEGIES.filter((s) => !s.pending)

// Per-strategy choice (off | paper | live), stored as a setting. Unset means paper.
const STRATEGY_MODES = ['off', 'paper', 'live']
const modeKey = (id) => `strategy_mode:${id}`

export async function getStrategyModes() {
  const modes = {}
  for (const s of ACTIVE_STRATEGIES) {
    const saved = await getSetting(modeKey(s.id))
    modes[s.id] = STRATEGY_MODES.includes(saved) ? saved : 'paper'
  }
  return modes
}

export async function setStrategyMode(strategyId, mode) {
  const fail = (message) => Object.assign(new Error(message), { status: 400 })
  const strategy = ACTIVE_STRATEGIES.find((s) => s.id === strategyId)
  if (!strategy) throw fail('Unknown strategy.')
  if (!STRATEGY_MODES.includes(mode)) throw fail('Mode must be off, paper or live.')
  if (mode === 'live' && !AUTO_TRADE.live) {
    throw fail('Live trading is off on the server (set AUTO_TRADE_MODE=live).')
  }
  if (mode === 'live' && !strategy.liveCapable) throw fail(`${strategy.name} is not cleared for live trading.`)
  await setSetting(modeKey(strategyId), mode)
  // The caller already knows the other strategies' modes, so skip re-reading them.
  return { [strategyId]: mode }
}

const round2 = (n) => Math.round(n * 100) / 100

// Trade sizing and exits, editable in Settings. Stored as one setting; anything not saved (or
// invalid) falls back to the AUTO_TRADE defaults from the environment. Open trades keep the
// stop-loss and target they were entered with, so a change only affects new entries.
const CONFIG_KEY = 'trade_config'
const CONFIG_FIELDS = {
  capitalPerTrade: { label: 'Trade price', min: 100, max: 100000, integer: false },
  maxPositions: { label: 'Trades per day', min: 1, max: 20, integer: true },
  stopLossPercent: { label: 'Stop loss', min: 0.5, max: 20, integer: false },
  targetPercent: { label: 'Target', min: 0.5, max: 50, integer: false }
}
const validConfigValue = (field, v) =>
  Number.isFinite(v) && v >= field.min && v <= field.max && (!field.integer || Number.isInteger(v))

export async function getTradeConfig() {
  let saved = null
  try {
    saved = await getSetting(CONFIG_KEY)
  } catch (err) {
    console.error('[trade] could not read trade config, using defaults:', err?.message)
  }
  const out = {}
  for (const [key, field] of Object.entries(CONFIG_FIELDS)) {
    const v = Number(saved?.[key])
    out[key] = saved && validConfigValue(field, v) ? v : AUTO_TRADE[key]
  }
  return out
}

// Accepts any subset of the four fields. Rejects the whole update if any value is out of range.
export async function setTradeConfig(patch) {
  const fail = (message) => Object.assign(new Error(message), { status: 400 })
  const next = await getTradeConfig()
  let changed = 0
  for (const [key, field] of Object.entries(CONFIG_FIELDS)) {
    if (patch?.[key] === undefined || patch?.[key] === null || patch?.[key] === '') continue
    const v = Number(patch[key])
    if (!validConfigValue(field, v)) {
      throw fail(`${field.label} must be ${field.integer ? 'a whole number ' : ''}between ${field.min} and ${field.max}.`)
    }
    next[key] = v
    changed++
  }
  if (!changed) throw fail('Nothing to update.')
  await setSetting(CONFIG_KEY, next)
  return next
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// Broker order tag: short and alphanumeric (trade ids are storage keys).
const orderTag = (id) => `ss${String(id).replace(/[^A-Za-z0-9]/g, '').slice(-30)}`

// After a live BUY, confirm Upstox actually filled it. Returns { filledQty, avgPrice,
// message, unconfirmed }. An order still pending after a few polls is cancelled so we
// never track a position we don't hold. If the status can't be read at all, the order
// is assumed filled (`unconfirmed: true`) because it may well have been.
async function confirmEntryFill(token, orderId, qty) {
  const TERMINAL = ['complete', 'rejected', 'cancelled']
  try {
    let st = null
    for (let i = 0; i < 4; i++) {
      await sleep(1500)
      st = await getOrderStatus(token, orderId)
      if (TERMINAL.includes(st.status)) break
    }
    if (!TERMINAL.includes(st.status)) {
      console.error(`[trade] order ${orderId} still '${st.status}' after polling, cancelling`)
      try {
        await cancelOrder(token, orderId)
      } catch (err) {
        console.error(`[trade] cancel of unfilled entry ${orderId} failed:`, err?.message)
      }
      await sleep(1000)
      st = await getOrderStatus(token, orderId)
    }
    console.log(`[trade] order ${orderId} final status=${st.status} filled=${st.filledQty}/${qty} avg=${st.avgPrice} msg=${st.message || '-'}`)
    return { ...st, unconfirmed: false }
  } catch (err) {
    console.error(`[trade] could not confirm entry fill for order ${orderId}:`, err?.message)
    await log('trade', `could not confirm fill for order ${orderId}: ${err?.message}`)
    return { filledQty: qty, avgPrice: null, message: 'fill unconfirmed', unconfirmed: true }
  }
}

export async function saveAccessToken(token) {
  await setSetting(TOKEN_KEY, token)
}

async function getAccessToken() {
  return (await getSetting(TOKEN_KEY)) || process.env.UPSTOX_ACCESS_TOKEN || null
}

async function getLastPrice(symbol) {
  const json = await fetchNseJson(`${NSE_BASE}${NSE_PATHS.equityInfo}${encodeURIComponent(symbol)}`)
  const quote = json?.equityResponse?.[0]
  // NSE's quote API moved the last price from priceInfo into tradeInfo/orderBook.
  const price = Number(quote?.tradeInfo?.lastPrice ?? quote?.orderBook?.lastPrice ?? quote?.priceInfo?.lastPrice)
  return Number.isFinite(price) && price > 0 ? price : null
}

// Today's gainers snapshot. Empty when the stored snapshot is from a previous session.
async function loadCandidates() {
  const snap = await readTrending('gainers')
  const day = istHolidayKey(snap?.dayStartedAt ? new Date(snap.dayStartedAt) : new Date())
  if (day !== istHolidayKey()) return { day, stocks: [] }
  return { day, stocks: snap?.stocks || [] }
}

// Inputs a strategy's pick() may use. Strategies read only what they need.
const pickContext = (day, targetPercent) => ({ day, buyStages: AUTO_TRADE.buyStages, scanTime: Date.now(), targetPercent })

// Target can never exceed the day's upper circuit (unreachable otherwise).
export function cappedTarget(ltp, upperCircuit, targetPercent = AUTO_TRADE.targetPercent) {
  const target = round2(ltp * (1 + targetPercent / 100))
  const uc = Number(upperCircuit)
  return Number.isFinite(uc) && uc > 0 ? Math.min(target, uc) : target
}

// A live trade left PENDING may still have a BUY at the broker. Look it up by tag: a fill becomes an
// OPEN trade (with protective orders), anything else is REJECTED. If the lookup fails the trade stays
// PENDING and is retried on the next run.
async function recoverLiveTrade(t) {
  console.error(`[trade] recovering stale PENDING live trade ${t.id} (reserved ${t.entry_time})`)
  const token = await getAccessToken()
  if (!token) throw new Error('No Upstox access token set.')
  const buys = (await getOrdersByTag(token, orderTag(t.id))).filter((o) => o.side === 'BUY')
  for (const o of buys) {
    if (!['complete', 'rejected', 'cancelled'].includes(o.status)) {
      await cancelOrder(token, o.orderId).catch((err) => console.error(`[trade] cancel ${o.orderId} failed:`, err?.message))
    }
  }
  const filled = buys.find((o) => o.filledQty > 0)
  if (!filled) {
    const why = buys[0] ? `${buys[0].status}: ${buys[0].message || 'no reason given'}` : 'no order found at broker'
    await markEntry(t.id, { status: 'REJECTED', error: `Entry not filled (${why})` })
    return
  }
  const fillPrice = filled.avgPrice || Number(t.entry_price)
  const protect = await placeProtectiveOrders(token, {
    id: t.id,
    instrumentKey: t.instrument_key,
    qty: filled.filledQty,
    fillPrice,
    slPrice: Number(t.sl_price),
    targetPrice: Number(t.target_price)
  })
  await markEntry(t.id, {
    status: 'OPEN',
    entryOrderId: filled.orderId,
    entryPrice: fillPrice,
    qty: filled.filledQty,
    error: 'Recovered from broker after interrupted run',
    ...protect
  })
  console.error(`[trade] recovered ${t.symbol} from broker: ${filled.filledQty} @ ${fillPrice}`)
}

// Resolve trades left PENDING by an interrupted run (e.g. function timeout).
const PENDING_STALE_MS = 2 * 60 * 1000
export async function recoverPending() {
  for (const t of await listPendingTrades()) {
    if (Date.now() - new Date(t.entry_time).getTime() < PENDING_STALE_MS) continue
    try {
      if (t.mode === 'live') {
        await recoverLiveTrade(t)
      } else {
        await markEntry(t.id, { status: 'OPEN', entryPrice: Number(t.entry_price), qty: t.qty })
      }
    } catch (err) {
      console.error(`[trade] could not recover ${t.symbol}:`, err?.message)
      await log('trade', `could not recover ${t.symbol}: ${err?.message}`)
    }
  }
}

// ---- Broker-side stop-loss and target (live trades only) ----
// After a live entry fills, a resting SL-M stop-loss and a LIMIT target are placed at Upstox so
// the exchange triggers them tick by tick, not once a minute. Equity has no OCO, so when one
// fills the other is cancelled here. Placement is best-effort: a leg that fails (tick size, price
// band) is simply left to the once-a-minute price check, which still works as before.
const TICK = 0.05
const roundDownTick = (p) => round2(Math.floor(p / TICK + 1e-9) * TICK)
const roundUpTick = (p) => round2(Math.ceil(p / TICK - 1e-9) * TICK)
const DEAD_ORDER = ['rejected', 'cancelled']

export async function placeProtectiveOrders(token, { id, instrumentKey, qty, fillPrice, slPrice, targetPrice }) {
  const out = { slOrderId: null, targetOrderId: null }
  const tag = orderTag(id)
  const trigger = roundDownTick(slPrice)
  const target = roundUpTick(targetPrice)
  if (trigger > 0 && trigger < fillPrice) {
    try {
      out.slOrderId = await placeStopLossOrder(token, { instrumentKey, qty, triggerPrice: trigger, tag })
    } catch (err) {
      console.error(`[trade] broker stop-loss failed for ${instrumentKey}:`, err?.message)
      await log('trade', `broker stop-loss failed for ${instrumentKey}: ${err?.message}`)
    }
  }
  if (target > fillPrice) {
    try {
      out.targetOrderId = await placeLimitSellOrder(token, { instrumentKey, qty, price: target, tag })
    } catch (err) {
      console.error(`[trade] broker target failed for ${instrumentKey}:`, err?.message)
      await log('trade', `broker target failed for ${instrumentKey}: ${err?.message}`)
    }
  }
  return out
}

async function legStatus(token, orderId) {
  if (!orderId) return null
  try {
    return await getOrderStatus(token, orderId)
  } catch (err) {
    console.error(`[trade] could not read order ${orderId}:`, err?.message)
    return null
  }
}

// Close the trade from a broker-side leg that filled (price and quantity from Upstox).
async function closeFromBrokerLeg(trade, leg, orderId, st) {
  const reason = leg === 'sl' ? 'STOP_LOSS' : 'TARGET'
  const exitPrice = st.avgPrice || Number(leg === 'sl' ? trade.sl_price : trade.target_price)
  const pnl = round2((exitPrice - Number(trade.entry_price)) * st.filledQty)
  const error = st.filledQty < trade.qty ? `Partial exit: sold ${st.filledQty} of ${trade.qty}; check broker` : null
  await markExit(trade.id, { exitPrice, exitOrderId: orderId, reason, pnl, error })
  return { symbol: trade.symbol, action: 'exited', reason, price: exitPrice, pnl, via: 'broker' }
}

// Reconcile a live trade's broker-side legs. If one filled, cancel the other and close the trade.
// With cancelRemaining, any leg still resting is cancelled (and re-checked once, in case it filled
// meanwhile) so a manual market SELL can never double-sell. Returns a result, or null when the
// trade is still open.
export async function settleProtective(token, trade, { cancelRemaining = false } = {}) {
  const legs = [
    ['sl', trade.sl_order_id],
    ['target', trade.target_order_id]
  ].filter(([, id]) => id)
  if (!legs.length) return null

  const read = async () => Promise.all(legs.map(async ([leg, id]) => ({ leg, id, st: await legStatus(token, id) })))
  const filledOf = (rows) => rows.find((r) => r.st?.status === 'complete' && r.st.filledQty > 0)
  const cancelOthers = async (rows, except) => {
    for (const r of rows) {
      if (r.id === except || !r.st || DEAD_ORDER.includes(r.st.status) || r.st.status === 'complete') continue
      await cancelOrder(token, r.id).catch((err) => console.error(`[trade] cancel ${r.id} failed:`, err?.message))
    }
  }

  let rows = await read()
  let hit = filledOf(rows)
  if (hit) {
    await cancelOthers(rows, hit.id)
    return closeFromBrokerLeg(trade, hit.leg, hit.id, hit.st)
  }
  // A dead leg (rejected/cancelled) is dropped so it is not polled again.
  const alive = rows.filter((r) => r.st && !DEAD_ORDER.includes(r.st.status))
  if (alive.length !== rows.length) {
    await setProtectiveOrders(trade.id, {
      slOrderId: alive.find((r) => r.leg === 'sl')?.id,
      targetOrderId: alive.find((r) => r.leg === 'target')?.id
    }).catch(() => {})
  }
  if (!cancelRemaining || !alive.length) return null

  await cancelOthers(rows, null)
  rows = await read()
  hit = filledOf(rows)
  if (hit) return closeFromBrokerLeg(trade, hit.leg, hit.id, hit.st)
  await setProtectiveOrders(trade.id, {}).catch(() => {})
  return null
}

export async function enter(signal, tradeDate, strategy, selectedMode, cfg) {
  const { stock } = signal
  const ltp = await getLastPrice(stock.symbol)
  if (!ltp) return { symbol: stock.symbol, action: 'skip', reason: 'no price' }
  if (ltp < AUTO_TRADE.minPrice) return { symbol: stock.symbol, action: 'skip', reason: `price ${ltp} below Rs${AUTO_TRADE.minPrice}` }
  if (stock.upperCircuit && ltp >= stock.upperCircuit - 1e-9) {
    return { symbol: stock.symbol, action: 'skip', reason: 'at upper circuit' }
  }
  cfg = cfg || (await getTradeConfig())

  let qty = Math.floor(cfg.capitalPerTrade / ltp)

  // Real orders need server live mode, a live-capable strategy and the Settings choice.
  const mode = AUTO_TRADE.live && strategy.liveCapable && selectedMode === 'live' ? 'live' : 'paper'
  const instrumentKey = `NSE_EQ|${stock.isin}`

  // Both modes size by the margin Upstox blocks per share, so paper results match live. A stock with 5x intraday
  // leverage buys about 5x the shares for the same cash (and a stock priced above the trade
  // price can still be bought when its margin per share fits). Never fewer than the plain
  // quantity, never above maxLeverage x capital, and any failure (including no token, which
  // paper mode may not have) keeps the plain quantity.
  {
    try {
      const token = await getAccessToken()
      const margin = token ? await getIntradayMarginPerShare(token, instrumentKey) : null
      if (margin) {
        const levQty = Math.min(Math.floor(cfg.capitalPerTrade / margin), Math.floor((cfg.capitalPerTrade * AUTO_TRADE.maxLeverage) / ltp))
        if (levQty > qty) qty = levQty
      }
    } catch (err) {
      console.error(`[trade] margin lookup failed for ${stock.symbol}, using plain quantity:`, err?.message)
    }
  }
  if (qty < 1) return { symbol: stock.symbol, action: 'skip', reason: `price ${ltp} above capital` }
  let id
  try {
    id = await reserveTrade({
      tradeDate,
      symbol: stock.symbol,
      instrumentKey,
      mode,
      strategy: strategy.id,
      qty,
      entryPrice: ltp,
      slPrice: round2(ltp * (1 - cfg.stopLossPercent / 100)),
      targetPrice: cappedTarget(ltp, stock.upperCircuit, cfg.targetPercent),
      signal: { stage: signal.stage ?? null, score: signal.score, tags: signal.tags }
    })
  } catch (err) {
    console.error(`[trade] reserve failed for ${stock.symbol}:`, err?.message)
    return { symbol: stock.symbol, action: 'error', error: err?.message }
  }
  if (!id) return { symbol: stock.symbol, action: 'skip', reason: 'already traded today' }
  console.log(`[trade] reserved ${id} mode=${mode} qty=${qty} ltp=${ltp}`)

  // Overlapping runs can pass the pre-loop limit check together, so claim an atomic daily slot
  // now that the trade is reserved; with none left, release the trade.
  let slotKey = null
  try {
    slotKey = await claimTradeSlot(tradeDate, strategy.id, cfg.maxPositions)
  } catch (err) {
    console.error(`[trade] slot claim failed for ${stock.symbol}:`, err?.message)
  }
  if (slotKey) {
    // Backstop: confirm this trade ranks within the limit (the slot claim is the primary guard).
    try {
      if (!(await isWithinDailyLimit(id, tradeDate, strategy.id, cfg.maxPositions))) {
        await releaseTradeSlot(slotKey).catch(() => {})
        slotKey = null
      }
    } catch (err) {
      console.error(`[trade] limit check failed for ${stock.symbol}:`, err?.message)
    }
  }
  if (!slotKey) {
    console.error(`[trade] ${stock.symbol} ${strategy.id}: no daily slot (limit ${cfg.maxPositions}), rejecting`)
    try {
      await markEntry(id, { status: 'REJECTED', error: 'Daily trade limit reached' })
    } catch (markErr) {
      console.error(`[trade] could not mark ${stock.symbol} rejected:`, markErr?.message)
    }
    return { symbol: stock.symbol, action: 'skip', reason: 'daily limit reached' }
  }

  try {
    const enterStarted = Date.now()
    let orderId = null
    let filledQty = qty
    let fillPrice = ltp
    let note = null
    let protect = { slOrderId: null, targetOrderId: null }
    if (mode === 'live') {
      const token = await getAccessToken()
      if (!token) throw new Error('No Upstox access token set.')
      orderId = await placeMarketOrder(token, { instrumentKey, qty, side: 'BUY', tag: orderTag(id) })
      const fill = await confirmEntryFill(token, orderId, qty)
      if (!fill.filledQty) {
        throw new Error(`Entry not filled (${fill.status || 'unknown'}): ${fill.message || 'no reason given'}`)
      }
      filledQty = fill.filledQty
      fillPrice = fill.avgPrice || ltp
      if (fill.unconfirmed) note = fill.message
      protect = await placeProtectiveOrders(token, {
        id,
        instrumentKey,
        qty: filledQty,
        fillPrice,
        slPrice: round2(fillPrice * (1 - cfg.stopLossPercent / 100)),
        targetPrice: cappedTarget(fillPrice, stock.upperCircuit, cfg.targetPercent)
      })
    }
    await markEntry(id, {
      status: 'OPEN',
      entryOrderId: orderId,
      entryPrice: fillPrice,
      qty: filledQty,
      error: note,
      ...protect
    })
    await sendEntryAlert({
      symbol: stock.symbol,
      strategyId: strategy.id,
      strategyName: strategy.name,
      mode,
      qty: filledQty,
      entry: fillPrice,
      target: cappedTarget(fillPrice, stock.upperCircuit, cfg.targetPercent),
      stopLoss: round2(fillPrice * (1 - cfg.stopLossPercent / 100))
    })
    console.log(`[trade] entered ${stock.symbol} (${strategy.id}, ${mode}) qty=${filledQty} @ ${fillPrice} in ${Date.now() - enterStarted}ms`)
    return { symbol: stock.symbol, action: 'entered', mode, qty: filledQty, price: fillPrice }
  } catch (err) {
    console.error(`[trade] entry failed for ${stock.symbol} (${strategy.id}, ${mode}) id=${id}:`, err?.message)
    await log('trade', `entry failed for ${stock.symbol} (${strategy.id}, ${mode}): ${err?.message}`)
    try {
      await markEntry(id, { status: 'REJECTED', error: err?.message })
    } catch (markErr) {
      console.error(`[trade] could not mark ${stock.symbol} rejected:`, markErr?.message)
    }
    await releaseTradeSlot(slotKey).catch(() => {})
    return { symbol: stock.symbol, action: 'error', error: err?.message }
  }
}

export async function exit(trade, ltp, reason) {
  let orderId = null
  let error = null
  let exitPrice = ltp
  let exitQty = trade.qty
  try {
    if (trade.mode === 'live') {
      const token = await getAccessToken()
      if (!token) throw new Error('No Upstox access token set.')
      // Broker-side legs: if one already filled, close from it; otherwise cancel both before selling.
      const settled = await settleProtective(token, trade, { cancelRemaining: true })
      if (settled) return settled
      // A SELL already placed on an earlier run (record update failed): never sell twice.
      orderId = trade.exit_order_id || null
      if (!orderId) {
        orderId = await placeMarketOrder(token, {
          instrumentKey: trade.instrument_key,
          qty: trade.qty,
          side: 'SELL',
          tag: orderTag(trade.id)
        })
        try {
          await setExitOrder(trade.id, orderId)
        } catch (err) {
          console.error(`[trade] could not save exit order ${orderId}:`, err?.message)
          await log('trade', `could not save exit order ${orderId} for ${trade.symbol}: ${err?.message}`)
        }
      }
      const fill = await confirmEntryFill(token, orderId, trade.qty)
      if (!fill.filledQty) {
        // Rejected/cancelled with nothing sold: still holding, retry on the next run.
        await setExitOrder(trade.id, null).catch(() => {})
        throw new Error(`Exit not filled (${fill.status || 'unknown'}): ${fill.message || 'no reason given'}`)
      }
      exitQty = fill.filledQty
      exitPrice = fill.avgPrice || ltp
      if (fill.unconfirmed) error = fill.message
      else if (fill.filledQty < trade.qty) error = `Partial exit: sold ${fill.filledQty} of ${trade.qty}; check broker`
    }
  } catch (err) {
    // Leave the trade OPEN so the next run retries the exit.
    console.error(`[trade] exit failed for ${trade.symbol}:`, err?.message)
    return { symbol: trade.symbol, action: 'error', error: err?.message }
  }
  const pnl = round2((exitPrice - Number(trade.entry_price)) * exitQty)
  try {
    await markExit(trade.id, { exitPrice, exitOrderId: orderId, reason, pnl, error })
  } catch (err) {
    // Order is placed and its id saved; the next run finalizes without selling again.
    console.error(`[trade] could not record exit for ${trade.symbol}:`, err?.message)
    return { symbol: trade.symbol, action: 'error', error: err?.message }
  }
  return { symbol: trade.symbol, action: 'exited', reason, price: exitPrice, pnl }
}

// A cycle that is still running blocks the next one, so slow runs cannot overlap and overshoot
// the daily limit. The lock is atomic (conditional write) and expires after LOCK_TTL_MS in case a
// run died without releasing it. If the lock store itself errors, the cycle still runs (exits must
// not be blocked); the limit re-check in enter() is the backstop.
const LOCK_TTL_MS = 3 * 60 * 1000

// One cycle: manage exits for open trades, then (before square-off) enter new
// ones. Safe to run every minute.
export async function runCycle() {
  let token = null
  try {
    token = await acquireRunLock(LOCK_TTL_MS)
    if (!token) return { skipped: 'previous run still active', results: [] }
  } catch (err) {
    console.error('[trade] run lock failed, continuing without it:', err?.message)
  }
  const cycleStarted = Date.now()
  try {
    return await runCycleLocked()
  } finally {
    const ms = Date.now() - cycleStarted
    if (ms > 8000) console.error(`[trade] cycle took ${ms}ms (Netlify scheduled limit ~30s)`)
    if (token) await releaseRunLock(token).catch(() => {})
  }
}

async function runCycleLocked() {
  await loadHolidays()
  if (!isMarketOpen()) return { skipped: 'market closed', results: [] }

  const mins = istMinutes()
  // No positions can exist before entries start, and all are squared off at
  // squareOffMin (a grace window retries failed exits). Skip the database outside.
  if (mins < AUTO_TRADE.entryStartMin || mins > AUTO_TRADE.squareOffMin + 10) {
    return { skipped: 'outside trading window', results: [] }
  }
  const tradeDate = istHolidayKey()
  const results = []
  const cfg = await getTradeConfig()

  try {
    await recoverPending()
  } catch (err) {
    console.error('[trade] pending recovery failed:', err?.message)
  }

  for (const trade of await listOpenTrades()) {
    try {
      if (trade.mode === 'live' && (trade.sl_order_id || trade.target_order_id)) {
        const token = await getAccessToken()
        const settled = token ? await settleProtective(token, trade) : null
        if (settled) {
          results.push(settled)
          continue
        }
      }
      const ltp = await getLastPrice(trade.symbol)
      if (!ltp && mins < AUTO_TRADE.squareOffMin) continue
      const px = ltp || Number(trade.entry_price)
      let reason = null
      if (mins >= AUTO_TRADE.squareOffMin) reason = 'SQUAREOFF'
      else if (px <= Number(trade.sl_price)) reason = 'STOP_LOSS'
      else if (px >= Number(trade.target_price)) reason = 'TARGET'
      if (reason) results.push(await exit(trade, px, reason))
    } catch (err) {
      console.error(`[trade] exit check failed for ${trade.symbol}:`, err?.message)
      results.push({ symbol: trade.symbol, action: 'error', error: err?.message })
    }
  }

  if (mins >= AUTO_TRADE.entryStartMin && mins < AUTO_TRADE.squareOffMin) {
    // Each strategy has its own daily limit, so find who still has room first and
    // only read the snapshot if someone does.
    const modes = await getStrategyModes()
    const open = []
    for (const strategy of ACTIVE_STRATEGIES) {
      if (modes[strategy.id] === 'off') continue
      try {
        const freed = await reconcileTradeSlots(tradeDate, strategy.id).catch(() => 0)
        if (freed) console.error(`[trade] freed ${freed} stale ${strategy.id} slot(s)`)
        const slots = cfg.maxPositions - (await countTradesForDate(tradeDate, strategy.id))
        if (slots > 0) open.push({ strategy, slots })
      } catch (err) {
        console.error(`[trade] could not count ${strategy.id} trades:`, err?.message)
        results.push({ strategy: strategy.id, action: 'error', error: err?.message })
      }
    }

    if (open.length) {
      const { day, stocks } = await loadCandidates()
      const ctx = pickContext(day, cfg.targetPercent)
      for (const { strategy, slots: room } of open) {
        let slots = room
        // One strategy failing must not stop the others.
        try {
          // Skip stocks this strategy already traded today: avoids a pointless NSE price call.
          const traded = await listTradedSymbols(tradeDate, strategy.id)
          for (const signal of strategy.pick(stocks, ctx)) {
            if (slots <= 0) break
            if (traded.has(signal.stock.symbol)) continue
            const r = await enter(signal, tradeDate, strategy, modes[strategy.id], cfg)
            results.push({ strategy: strategy.id, ...r })
            if (r.action === 'entered') slots--
          }
        } catch (err) {
          console.error(`[trade] ${strategy.id} entries failed:`, err?.message)
          results.push({ strategy: strategy.id, action: 'error', error: err?.message })
        }
      }
    }
  }

  return { mode: AUTO_TRADE.live ? 'live' : 'paper', results }
}

// After market close: store all finished trades in the single archive blob and
// delete the per-trade blobs.
export async function archiveAfterClose() {
  return { archived: await archiveFinishedTrades() }
}

export async function getTradeStatus() {
  const rows = await listTrades(100000)
  // Attach the latest price and unrealized P&L to open trades (one quote per symbol).
  const symbols = [...new Set(rows.filter((t) => t.status === 'OPEN').map((t) => t.symbol))]
  const prices = new Map()
  await Promise.all(
    symbols.map(async (sym) => {
      try {
        prices.set(sym, await getLastPrice(sym))
      } catch (err) {
        console.error('[trade] last price failed:', sym, err?.message)
      }
    })
  )
  const trades = rows.map((t) => {
    const last = t.status === 'OPEN' ? prices.get(t.symbol) : null
    return last ? { ...t, last_price: last, unrealized_pnl: round2((last - Number(t.entry_price)) * Number(t.qty)) } : t
  })
  const closed = trades.filter((t) => t.status === 'CLOSED')
  return {
    mode: AUTO_TRADE.live ? 'live' : 'paper',
    liveEnabled: AUTO_TRADE.live,
    strategyModes: await getStrategyModes(),
    alerts: await getAlertSettings(),
    enabled: AUTO_TRADE.enabled,
    config: {
      ...(await getTradeConfig()),
      buyStages: AUTO_TRADE.buyStages
    },
    totalPnl: round2(closed.reduce((sum, t) => sum + Number(t.pnl || 0), 0)),
    trades
  }
}
