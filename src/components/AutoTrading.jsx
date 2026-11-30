// Auto trading dashboard: status, stats, setup, manual controls and trade log.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { fetchTrades, runTradeCycle, saveUpstoxToken } from '../services/tradeApi.js'
import { isMockEnabled } from '../mocks/flag.js'

const KEY_STORAGE = 'tradeAdminKey'
const fmt = (v) => (v === null || v === undefined ? '-' : Number(v).toFixed(2))
const rupee = (v) => (v === null || v === undefined ? '-' : `₹${fmt(v)}`)
const signed = (v) => `${Number(v) >= 0 ? '+' : '-'}₹${fmt(Math.abs(Number(v)))}`
const fmtTime = (v) =>
  v ? new Date(v).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }) : '-'
const todayIst = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10)

// Dummy data for previewing the layout: open the page with ?demo in the URL.
const DEMO = (() => {
  const d = todayIst()
  const at = (hm) => new Date(`${d}T${hm}+05:30`).toISOString()
  const mk = (id, symbol, status, qty, entry, sl, target, stage, inT, extra = {}) => ({
    id, trade_date: d, symbol, mode: 'paper', status, qty, entry_price: entry, sl_price: sl,
    target_price: target, exit_price: null, exit_reason: null, pnl: null, exit_time: null,
    entry_time: at(inT), signal: { stage }, error: null, ...extra
  })
  return {
    mode: 'paper',
    enabled: true,
    config: { capitalPerTrade: 1000, maxPositions: 3, stopLossPercent: 5, targetPercent: 3 },
    totalPnl: 31.38,
    trades: [
      mk('d1', 'OMAXAUTO', 'OPEN', 4, 229.9, 218.41, 236.8, 'IMMINENT', '10:42:04'),
      mk('d2', 'KITEX', 'CLOSED', 6, 145.32, 138.05, 149.68, 'COILING', '09:54:05', {
        exit_price: 150.55, exit_reason: 'TARGET', pnl: 31.38, exit_time: at('10:39:05')
      }),
      mk('d3', 'JINDRILL', 'OPEN', 1, 561.35, 533.28, 578.19, 'COILING', '09:43:05')
    ]
  }
})()
const DEMO_MODE = typeof window !== 'undefined' && (new URLSearchParams(window.location.search).has('demo') || isMockEnabled())

const FILTERS = [
  ['all', 'All'],
  ['open', 'Open'],
  ['closed', 'Closed']
]

function StatusBadge({ trade }) {
  const cls = trade.status.toLowerCase()
  return (
    <span className="at-status">
      <span className={`at-badge at-badge-${cls}`}>{trade.status}</span>
      {trade.exit_reason && <small>{trade.exit_reason.replace('_', ' ').toLowerCase()}</small>}
    </span>
  )
}

function StageBadge({ stage }) {
  return stage ? <span className={`at-stage at-stage-${stage}`}>{stage}</span> : null
}

function Stat({ label, value, sub, tone }) {
  return (
    <div className="at-stat">
      <span className="at-stat-label">{label}</span>
      <strong className={`at-stat-value ${tone || ''}`}>{value}</strong>
      <span className="at-stat-sub">{sub}</span>
    </div>
  )
}

export default function AutoTrading() {
  const [adminKey, setAdminKey] = useState(() => sessionStorage.getItem(KEY_STORAGE) || '')
  const [keyDraft, setKeyDraft] = useState(adminKey)
  const [token, setToken] = useState('')
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [lastCycle, setLastCycle] = useState('')
  const [filter, setFilter] = useState('all')
  const [date, setDate] = useState('all')

  const load = useCallback(async () => {
    if (DEMO_MODE) {
      setData(DEMO)
      return
    }
    if (!adminKey) return
    setError('')
    try {
      setData(await fetchTrades(adminKey))
    } catch (err) {
      setError(err.message)
    }
  }, [adminKey])

  useEffect(() => {
    sessionStorage.setItem(KEY_STORAGE, adminKey)
    load()
  }, [adminKey, load])

  const act = async (fn, okText) => {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const out = await fn()
      setMessage(okText(out))
      await load()
      return out
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const run = () =>
    act(
      () => runTradeCycle(adminKey),
      (o) => (o.skipped ? `Skipped: ${o.skipped}` : `${o.mode} mode, ${o.results.length} action(s) taken`)
    ).then((o) => {
      if (o) setLastCycle(o.skipped ? `Skipped: ${o.skipped}` : `${o.mode} mode, ${o.results.length} action(s) taken`)
    })

  const saveToken = () =>
    act(
      () => saveUpstoxToken(adminKey, token),
      () => 'Access token saved.'
    ).then(() => setToken(''))

  const trades = data?.trades || []
  const dates = useMemo(() => [...new Set(trades.map((t) => t.trade_date))], [trades])
  const counts = useMemo(() => {
    const inDate = trades.filter((t) => date === 'all' || t.trade_date === date)
    return {
      all: inDate.length,
      open: inDate.filter((t) => t.status === 'OPEN').length,
      closed: inDate.filter((t) => t.status === 'CLOSED').length
    }
  }, [trades, date])
  const visible = trades.filter(
    (t) =>
      (date === 'all' || t.trade_date === date) &&
      (filter === 'all' || t.status === filter.toUpperCase())
  )

  const today = todayIst()
  const todayTrades = trades.filter((t) => t.trade_date === today && ['PENDING', 'OPEN', 'CLOSED'].includes(t.status))
  const openCount = trades.filter((t) => t.status === 'OPEN').length
  const todayPnl = trades
    .filter((t) => t.trade_date === today && t.status === 'CLOSED')
    .reduce((sum, t) => sum + Number(t.pnl || 0), 0)
  const cfg = data?.config
  const modeLabel = data ? data.mode[0].toUpperCase() + data.mode.slice(1) : '-'

  return (
    <section className="at">
      <header className="at-head">
        <div className="at-title">
          <h2>Auto Trading</h2>
          <p>AI-powered intraday trading, with you in control.</p>
        </div>
        <div className="at-chips">
          <span className={`at-chip ${data?.mode === 'live' ? 'live' : ''}`}>{modeLabel} mode</span>
          <span className={`at-chip ${data?.enabled ? 'on' : ''}`}>
            <i className="at-dot" /> Scheduler {data ? (data.enabled ? 'on' : 'off') : '-'}
          </span>
        </div>
        <div className="at-actions">
          <input
            className="at-input at-key"
            type="password"
            placeholder="Admin key"
            value={keyDraft}
            onChange={(e) => setKeyDraft(e.target.value)}
            onBlur={() => setAdminKey(keyDraft)}
            onKeyDown={(e) => e.key === 'Enter' && setAdminKey(keyDraft)}
          />
          <button className="at-btn" onClick={load} disabled={busy || !adminKey}>
            Refresh
          </button>
          <button className="at-btn at-btn-primary" onClick={run} disabled={busy || !adminKey}>
            Run cycle now
          </button>
        </div>
      </header>

      {error && <p className="error">{error}</p>}

      <div className="at-stats">
        <Stat
          label="Total P&L"
          value={data ? signed(data.totalPnl) : '-'}
          sub="All closed trades"
          tone={data ? (data.totalPnl >= 0 ? 'pos' : 'neg') : ''}
        />
        <Stat label="Open positions" value={openCount} sub="Currently active" />
        <Stat
          label="Trades today"
          value={cfg ? `${todayTrades.length} / ${cfg.maxPositions}` : '-'}
          sub={cfg && todayTrades.length >= cfg.maxPositions ? 'Daily limit reached' : 'Daily limit'}
        />
        <Stat
          label="Capital per trade"
          value={cfg ? rupee(cfg.capitalPerTrade).replace('.00', '') : '-'}
          sub={data?.mode === 'live' ? 'Live funds' : 'Paper funds'}
        />
      </div>
      {data && (
        <p className="at-today">
          Realized today:{' '}
          <strong className={todayPnl >= 0 ? 'pos' : 'neg'}>{signed(todayPnl)}</strong>
        </p>
      )}

      <div className="at-card">
        <h3>Trading setup</h3>
        <div className="at-setup">
          <div className="at-field">
            <label>Mode</label>
            <div className="at-readonly">{modeLabel}</div>
          </div>
          <div className="at-field">
            <label>Stop loss</label>
            <div className="at-readonly">{cfg ? `${cfg.stopLossPercent}%` : '-'}</div>
          </div>
          <div className="at-field">
            <label>Target</label>
            <div className="at-readonly">{cfg ? `${cfg.targetPercent}%` : '-'}</div>
          </div>
          <div className="at-field">
            <label>Max trades / day</label>
            <div className="at-readonly">{cfg ? cfg.maxPositions : '-'}</div>
          </div>
        </div>
        <div className="at-token">
          <h4>Upstox connection</h4>
          <div className="at-token-row">
            <input
              className="at-input"
              type="password"
              placeholder="Enter access token (valid for the day)"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
            <button className="at-btn at-btn-primary" onClick={saveToken} disabled={busy || !adminKey || !token}>
              Save token
            </button>
          </div>
          <small>Your token is stored securely on the server.</small>
        </div>
      </div>

      {(lastCycle || message) && (
        <div className="at-banner">
          <strong>Last cycle</strong>
          <span>{lastCycle || message}</span>
        </div>
      )}

      <div className="at-card">
        <div className="at-trades-head">
          <h3>Trades</h3>
          <div className="at-tabs" role="tablist">
            {FILTERS.map(([key, label]) => (
              <button
                key={key}
                role="tab"
                aria-selected={filter === key}
                className={filter === key ? 'active' : ''}
                onClick={() => setFilter(key)}
              >
                {label} <span>{counts[key]}</span>
              </button>
            ))}
          </div>
          <select className="at-input at-date" value={date} onChange={(e) => setDate(e.target.value)}>
            <option value="all">All dates</option>
            {dates.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </div>

        {/* Desktop: table */}
        <div className="at-table-wrap">
          <table className="at-table">
            <thead>
              <tr>
                {['Symbol', 'Status', 'Qty', 'Entry', 'Stop loss', 'Target', 'Exit', 'P&L', 'Time in', 'Time out', 'Signal'].map(
                  (h) => (
                    <th key={h}>{h}</th>
                  )
                )}
              </tr>
            </thead>
            <tbody>
              {visible.map((t) => (
                <tr key={t.id} title={t.error || ''}>
                  <td className="at-sym">
                    <b>{t.symbol}</b>
                    <small>{t.mode === 'live' ? 'Live trade' : 'Paper trade'}</small>
                  </td>
                  <td>
                    <StatusBadge trade={t} />
                  </td>
                  <td>{t.qty}</td>
                  <td>{rupee(t.entry_price)}</td>
                  <td>{rupee(t.sl_price)}</td>
                  <td>{rupee(t.target_price)}</td>
                  <td>{t.exit_price == null ? '—' : rupee(t.exit_price)}</td>
                  <td className={t.pnl == null ? '' : Number(t.pnl) >= 0 ? 'pos' : 'neg'}>
                    {t.pnl == null ? '—' : signed(t.pnl)}
                  </td>
                  <td>{fmtTime(t.entry_time)}</td>
                  <td>{t.exit_time ? fmtTime(t.exit_time) : '—'}</td>
                  <td>
                    <StageBadge stage={t.signal?.stage} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Mobile: cards */}
        <div className="at-cards">
          {visible.map((t) => (
            <article className="at-trade" key={t.id} title={t.error || ''}>
              <div className="at-trade-head">
                <div className="at-sym">
                  <b>{t.symbol}</b>
                  <small>{t.mode === 'live' ? 'Live trade' : 'Paper trade'}</small>
                </div>
                <StatusBadge trade={t} />
                <StageBadge stage={t.signal?.stage} />
                {t.pnl != null && (
                  <strong className={`at-trade-pnl ${Number(t.pnl) >= 0 ? 'pos' : 'neg'}`}>{signed(t.pnl)}</strong>
                )}
              </div>
              <dl className="at-trade-grid">
                <div>
                  <dt>Qty</dt>
                  <dd>{t.qty}</dd>
                </div>
                <div>
                  <dt>Entry</dt>
                  <dd>{rupee(t.entry_price)}</dd>
                </div>
                <div>
                  <dt>{t.status === 'CLOSED' ? 'Exit' : 'Target'}</dt>
                  <dd>{rupee(t.status === 'CLOSED' ? t.exit_price : t.target_price)}</dd>
                </div>
                <div>
                  <dt>Stop loss</dt>
                  <dd>{rupee(t.sl_price)}</dd>
                </div>
                <div>
                  <dt>In</dt>
                  <dd>{fmtTime(t.entry_time)}</dd>
                </div>
                <div>
                  <dt>{t.exit_time ? 'Out' : 'P&L'}</dt>
                  <dd>{t.exit_time ? fmtTime(t.exit_time) : '—'}</dd>
                </div>
              </dl>
              {t.exit_reason && <p className="at-trade-note">{t.exit_reason.replace('_', ' ').toLowerCase()}</p>}
            </article>
          ))}
        </div>

        {data && !visible.length && <p className="info">No trades yet.</p>}
        {data && (
          <p className="at-foot">
            Showing {visible.length} trade{visible.length === 1 ? '' : 's'}
          </p>
        )}
      </div>

      {data?.mode !== 'live' && (
        <div className="at-note">Paper mode is enabled. No real orders will be placed.</div>
      )}
    </section>
  )
}
