// Scenario test for the auto-trader: 100 dummy stocks, 40 of them built to qualify
// (10 per strategy) and 60 that must be ignored. Drives the REAL runCycle() once per
// simulated minute, three overlapping calls each minute, so the run lock, the
// per-strategy daily limit and the entry filters are exercised together.
//
//   node server/scripts/simulateScenario.js [--seed=1] [--verbose]
//
// Safety: forces paper mode, blocks every network call, and backs up and restores the
// local files in server/data. Stop any local dev server first.

import { mkdirSync, mkdtempSync, copyFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const args = Object.fromEntries(
  process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
    const [k, v = 'true'] = a.slice(2).split('=')
    return [k, v]
  })
)
const SEED = Number(args.seed) || 1
const VERBOSE = 'verbose' in args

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
const backupDir = mkdtempSync(join(tmpdir(), 'stocksense-scn-'))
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
const DAY = '2026-12-14' // a Monday
const simAt = (m) => new RealDate(`${DAY}T03:45:00Z`).getTime() + m * 60000 // m = minutes after 09:15 IST
const iso = (m) => new RealDate(simAt(m)).toISOString()
const hhmm = (ms) => new RealDate(ms + 5.5 * 3600e3).toISOString().slice(11, 16)

// ---------- deterministic random ----------
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const rand = rng(SEED)
const between = (lo, hi) => lo + rand() * (hi - lo)
const r05 = (p) => +(Math.round(p / 0.05) * 0.05).toFixed(2)
const smooth = (x) => {
  const c = Math.min(1, Math.max(0, x))
  return c * c * (3 - 2 * c)
}

// ---------- stock builder ----------
// The snapshot is written once at 10:00 (minute 45) with four history points 15 minutes apart.
const HIST_MIN = [0, 15, 30, 45]
const SNAP_MIN = 45
const stocks = []
const groupOf = {}

function build(group, symbol, o) {
  const prev = o.prev ?? r05(between(80, 600))
  const band = o.band ?? 20
  const ltps = o.pcts.map((p) => r05(prev * (1 + p / 100)))
  const prems = Array.isArray(o.prem) ? o.prem : ltps.map(() => o.prem)
  const history = HIST_MIN.map((m, i) => ({
    time: iso(m),
    percentChange: +((ltps[i] / prev - 1) * 100).toFixed(2),
    ltp: ltps[i],
    vwap: +(ltps[i] / (1 + prems[i] / 100)).toFixed(2),
    turnover: +o.turn[i].toFixed(2)
  }))
  const last = history[3]
  const upper = +(prev * (1 + band / 100)).toFixed(2)
  const lower = +(prev * (1 - band / 100)).toFixed(2)
  const outcomeRoll = rand()
  const stock = {
    symbol,
    series: o.series ?? 'EQ',
    isin: o.noIsin ? '' : `INE${symbol}01012`,
    ltp: last.ltp,
    open: r05(prev * (1 + o.gap / 100)),
    high: Math.max(...ltps),
    low: Math.min(...ltps),
    prevClose: prev,
    change: +(last.ltp - prev).toFixed(2),
    percentChange: last.percentChange,
    volume: Math.round(o.volume),
    turnover: last.turnover,
    vwap: last.vwap,
    marketCap: Math.round(o.mcapCr * 1e7),
    upperCircuit: upper,
    lowerCircuit: lower,
    priceBand: String(band),
    createdAt: history[0].time,
    modifiedAt: history[3].time,
    stale: !!o.stale,
    aiRecommended: !!o.ai,
    aiRecommendedAt: o.ai ? history[2].time : null,
    history
  }
  stock._outcome = outcomeRoll < 0.45 ? 'target' : outcomeRoll < 0.7 ? 'stop' : 'flat'
  stock._moveAt = 50 + Math.floor(rand() * 200)
  groupOf[symbol] = group
  stocks.push(stock)
}

const sym = (prefix, i) => `${prefix}${String(i + 1).padStart(2, '0')}`

// Profiles. Each one is shaped so that only its own strategy's rules accept it.
const profile = {
  // S1: AI pick, screener IMMINENT (15%+ gain with growing turnover), small cap, light volume
  s1: (i) => ({
    ai: true, gap: 9, volume: 50000, mcapCr: 60 + i * 3, prem: 0.5,
    pcts: [10 + rand() * 0.9, 12 + rand() * 0.6, 13.2 + rand() * 0.4, 15.2 + rand() * 0.9],
    turn: [100, 130, 170, 230].map((t) => t * (1 + i * 0.1))
  }),
  // S2: high 9-factor score (steady climb, accelerating turnover, 2-4% over VWAP), light volume so S3 stays under 70
  s2: (i) => {
    const j = rand()
    return {
      ai: false, gap: 1.2, volume: 80000, mcapCr: 800 + i * 200, prem: 3,
      pcts: [3 + j * 1.5, 6.5 + j, 9 + j, 10.5 + j * 1.5],
      turn: [50, 100, 150, 400].map((t) => t * (1 + i * 0.05))
    }
  },
  // S3: VWAP strength + heavy volume + tiny gap, huge cap and flat turnover so S2 stays under 60
  s3: (i) => ({
    ai: false, gap: 1.0, volume: 6e6 + i * 1e5, mcapCr: 30000 + i * 1000, prem: 3,
    pcts: [1.0, 1.2, 1.1, 1.3 + rand() * 0.2],
    turn: [200, 210, 220, 230]
  }),
  // S4: 5%+ gap, 500-4000 Cr, 10%+ on heavy turnover/mcap before 13:00; below VWAP so S2/S3 reject it
  s4: (i) => {
    const mcapCr = 800 + i * 250
    const j = rand()
    return {
      ai: false, gap: 7, volume: 80000, mcapCr, prem: -1,
      pcts: [6 + j, 10.5 + j * 0.5, 11.5 + j * 0.5, 11 + j * 0.5],
      turn: [0.3, 0.8, 1.3, 1.5].map((r) => mcapCr * r)
    }
  }
}

for (let i = 0; i < 10; i++) build('S1', sym('AIP', i), profile.s1(i))
for (let i = 0; i < 10; i++) build('S2', sym('MOM', i), profile.s2(i))
for (let i = 0; i < 10; i++) build('S3', sym('VWP', i), profile.s3(i))
for (let i = 0; i < 10; i++) build('S4', sym('GAP', i), profile.s4(i))

// 60 stocks nobody should buy.
for (let i = 0; i < 10; i++) build('BE series', sym('RST', i), { ...profile.s2(i), series: 'BE' })
for (let i = 0; i < 5; i++) build('no ISIN', sym('NOI', i), { ...profile.s3(i), noIsin: true })
for (let i = 0; i < 5; i++) build('stale', sym('STL', i), { ...profile.s3(i), stale: true })
for (let i = 0; i < 5; i++) {
  build('no room to target', sym('NUC', i), { ...profile.s3(i), pcts: [16, 17, 17.5, 18.5] })
}
for (let i = 0; i < 10; i++) build('AI pick below VWAP', sym('AVD', i), { ...profile.s1(i), prem: -1.5 })
for (let i = 0; i < 10; i++) {
  build('AI pick fading', sym('FAD', i), {
    ai: true, gap: 1, volume: 80000, mcapCr: 60000, prem: 0.3,
    pcts: [9.5, 9.2, 8.9, 8.6], turn: [100, 110, 120, 130]
  })
}
for (let i = 0; i < 15; i++) {
  build('dead', sym('DED', i), {
    ai: false, gap: 0.3, volume: 20000, mcapCr: 100 + i * 25, prem: -0.5,
    pcts: [0.4, 0.5, 0.6, 0.5], turn: [5, 6, 7, 8]
  })
}

// ---------- price quotes after the snapshot ----------
const bySym = Object.fromEntries(stocks.map((s) => [s.symbol, s]))
function priceAt(s, m) {
  const base = s.ltp
  if (m <= SNAP_MIN) return base
  if (s._outcome === 'target') return Math.min(s.upperCircuit, r05(base * (1 + 0.045 * smooth((m - s._moveAt) / 8))))
  if (s._outcome === 'stop') return r05(base * (1 - 0.07 * smooth((m - s._moveAt) / 8)))
  return r05(base * (1 + 0.006 * Math.sin(m / 25)))
}
const prices = { current: {} }
const net = { quotes: 0 }
globalThis.fetch = async (url) => {
  const u = String(url)
  const q = /symbol=([^&]+)/.exec(u)
  if (q && u.includes('GetQuoteApi')) {
    net.quotes++
    const px = prices.current[decodeURIComponent(q[1])]
    if (px == null) return { ok: false, status: 404, json: async () => ({}) }
    return { ok: true, status: 200, json: async () => ({ equityResponse: [{ tradeInfo: { lastPrice: px }, priceInfo: {}, metaData: {} }] }) }
  }
  if (u.includes('holiday-master')) return { ok: true, status: 200, json: async () => ({ CM: [] }) }
  throw new Error(`Blocked real network call in simulation: ${u}`)
}

// ---------- real app code ----------
const { runCycle, getTradeConfig } = await import('../services/tradeService.js')
const { writeSnapshot } = await import('../repositories/trendingRepository.js')
const { listTrades } = await import('../repositories/tradeRepository.js')
const { loadHolidays } = await import('../services/trendingService.js')
const { AUTO_TRADE } = await import('../config/index.js')
const { STRATEGIES } = await import('../../src/strategies/index.js')
const CFG = await getTradeConfig()
const ids = STRATEGIES.filter((s) => !s.pending).map((s) => s.id)
const tag = (id) => id.replace('strategy', 'S')

simNow = simAt(0)
await loadHolidays()

// Public snapshot rows carry no private fields.
const snapshotStocks = stocks.map(({ _outcome, _moveAt, ...row }) => row)

// ---------- who qualifies, by the real pick() rules ----------
const pickCtx = { day: DAY, buyStages: AUTO_TRADE.buyStages, scanTime: simAt(SNAP_MIN), targetPercent: CFG.targetPercent }
simNow = simAt(SNAP_MIN)
const qualified = {}
for (const s of STRATEGIES.filter((x) => !x.pending)) {
  qualified[s.id] = s.pick(snapshotStocks.map((x) => ({ ...x, history: x.history.map((h) => ({ ...h })) })), pickCtx)
}
console.log(`Scenario: ${stocks.length} stocks, snapshot at 10:00, limit ${CFG.maxPositions} trades/day per strategy, Rs ${CFG.capitalPerTrade}/trade.\n`)
console.log('=== Who qualifies (real pick() rules) ===')
const designed = { strategy1: 'S1', strategy2: 'S2', strategy3: 'S3', strategy4: 'S4' }
for (const id of ids) {
  const list = qualified[id]
  const own = list.filter((r) => groupOf[r.stock.symbol] === designed[id]).length
  const foreign = list.filter((r) => groupOf[r.stock.symbol] !== designed[id])
  console.log(`${tag(id)}: ${list.length} qualify (${own} designed for it${foreign.length ? `, ${foreign.length} from other groups: ${foreign.map((r) => `${r.stock.symbol}[${groupOf[r.stock.symbol]}]`).join(' ')}` : ''})`)
  if (VERBOSE) console.log('   ' + list.map((r) => `${r.stock.symbol}:${r.score}`).join(' '))
}
const qualifiedAny = new Set(ids.flatMap((id) => qualified[id].map((r) => r.stock.symbol)))
const strayQualified = [...qualifiedAny].filter((s) => !/^(AIP|MOM|VWP|GAP)/.test(s))
console.log(`Distinct stocks qualifying anywhere: ${qualifiedAny.size}; from the 60 "must ignore" stocks: ${strayQualified.length}${strayQualified.length ? ' -> ' + strayQualified.join(' ') : ''}`)

// ---------- run the day ----------
const events = []
const skips = {}
let lockSkips = 0
let cycles = 0
for (let m = SNAP_MIN; m <= 385; m++) {
  simNow = simAt(m)
  prices.current = Object.fromEntries(stocks.map((s) => [s.symbol, priceAt(s, Math.min(m, 375))]))
  if (m === SNAP_MIN) {
    await writeSnapshot('gainers', {
      type: 'gainers',
      dayStartedAt: iso(0),
      updatedAt: iso(m),
      aiRunAt: iso(m),
      timestamp: `${DAY} ${hhmm(simNow)}`,
      count: snapshotStocks.length,
      stocks: snapshotStocks
    })
  }
  // Three overlapping invocations, like two schedulers plus a manual run.
  const outs = await Promise.all([runCycle(), runCycle(), runCycle()])
  cycles += outs.length
  for (const out of outs) {
    if (out.skipped === 'previous run still active') lockSkips++
    for (const res of out.results || []) {
      const t = res.strategy ? tag(res.strategy) : '--'
      if (res.action === 'entered') events.push(`${hhmm(simNow)} [${t}] ENTER  ${res.symbol.padEnd(7)} ${res.qty} @ ${res.price}`)
      else if (res.action === 'exited') events.push(`${hhmm(simNow)} [${t}] EXIT   ${res.symbol.padEnd(7)} @ ${res.price}  ${res.reason}  pnl ${res.pnl >= 0 ? '+' : ''}${res.pnl}`)
      else if (res.action === 'skip') skips[`${t} ${res.reason}`] = (skips[`${t} ${res.reason}`] || 0) + 1
      else events.push(`${hhmm(simNow)} [${t}] ERROR  ${res.symbol || ''} ${res.error}`)
    }
  }
}

console.log('\n=== Timeline ===')
for (const e of events) console.log(e)

// ---------- results ----------
const trades = (await listTrades(100000)).sort((a, b) => a.seq - b.seq)
const stratOf = (t) => t.strategy || 'strategy1'
console.log('\n=== Results by strategy ===')
console.log('strategy  qualified  traded  closed  wins  P&L')
for (const id of ids) {
  const mine = trades.filter((t) => stratOf(t) === id && ['OPEN', 'PENDING', 'CLOSED'].includes(t.status))
  const closed = mine.filter((t) => t.status === 'CLOSED')
  const pnl = closed.reduce((s, t) => s + Number(t.pnl), 0)
  console.log(
    `${tag(id).padEnd(9)} ${String(qualified[id].length).padStart(9)}  ${String(mine.length).padStart(6)}  ${String(closed.length).padStart(6)}  ${String(closed.filter((t) => t.pnl > 0).length).padStart(4)}  ${(pnl >= 0 ? '+' : '') + pnl.toFixed(2)}`
  )
}
console.log(`\nSkipped entry attempts: ${JSON.stringify(skips)}`)
console.log(`runCycle calls: ${cycles}; rejected by the run lock: ${lockSkips}; price-quote requests: ${net.quotes}`)

// ---------- checks ----------
const failures = []
const check = (cond, msg) => {
  if (!cond) failures.push(msg)
}
const live = trades.filter((t) => ['OPEN', 'PENDING', 'CLOSED'].includes(t.status))
for (const id of ids) {
  const mine = live.filter((t) => stratOf(t) === id)
  check(mine.length <= CFG.maxPositions, `${tag(id)}: ${mine.length} trades exceeds the limit ${CFG.maxPositions}`)
  const want = Math.min(CFG.maxPositions, qualified[id].length)
  check(mine.length === want, `${tag(id)}: expected ${want} trades (limit or qualifying count), got ${mine.length}`)
  const bySymbol = new Set(mine.map((t) => t.symbol))
  check(bySymbol.size === mine.length, `${tag(id)}: a symbol was traded twice`)
  const top = new Set(qualified[id].slice(0, want).map((r) => r.stock.symbol))
  for (const t of mine) {
    check(qualified[id].some((r) => r.stock.symbol === t.symbol), `${tag(id)} ${t.symbol}: traded but did not qualify`)
    check(top.has(t.symbol), `${tag(id)} ${t.symbol}: not among the top ${want} by score`)
  }
}
for (const t of live) {
  const g = groupOf[t.symbol]
  check(['S1', 'S2', 'S3', 'S4'].includes(g), `${t.symbol}: traded a "must ignore" stock (${g})`)
  check(t.mode === 'paper', `${t.symbol}: mode ${t.mode}`)
  check(t.status === 'CLOSED', `${t.symbol}: ends the day as ${t.status}`)
  if (t.status === 'CLOSED') {
    const expected = Math.round((t.exit_price - t.entry_price) * t.qty * 100) / 100
    check(Math.abs(expected - Number(t.pnl)) < 0.011, `${t.symbol}: pnl ${t.pnl} does not match ${expected}`)
  }
}
check(lockSkips > 0, 'the run lock never rejected an overlapping call')
check(!events.some((e) => e.includes('ERROR')), 'a cycle reported an error')

console.log(failures.length ? `\nFAILED (${failures.length}):\n - ${failures.join('\n - ')}` : `\nAll checks passed (${live.length} trades examined).`)
process.exitCode = failures.length ? 1 : 0
