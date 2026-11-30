// Local-testing switch for the dummy API (see mockApi.js).
//   Enable:  open the app with ?mock=1   (remembered for the browser session)
//   Disable: open the app with ?mock=0
//   Always:  set VITE_MOCK=1 in .env.local

const KEY = 'stocksense-mock'

export function isMockEnabled() {
  if (typeof window === 'undefined') return false
  try {
    const param = new URLSearchParams(window.location.search).get('mock')
    if (param === '1') sessionStorage.setItem(KEY, '1')
    if (param === '0') sessionStorage.removeItem(KEY)
    return sessionStorage.getItem(KEY) === '1' || import.meta.env.VITE_MOCK === '1'
  } catch {
    return false
  }
}
