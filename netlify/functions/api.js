// Native Netlify Function serving the IPO API.
// Routes: GET /api/ipos, POST /api/analyze
// Calls the shared service layer directly (no serverless-http wrapper), which
// is more reliable and easier to debug on Netlify.

import { connectLambda } from '@netlify/blobs'
import { getIpos } from '../../server/services/ipoService.js'
import { isAiConfigured, streamAnalysis } from '../../server/services/analysisService.js'
import { streamStockAnalysis } from '../../server/services/stockAnalysisService.js'
import { streamStockForecast } from '../../server/services/stockForecastService.js'
import { streamSectorRotation } from '../../server/services/sectorRotationService.js'
import { streamTrendingAnalysis } from '../../server/services/trendingAnalysisService.js'
import { getUpcomingResults } from '../../server/services/resultsService.js'
import { getReport, getLatestGainers } from '../../server/services/reportService.js'
import { getResultsDetail } from '../../server/services/resultsDetailService.js'
import { streamResultsAnalysis } from '../../server/services/resultsAnalysisService.js'
import {
  readTrending,
  refreshTrending,
  loadHolidays,
  isMarketOpen
} from '../../server/services/trendingService.js'
import { AI_MODEL_NAMES, DEFAULT_MODEL } from '../../server/config/index.js'
import { handleTradeRequest } from '../../server/controllers/tradeController.js'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-admin-key'
}

export const handler = async (event) => {
  // Legacy (v1) Netlify Functions don't auto-configure Netlify Blobs; wire the
  // request context in so getStore() works.
  connectLambda(event)

  const method = event.httpMethod
  const path = event.path || ''

  if (method === 'OPTIONS') {
    return { statusCode: 204, headers: CORS, body: '' }
  }

  try {
    const tradeKind = path.includes('/trade-run')
      ? 'run'
      : path.includes('/trade-token')
        ? 'token'
        : path.includes('/trade-mode')
          ? 'mode'
          : path.includes('/trade-alerts')
            ? 'alerts'
            : path.includes('/trade-config')
            ? 'config'
            : path.includes('/trade-credentials')
              ? 'credentials'
              : path.includes('/trades')
                ? 'status'
                : null
    if (tradeKind) {
      let tradeBody = {}
      try {
        tradeBody = event.body ? JSON.parse(event.body) : {}
      } catch {
        return {
          statusCode: 400,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'Invalid JSON body.' })
        }
      }
      const out = await handleTradeRequest(tradeKind, {
        method,
        adminKey: event.headers?.['x-admin-key'],
        body: tradeBody
      })
      return {
        statusCode: out.status,
        headers: { ...CORS, 'Content-Type': 'application/json' },
        body: JSON.stringify(out.body)
      }
    }

    if (path.includes('/models')) {
      return {
        statusCode: 200,
        headers: { ...CORS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ models: AI_MODEL_NAMES, default: DEFAULT_MODEL })
      }
    }

    if (path.includes('/ipos')) {
      const data = await getIpos()
      return {
        statusCode: 200,
        headers: { ...CORS, 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      }
    }

    if (path.includes('/report')) {
      try {
        return {
          statusCode: 200,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify(
            event.queryStringParameters?.today === '1' ? await getLatestGainers() : await getReport()
          )
        }
      } catch (err) {
        return {
          statusCode: 502,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            source: 'error',
            count: 0,
            records: [],
            error: `Could not load report: ${err.message}`
          })
        }
      }
    }

    if (path.includes('/analyze-trending')) {
      if (method !== 'POST') {
        return { statusCode: 405, headers: CORS, body: 'Method not allowed' }
      }
      if (!isAiConfigured()) {
        return {
          statusCode: 503,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'AI provider not configured. Set AI_API_KEY.' })
        }
      }

      let payload
      try {
        payload = JSON.parse(event.body || '{}')
      } catch {
        return {
          statusCode: 400,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'Invalid JSON body.' })
        }
      }
      const trendType = payload?.type === 'losers' ? 'losers' : 'gainers'
      const trendStocks = Array.isArray(payload?.stocks) ? payload.stocks : []
      if (!trendStocks.length) {
        return {
          statusCode: 400,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'Missing trending stocks list.' })
        }
      }

      let trendingText = ''
      try {
        for await (const token of streamTrendingAnalysis(trendType, trendStocks, payload?.model)) {
          trendingText += token
        }
      } catch (err) {
        return {
          statusCode: 502,
          headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' },
          body: `${trendingText}\n\n[Analysis failed: ${err.message}]`
        }
      }
      return {
        statusCode: 200,
        headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' },
        body: trendingText
      }
    }

    if (path.includes('/trending-refresh')) {
      try {
        await loadHolidays()
        const marketOpen = isMarketOpen()
        const results = []
        for (const type of ['gainers', 'losers']) {
          try {
            const snap = await refreshTrending(type)
            results.push({
              type,
              count: snap.count,
              dayStartedAt: snap.dayStartedAt,
              updatedAt: snap.updatedAt
            })
          } catch (err) {
            results.push({ type, error: err.message })
          }
        }
        return {
          statusCode: 200,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ marketOpen, results })
        }
      } catch (err) {
        return {
          statusCode: 502,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: err.message })
        }
      }
    }

    if (path.includes('/trending')) {
      const type = event.queryStringParameters?.type || 'gainers'
      const force = event.queryStringParameters?.refresh === '1'
      try {
        const data = force ? await refreshTrending(type) : await readTrending(type)
        return {
          statusCode: 200,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
        }
      } catch (err) {
        return {
          statusCode: 502,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            source: 'error',
            type,
            count: 0,
            stocks: [],
            error: `Could not fetch trending stocks from NSE: ${err.message}`
          })
        }
      }
    }

    if (path.includes('/analyze-results')) {
      if (method !== 'POST') {
        return { statusCode: 405, headers: CORS, body: 'Method not allowed' }
      }
      if (!isAiConfigured()) {
        return {
          statusCode: 503,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'AI provider not configured. Set AI_API_KEY.' })
        }
      }

      let resultsPayload
      try {
        resultsPayload = JSON.parse(event.body || '{}')
      } catch {
        return {
          statusCode: 400,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'Invalid JSON body.' })
        }
      }
      if (!resultsPayload?.symbol?.trim()) {
        return {
          statusCode: 400,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'Missing stock symbol.' })
        }
      }

      let resultsText = ''
      try {
        for await (const token of streamResultsAnalysis(resultsPayload, resultsPayload?.model)) {
          resultsText += token
        }
      } catch (err) {
        return {
          statusCode: 502,
          headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' },
          body: `${resultsText}\n\n[Analysis failed: ${err.message}]`
        }
      }
      return {
        statusCode: 200,
        headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' },
        body: resultsText
      }
    }

    if (path.includes('/results-detail')) {
      const symbol = event.queryStringParameters?.symbol
      if (!symbol?.trim()) {
        return {
          statusCode: 400,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ source: 'error', quarters: [], error: 'Missing stock symbol.' })
        }
      }
      try {
        const data = await getResultsDetail(symbol)
        return {
          statusCode: 200,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
        }
      } catch (err) {
        return {
          statusCode: 502,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            source: 'error',
            quarters: [],
            error: `Could not fetch quarterly results from NSE: ${err.message}`
          })
        }
      }
    }

    if (path.includes('/results')) {
      try {
        const data = await getUpcomingResults()
        return {
          statusCode: 200,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
        }
      } catch (err) {
        return {
          statusCode: 502,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            source: 'error',
            count: 0,
            results: [],
            error: `Could not fetch upcoming results from NSE: ${err.message}`
          })
        }
      }
    }

    if (path.includes('/analyze-stock')) {
      if (method !== 'POST') {
        return { statusCode: 405, headers: CORS, body: 'Method not allowed' }
      }
      if (!isAiConfigured()) {
        return {
          statusCode: 503,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'AI provider not configured. Set AI_API_KEY.' })
        }
      }

      let query
      let stockModel
      try {
        const parsed = JSON.parse(event.body || '{}')
        query = parsed?.query?.trim()
        stockModel = parsed?.model
      } catch {
        return {
          statusCode: 400,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'Invalid JSON body.' })
        }
      }
      if (!query) {
        return {
          statusCode: 400,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'Missing stock name or ticker.' })
        }
      }

      let stockText = ''
      try {
        for await (const token of streamStockAnalysis(query, stockModel)) {
          stockText += token
        }
      } catch (err) {
        return {
          statusCode: 502,
          headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' },
          body: `${stockText}\n\n[Analysis failed: ${err.message}]`
        }
      }
      return {
        statusCode: 200,
        headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' },
        body: stockText
      }
    }

    if (path.includes('/forecast-stock')) {
      if (method !== 'POST') {
        return { statusCode: 405, headers: CORS, body: 'Method not allowed' }
      }
      if (!isAiConfigured()) {
        return {
          statusCode: 503,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'AI provider not configured. Set AI_API_KEY.' })
        }
      }

      let query
      let forecastModel
      try {
        const parsed = JSON.parse(event.body || '{}')
        query = parsed?.query?.trim()
        forecastModel = parsed?.model
      } catch {
        return {
          statusCode: 400,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'Invalid JSON body.' })
        }
      }
      if (!query) {
        return {
          statusCode: 400,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'Missing stock name or ticker.' })
        }
      }

      let forecastText = ''
      try {
        for await (const token of streamStockForecast(query, forecastModel)) {
          forecastText += token
        }
      } catch (err) {
        return {
          statusCode: 502,
          headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' },
          body: `${forecastText}\n\n[Forecast failed: ${err.message}]`
        }
      }
      return {
        statusCode: 200,
        headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' },
        body: forecastText
      }
    }

    if (path.includes('/sector-rotation')) {
      if (method !== 'POST') {
        return { statusCode: 405, headers: CORS, body: 'Method not allowed' }
      }
      if (!isAiConfigured()) {
        return {
          statusCode: 503,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'AI provider not configured. Set AI_API_KEY.' })
        }
      }

      let sectorModel
      try {
        sectorModel = JSON.parse(event.body || '{}')?.model
      } catch {
        return {
          statusCode: 400,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'Invalid JSON body.' })
        }
      }

      let sectorText = ''
      try {
        for await (const token of streamSectorRotation(sectorModel)) {
          sectorText += token
        }
      } catch (err) {
        return {
          statusCode: 502,
          headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' },
          body: `${sectorText}\n\n[Analysis failed: ${err.message}]`
        }
      }
      return {
        statusCode: 200,
        headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' },
        body: sectorText
      }
    }

    if (path.includes('/analyze')) {
      if (method !== 'POST') {
        return { statusCode: 405, headers: CORS, body: 'Method not allowed' }
      }
      if (!isAiConfigured()) {
        return {
          statusCode: 503,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'AI provider not configured. Set AI_API_KEY.' })
        }
      }

      let ipo
      try {
        ipo = JSON.parse(event.body || '{}')
      } catch {
        return {
          statusCode: 400,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'Invalid JSON body.' })
        }
      }
      if (!ipo || !ipo.company) {
        return {
          statusCode: 400,
          headers: { ...CORS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: 'Missing IPO data.' })
        }
      }

      // Serverless functions can't stream a chunked response, so collect the
      // tokens and return the full analysis text at once.
      let text = ''
      try {
        for await (const token of streamAnalysis(ipo, ipo.model)) {
          text += token
        }
      } catch (err) {
        return {
          statusCode: 502,
          headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' },
          body: `${text}\n\n[Analysis failed: ${err.message}]`
        }
      }
      return {
        statusCode: 200,
        headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' },
        body: text
      }
    }

    return { statusCode: 404, headers: CORS, body: 'Not found' }
  } catch (err) {
    return {
      statusCode: 500,
      headers: { ...CORS, 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: err.message })
    }
  }
}
