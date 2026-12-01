// Simulated trading day for the auto-trader. Drives the REAL runCycle() (the same
// code the scheduled function runs) once per simulated minute, against a synthetic
// market, so all strategies can be exercised end to end without live prices.
//
//   node server/scripts/simulateTradingDay.js                # one day, 15-min refresh
//   node server/scripts/simulateTradingDay.js --days=10      # ten days (seeds change per day)
//   node server/scripts/simulateTradingDay.js --refresh=5    # trending refresh every 5 min
//   node server/scripts/simulateTradingDay.js --seed=7 --pace=20 --verbose
//
// Options: --days=N  --refresh=MIN  --seed=N  --pace=MS (delay per simulated minute)
//          --start=YYYY-MM-DD  --verbose
//
// What is real: runCycle(), the strategies, the trade repository, entry/exit rules,
// per-strategy limits, the trending snapshot format.
// What is simulated: the clock, NSE price quotes, the gainers snapshot, and the AI
// "best pick" flag (a simple stand-in, since the real AI is not called).
//
// Safety: forces paper mode, blocks every network call, and backs up and restores
// the local files in server/data (trending, trades, holidays, report). Stop any
// local dev server first, because it reads those same files.

import { mkdirSync, mkdtempSync, copyFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

// ---------- options ----------
const args = Object.fromEntries(
  process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
    const [k, v = 'true'] = a.slice(2).split('=')
    return [k, v]
  })
)
const DAYS = Math.max(1, Number(args.days) || 1)
const REFRESH = Math.max(1, Number(args.refresh) || 15)
const SEED = Number(args.seed) || 1
const PACE = Number(args.pace) || 0
const VERBOSE = 'verbose' in args

// ---------- safety: paper mode, local files only ----------
const SERVERLESS_VARS = ['NETLIFY', 'LAMBDA_TASK_ROOT', 'AWS_LAMBDA_FUNCTION_NAME', 'AWS_EXECUTION_ENV']
if (SERVERLESS_VARS.some((k) => process.env[k])) {
  console.error('Refusing to run: serverless environment variables are set (would use real blob storage).')
  process.exit(2)
}
for (const k of Object.keys(process.env)) if (k.startsWith('UPSTOX')) delete process.env[k]
process.env.AUTO_TRADE_MODE = 'paper'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DATA_DIR = join(__dirname, '..', 'data')
const FILES = ['trending.json', 'trades.json', 'holidays.json', 'report.json']
mkdirSync(DATA_DIR, { recursive: true })
const backupDir = mkdtempSync(join(tmpdir(), 'stocksense-sim-'))
for (const f of FILES) if (existsSync(join(DATA_DIR, f))) copyFileSync(join(DATA_DIR, f), join(backupDir, f))
let restored = false
function restore() {
  if (restored) return
  restored = true
  for (const f of FILES) {
    const live = join(DATA_DIR, f)
    const saved = join(backupDir, f)
    if (existsSync(saved)) copyFileSync(saved, live)
    else rmSync(live, { force: true })
  }
  rmSync(backupDir, { recursive: true, force: true })
}
process.on('exit', restore)
process.on('SIGINT', () => process.exit(130))
// Start from a clean slate; the originals are restored on exit.
rmSync(join(DATA_DIR, 'trending.json'), { force: true })
rmSync(join(DATA_DIR, 'trades.json'), { force: true })

// ---------- fake clock ----------
const RealDate = Date
let simNow = RealDate.now()
class FakeDate extends RealDate {
  constructor(...a) {
    if (a.length === 0) super(simNow)
    else super(...a)
  }
  static now() {
    return simNow
  }
}
globalThis.Date = FakeDate

// IST 09:15 is 03:45 UTC. Minute m of the session = 09:15 + m minutes (m = 375 is 15:30).
const simAt = (day, m) => new RealDate(`${day}T03:45:00Z`).getTime() + m * 60000
const hhmm = (ms) => new RealDate(ms + 5.5 * 3600e3).toISOString().slice(11, 16)
const nextDay = (d) => new RealDate(new RealDate(`${d}T00:00:00Z`).getTime() + 86400e3).toISOString().slice(0, 10)

// ---------- fake network ----------
const prices = { current: null } // symbol -> price at the current minute
const net = { quotes: 0 }
globalThis.fetch = async (url) => {
  const u = String(url)
  const q = /symbol=([^&]+)/.exec(u)
  if (q && u.includes('GetQuoteApi')) {
    net.quotes++
    const px = prices.current?.[decodeURIComponent(q[1])]
    if (px == null) return { ok: false, status: 404, json: async () => ({}) }
    return { ok: true, status: 200, json: async () => ({ equityResponse: [{ tradeInfo: { lastPrice: px }, priceInfo: {}, metaData: {} }] }) }
  }
  if (u.includes('holiday-master')) return { ok: true, status: 200, json: async () => ({ CM: [] }) }
  throw new Error(`Blocked real network call in simulation: ${u}`)
}

// ---------- real app code (imported after the environment is set up) ----------
const { runCycle } = await import('../services/tradeService.js')
const { writeSnapshot } = await import('../repositories/trendingRepository.js')
const { listTrades } = await import('../repositories/tradeRepository.js')
const { isTradingDay, loadHolidays } = await import('../services/trendingService.js')
const { AUTO_TRADE } = await import('../config/index.js')
const { getTradeConfig, setTradeConfig } = await import('../services/tradeService.js')
// Optional overrides, stored through the same path as the Settings screen:
//   --capital=2000 --trades=2 --sl=2 --target=4
const overrides = {}
if (args.capital) overrides.capitalPerTrade = Number(args.capital)
if (args.trades) overrides.maxPositions = Number(args.trades)
if (args.sl) overrides.stopLossPercent = Number(args.sl)
if (args.target) overrides.targetPercent = Number(args.target)
if (Object.keys(overrides).length) await setTradeConfig(overrides)
const CFG = await getTradeConfig()
const { STRATEGIES } = await import('../../src/strategies/index.js')
const { MIN_SCORE: S2_MIN } = await import('../../src/strategies/strategy_2.js')
const { MIN_SCORE: S3_MIN } = await import('../../src/strategies/strategy_3.js')

// ---------- synthetic market ----------
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const gauss = (r) => {
  let u = 0
  let v = 0
  while (!u) u = r()
  while (!v) v = r()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}
const smooth = (x) => {
  const c = Math.min(1, Math.max(0, x))
  return c * c * (3 - 2 * c)
}

// % change vs previous close over the session, by behaviour pattern.
const BASE = {
  climber: (m, g) => g + (12 - g) * smooth(m / 200) - 1.2 * smooth((m - 260) / 100),
  spikeFade: (m, g) => (m < 60 ? g + 14 * smooth(m / 60) : g + 14 - (g + 10) * smooth((m - 60) / 240)),
  circuit: (m, g, band) => g + (band - g) * smooth(m / 150),
  chop: (m) => 7 + 2 * Math.sin(m / 25),
  gapGo: (m, g) => g + (16 - g) * smooth(m / 120),
  dead: (m) => 3 + 0.3 * Math.sin(m / 40),
  reversal: (m, g) => (m < 60 ? g - 1.5 * smooth(m / 60) : g - 1.5 + (9.5 - g) * smooth((m - 60) / 140)),
  slowBurn: (m, g) => g + 6 * smooth(m / 300),
  lateRun: (m, g) => g + (m < 150 ? 0 : 10.5 * smooth((m - 150) / 110))
}

// [symbol, pattern, prevClose, start %, market cap (Cr), band %, series, shares per minute]
const UNIVERSE = [
  ['STEADYUP', 'climber', 120, 1.0, 1800, 20, 'EQ', 4000],
  ['SPIKEFADE', 'spikeFade', 85, 2.0, 350, 20, 'EQ', 9000],
  ['LOCKUP', 'circuit', 42, 3.0, 120, 20, 'EQ', 12000],
  ['CHOPPER', 'chop', 260, 0.5, 4200, 10, 'EQ', 2500],
  ['GAPNGO', 'gapGo', 75, 9.0, 750, 20, 'EQ', 7000],
  ['SLEEPER', 'dead', 55, 0.5, 90, 20, 'EQ', 800],
  ['RESTRICTED', 'climber', 150, 1.5, 600, 20, 'BE', 5000],
  ['DIPBUY', 'reversal', 310, -1.5, 2500, 20, 'EQ', 3000],
  ['SLOWBURN', 'slowBurn', 480, 0.5, 9000, 10, 'EQ', 1800],
  ['PRICEY', 'climber', 1370, 1.0, 4400, 20, 'EQ', 900],
  ['MIDRUN', 'climber', 95, 2.5, 1250, 20, 'EQ', 6000],
  ['LATEMOVER', 'lateRun', 205, 0.5, 520, 20, 'EQ', 3500]
]
const N = 376 // minutes 0..375

function genSeries(spec, r) {
  const [symbol, pattern, prev, g, capCr, band, series, volBase] = spec
  const upper = +(prev * (1 + band / 100)).toFixed(2)
  const lower = +(prev * (1 - band / 100)).toFixed(2)
  const price = []
  const cumVol = []
  const cumVal = []
  const high = []
  const low = []
  let noise = 0
  let cv = 0
  let cval = 0
  let hi = -Infinity
  let lo = Infinity
  let prevPct = null
  for (let m = 0; m < N; m++) {
    noise = 0.8 * noise + gauss(r) * 0.22
    const pct = Math.max(-band, Math.min(band, BASE[pattern](m, g, band) + noise))
    let p = +(Math.round((prev * (1 + pct / 100)) / 0.05) * 0.05).toFixed(2)
    p = Math.min(upper, Math.max(lower, p))
    const pctNow = (p / prev - 1) * 100
    const shape = 1 + 1.6 * Math.exp(-m / 25) + 0.9 * Math.exp(-(N - 1 - m) / 35)
    const dp = prevPct == null ? 0 : Math.abs(pctNow - prevPct)
    let v = volBase * shape * (0.6 + 0.8 * r()) * (1 + 5 * dp)
    if (p >= upper) v *= 0.2 // locked at the upper circuit: little volume
    cv += v
    cval += p * v
    hi = Math.max(hi, p)
    lo = Math.min(lo, p)
    prevPct = pctNow
    price.push(p)
    cumVol.push(Math.round(cv))
    cumVal.push(cval)
    high.push(hi)
    low.push(lo)
  }
  return { symbol, series, prev, capCr, band, upper, lower, price, cumVol, cumVal, high, low }
}

// One stock's row as the trending service stores it, at session minute m.
function rowAt(s, m, day) {
  const ltp = s.price[m]
  const open = s.price[0]
  const iso = new RealDate(simAt(day, m)).toISOString()
  return {
    symbol: s.symbol,
    series: s.series,
    isin: `INE${s.symbol.replace(/[^A-Z]/g, '').padEnd(6, 'X').slice(0, 6)}01012`,
    ltp,
    open,
    high: s.high[m],
    low: s.low[m],
    prevClose: s.prev,
    change: +(ltp - s.prev).toFixed(2),
    percentChange: +(((ltp / s.prev) - 1) * 100).toFixed(2),
    volume: s.cumVol[m],
    turnover: +(s.cumVal[m] / 1e5).toFixed(2), // rupees lakh, like the real snapshot
    vwap: +(s.cumVal[m] / s.cumVol[m]).toFixed(2),
    marketCap: s.capCr * 1e7,
    upperCircuit: s.upper,
    lowerCircuit: s.lower,
    priceBand: String(s.band),
    time: iso
  }
}

// ---------- one simulated day ----------
async function simulateDay(day, seed) {
  const r = rng(seed)
  const market = UNIVERSE.map((spec) => genSeries(spec, r))
  const bySym = Object.fromEntries(market.map((s) => [s.symbol, s]))
  const state = new Map() // symbol -> { createdAt, history[], aiRecommended, aiRecommendedAt, row, stale }
  let aiRunAt = null
  let dayStartedAt = null
  const events = []
  const skips = {}
  let wastedQuotes = 0
  const quotesBefore = net.quotes

  async function refreshSnapshot(m) {
    const now = new RealDate(simAt(day, m)).toISOString()
    dayStartedAt ??= now
    // The gainers list: stocks currently up, best first, top 10.
    const live = market
      .map((s) => ({ s, row: rowAt(s, m, day) }))
      .filter((x) => x.row.percentChange > 0)
      .sort((a, b) => b.row.percentChange - a.row.percentChange)
      .slice(0, 10)
    const liveSyms = new Set(live.map((x) => x.s.symbol))

    for (const { s, row } of live) {
      const prev = state.get(s.symbol)
      const history = [
        ...(prev?.history || []),
        { time: now, percentChange: row.percentChange, ltp: row.ltp, vwap: row.vwap, turnover: row.turnover }
      ]
      state.set(s.symbol, {
        createdAt: prev?.createdAt || now,
        history,
        aiRecommended: prev?.aiRecommended || false,
        aiRecommendedAt: prev?.aiRecommendedAt || null,
        row,
        stale: false
      })
    }
    for (const [sym, st] of state) if (!liveSyms.has(sym)) st.stale = true // dropped out of the list

    // AI "best pick" stand-in, every 5+ minutes: up to 3 live stocks above VWAP,
    // ranked by momentum and VWAP premium. Existing flags are kept all day, like the real app.
    if (!aiRunAt || simAt(day, m) - RealDate.parse(aiRunAt) >= 5 * 60000) {
      aiRunAt = now
      const picks = live
        .filter((x) => x.row.ltp > x.row.vwap && x.row.percentChange >= 3)
        .map((x) => ({ x, score: x.row.percentChange + 20 * (x.row.ltp / x.row.vwap - 1) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 3)
      for (const { x } of picks) {
        const st = state.get(x.s.symbol)
        st.aiRecommended = true
        st.aiRecommendedAt ||= now
      }
    }

    const stocks = [...state.entries()].map(([, st]) => {
      const { time, ...row } = st.row
      return {
        ...row,
        createdAt: st.createdAt,
        modifiedAt: st.stale ? st.history[st.history.length - 1].time : now,
        stale: st.stale,
        aiRecommended: st.aiRecommended,
        aiRecommendedAt: st.aiRecommendedAt,
        history: st.history
      }
    })
    await writeSnapshot('gainers', {
      type: 'gainers',
      dayStartedAt,
      updatedAt: now,
      aiRunAt,
      timestamp: `${day} ${hhmm(simAt(day, m))}`,
      count: stocks.length,
      stocks
    })
  }

  for (let m = 0; m <= 385; m++) {
    simNow = simAt(day, m)
    const mm = Math.min(m, N - 1)
    prices.current = Object.fromEntries(market.map((s) => [s.symbol, s.price[mm]]))
    if (m < N && m % REFRESH === 0) await refreshSnapshot(m)

    const out = await runCycle()
    for (const res of out.results || []) {
      const tag = res.strategy ? res.strategy.replace('strategy', 'S') : '--'
      if (res.action === 'entered') {
        const st = state.get(res.symbol)
        events.push({ t: simNow, text: `${hhmm(simNow)} [${tag}] ENTER  ${res.symbol.padEnd(10)} ${res.qty} @ ${res.price}`, res, st })
      } else if (res.action === 'exited') {
        events.push({ t: simNow, text: `${hhmm(simNow)} [${tag}] EXIT   ${res.symbol.padEnd(10)} @ ${res.price}  ${res.reason}  pnl ${res.pnl >= 0 ? '+' : ''}${res.pnl}`, res })
      } else if (res.action === 'skip') {
        const key = `${tag} ${res.reason.replace(/^price [\d.]+ above capital/, 'price above capital')}`
        skips[key] = (skips[key] || 0) + 1
        if (res.reason === 'already traded today') wastedQuotes++
      } else {
        events.push({ t: simNow, text: `${hhmm(simNow)} [${tag}] ERROR  ${res.symbol || ''} ${res.error}`, res })
      }
    }
    if (PACE) await new Promise((resolve) => setTimeout(resolve, PACE))
  }

  return { day, state, skips, events, wastedQuotes, quotes: net.quotes - quotesBefore, bySym }
}

// ---------- run ----------
simNow = RealDate.now()
await loadHolidays()
let day = args.start || new RealDate(RealDate.now() + 5.5 * 3600e3).toISOString().slice(0, 10)
const advance = () => {
  do {
    day = nextDay(day)
    simNow = simAt(day, 0)
  } while (!isTradingDay(new RealDate(simNow)))
}
simNow = simAt(day, 0)
if (!isTradingDay(new RealDate(simNow))) advance()

console.log(`Simulating ${DAYS} trading day(s) from ${day}. Trending refresh every ${REFRESH} min, seed ${SEED}.`)
console.log(`Config: capital Rs ${CFG.capitalPerTrade}/trade, max ${CFG.maxPositions} trades/day per strategy, SL ${CFG.stopLossPercent}%, target ${CFG.targetPercent}%, mode ${AUTO_TRADE.live ? 'LIVE (blocked)' : 'paper'}.`)

const days = []
for (let i = 0; i < DAYS; i++) {
  const d = await simulateDay(day, SEED + i * 101)
  days.push(d)
  if (DAYS === 1 || VERBOSE) {
    console.log(`\n=== ${d.day} ===`)
    for (const e of d.events) console.log(e.text)
  }
  if (i < DAYS - 1) advance()
}

// ---------- results ----------
const trades = (await listTrades(100000)).sort((a, b) => a.seq - b.seq)
const real = trades.filter((t) => ['CLOSED', 'OPEN', 'PENDING'].includes(t.status))
const ids = STRATEGIES.map((s) => s.id)
const stratOf = (t) => t.strategy || 'strategy1'

console.log('\n=== Results by strategy ===')
console.log('strategy   trades  closed  wins  win%   P&L        avg/trade')
for (const id of ids) {
  const mine = real.filter((t) => stratOf(t) === id)
  const closed = mine.filter((t) => t.status === 'CLOSED')
  const wins = closed.filter((t) => t.pnl > 0).length
  const pnl = closed.reduce((s, t) => s + Number(t.pnl), 0)
  console.log(
    `${id.padEnd(10)} ${String(mine.length).padStart(6)}  ${String(closed.length).padStart(6)}  ${String(wins).padStart(4)}  ` +
      `${(closed.length ? ((wins / closed.length) * 100).toFixed(0) + '%' : '-').padStart(4)}  ${(pnl >= 0 ? '+' : '') + pnl.toFixed(2)}`.padEnd(30) +
      `${closed.length ? (pnl / closed.length).toFixed(2) : '-'}`
  )
}
const money = (n) => (n == null || Number.isNaN(Number(n)) ? '-' : Number(n).toFixed(2))
const signed = (n) => (n == null ? '-' : (n >= 0 ? '+' : '') + Number(n).toFixed(2))
const cost = (t) => Number(t.qty) * Number(t.entry_price)
if (DAYS <= 10) {
  console.log('\n=== Trades (entry and exit details) ===')
  const cols = [
    ...(DAYS > 1 ? [['Date', (t) => t.trade_date]] : []),
    ['Strategy', (t) => stratOf(t).replace('strategy', 'S')],
    ['Stock', (t) => t.symbol],
    ['Qty', (t) => t.qty],
    ['In', (t) => hhmm(RealDate.parse(t.entry_time))],
    ['Entry', (t) => money(t.entry_price)],
    ['Cost', (t) => money(cost(t))],
    ['Stop-loss', (t) => money(t.sl_price)],
    ['Target', (t) => money(t.target_price)],
    ['Out', (t) => (t.exit_time ? hhmm(RealDate.parse(t.exit_time)) : '--')],
    ['Exit', (t) => money(t.exit_price)],
    ['Reason', (t) => t.exit_reason || t.status],
    ['P&L', (t) => signed(t.pnl)],
    ['Signal', (t) => `${t.signal?.stage ? t.signal.stage + ' ' : ''}${t.signal?.score ?? ''}`.trim() || '-']
  ]
  const rows = real.map((t) => cols.map(([, f]) => String(f(t))))
  const widths = cols.map(([h], i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  const line = (cells) => '  ' + cells.map((c, i) => c.padEnd(widths[i])).join('  ')
  console.log(line(cols.map(([h]) => h)))
  console.log('  ' + widths.map((w) => '-'.repeat(w)).join('  '))
  for (const r of rows) console.log(line(r))
}

console.log('\n=== Capital deployed ===')
const cap1 = CFG.capitalPerTrade
const perStrategyCap = cap1 * CFG.maxPositions
const systemCap = perStrategyCap * ids.length
for (const d of days) {
  const dayTrades = real.filter((t) => t.trade_date === d.day)
  const parts = ids.map((id) => {
    const mine = dayTrades.filter((t) => stratOf(t) === id)
    return `${id.replace('strategy', 'S')} ${mine.length} trades Rs ${money(mine.reduce((s, t) => s + cost(t), 0))}`
  })
  const total = dayTrades.reduce((s, t) => s + cost(t), 0)
  console.log(`${d.day}  ${parts.join(' | ')}  =>  total ${dayTrades.length} trades Rs ${money(total)} (limit Rs ${systemCap}, Rs ${cap1}/trade)`)
}

const sumSkips = {}
for (const d of days) for (const [k, v] of Object.entries(d.skips)) sumSkips[k] = (sumSkips[k] || 0) + v
const totalQuotes = days.reduce((s, d) => s + d.quotes, 0)
const wasted = days.reduce((s, d) => s + d.wastedQuotes, 0)
console.log('\nSkipped entry attempts:', Object.keys(sumSkips).length ? JSON.stringify(sumSkips) : 'none')
console.log(`Price-quote requests: ${totalQuotes} over ${DAYS} day(s) (${(totalQuotes / DAYS).toFixed(0)}/day); ${wasted} were for stocks a strategy had already traded that day.`)

// ---------- checks ----------
const failures = []
const check = (cond, msg) => {
  if (!cond) failures.push(msg)
}
const cap = CFG.capitalPerTrade
for (const t of trades) {
  const label = `${t.trade_date} ${stratOf(t)} ${t.symbol}`
  check(t.mode === 'paper', `${label}: mode is ${t.mode}, expected paper`)
  check(['CLOSED', 'REJECTED'].includes(t.status), `${label}: ends the day as ${t.status}`)
  check(ids.includes(stratOf(t)), `${label}: unknown strategy`)
  check(t.symbol !== 'RESTRICTED' && t.symbol !== 'PRICEY', `${label}: traded a stock no strategy may buy`)
  check(t.qty * t.entry_price <= cap + t.entry_price, `${label}: position ${t.qty}x${t.entry_price} exceeds capital ${cap}`)
  const slWant = Math.round(t.entry_price * (1 - CFG.stopLossPercent / 100) * 100) / 100
  const tgtMax = Math.round(t.entry_price * (1 + CFG.targetPercent / 100) * 100) / 100
  check(Math.abs(t.sl_price - slWant) < 0.011, `${label}: stop-loss ${t.sl_price} is not ${CFG.stopLossPercent}% below entry (${slWant})`)
  check(t.target_price > t.entry_price && t.target_price <= tgtMax + 0.011, `${label}: target ${t.target_price} is outside entry..${tgtMax} (${CFG.targetPercent}%)`)
  const entryMin = (RealDate.parse(t.entry_time) % 86400000) / 60000 + 330 // minutes since IST midnight
  check(entryMin >= AUTO_TRADE.entryStartMin && entryMin < AUTO_TRADE.squareOffMin, `${label}: entered outside the entry window`)
  if (t.status === 'CLOSED') {
    const expected = Math.round((t.exit_price - t.entry_price) * t.qty * 100) / 100
    check(Math.abs(expected - Number(t.pnl)) < 0.011, `${label}: pnl ${t.pnl} does not match ${expected}`)
    if (t.exit_reason === 'TARGET') check(t.exit_price >= t.target_price, `${label}: TARGET exit below target`)
    if (t.exit_reason === 'STOP_LOSS') check(t.exit_price <= t.sl_price, `${label}: STOP_LOSS exit above stop`)
    if (t.exit_reason === 'SQUAREOFF') {
      const exitMin = (RealDate.parse(t.exit_time) % 86400000) / 60000 + 330
      check(exitMin >= AUTO_TRADE.squareOffMin, `${label}: square-off before ${AUTO_TRADE.squareOffMin}`)
    }
  }
  if (stratOf(t) === 'strategy2') check((t.signal?.score ?? 0) >= S2_MIN, `${label}: score ${t.signal?.score} below S2 cutoff ${S2_MIN}`)
  if (stratOf(t) === 'strategy3') check((t.signal?.score ?? 0) >= S3_MIN, `${label}: score ${t.signal?.score} below S3 cutoff ${S3_MIN}`)
  if (stratOf(t) === 'strategy1') check(AUTO_TRADE.buyStages.includes(t.signal?.stage), `${label}: S1 stage ${t.signal?.stage} is not a buy stage`)
}
// Per-strategy daily limit, and independence (one strategy's trades never use another's slots).
for (const d of days) {
  const dayCost = real.filter((t) => t.trade_date === d.day).reduce((s, t) => s + cost(t), 0)
  check(dayCost <= systemCap, `${d.day}: total capital Rs ${money(dayCost)} exceeds system limit Rs ${systemCap}`)
  for (const id of ids) {
    const n = real.filter((t) => t.trade_date === d.day && stratOf(t) === id).length
    check(n <= CFG.maxPositions, `${d.day} ${id}: ${n} trades exceeds the limit ${CFG.maxPositions}`)
  }
  for (const e of d.events) {
    if (e.res?.action !== 'entered') continue
    check(e.st && !e.st.stale, `${d.day} ${e.res.symbol}: entered while stale or missing from the snapshot`)
    if (e.res.strategy === 'strategy1') {
      check(e.st?.aiRecommended, `${d.day} ${e.res.symbol}: S1 entered without an AI pick`)
      check(e.st?.aiRecommendedAt && RealDate.parse(e.st.aiRecommendedAt) <= e.t, `${d.day} ${e.res.symbol}: S1 entered before the AI pick time`)
    }
  }
}
const shared = []
for (const d of days) {
  const bySym = {}
  for (const t of real.filter((x) => x.trade_date === d.day)) (bySym[t.symbol] ||= new Set()).add(stratOf(t))
  for (const [sym, set] of Object.entries(bySym)) if (set.size > 1) shared.push(`${d.day} ${sym}: ${[...set].join(' + ')}`)
}
console.log(`Same stock traded by several strategies on one day (allowed): ${shared.length}${shared.length && DAYS === 1 ? ' -> ' + shared.join('; ') : ''}`)

console.log('')
if (failures.length) {
  console.log(`CHECKS FAILED (${failures.length}):`)
  for (const f of failures.slice(0, 30)) console.log('  - ' + f)
  process.exitCode = 1
} else {
  console.log(`All checks passed (${trades.length} trades examined).`)
}
