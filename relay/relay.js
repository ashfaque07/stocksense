// Static-IP relay for Upstox. Runs on the VM (pm2 process "upstox-relay", port 3000).
// Forwards `${VM_RELAY_URL}<path>` to the Upstox API with the caller's bearer token,
// so Upstox always sees the VM's registered static IP.
//
// Deploy:  RELAY_SECRET=<same as VM_RELAY_SECRET> pm2 restart upstox-relay --update-env
// (CommonJS on purpose: it is a standalone script, not part of the ESM app.)

const http = require("http");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const {
  StreamableHTTPClientTransport,
} = require("@modelcontextprotocol/sdk/client/streamableHttp.js");

// NSE MCP servers (see https://www.nseindia.in/nse-mcp). Plain HTTPS, no browser needed.
const NSE_LIVE_MCP = "https://mcp.nseindia.in/cmmkt/mcp"; // near-real-time (1-3 min delay)
const NSE_EOD_MCP = "https://mcp.nseindia.in/bhavcopy/cm/mcp"; // end-of-day, published after close
const MOVERS_LIMIT = 20;

let nseCache = null;
let nseLastUpdated = 0;
const NSE_CACHE_TTL = 60 * 1000;

async function callMcpTool(url, name, args) {
  const transport = new StreamableHTTPClientTransport(new URL(url));
  const client = new Client({ name: "oracle-vm-nse-relay", version: "1.0.0" }, { capabilities: {} });
  try {
    await client.connect(transport);
    const res = await client.callTool({ name, arguments: args });
    const text = res.content?.find((c) => c.type === "text")?.text;
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    return { isError: !!res.isError, parsed, text };
  } finally {
    await transport.close().catch(() => {});
  }
}

const todayIst = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

// The movers list has no open/high/low. Fill them from the per-symbol quote tool,
// over a single MCP connection. Best-effort: rows keep working without them.
async function addOhlc(rows) {
  const symbols = [...new Set(rows.map((r) => r.symbol).filter(Boolean))];
  if (!symbols.length) return;
  const transport = new StreamableHTTPClientTransport(new URL(NSE_LIVE_MCP));
  const client = new Client({ name: "oracle-vm-nse-relay", version: "1.0.0" }, { capabilities: {} });
  try {
    await client.connect(transport);
    const quotes = new Map();
    await Promise.all(
      symbols.map(async (symbol) => {
        try {
          const res = await client.callTool({ name: "cm_get_stock_quote", arguments: { symbol } });
          const text = res.content?.find((c) => c.type === "text")?.text;
          const stock = text ? JSON.parse(text).stock : null;
          if (!res.isError && stock) quotes.set(symbol, stock);
        } catch (err) {
          console.error("[nse-mcp] quote failed for", symbol, err.message);
        }
      })
    );
    for (const row of rows) {
      const q = quotes.get(row.symbol);
      if (!q) continue;
      row.open_price = q.openPrice ?? null;
      row.high_price = q.highPrice ?? null;
      row.low_price = q.lowPrice ?? null;
    }
    console.log(`[nse-mcp] ohlc added for ${quotes.size}/${symbols.length} symbols`);
  } catch (err) {
    console.error("[nse-mcp] ohlc enrichment failed:", err.message);
  } finally {
    await transport.close().catch(() => {});
  }
}

// Live movers first; when NSE's live cache is empty, fall back to end-of-day data.
async function fetchNseMovers() {
  try {
    const live = await callMcpTool(NSE_LIVE_MCP, "nse_get_market_movers", {
      indexName: "",
      limit: MOVERS_LIMIT,
    });
    if (!live.isError && live.parsed && !live.parsed.error) {
      const gainers = live.parsed.gainers ?? [];
      const losers = live.parsed.losers ?? [];
      await addOhlc([...gainers, ...losers]);
      return {
        source: "live",
        updatedAt: new Date().toISOString(),
        gainers,
        losers,
        raw: live.parsed.gainers || live.parsed.losers ? undefined : live.parsed,
      };
    }
  } catch (err) {
    console.error("[nse-mcp] live failed:", err.message);
  }

  const date = todayIst();
  const [gain, loss] = await Promise.all(
    ["gain", "loss"].map((direction) =>
      callMcpTool(NSE_EOD_MCP, "get_top_movers", { date, n: MOVERS_LIMIT, direction })
    )
  );
  if (gain.isError || loss.isError || !gain.parsed || !loss.parsed) {
    throw new Error(gain.text || loss.text || "No NSE movers data");
  }
  return {
    source: "eod",
    updatedAt: gain.parsed.date || date,
    gainers: gain.parsed.stocks || [],
    losers: loss.parsed.stocks || [],
  };
}

// Keeps the VM from being reclaimed as idle (Oracle Always Free). Remove if not needed.
const keepAliveBuffer = Buffer.alloc(270 * 1024 * 1024, 1);

const SECRET = process.env.RELAY_SECRET;
if (!SECRET) {
  console.error("RELAY_SECRET is not set");
  process.exit(1);
}

// Upstox v3 order endpoints live on a dedicated host; everything else on api.upstox.com.
const hostFor = (url) =>
  url.startsWith("/v3/order") ? "https://api-hft.upstox.com" : "https://api.upstox.com";

http
  .createServer(async (req, res) => {
    if (req.headers["x-secret"] !== SECRET) {
      res.writeHead(403, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: "Unauthorized" }));
    }

    if (req.method === "GET" && req.url === "/all-sec") {
      const now = Date.now();
      try {
        const cached = !!nseCache && now - nseLastUpdated < NSE_CACHE_TTL;
        if (!cached) {
          nseCache = await fetchNseMovers();
          nseLastUpdated = now;
        }
        console.log(
          `[nse-mcp] /all-sec served ${cached ? "from cache" : "fresh"} source=${nseCache.source} ` +
            `gainers=${nseCache.gainers.length} losers=${nseCache.losers.length} updatedAt=${nseCache.updatedAt}`
        );
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify(nseCache));
      } catch (err) {
        console.error("[nse-mcp] all-sec failed:", err.message);
        res.writeHead(502, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: "Failed to fetch NSE movers", details: err.message }));
      }
    }

    let body = "";
    for await (const chunk of req) body += chunk;

    try {
      const upstoxRes = await fetch(hostFor(req.url) + req.url, {
        method: req.method,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: req.headers["authorization"] || "",
          ...(req.headers["x-api-key"] ? { "x-api-key": req.headers["x-api-key"] } : {}),
        },
        body: ["GET", "HEAD"].includes(req.method) ? undefined : body,
        signal: AbortSignal.timeout(15000),
      });

      const data = await upstoxRes.text();
      res.writeHead(upstoxRes.status, { "Content-Type": "application/json" });
      res.end(data);
    } catch (err) {
      console.error("forward failed:", req.method, req.url, err.cause?.code || err.message);
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: err.message }));
    }
  })
  .listen(3000, () => console.log("Upstox Relay running on port 3000"));
