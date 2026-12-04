// Shared NSE (National Stock Exchange of India) HTTP client.
//
// Centralises the browser-like headers, the cookie handshake, and the resilient
// JSON fetcher so every service (trending, results, holidays, and any future
// one) uses the same logic. Import `fetchNseJson` from here instead of
// re-implementing NSE requests.

import { NSE_BASE, NSE_PATHS, AUTO_TRADE } from '../config/index.js'

// NSE challenges non-browser clients, so mimic a real browser.
export const NSE_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: `${NSE_BASE}${NSE_PATHS.home}`
}

const NSE_TIMEOUT_MS = 10000
const nseFetch = (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(NSE_TIMEOUT_MS) })

// Grab a fresh cookie jar from NSE by loading a normal page.
async function getCookies() {
  const res = await nseFetch(`${NSE_BASE}${NSE_PATHS.home}`, { headers: NSE_HEADERS })
  const cookies = res.headers.getSetCookie?.() || []
  return cookies.map((c) => c.split(';')[0]).join('; ')
}

// Fetch an NSE JSON endpoint. First via the VM relay (static IP) when configured,
// then directly without cookies (cheap — avoids the heavy HTML page), and finally
// with the cookie handshake, for IPs NSE challenges.

// After a relay failure, skip it for a while so calls don't each wait for a timeout.
const RELAY_COOLDOWN_MS = 60 * 1000
let relayDownUntil = 0

async function fetchViaRelay(url) {
  const { relayUrl, relaySecret } = AUTO_TRADE
  if (!relayUrl || !relaySecret || !url.startsWith(NSE_BASE) || Date.now() < relayDownUntil) return null
  try {
    const res = await nseFetch(`${relayUrl.replace(/\/$/, '')}/nse${url.slice(NSE_BASE.length)}`, {
      headers: { 'x-secret': relaySecret }
    })
    if (res.ok) return await res.json()
    console.error(`[nse] relay responded with status ${res.status}`)
  } catch (err) {
    console.error('[nse] relay failed:', err?.message)
  }
  relayDownUntil = Date.now() + RELAY_COOLDOWN_MS
  return null
}

export async function fetchNseJson(url) {
  // Attempt 0: through the VM relay (static IP).
  const viaRelay = await fetchViaRelay(url)
  if (viaRelay) return viaRelay

  // Attempt 1: direct, no cookies.
  try {
    const res = await nseFetch(url, { headers: NSE_HEADERS })
    if (res.ok) return await res.json()
  } catch {
    /* fall through to cookie handshake */
  }

  // Attempt 2: with a fresh cookie jar.
  const cookie = await getCookies()
  const res = await nseFetch(url, { headers: { ...NSE_HEADERS, Cookie: cookie } })
  if (!res.ok) {
    throw new Error(`NSE responded with status ${res.status}`)
  }
  return res.json()
}
