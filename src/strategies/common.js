// Helpers shared by every strategy. Strategies stay independent: nothing here
// ranks or scores stocks, it only describes what the broker can trade at all.

// A stock any strategy may buy: seen in the latest refresh (not stale) and a
// regular EQ-series stock with an ISIN. Other series (BE, BZ, SM and so on) are
// trade-for-trade or restricted, so intraday (MIS) orders on them get rejected
// or leave a bad position.
export const isTradable = (s) => !s.stale && !!s.isin && s.series === 'EQ'
