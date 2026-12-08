const pkg = require('yahoo-finance2');
// Supports both yahoo-finance2 v2 (pkg.default) and v3 (new pkg.default())
const yahooFinance = typeof pkg.default === 'function' ? new pkg.default() : pkg.default;

async function getAllSecMovers() {
  // 1. Download official NSE equity list
  const csvRes = await fetch('https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv', {
    headers: { 'User-Agent': 'Mozilla/5.0' }
  });
  if (!csvRes.ok) throw new Error(`CSV download failed: ${csvRes.status}`);
  const csvText = await csvRes.text();

  const symbols = csvText
    .split('\n')
    .slice(1)
    .map((line) => line.split(','))
    .filter((cols) => cols[2]?.trim() === 'EQ')
    .map((cols) => `${cols[0].trim()}.NS`);

  console.log(`Loaded ${symbols.length} NSE EQ symbols...`);

  // 2. Fetch in smaller batches of 150 to avoid Yahoo rate limits
  const batchSize = 150;
  const quotes = [];
  for (let i = 0; i < symbols.length; i += batchSize) {
    const batch = symbols.slice(i, i + batchSize);
    try {
      const res = await yahooFinance.quote(batch);
      quotes.push(...res);
    } catch (err) {
      console.error(`Batch ${i} error:`, err.message);
    }
  }

  console.log(`Fetched ${quotes.length} quotes`);

  // 3. Format into NSE allSec structure
  const stocks = quotes
    .filter((q) => q && q.regularMarketVolume > 10000 && q.regularMarketChangePercent != null)
    .map((q) => ({
      symbol: q.symbol.replace('.NS', ''),
      open_price: q.regularMarketOpen || 0,
      high_price: q.regularMarketDayHigh || 0,
      low_price: q.regularMarketDayLow || 0,
      ltp: q.regularMarketPrice || 0,
      prev_price: q.regularMarketPreviousClose || 0,
      net_price: Number(q.regularMarketChangePercent.toFixed(2)),
      trade_quantity: q.regularMarketVolume || 0
    }));

  const gainers = [...stocks]
    .filter((s) => s.net_price > 0)
    .sort((a, b) => b.net_price - a.net_price)
    .slice(0, 20);

  const losers = [...stocks]
    .filter((s) => s.net_price < 0)
    .sort((a, b) => a.net_price - b.net_price)
    .slice(0, 20);

  return {
    updatedAt: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
    gainers,
    losers
  };
}

getAllSecMovers()
  .then((data) => console.log(JSON.stringify(data, null, 2)))
  .catch((err) => console.error('Fatal Error:', err.message));
