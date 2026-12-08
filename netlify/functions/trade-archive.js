// Scheduled Netlify Function: after the market closes, stores all finished trades
// in the single `archive:trades` blob and deletes the per-trade blobs.
//
// Cron is UTC; 10:05 UTC = 15:35 IST, after the 15:30 close.

import { schedule } from '@netlify/functions'
import { connectLambda } from '@netlify/blobs'
import { archiveAfterClose } from '../../server/services/tradeService.js'

export const handler = schedule('5 10 * * 1-5', async (event) => {
  connectLambda(event)
  try {
    const out = await archiveAfterClose()
    console.log('[trade] archive', JSON.stringify(out))
    return { statusCode: 200, body: JSON.stringify(out) }
  } catch (err) {
    console.error('[trade] archive failed:', err)
    return { statusCode: 500, body: JSON.stringify({ error: err.message }) }
  }
})
