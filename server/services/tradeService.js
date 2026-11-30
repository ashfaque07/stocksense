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
import { readTrending, loadHolidays, isMarketOpen, istMinutes, istHolidayKey } from './trendingService.js'
import { STRATEGIES } from '../../src/strategies/index.js'
import { placeMarketOrder, getOrderStatus, cancelOrder } from './upstoxClient.js'
import {
  reserveTrade,
  markEntry,
  markExit,
  listOpenTrades,
  countTradesForDate,
  listTrades,
  getSetting,
  setSetting
} from '../repositories/tradeRepository.js'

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
      try {
        await cancelOrder(token, orderId)
      } catch (err) {
        console.error(`[trade] cancel of unfilled entry ${orderId} failed:`, err?.message)
      }
      await sleep(1000)
      st = await getOrderStatus(token, orderId)
    }
    return { ...st, unconfirmed: false }
  } catch (err) {
    console.error(`[trade] could not confirm entry fill for order ${orderId}:`, err?.message)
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
const pickContext = (day) => ({ day, buyStages: AUTO_TRADE.buyStages, scanTime: Date.now() })

// Signals for one strategy, best first (a dry run: nothing is bought).
export async function findSignals(strategyId = 'strategy1') {
  const strategy = ACTIVE_STRATEGIES.find((s) => s.id === strategyId)
  if (!strategy) return []
  const { day, stocks } = await loadCandidates()
  return strategy.pick(stocks, pickContext(day))
}

async function enter(signal, tradeDate, strategy, selectedMode) {
  const { stock } = signal
  const ltp = await getLastPrice(stock.symbol)
  if (!ltp) return { symbol: stock.symbol, action: 'skip', reason: 'no price' }
  if (stock.upperCircuit && ltp >= stock.upperCircuit - 1e-9) {
    return { symbol: stock.symbol, action: 'skip', reason: 'at upper circuit' }
  }

  const qty = Math.floor(AUTO_TRADE.capitalPerTrade / ltp)
  if (qty < 1) return { symbol: stock.symbol, action: 'skip', reason: `price ${ltp} above capital` }

  // Real orders need server live mode, a live-capable strategy and the Settings choice.
  const mode = AUTO_TRADE.live && strategy.liveCapable && selectedMode === 'live' ? 'live' : 'paper'
  const instrumentKey = `NSE_EQ|${stock.isin}`
  const id = await reserveTrade({
    tradeDate,
    symbol: stock.symbol,
    instrumentKey,
    mode,
    strategy: strategy.id,
    qty,
    entryPrice: ltp,
    slPrice: round2(ltp * (1 - AUTO_TRADE.stopLossPercent / 100)),
    targetPrice: round2(ltp * (1 + AUTO_TRADE.targetPercent / 100)),
    signal: { stage: signal.stage ?? null, score: signal.score, tags: signal.tags }
  })
  if (!id) return { symbol: stock.symbol, action: 'skip', reason: 'already traded today' }

  try {
    let orderId = null
    let filledQty = qty
    let fillPrice = ltp
    let note = null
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
    }
    await markEntry(id, { status: 'OPEN', entryOrderId: orderId, entryPrice: fillPrice, qty: filledQty, error: note })
    return { symbol: stock.symbol, action: 'entered', mode, qty: filledQty, price: fillPrice }
  } catch (err) {
    console.error(`[trade] entry failed for ${stock.symbol}:`, err?.message)
    await markEntry(id, { status: 'REJECTED', error: err?.message })
    return { symbol: stock.symbol, action: 'error', error: err?.message }
  }
}

async function exit(trade, ltp, reason) {
  let orderId = null
  let error = null
  try {
    if (trade.mode === 'live') {
      const token = await getAccessToken()
      if (!token) throw new Error('No Upstox access token set.')
      orderId = await placeMarketOrder(token, {
        instrumentKey: trade.instrument_key,
        qty: trade.qty,
        side: 'SELL',
        tag: orderTag(trade.id)
      })
    }
  } catch (err) {
    // Leave the trade OPEN so the next run retries the exit.
    console.error(`[trade] exit failed for ${trade.symbol}:`, err?.message)
    return { symbol: trade.symbol, action: 'error', error: err?.message }
  }
  const pnl = round2((ltp - Number(trade.entry_price)) * trade.qty)
  await markExit(trade.id, { exitPrice: ltp, exitOrderId: orderId, reason, pnl, error })
  return { symbol: trade.symbol, action: 'exited', reason, price: ltp, pnl }
}

// One cycle: manage exits for open trades, then (before square-off) enter new
// ones. Safe to run every minute.
export async function runCycle() {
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

  for (const trade of await listOpenTrades()) {
    try {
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
        const slots = AUTO_TRADE.maxPositions - (await countTradesForDate(tradeDate, strategy.id))
        if (slots > 0) open.push({ strategy, slots })
      } catch (err) {
        console.error(`[trade] could not count ${strategy.id} trades:`, err?.message)
        results.push({ strategy: strategy.id, action: 'error', error: err?.message })
      }
    }

    if (open.length) {
      const { day, stocks } = await loadCandidates()
      const ctx = pickContext(day)
      for (const { strategy, slots: room } of open) {
        let slots = room
        // One strategy failing must not stop the others.
        try {
          for (const signal of strategy.pick(stocks, ctx)) {
            if (slots <= 0) break
            const r = await enter(signal, tradeDate, strategy, modes[strategy.id])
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

export async function getTradeStatus() {
  const trades = await listTrades()
  const closed = trades.filter((t) => t.status === 'CLOSED')
  return {
    mode: AUTO_TRADE.live ? 'live' : 'paper',
    liveEnabled: AUTO_TRADE.live,
    strategyModes: await getStrategyModes(),
    enabled: AUTO_TRADE.enabled,
    config: {
      capitalPerTrade: AUTO_TRADE.capitalPerTrade,
      maxPositions: AUTO_TRADE.maxPositions,
      stopLossPercent: AUTO_TRADE.stopLossPercent,
      targetPercent: AUTO_TRADE.targetPercent,
      buyStages: AUTO_TRADE.buyStages
    },
    totalPnl: round2(closed.reduce((sum, t) => sum + Number(t.pnl || 0), 0)),
    trades
  }
}
