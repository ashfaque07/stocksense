// Application configuration and constants.

import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

// When bundled to CommonJS (e.g. Netlify Functions via esbuild) `import.meta.url`
// is undefined, so guard against it. `__dirname` is only needed for the local
// data-file path, which isn't used on serverless (we write to /tmp there).
const __dirname = import.meta.url ? dirname(fileURLToPath(import.meta.url)) : process.cwd()

export const PORT = process.env.PORT || 8787

// On serverless platforms (Netlify / AWS Lambda) the app filesystem is
// read-only except for /tmp, so persist there. We detect the serverless
// runtime via common env vars set by those platforms.
export const IS_SERVERLESS = Boolean(
  process.env.NETLIFY ||
    process.env.LAMBDA_TASK_ROOT ||
    process.env.AWS_LAMBDA_FUNCTION_NAME ||
    process.env.AWS_EXECUTION_ENV
)

// JSON file where the daily trending-stocks snapshot is persisted (per type).
export const TRENDING_FILE = IS_SERVERLESS
  ? '/tmp/trending.json'
  : join(__dirname, '..', 'data', 'trending.json')

// JSON file where the end-of-day top-gainers report is appended (one batch of
// TOP_GAINERS_REPORT_COUNT stocks per trading day).
export const REPORT_FILE = IS_SERVERLESS
  ? '/tmp/report.json'
  : join(__dirname, '..', 'data', 'report.json')
export const TOP_GAINERS_REPORT_COUNT = 3

// Thresholds used to turn a report stock's numbers into verdict statements
// (see services/verdictService.js). Market cap is in ₹ crore, turnover in
// ₹ lakh (as stored), volume in shares.
export const VERDICT_THRESHOLDS = {
  marketCapCr: { micro: 500, small: 5000, large: 20000 },
  turnoverLakh: { low: 1000, high: 10000, veryHigh: 50000 }, // ₹10 Cr / ₹100 Cr / ₹500 Cr
  volume: { low: 100000, high: 10000000 }, // 1 L / 1 Cr shares
  churnPercent: 5, // turnover as % of market cap
  nearCircuitPercent: 1, // LTP within this % of the circuit limit
  nearHighRangePercent: 10, // LTP within top X% of the day's range
  strongMovePercent: 10, // day change considered a strong rally
  gapPercent: 3 // open vs previous close
}

// Indian market (NSE) hours in IST used to gate the scheduled refresh.
export const IST_OFFSET_MIN = 5 * 60 + 30 // UTC+5:30
export const MARKET_OPEN_MIN = 9 * 60 + 15 // 09:15 IST — day start
export const TRENDING_START_MIN = 9 * 60 + 15 // 09:15 IST — trending refresh starts
export const MARKET_CLOSE_MIN = 15 * 60 + 30 // 15:30 IST

// NSE trading holidays (market fully closed) as IST YYYY-MM-DD strings.
// This is a STATIC FALLBACK only — at runtime the holiday list is fetched
// dynamically from the NSE holiday-master API (see holidayService.js) and
// cached. These dates are merged in so we never regress if the API is down.
// Weekends are handled separately.
export const NSE_HOLIDAYS = new Set([
  // 2026
  '2026-01-26', // Republic Day
  '2026-03-04', // Holi
  '2026-03-21', // Id-Ul-Fitr (Ramzan Id)
  '2026-03-31', // Ram Navami
  '2026-04-01', // Mahavir Jayanti
  '2026-04-03', // Good Friday
  '2026-04-14', // Dr. Baba Saheb Ambedkar Jayanti
  '2026-05-01', // Maharashtra Day
  '2026-05-28', // Bakri Id
  '2026-08-15', // Independence Day
  '2026-08-25', // Ganesh Chaturthi
  '2026-10-02', // Mahatma Gandhi Jayanti / Dussehra
  '2026-10-20', // Diwali (tentative)
  '2026-11-10', // Guru Nanak Jayanti
  '2026-12-25' // Christmas
])

// NSE (National Stock Exchange of India) site base URL. Shared by every
// service that calls an NSE endpoint (trending, results, holidays, etc.) so
// the host only needs to change in one place.
export const NSE_BASE = 'https://www.nseindia.com'

// NSE page/API sub-paths, centralised so routes only change in one place.
// `referer` paths are normal website pages (used for the cookie handshake);
// `api` paths are JSON endpoints. Placeholders are filled in by the services.
export const NSE_PATHS = {
  // Referer (website) pages.
  home: '/',
  topGainersLosers: '/market-data/top-gainers-losers',
  eventCalendarPage: '/companies-listing/corporate-filings-event-calendar',
  // JSON API endpoints.
  holidayMaster: '/api/holiday-master?type=trading',
  eventCalendar: '/api/event-calendar',
  liveAnalysisVariations: '/api/live-analysis-variations',
  resultsComparision: '/api/results-comparision',
  quote: '/api/NextApi/apiClient/GetQuoteApi',
  equityInfo: '/api/NextApi/apiClient/GetQuoteApi?functionName=getSymbolData&marketType=N&series=EQ&symbol=',
}

// Yahoo Finance fundamentals-timeseries API. Primary source for a listed
// company's recent quarterly results (NSE is only a fallback).
export const YAHOO_TIMESERIES_URL =
  'https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries'

// Yahoo Finance chart API (daily candles) used to compute technical indicators
// for the stock price forecast. Append `/{SYMBOL}.NS?range=1y&interval=1d`.
export const YAHOO_CHART_URL = 'https://query1.finance.yahoo.com/v8/finance/chart'

// InvestorGain report API.
// Path: /cloud/v2/report/data-read/{reportId}/{page}/{month}/{year}/{financialYear}/{sort}/{param}
export const API_HOST = 'https://webnodejs.investorgain.com'
export const REPORT_ID = 331

export const SITE_HOST = 'https://www.investorgain.com'
export const REPORT_REFERER = 'https://www.investorgain.com/report/ipo-gmp-live/331/'

// Live news enrichment for the trending best-pick analysis. Headlines are
// fetched from Google News RSS (no API key) and injected into the AI prompt so
// the model reasons over real, recent news instead of admitting it has none.
export const NEWS_RSS_HOST = 'https://news.google.com/rss/search'
// Max headlines kept per stock symbol (most-recent first). Kept low because the
// best-pick prompt sends headlines for every trending stock, so each extra item
// multiplies prompt tokens across the whole list.
export const NEWS_MAX_PER_SYMBOL = Number(process.env.NEWS_MAX_PER_SYMBOL) || 3
// Only consider headlines newer than this many hours (fresh catalysts).
export const NEWS_MAX_AGE_HOURS = Number(process.env.NEWS_MAX_AGE_HOURS) || 72
// Cache TTL for a symbol's fetched headlines (ms).
export const NEWS_CACHE_TTL_MS = Number(process.env.NEWS_CACHE_TTL_MS) || 15 * 60 * 1000
// Max symbols fetched concurrently to avoid hammering the RSS endpoint.
export const NEWS_FETCH_CONCURRENCY = Number(process.env.NEWS_FETCH_CONCURRENCY) || 4
// Per-request timeout for a single RSS fetch (ms).
export const NEWS_FETCH_TIMEOUT_MS = Number(process.env.NEWS_FETCH_TIMEOUT_MS) || 6000

// AI providers (OpenAI-compatible endpoints) used for real-time analysis.
// Each provider is enabled only when its API key env var is set; its selectable
// models come from the matching comma-separated *_MODELS env var. This lets the
// user switch between providers/models from the UI dropdown, so hitting one
// provider's daily limit (e.g. Gemini) can be worked around by picking another.
const splitModels = (value) =>
  String(value || '')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean)

const PROVIDER_DEFS = [
  {
    name: 'groq',
    apiKey: process.env.GROQ_API_KEY || '',
    baseUrl: process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1',
    models: splitModels(process.env.GROQ_MODELS)
  },
  {
    name: 'gemini',
    apiKey: process.env.GEMINI_API_KEY || '',
    baseUrl: process.env.GEMINI_BASE_URL ||
      'https://generativelanguage.googleapis.com/v1beta/openai',
    models: splitModels(process.env.GEMINI_MODELS)
  },
  {
    name: 'openai',
    apiKey: process.env.OPENAI_API_KEY || '',
    baseUrl: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
    models: splitModels(process.env.OPENAI_MODELS)
  },
  {
    name: 'nvidia',
    apiKey: process.env.NVIDIA_API_KEY || '',
    baseUrl: process.env.NVIDIA_BASE_URL || 'https://integrate.api.nvidia.com/v1',
    models: splitModels(process.env.NVIDIA_MODELS)
  },
  // Generic OpenAI-compatible provider configured via the legacy AI_* vars.
  {
    name: 'custom',
    apiKey: process.env.AI_API_KEY || '',
    baseUrl: process.env.AI_BASE_URL ||
      'https://generativelanguage.googleapis.com/v1beta/openai',
    models: splitModels(process.env.AI_MODELS || process.env.AI_MODEL)
  }
]

// Only providers with an API key AND at least one model are active.
export const AI_PROVIDERS = PROVIDER_DEFS.filter(
  (p) => p.apiKey && p.models.length
).map((p) => ({ ...p, baseUrl: p.baseUrl.replace(/\/+$/, '') }))

// Flat, ordered list of every selectable model with its provider config.
export const AI_MODELS = AI_PROVIDERS.flatMap((p) =>
  p.models.map((model) => ({
    model,
    provider: p.name,
    apiKey: p.apiKey,
    baseUrl: p.baseUrl
  }))
)

// Plain model-name list (for the UI dropdown) and the default selection.
export const AI_MODEL_NAMES = AI_MODELS.map((m) => m.model)
export const DEFAULT_MODEL = AI_MODEL_NAMES[0] || ''

// Resolve the provider config for a given model name (null if unknown).
export function getModelConfig(model) {
  return AI_MODELS.find((m) => m.model === model) || null
}

// Ordered list of model configs to try for a request. The selected model is
// tried first; if it fails (rate-limit / overload / error) the remaining
// configured models are tried as fallbacks. When nothing is selected (e.g.
// background tasks like the trending best-pick recommendation), every
// configured model is tried in order. Either way `streamCompletion` surfaces
// the primary (selected) model's error so the message matches the user's choice.
export function getModelFallbacks(selected) {
  const chosen = getModelConfig(selected)
  if (!chosen) return AI_MODELS
  return [chosen, ...AI_MODELS.filter((m) => m.model !== chosen.model)]
}

// Maps InvestorGain status codes to human-readable labels.
export const STATUS_MAP = {
  U: 'Upcoming',
  O: 'Open',
  CT: 'Closing Today',
  C: 'Closed',
  LP: 'Listed',
  LN: 'Listed'
}

// ---------------------------------------------------------------------------
// Auto trading (Upstox via VM relay). Defaults to PAPER mode: no broker call
// is made unless AUTO_TRADE_MODE=live. Scheduled runs also require
// AUTO_TRADE_ENABLED=true.
// ---------------------------------------------------------------------------
const envNum = (name, fallback) => {
  const n = Number(process.env[name])
  return Number.isFinite(n) && process.env[name] !== '' && process.env[name] !== undefined ? n : fallback
}

// Telegram alerts for entered trades (bot token and channel id come from the environment).
export const TELEGRAM = {
  botToken: process.env.TELEGRAM_BOT_TOKEN || '',
  chatId: process.env.STOCKSENSE_CHANNEL_ID || '',
  logChatId: process.env.STOCKSENSE_LOG_CHANNEL_ID || ''
}

export const AUTO_TRADE = {
  enabled: process.env.AUTO_TRADE_ENABLED === 'true',
  live: process.env.AUTO_TRADE_MODE === 'live',
  capitalPerTrade: envNum('AUTO_TRADE_CAPITAL', 1000), // INR per trade
  minPrice: 10, // INR; stocks priced below this are skipped
  maxPositions: envNum('AUTO_TRADE_MAX_POSITIONS', 3),
  stopLossPercent: envNum('AUTO_TRADE_SL_PERCENT', 5),
  targetPercent: envNum('AUTO_TRADE_TARGET_PERCENT', 3),
  squareOffMin: 15 * 60 + 15, // 15:15 IST, no new entries, exit everything
  entryStartMin: 9 * 60 + 30, // wait for the opening volatility to settle
  // Live buys are sized so the margin Upstox blocks equals capitalPerTrade, which buys more shares
  // on stocks with intraday leverage. This caps the position at capitalPerTrade x maxLeverage.
  maxLeverage: 5,
  // Intraday screener stages treated as an AI "BUY" verdict.
  buyStages: (process.env.AUTO_TRADE_STAGES || 'IMMINENT,COILING').split(',').map((s) => s.trim().toUpperCase()),
  relayUrl: process.env.VM_RELAY_URL || '',
  relaySecret: process.env.VM_RELAY_SECRET || '',
  adminKey: process.env.TRADE_ADMIN_KEY || '',
  // Daily token refresh via Upstox's TOTP login (needs TOTP enabled on the account).
  upstoxApiKey: process.env.UPSTOX_API_KEY || '',
  upstoxPin: process.env.UPSTOX_PIN || '',
  upstoxTotpSecret: process.env.UPSTOX_TOTP_SECRET || ''
}
