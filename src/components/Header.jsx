// App header: title, source link and live badge.

import { ICONS } from '../constants/ui.js'
import ModelSelector from './ModelSelector.jsx'

const HEADINGS = {
  ipos: {
    title: 'IPO Analyzer',
    logo: ICONS.ipos,
    subtitle: (
      <>
        <span>Live IPO data (GMP, rating, dates &amp; more) from {' '}</span>
        <a href="https://www.investorgain.com/report/ipo-gmp-live/331/" target="_blank" rel="noreferrer">
          InvestorGain Live IPO GMP
        </a>
      </>
    )
  },
  stocks: {
    title: 'Stock Insights',
    logo: ICONS.stocks,
    subtitle: 'AI-powered fundamental analysis and 1–4 week price forecast for any listed stock.'
  },
  intraday: {
    title: 'Intraday Stocks',
    logo: ICONS.intraday,
    subtitle: 'Stocks suited for same-day intraday trading.'
  },
  trading: {
    title: 'Auto Trading',
    logo: ICONS.trading,
    subtitle: 'Automated intraday trades on AI-recommended gainers (paper mode by default).'
  },
  trending: {
    title: 'Trending Stocks',
    logo: ICONS.trending,
    subtitle: 'Live NSE gainers & losers.'
  },
  results: {
    title: 'Upcoming Results',
    logo: ICONS.results,
    subtitle: 'Upcoming NSE board meetings to consider quarterly & annual financial results.'
  },
  sectors: {
    title: 'Sector Rotation',
    logo: ICONS.sectors,
    subtitle: 'AI analysis of which sectors money is rotating into and out of.'
  },
  report: {
    title: 'Top Gainers Report',
    logo: ICONS.report,
    subtitle: 'Top 3 gainers captured at the 3:30 PM close, one batch per trading day.'
  },
  guide: {
    title: 'Guide',
    logo: ICONS.guide,
    subtitle: 'What the report fields, verdict statements, categories and colours mean.'
  },
  settings: {
    title: 'Settings',
    logo: ICONS.settings,
    subtitle: 'Admin key, Upstox token, and Off / Paper / Live for each strategy.'
  }
}

export default function Header({ view = 'ipos', source, count, theme, onToggleTheme, onOpenNav }) {
  const heading = HEADINGS[view] || HEADINGS.ipos

  return (
    <header>
      <div className="header-actions">
        <button
          className="nav-toggle"
          onClick={onOpenNav}
          aria-label="Open navigation"
        >
          {ICONS.menu}
        </button>
        <ModelSelector />
        <button
          className="theme-toggle"
          onClick={onToggleTheme}
          title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          aria-label="Toggle color theme"
        >
          {theme === 'dark' ? ICONS.light : ICONS.dark}
        </button>
      </div>
      <h1>
        <span className="logo">{heading.logo}</span>{' '}
        <span className="title-text">{heading.title}</span>
      </h1>
      <p className="subtitle">
        {heading.subtitle}
        {view === 'ipos' && source === 'live' && <span className="badge">Live · {count} IPOs</span>}
      </p>
    </header>
  )
}
