import Header from './components/Header.jsx'
import Sidebar from './components/Sidebar.jsx'
import Toolbar from './components/Toolbar.jsx'
import IpoGrid from './components/IpoGrid.jsx'
import IpoSkeleton from './components/IpoSkeleton.jsx'
import AnalysisModal from './components/AnalysisModal.jsx'
import StockAnalyzer from './components/StockAnalyzer.jsx'
import TrendingStocks from './components/TrendingStocks.jsx'
import IntradayStocks from './components/IntradayStocks.jsx'
import AutoTrading from './components/AutoTrading.jsx'
import UpcomingResults from './components/UpcomingResults.jsx'
import SectorRotation from './components/SectorRotation.jsx'
import Report from './components/Report.jsx'
import Guide from './components/Guide.jsx'
import Settings from './components/Settings.jsx'
import { useIpos } from './hooks/useIpos.js'
import { useAnalysis } from './hooks/useAnalysis.js'
import { useStockAnalysis } from './hooks/useStockAnalysis.js'
import { useSectorRotation } from './hooks/useSectorRotation.js'
import { useTheme } from './hooks/useTheme.js'
import { useState, useEffect } from 'react'

const DEFAULT_VIEW = 'trending'

export default function App() {
  const [view, setView] = useState(() => {
    try {
      return localStorage.getItem('view') || DEFAULT_VIEW
    } catch {
      return DEFAULT_VIEW
    }
  })
  const isIpoView = !['stocks', 'sectors', 'trending', 'intraday', 'trading', 'results', 'report', 'guide', 'settings'].includes(view)
  const { ipos, source, loading, error, filter, setFilter, search, setSearch, filtered, counts } = useIpos(isIpoView)
  const { analysis, analyzing, streaming, analyze, close } = useAnalysis()
  const stockAnalysis = useStockAnalysis()
  const sectorRotation = useSectorRotation()
  const { theme, toggle } = useTheme()
  const [navOpen, setNavOpen] = useState(false)

  useEffect(() => {
    try {
      localStorage.setItem('view', view)
    } catch {
      // ignore storage errors
    }
  }, [view])

  return (
    <div className="app-shell">
      <Sidebar
        view={view}
        onSelect={setView}
        open={navOpen}
        onOpen={() => setNavOpen(true)}
        onClose={() => setNavOpen(false)}
      />

      <div className="app">
      <Header
        source={source}
        count={ipos.length}
        theme={theme}
        onToggleTheme={toggle}
        view={view}
        onOpenNav={() => setNavOpen(true)}
      />

      {view === 'stocks' ? (
        <StockAnalyzer {...stockAnalysis} />
      ) : view === 'sectors' ? (
        <SectorRotation {...sectorRotation} />
      ) : view === 'trending' ? (
        <TrendingStocks />
      ) : view === 'intraday' ? (
        <IntradayStocks />
      ) : view === 'trading' ? (
        <AutoTrading />
      ) : view === 'results' ? (
        <UpcomingResults />
      ) : view === 'report' ? (
        <Report />
      ) : view === 'guide' ? (
        <Guide />
      ) : view === 'settings' ? (
        <Settings />
      ) : (
        <>
          <Toolbar search={search} onSearch={setSearch} filter={filter} onFilter={setFilter} counts={counts} />

          {error && <p className="error">{error}</p>}
          {!loading && !error && !filtered.length && <p className="info">No IPOs match your filter.</p>}

          {loading ? (
            <IpoSkeleton />
          ) : (
            <IpoGrid ipos={filtered} analyzing={analyzing} onAnalyze={analyze} />
          )}

          <AnalysisModal analysis={analysis} streaming={streaming} onClose={close} />
        </>
      )}
      </div>
    </div>
  )
}
