// Upstox order client. All calls go through the static-IP VM relay, which
// forwards `${VM_RELAY_URL}${endpoint}` to Upstox with the bearer token.

import { AUTO_TRADE } from '../config/index.js'

async function relay(endpoint, method, accessToken, payload) {
  if (!AUTO_TRADE.relayUrl || !AUTO_TRADE.relaySecret) {
    throw new Error('VM_RELAY_URL / VM_RELAY_SECRET not configured.')
  }
  const res = await fetch(`${AUTO_TRADE.relayUrl}${endpoint}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
      'x-secret': AUTO_TRADE.relaySecret
    },
    body: method === 'GET' ? undefined : JSON.stringify(payload)
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data?.status === 'error') {
    const msg = data?.errors?.[0]?.message || data?.message || `Upstox HTTP ${res.status}`
    throw new Error(msg)
  }
  return data
}

// Place an intraday (MIS) market order. Returns the Upstox order id.
export async function placeMarketOrder(accessToken, { instrumentKey, qty, side, tag }) {
  return placeOrder(accessToken, { instrumentKey, qty, side, tag, orderType: 'MARKET' })
}

// Resting SELL stop-loss (SL-M): becomes a market order when the price falls to triggerPrice.
export async function placeStopLossOrder(accessToken, { instrumentKey, qty, triggerPrice, tag }) {
  return placeOrder(accessToken, { instrumentKey, qty, side: 'SELL', tag, orderType: 'SL-M', triggerPrice })
}

// Resting SELL limit at the target price.
export async function placeLimitSellOrder(accessToken, { instrumentKey, qty, price, tag }) {
  return placeOrder(accessToken, { instrumentKey, qty, side: 'SELL', tag, orderType: 'LIMIT', price })
}

async function placeOrder(accessToken, { instrumentKey, qty, side, tag, orderType, price = 0, triggerPrice = 0 }) {
  const data = await relay('/v3/order/place', 'POST', accessToken, {
    quantity: qty,
    product: 'I',
    validity: 'DAY',
    price,
    tag: tag || 'stocksense',
    instrument_token: instrumentKey,
    order_type: orderType,
    transaction_type: side,
    disclosed_quantity: 0,
    trigger_price: triggerPrice,
    is_amo: false
  })
  const id = data?.data?.order_ids?.[0] || data?.data?.order_id
  if (!id) throw new Error('Upstox did not return an order id.')
  return id
}

// Cash Upstox blocks for 1 share bought intraday (MIS). It is lower than the share price on
// stocks with leverage and equal to it on stocks without. Read-only; no order is placed.
export async function getIntradayMarginPerShare(accessToken, instrumentKey) {
  const data = await relay('/v2/charges/margin', 'POST', accessToken, {
    instruments: [{ instrument_key: instrumentKey, quantity: 1, transaction_type: 'BUY', product: 'I' }]
  })
  const margin = Number(data?.data?.required_margin)
  return Number.isFinite(margin) && margin > 0 ? margin : null
}

// Current state of an order: { status, filledQty, avgPrice, message }. `status` is
// the lower-cased Upstox status (e.g. complete, rejected, cancelled, open).
export async function getOrderStatus(accessToken, orderId) {
  const data = await relay(`/v2/order/details?order_id=${encodeURIComponent(orderId)}`, 'GET', accessToken)
  const o = data?.data || {}
  return {
    status: String(o.status || '').toLowerCase(),
    filledQty: Number(o.filled_quantity) || 0,
    avgPrice: Number(o.average_price) || null,
    message: o.status_message || ''
  }
}

// Best-effort cancel of a pending order.
export async function cancelOrder(accessToken, orderId) {
  await relay(`/v3/order/cancel?order_id=${encodeURIComponent(orderId)}`, 'DELETE', accessToken)
}
