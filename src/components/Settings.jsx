// Settings: admin key, Upstox access token, and the Off / Paper / Live choice for each strategy.

import { useCallback, useEffect, useState } from 'react'
import { fetchTrades, saveUpstoxToken, saveStrategyMode } from '../services/tradeApi.js'
import { isMockEnabled } from '../mocks/flag.js'
import { STRATEGIES } from '../strategies/index.js'
import { ICONS } from '../constants/ui.js'
import SegmentedControl from './common/SegmentedControl.jsx'
import Toast from './common/Toast.jsx'

const KEY_STORAGE = 'tradeAdminKey'

export default function Settings() {
  const [adminKey, setAdminKey] = useState(() => sessionStorage.getItem(KEY_STORAGE) || '')
  const [keyDraft, setKeyDraft] = useState(adminKey)
  const [token, setToken] = useState('')
  const [status, setStatus] = useState(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const [loadError, setLoadError] = useState('')

  const notify = (text, tone = 'success') => setNotice({ id: Date.now(), text, tone })
  const closeNotice = useCallback(() => setNotice(null), [])

  const canCall = !!adminKey || isMockEnabled()

  const load = useCallback(async () => {
    if (!canCall) return
    setLoadError('')
    try {
      setStatus(await fetchTrades(adminKey))
    } catch (err) {
      setStatus(null)
      setLoadError(err.message)
    }
  }, [adminKey, canCall])

  useEffect(() => {
    sessionStorage.setItem(KEY_STORAGE, adminKey)
    load()
  }, [adminKey, load])

  const act = async (fn, okText) => {
    setBusy(true)
    try {
      const out = await fn()
      notify(okText)
      return out
    } catch (err) {
      notify(err.message, 'error')
      return null
    } finally {
      setBusy(false)
    }
  }

  const verifyKey = async () => {
    setBusy(true)
    setLoadError('')
    try {
      const result = await fetchTrades(keyDraft)
      setAdminKey(keyDraft)
      setStatus(result)
      notify('Admin key verified. Server is live.')
    } catch (err) {
      setStatus(null)
      setAdminKey('') // a rejected key must not leave an older saved key in use
      notify(err.message, 'error')
    } finally {
      setBusy(false)
    }
  }

  const saveToken = async () => {
    const out = await act(() => saveUpstoxToken(adminKey, token), 'Access token saved.')
    if (out) setToken('')
  }

  const changeMode = async (strategy, mode) => {
    const previous = status?.strategyModes?.[strategy.id] || 'paper'
    if (previous === mode) return
    if (mode === 'live' && !window.confirm(`Switch ${strategy.name} to LIVE? It will place real Upstox orders.`)) return

    // Show the choice immediately; roll back if the server rejects it.
    const setLocal = (value) =>
      setStatus((s) => ({ ...s, strategyModes: { ...s?.strategyModes, [strategy.id]: value } }))
    setLocal(mode)
    try {
      await saveStrategyMode(adminKey, strategy.id, mode)
      notify(`${strategy.name} set to ${mode}.`)
    } catch (err) {
      setLocal(previous)
      notify(err.message, 'error')
    }
  }

  const liveEnabled = !!status?.liveEnabled
  // Verified only while the key in the box is the one the server accepted.
  const verified = !!status && !loadError && keyDraft === adminKey
  // Controls unlock only once the server has accepted the key in the box (demo mode excepted).
  const unlocked = verified || isMockEnabled()

  return (
    <section className="at">
      {isMockEnabled() && (
        <p className="set-warn" role="note">
          <span aria-hidden="true">{ICONS.warning}</span> Demo mode is on: no real server is used and any admin key is accepted.
          Open the app with ?mock=0 to turn it off.
        </p>
      )}
      <div className="at-chips">
        <span className={`at-chip ${verified ? 'on' : ''}`}>
          <i className="at-dot" /> {verified ? 'Server live' : 'Not verified'}
        </span>
        {verified && (
          <span className={`at-chip ${liveEnabled ? 'live' : ''}`}>{liveEnabled ? 'Live trading on' : 'Paper only'}</span>
        )}
      </div>

      {loadError && <p className="error">{loadError}</p>}

      <div className="set-grid">
      <div className="at-card">
        <h3 className="set-card-title">
          <span aria-hidden="true">{ICONS.access}</span> Access
        </h3>
        <div className="at-token">
          <h4>Admin key</h4>
          <div className="at-token-row">
            <input
              id="settings-admin-key"
              className="at-input"
              type="password"
              placeholder="Admin key"
              aria-label="Admin key"
              value={keyDraft}
              onChange={(e) => setKeyDraft(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && verifyKey()}
            />
            <button className="at-btn at-btn-primary" onClick={verifyKey} disabled={busy || (!keyDraft && !isMockEnabled())}>
              Verify
            </button>
          </div>
          <small>Kept in this browser tab only.</small>
        </div>
        <div className="at-token">
          <h4>Upstox access token</h4>
          <div className="at-token-row">
            <input
              id="settings-upstox-token"
              className="at-input"
              type="password"
              placeholder="Enter access token (valid for the day)"
              aria-label="Upstox access token"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
            <button className="at-btn at-btn-primary" onClick={saveToken} disabled={busy || !unlocked || !token}>
              Save token
            </button>
          </div>
          <small>Valid for the day. Only needed for live orders. Stored on the server.</small>
        </div>
      </div>

      <div className="at-card">
        <h3 className="set-card-title">
          <span aria-hidden="true">{ICONS.strategies}</span> Strategies
        </h3>
        <p className="set-sub">Choose how each strategy trades.</p>
        <ul className="set-list">
          {STRATEGIES.filter((s) => !s.pending).map((s) => {
            const options = [
              { value: 'off', label: 'Off', disabled: !unlocked },
              { value: 'paper', label: 'Paper', disabled: !unlocked },
              { value: 'live', label: 'Live', disabled: !unlocked || !liveEnabled || !s.liveCapable }
            ]
            return (
              <li key={s.id} className="set-row">
                <div className="set-row-info">
                  <b>{s.name}</b>
                  <small>{s.tagline}</small>
                </div>
                <SegmentedControl
                  id={`mode-${s.id}`}
                  label={`${s.name} mode`}
                  options={options}
                  value={status?.strategyModes?.[s.id] || 'paper'}
                  onChange={(m) => changeMode(s, m)}
                />
              </li>
            )
          })}
        </ul>
        <p className="set-note">
          <span aria-hidden="true">{ICONS.info}</span>
          <span>
            <b>Off:</b> no new entries; open trades still exit. <b>Paper:</b> records trades without placing orders.
            {!unlocked && ' Verify the admin key to change a strategy.'}
            {!liveEnabled && ' Live is unavailable until AUTO_TRADE_MODE=live is set on the server.'}
          </span>
        </p>
      </div>
      </div>

      {verified && liveEnabled && (
        <p className="set-warn" role="note">
          <span aria-hidden="true">{ICONS.warning}</span> Live mode places real orders. Review strategy modes before changing them.
        </p>
      )}

      <Toast notice={notice} onClose={closeNotice} />
    </section>
  )
}
