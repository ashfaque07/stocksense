// Delete every `setting:slot:*` blob (daily-limit slot keys) from production.
//
//   $env:NETLIFY_SITE_ID / $env:NETLIFY_AUTH_TOKEN must be set.
//   node server/scripts/clearSlots.js

import { getStore } from '@netlify/blobs'

const siteID = process.env.NETLIFY_SITE_ID
const token = process.env.NETLIFY_AUTH_TOKEN
if (!siteID || !token) {
  console.error('Set NETLIFY_SITE_ID and NETLIFY_AUTH_TOKEN first.')
  process.exit(1)
}

const store = getStore({ name: 'stocksense', siteID, token, consistency: 'strong' })
const { blobs } = await store.list({ prefix: 'setting:slot:' })
await Promise.all(blobs.map(({ key }) => store.delete(key)))
console.log(`Deleted ${blobs.length} slot blobs`)
