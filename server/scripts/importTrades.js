// Replace production trade blobs with the trades in a JSON file.
// Writes one `archive:<date>` blob per trade date in the file, then deletes every
// other `trade:*` / `archive:*` blob. Takes a full backup first.
//
//   $env:NETLIFY_SITE_ID / $env:NETLIFY_AUTH_TOKEN must be set.
//   node server/scripts/importTrades.js prod-trades.json backup-all.json

import { readFile, writeFile } from 'node:fs/promises'
import { getStore } from '@netlify/blobs'

const [file, backup] = process.argv.slice(2)
const siteID = process.env.NETLIFY_SITE_ID
const token = process.env.NETLIFY_AUTH_TOKEN
if (!file || !backup || !siteID || !token) {
  console.error('Usage: node importTrades.js <trades.json> <backup.json> (with NETLIFY_SITE_ID / NETLIFY_AUTH_TOKEN set)')
  process.exit(1)
}

const store = getStore({ name: 'stocksense', siteID, token, consistency: 'strong' })
const trades = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
if (trades.some((t) => t.status === 'PENDING' || t.status === 'OPEN')) {
  console.error('File contains PENDING/OPEN trades; aborting.')
  process.exit(1)
}

// 1. Full backup of every trade/archive blob, keyed by blob key.
const existing = {}
for (const prefix of ['trade:', 'archive:']) {
  for (const { key } of (await store.list({ prefix })).blobs) {
    existing[key] = await store.get(key, { type: 'json' })
  }
}
await writeFile(backup, JSON.stringify(existing, null, 2), 'utf8')
console.log(`Backed up ${Object.keys(existing).length} blobs to ${backup}`)

// 2. Write one archive blob per date.
const byDate = {}
for (const t of trades) (byDate[t.trade_date] ||= []).push(t)
const keep = new Set()
for (const [date, rows] of Object.entries(byDate)) {
  const key = `archive:${date}`
  await store.setJSON(key, rows.sort((a, b) => a.seq - b.seq))
  keep.add(key)
  console.log(`Wrote ${key} (${rows.length} trades)`)
}

// 3. Delete everything else.
let deleted = 0
for (const key of Object.keys(existing)) {
  if (keep.has(key)) continue
  await store.delete(key)
  deleted++
}
console.log(`Deleted ${deleted} other blobs`)
