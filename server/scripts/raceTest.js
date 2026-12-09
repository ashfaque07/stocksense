// Concurrency check for the per-strategy daily trade limit, using the symbols and entry
// prices from the 2026-12-09 production burst (Strategies 2 and 3 went over the limit).
//
//   node server/scripts/raceTest.js [--limit=3] [--workers=4] [--rounds=5]
//
// Several overlapping "runs" call the real enter() for every signal at the same time, for all
// strategies at once. Passes when no strategy ends up with more than --limit trades.
//
// Safety: paper mode, local files only, all network calls blocked. server/data/trades.json is
// backed up and restored. Stop any local dev server first.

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
const LIMIT = Number(args.limit) || 3
const WORKERS = Number(args.workers) || 4
const ROUNDS = Number(args.rounds) || 5

for (const k of ['NETLIFY', 'LAMBDA_TASK_ROOT', 'AWS_LAMBDA_FUNCTION_NAME', 'AWS_EXECUTION_ENV']) {
  if (process.env[k]) {
    console.error('Refusing to run: serverless environment variables are set.')
    process.exit(2)
  }
}
for (const k of Object.keys(process.env)) if (k.startsWith('UPSTOX')) delete process.env[k]
process.env.AUTO_TRADE_MODE = 'paper'

const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'data')
const FILE = join(DATA_DIR, 'trades.json')
mkdirSync(DATA_DIR, { recursive: true })
const backupDir = mkdtempSync(join(tmpdir(), 'stocksense-race-'))
const hadFile = existsSync(FILE)
if (hadFile) copyFileSync(FILE, join(backupDir, 'trades.json'))
process.on('exit', () => {
  if (hadFile) copyFileSync(join(backupDir, 'trades.json'), FILE)
  else rmSync(FILE, { force: true })
  rmSync(backupDir, { recursive: true, force: true })
})
process.on('SIGINT', () => process.exit(130))

// symbol -> [isin, entry price] from the 2026-12-09 trades
const MARKET = {
  NIITLTD: ['INE161A01038', 76.06],
  NDL: ['INE875G01048', 2.75],
  SVPGLOB: ['INE308E01029', 3.57],
  NIITMTS: ['INE342G01023', 196.5],
  QUICKHEAL: ['INE306L01010', 206.25],
  SAMMAANCAP: ['INE148I01020', 128.13],
  FILATFASH: ['INE185E01021', 0.17],
  TRIDENT: ['INE064C01022', 26.18]
}
const bySymbol = Object.fromEntries(Object.entries(MARKET).map(([s, [isin, px]]) => [s, { symbol: s, isin, upperCircuit: null, px }]))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
globalThis.fetch = async (url) => {
  const u = String(url)
  const q = /symbol=([^&]+)/.exec(u)
  if (q && u.includes('GetQuoteApi')) {
    await sleep(Math.random() * 30) // jitter so runs interleave like real network calls
    const px = bySymbol[decodeURIComponent(q[1])]?.px
    return { ok: true, status: 200, json: async () => ({ equityResponse: [{ tradeInfo: { lastPrice: px }, priceInfo: {}, metaData: {} }] }) }
  }
  throw new Error(`Blocked real network call: ${u}`)
}

const { enter, getTradeConfig, setTradeConfig } = await import('../services/tradeService.js')
const { listTrades, countTradesForDate } = await import('../repositories/tradeRepository.js')
const { STRATEGIES } = await import('../../src/strategies/index.js')

const strategies = STRATEGIES.filter((s) => !s.pending)
const symbols = Object.keys(MARKET)
const signal = (symbol) => ({ stock: bySymbol[symbol], score: 70, tags: ['race test'] })

let failed = false
for (let round = 1; round <= ROUNDS; round++) {
  rmSync(FILE, { force: true })
  const date = `2026-12-${String(round).padStart(2, '0')}`
  await setTradeConfig({ maxPositions: LIMIT })
  const cfg = await getTradeConfig()

  const jobs = []
  for (let w = 0; w < WORKERS; w++) {
    for (const strategy of strategies) {
      jobs.push(
        (async () => {
          for (const sym of symbols) await enter(signal(sym), date, strategy, 'paper', cfg)
        })()
      )
    }
  }
  await Promise.all(jobs)

  const trades = (await listTrades(1000)).filter((t) => t.trade_date === date)
  const line = []
  for (const s of strategies) {
    const live = trades.filter((t) => t.strategy === s.id && t.status !== 'REJECTED').length
    const counted = await countTradesForDate(date, s.id)
    const bad = live > LIMIT
    if (bad) failed = true
    line.push(`${s.id}: ${live}${counted !== live ? ` (count ${counted})` : ''}${bad ? ' OVER' : ''}`)
  }
  console.log(`round ${round}  ${line.join('  ')}`)
}

console.log(failed ? `FAIL: a strategy exceeded ${LIMIT} trades` : `PASS: no strategy exceeded ${LIMIT} trades in ${ROUNDS} rounds`)
process.exit(failed ? 1 : 0)
