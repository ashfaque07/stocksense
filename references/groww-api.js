async function getNseMovers() {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    'Accept': 'application/json'
  };

  // Fetch Top Gainers & Top Losers (NSE All Stocks / Indices)
  const [gainersRes, losersRes] = await Promise.all([
    fetch('https://groww.in', { headers }),
    fetch('https://groww.in', { headers })
  ]);

  console.log('Gainers Status:', gainersRes.status, 'Losers Status:', losersRes.status);

  const gainersJson = await gainersRes.json();
  const losersJson = await losersRes.json();

  return {
    updatedAt: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
    gainers: gainersJson,
    losers: losersJson
  };
}

getNseMovers()
  .then((data) => console.log(JSON.stringify(data, null, 2)))
  .catch((err) => console.error('Error:', err.message));
