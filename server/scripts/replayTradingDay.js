// Replays a RECORDED trading day through the real auto-trader, minute by minute from 09:15 IST,
// to see when each strategy would have picked a stock.
//
//   node server/scripts/replayTradingDay.js --file=C:\path\30-11-2026.json
//   node server/scripts/replayTradingDay.js --file=... --date=2026-11-27 --pace=50
//   node server/scripts/replayTradingDay.js --file=... --summary   (only entries, exits, totals, checks)
//   node server/scripts/replayTradingDay.js --file=... --only=1,2,3   (leave the other strategies out)
//
// Input: the Report JSON export (an array of stock records) or a trending snapshot ({ stocks: [...] }),
// each stock with a `history` of
// { time, percentChange, ltp, vwap, turnover } snapshots. Options: --date (default: the latest
// date in the file), --pace=MS (delay per simulated minute, default 0 = instant; --pace=1000 runs
// one simulated minute per real second), --lag=MIN (production writes each refresh's snapshot only
// after the slow AI call, so cycles see a refresh a few minutes after its timestamp; default 0).
//
// What is real: runCycle(), the strategies, the trade repository, entry window, per-strategy
// limits, stop/target/square-off, and the recorded ltp / vwap / turnover / AI-pick times.
// What is rebuilt: the snapshot at each moment (history up to that time, running high/low, and
// cumulative volume = turnover / vwap). What is missing: any stock that was not in the file.
//
// Safety: forces paper mode, blocks all network calls, and backs up and restores the local files
// in server/data. Stop any local dev server first, because it reads those same files.

import { readFileSync, mkdirSync, mkdtempSync, copyFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

// ---------- options ----------
const args = Object.fromEntries(
  process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
    const i = a.indexOf('=')
    return i < 0 ? [a.slice(2), 'true'] : [a.slice(2, i), a.slice(i + 1)]
  })
)
if (!args.file) {
  console.error('Usage: node server/scripts/replayTradingDay.js --file=<day JSON> [--date=YYYY-MM-DD] [--pace=MS]')
  process.exit(2)
}
const PACE = Number(args.pace) || 0
const LAG_MS = (Number(args.lag) || 0) * 60000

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
const backupDir = mkdtempSync(join(tmpdir(), 'stocksense-replay-'))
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

// ---------- load the recorded day ----------
const raw = JSON.parse(readFileSync(args.file, 'utf8').replace(/^\uFEFF/, ''))
// Accepts the Report export (an array of records with a `date`) or a trending snapshot
// ({ stocks: [...] } as served by /api/trending); a snapshot row has no `date`, so it is
// taken from the stock's first history time (IST).
const istDay = (iso) => new Date(Date.parse(iso) + 5.5 * 3600e3).toISOString().slice(0, 10)
const all = Array.isArray(raw)
  ? raw
  : Array.isArray(raw?.stocks)
    ? raw.stocks.map((r) => ({ ...r, date: r.date || istDay(r.history?.[0]?.time || r.createdAt) }))
    : null
if (!all) {
  console.error('Expected the file to contain an array of stock records or a trending snapshot with a `stocks` array.')
  process.exit(2)
}
const RealDate = Date
const day = args.date || all.map((r) => r.date).sort().pop()
const recs = all.filter((r) => r.date === day)
if (!recs.length) {
  console.error(`No records for ${day}. Dates in file: ${[...new Set(all.map((r) => r.date))].join(', ')}`)
  process.exit(2)
}

const stocks = recs.map((r) => ({
  symbol: r.symbol,
  series: r.series,
  isin: r.isin ?? null,
  open: r.open,
  prevClose: r.prevClose,
  marketCap: r.marketCap ?? null,
  upperCircuit: r.upperCircuit ?? null,
  lowerCircuit: r.lowerCircuit ?? null,
  priceBand: r.priceBand ?? null,
  aiAt: r.aiRecommended && r.aiRecommendedAt ? RealDate.parse(r.aiRecommendedAt) : null,
  history: (r.history || []).map((h) => ({ ...h, t: RealDate.parse(h.time) })).sort((a, b) => a.t - b.t),
  applied: 0
})).filter((s) => s.history.length)

// ---------- fake clock ----------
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

// 09:15 IST is 03:45 UTC. Minute m of the session = 09:15 + m minutes (m = 375 is 15:30).
const SESSION_START = RealDate.parse(`${day}T03:45:00Z`)
const simAt = (m) => SESSION_START + m * 60000
const hhmm = (ms) => new RealDate(ms + 5.5 * 3600e3).toISOString().slice(11, 16)
const tag = (id) => id.replace('strategy', 'S')

// ---------- fake network: quotes come from the recorded ltp ----------
const prices = {}
const net = { quotes: 0 }
globalThis.fetch = async (url) => {
  const u = String(url)
  const q = /symbol=([^&]+)/.exec(u)
  if (q && u.includes('GetQuoteApi')) {
    net.quotes++
    const px = prices[decodeURIComponent(q[1])]
    if (px == null) return { ok: false, status: 404, json: async () => ({}) }
    return { ok: true, status: 200, json: async () => ({ equityResponse: [{ tradeInfo: { lastPrice: px }, priceInfo: {}, metaData: {} }] }) }
  }
  if (u.includes('holiday-master')) return { ok: true, status: 200, json: async () => ({ CM: [] }) }
  throw new Error(`Blocked real network call in replay: ${u}`)
}

// ---------- real app code (imported after the environment is set up) ----------
const { runCycle } = await import('../services/tradeService.js')
const { writeSnapshot } = await import('../repositories/trendingRepository.js')
const { listTrades } = await import('../repositories/tradeRepository.js')
const { isTradingDay, loadHolidays } = await import('../services/trendingService.js')
const { AUTO_TRADE } = await import('../config/index.js')
const { STRATEGIES } = await import('../../src/strategies/index.js')
const { setStrategyMode } = await import('../services/tradeService.js')
// --only=1,2,3 replays just those strategies; the others are switched off for this run
// (the setting lives in trades.json, which is restored on exit).
const ONLY = args.only ? new Set(args.only.split(',').map((n) => `strategy${n.trim()}`)) : null
if (ONLY) {
  for (const s of STRATEGIES) if (!s.pending) await setStrategyMode(s.id, ONLY.has(s.id) ? 'paper' : 'off')
}
const { isTradable } = await import('../../src/strategies/common.js')
const { analyzeStore, mergeData } = await import('../../src/utils/intradayScreener.js')
const s2 = await import('../../src/strategies/strategy_2.js')
const s3 = await import('../../src/strategies/strategy_3.js')

simNow = simAt(0)
await loadHolidays()
if (!isTradingDay(new RealDate(simNow))) {
  console.error(`${day} is not an NSE trading day, so the engine would skip every cycle. Pick another --date.`)
  process.exit(2)
}

// ---------- rebuild the snapshot as it looked at a moment in time ----------
const countAt = (s, now) => {
  let n = 0
  while (n < s.history.length && s.history[n].t <= now) n++
  return n
}
const dayStartedAt = new RealDate(Math.min(...stocks.map((s) => s.history[0].t))).toISOString()

// A refresh stamps every stock it returns with one shared time. A stock whose last history point is
// older than the latest refresh was missing from that refresh, so production flags it `stale` and no
// strategy may buy it. Times shared by fewer than two stocks are not treated as refreshes.
const timeCount = new Map()
for (const s of stocks) for (const h of s.history) timeCount.set(h.t, (timeCount.get(h.t) || 0) + 1)
const refreshTimes = [...timeCount].filter(([, c]) => c >= 2).map(([t]) => t).sort((a, b) => a - b)
const latestRefresh = (now) => {
  let latest = null
  for (const t of refreshTimes) {
    if (t > now) break
    latest = t
  }
  return latest
}

function rowFor(s, n, now, latest) {
  const hist = s.history.slice(0, n)
  const last = hist[n - 1]
  let hi = s.open
  let lo = s.open
  for (const h of hist) {
    if (h.ltp > hi) hi = h.ltp
    if (h.ltp < lo) lo = h.ltp
  }
  const flagged = s.aiAt != null && s.aiAt <= now
  return {
    symbol: s.symbol,
    series: s.series,
    isin: s.isin,
    ltp: last.ltp,
    open: s.open,
    high: hi,
    low: lo,
    prevClose: s.prevClose,
    change: +(last.ltp - s.prevClose).toFixed(2),
    percentChange: last.percentChange,
    // cumulative shares = turnover (Rs lakh) / vwap; matches the day's recorded volume within rounding
    volume: last.vwap ? Math.round((last.turnover * 1e5) / last.vwap) : null,
    turnover: last.turnover,
    lowerCircuit: s.lowerCircuit,
    upperCircuit: s.upperCircuit,
    priceBand: s.priceBand,
    vwap: last.vwap,
    marketCap: s.marketCap,
    createdAt: hist[0].time,
    modifiedAt: last.time,
    stale: latest != null && last.t < latest,
    aiRecommended: flagged,
    aiRecommendedAt: flagged ? new RealDate(s.aiAt).toISOString() : null,
    history: hist.map(({ t, ...h }) => h)
  }
}

// ---------- bookkeeping ----------
const active = STRATEGIES.filter((s) => !s.pending && (!ONLY || ONLY.has(s.id)))
const candidate = Object.fromEntries(active.map((s) => [s.id, new Map()]))
const spans = [] // when each strategy listed a stock as a pick: { id, sym, from, to, score, stage }
const stageLog = {} // symbol -> [{ t, stage }]
const best = {} // `${strategy}|${symbol}` -> { score, t }
const skips = {} // `${tag} ${symbol} ${reason}` -> { first, last, n }
const errors = []
const entries = []
const exits = []
let lastRows = []

const log = (t, text) => {
  if (args.summary && !/ENTER|EXIT|entry window/.test(text)) return
  console.log(`${hhmm(t)}  ${text}`)
}
const noteBest = (key, score, t) => {
  if (!best[key] || score > best[key].score) best[key] = { score, t }
}

function evaluate(rows, now) {
  const ctx = { day, buyStages: AUTO_TRADE.buyStages, scanTime: now, targetPercent: AUTO_TRADE.targetPercent }
  for (const st of active) {
    const picks = st.pick(rows, ctx)
    const cur = new Map(picks.map((p) => [p.stock.symbol, p]))
    const prev = candidate[st.id]
    for (const [sym, p] of cur) {
      if (prev.has(sym)) continue
      spans.push({ id: st.id, sym, from: now, to: null, score: p.score, stage: p.stage })
      const why = p.stage ? `stage ${p.stage}, score ${p.score}` : `score ${p.score}`
      log(now, `[${tag(st.id)}] QUALIFIES   ${sym.padEnd(11)} ${why}`)
    }
    for (const sym of prev.keys()) {
      if (cur.has(sym)) continue
      const sp = spans.find((x) => x.id === st.id && x.sym === sym && x.to == null)
      if (sp) sp.to = now
      log(now, `[${tag(st.id)}] NO LONGER    ${sym}`)
    }
    candidate[st.id] = cur
  }
  for (const row of rows) {
    if (!isTradable(row, AUTO_TRADE.targetPercent)) continue
    noteBest(`strategy2|${row.symbol}`, s2.score(row, { scanTime: now }).score, now)
    noteBest(`strategy3|${row.symbol}`, s3.score(row).score, now)
    const r = analyzeStore(mergeData({}, [{ ...row, date: day }]).store, 60, 1e5)[0]
    if (r) {
      const log2 = (stageLog[row.symbol] ||= [])
      if (!log2.length || log2[log2.length - 1].stage !== r.stage) log2.push({ t: now, stage: r.stage })
    }
  }
}

// ---------- the replay ----------
console.log(`Replaying ${day} from 09:15 IST with ${stocks.length} recorded stock(s): ${stocks.map((s) => s.symbol).join(', ')}`)
console.log(`Config: capital Rs ${AUTO_TRADE.capitalPerTrade}/trade, max ${AUTO_TRADE.maxPositions} trades/day per strategy, SL ${AUTO_TRADE.stopLossPercent}%, target ${AUTO_TRADE.targetPercent}%, entries from ${hhmm(simAt(15))} to ${hhmm(simAt(375) - 15 * 60000 + 0)}, paper mode.\n`)

for (let m = 0; m <= 385; m++) {
  simNow = simAt(m) + 10000 // a few seconds into each minute, after the minute's refresh
  if (m === 15) log(simNow, '--- entry window opens (09:30) ---')

  // What production's cycle can read: refreshes written up to LAG_MS ago.
  const seen = simNow - LAG_MS
  if (stocks.some((s) => countAt(s, seen) !== s.applied)) {
    const rows = []
    const latest = latestRefresh(seen)
    for (const s of stocks) {
      const n = countAt(s, seen)
      s.applied = n
      if (n > 0) rows.push(rowFor(s, n, seen, latest))
    }
    rows.sort((a, b) => b.percentChange - a.percentChange)
    lastRows = rows
    await writeSnapshot('gainers', {
      type: 'gainers',
      dayStartedAt,
      updatedAt: new RealDate(simNow).toISOString(),
      aiRunAt: new RealDate(simNow).toISOString(),
      timestamp: `${day} ${hhmm(simNow)}`,
      count: rows.length,
      stocks: rows
    })
    for (const row of rows) prices[row.symbol] = row.ltp
    evaluate(rows, simNow)
  }

  let out
  try {
    out = await runCycle()
  } catch (err) {
    errors.push(`${hhmm(simNow)} ${err.message}`)
    continue
  }
  for (const res of out.results || []) {
    const st = res.strategy ? tag(res.strategy) : '--'
    if (res.action === 'entered') {
      entries.push({ t: simNow, strategy: res.strategy, symbol: res.symbol, price: res.price, qty: res.qty })
      log(simNow, `[${st}] ENTER        ${res.symbol.padEnd(11)} ${res.qty} @ ${res.price}`)
    } else if (res.action === 'exited') {
      exits.push({ t: simNow, symbol: res.symbol, price: res.price, reason: res.reason, pnl: res.pnl })
      log(simNow, `      EXIT         ${res.symbol.padEnd(11)} @ ${res.price}  ${res.reason}  pnl ${res.pnl >= 0 ? '+' : ''}${res.pnl}`)
    } else if (res.action === 'skip') {
      const key = `${st} ${res.symbol} ${String(res.reason).replace(/price [\d.]+ above capital/, 'price above capital')}`
      const e = (skips[key] ||= { first: simNow, last: simNow, n: 0 })
      e.last = simNow
      e.n++
    } else {
      errors.push(`${hhmm(simNow)} [${st}] ${res.symbol || ''} ${res.error}`)
    }
  }
  if (PACE) await new Promise((resolve) => setTimeout(resolve, PACE))
}
for (const sp of spans) if (sp.to == null) sp.to = simAt(375)

// ---------- results ----------
const trades = (await listTrades(1000)).sort((a, b) => a.seq - b.seq)
const stratOf = (t) => t.strategy || 'strategy1'
const fmtPnl = (v) => (v == null ? '-' : `${v >= 0 ? '+' : ''}${v}`)

console.log('\n=== When each strategy picked and traded ===')
for (const st of active) {
  const mine = trades.filter((t) => stratOf(t) === st.id)
  console.log(`\n${tag(st.id)} ${st.name} (${st.tagline})`)
  if (!mine.length) console.log('  no trades')
  for (const t of mine) {
    const sp = spans.find((x) => x.id === st.id && x.sym === t.symbol)
    console.log(
      `  ${t.symbol.padEnd(11)} qualified ${sp ? hhmm(sp.from) : '--'}  bought ${hhmm(RealDate.parse(t.entry_time))} @ ${t.entry_price} x${t.qty}` +
        `  ${t.exit_time ? `sold ${hhmm(RealDate.parse(t.exit_time))} @ ${t.exit_price} ${t.exit_reason}  pnl ${fmtPnl(t.pnl)}` : `still ${t.status}`}` +
        `  (${sp?.stage ? `stage ${sp.stage}, ` : ''}score ${t.signal?.score ?? '-'})`
    )
  }
  const closed = mine.filter((t) => t.status === 'CLOSED')
  if (closed.length) console.log(`  total ${fmtPnl(+closed.reduce((s, t) => s + Number(t.pnl), 0).toFixed(2))} over ${closed.length} trade(s)`)
}

if (!args.summary) console.log('\n=== Why a stock was not picked ===')
for (const s of args.summary ? [] : stocks) {
  const row = lastRows.find((r) => r.symbol === s.symbol)
  const uc = s.upperCircuit != null ? s.history.find((h) => h.ltp >= s.upperCircuit - 1e-9) : null
  console.log(
    `\n${s.symbol} (${s.series}${s.isin ? '' : ', no ISIN'}): in the list from ${hhmm(s.history[0].t)}` +
      `${s.aiAt != null ? `, AI-flagged ${hhmm(s.aiAt)}` : ', never AI-flagged'}` +
      `${uc ? `, first at upper circuit ${hhmm(uc.t)}` : ''}`
  )
  if (!isTradable({ ...row, stale: false }, AUTO_TRADE.targetPercent)) {
    console.log('  not tradable by any strategy (needs EQ series and an ISIN)')
    continue
  }
  const stages = stageLog[s.symbol] || []
  const shown = stages.slice(0, 12).map((x) => `${hhmm(x.t)} ${x.stage}`).join(' > ')
  console.log(`  S1 screener stage: ${shown}${stages.length > 12 ? ` > ... (+${stages.length - 12} more)` : ''}`)
  const b2 = best[`strategy2|${s.symbol}`]
  const b3 = best[`strategy3|${s.symbol}`]
  console.log(`  S2 best score ${b2?.score ?? '-'} at ${b2 ? hhmm(b2.t) : '--'} (cutoff ${s2.MIN_SCORE})   S3 best score ${b3?.score ?? '-'} at ${b3 ? hhmm(b3.t) : '--'} (cutoff ${s3.MIN_SCORE})`)
  for (const [key, e] of Object.entries(skips)) {
    if (key.includes(` ${s.symbol} `)) console.log(`  skipped: ${key}  x${e.n} (${hhmm(e.first)} to ${hhmm(e.last)})`)
  }
}

console.log(`\nQuote requests: ${net.quotes}.`)
if (errors.length) {
  console.log(`Errors (${errors.length}):`)
  for (const e of errors.slice(0, 10)) console.log('  - ' + e)
}

// ---------- checks ----------
const failures = []
for (const t of trades) {
  const label = `${stratOf(t)} ${t.symbol}`
  if (t.mode !== 'paper') failures.push(`${label}: mode ${t.mode}`)
  if (!['CLOSED', 'REJECTED'].includes(t.status)) failures.push(`${label}: ends as ${t.status}`)
  const inMin = (RealDate.parse(t.entry_time) + 5.5 * 3600e3) % 86400000 / 60000
  if (inMin < AUTO_TRADE.entryStartMin) failures.push(`${label}: entered before the entry window`)
  const s = stocks.find((x) => x.symbol === t.symbol)
  if (s && !(s.series === 'EQ' && s.isin)) failures.push(`${label}: traded a non-tradable stock`)
  if (t.status === 'CLOSED' && Math.abs(Math.round((t.exit_price - t.entry_price) * t.qty * 100) / 100 - Number(t.pnl)) > 0.011) {
    failures.push(`${label}: pnl does not match prices`)
  }
}
console.log(failures.length ? `\nCHECKS FAILED (${failures.length}):\n  - ${failures.join('\n  - ')}` : `\nAll checks passed (${trades.length} trade(s) examined).`)
if (failures.length) process.exitCode = 1
