Act as a Senior QA Automation Engineer and Quantitative Systems Developer. I need you to write comprehensive automated unit and integration tests for my custom Indian equities auto-trading backend integrated with the Upstox API.

### System & Strategy Constraints
- **Broker:** Upstox API (v2/v3 REST + Protobuf Market/Portfolio WebSockets)
- **Asset Class:** Indian Equities (NSE/BSE cash segment — Intraday MIS/I and Delivery CNC/D)
- **Strategies:** 3 independent strategies running concurrently (`Strategy_1`, `Strategy_2`, `Strategy_3`)
- **Trade & Capital Limits:**
  - Maximum **3 trades per day** per strategy (hard cap of **9 total trades/day** across all strategies)
  - Strict allocation of **₹1,000 per trade** (hard daily capital cap of **₹3,000 per strategy** and **₹9,000 total** across the system)
  - Quantity calculation must dynamically floor to whole shares (`floor(1000 / stock_price)`). If a single share costs > ₹1,000, the order must be skipped cleanly without throwing an unhandled exception.

### Required Test Suites & Edge Cases to Generate
Please mock the Upstox REST endpoints (`/order/place`, `/order/modify`, `/order/cancel`, `/order/details`, `/portfolio/short-term-positions`) and WebSocket streams, and write tests covering:

1. **Capital & Trade-Count Guardrails (Strict Enforcement):**
   - Verify each strategy blocks a 4th trade attempt on the same day, even if a strong signal fires.
   - Verify global system cap blocks any trade that pushes total deployed capital past ₹9,000.
   - Test race conditions where all 3 strategies trigger simultaneous buy signals at the exact same millisecond—ensure thread-safe/atomic locking prevents exceeding the ₹9,000 global limit or the 3-trade per-strategy limit.
   - Test high-priced stocks (e.g., MRF at ₹1,30,000) where `qty = 0` under the ₹1,000 rule—verify graceful rejection without hitting Upstox API.

2. **Upstox API & Network Edge Cases:**
   - **Idempotency on Timeout:** Simulate a `504 Gateway Timeout` on `POST /order/place`. Verify the backend checks `/order/retrieve-all` using the unique `tag` field before retrying, preventing duplicate orders that would breach the ₹1,000/trade limit.
   - **Rate Limiting (`HTTP 429`):** Simulate all 3 strategies firing orders simultaneously and hitting Upstox rate limits—verify queued retry with backoff without dropping exit/stop-loss orders.
   - **Partial Fills:** Simulate buying 10 shares at ₹100 (₹1,000), where only 4 shares fill (`₹400`). Verify the corresponding Stop-Loss/Target order updates to `qty = 4` instead of `10`.
   - **Daily Token Expiry:** Simulate an `HTTP 401 Unauthorized` response due to Upstox's 3:30 AM IST token reset and verify safe strategy pause + alert trigger.

3. **Indian Equities & Exchange Timing Edge Cases:**
   - **Pre-Open & Intraday Cutoffs (IST):** Verify no market orders are placed between 9:00–9:15 AM IST, and no new MIS (`I`) orders are placed after 3:10 PM IST.
   - **3:20 PM Auto Square-Off Conflict:** Simulate Upstox auto-squaring off an open MIS position at 3:20 PM IST via Portfolio WebSocket update—verify my strategy's internal SL/exit logic cancels its pending exit order so it doesn't accidentally open a reverse short position.
   - **ASM/GSM/T2T & Circuit Rejections:** Mock Upstox RMS rejection codes (e.g., `UDAPI100500` for T2T intraday block or Upper/Lower circuit freeze) and ensure the strategy marks the trade slot appropriately without infinite retry loops.
   - **Server Crash & State Recovery:** Simulate a backend restart mid-day when 2 strategies have already used 2/3 trades (₹4,000 deployed) and 1 open position exists. Verify startup reconciliation restores exact remaining trade counts and capital limits from Upstox APIs.

### Output Format
- Provide clean, runnable test code using my project's testing framework.
- Include mock JSON payloads mimicking realistic Upstox success and error responses.
- Highlight any missing risk checks or race-condition vulnerabilities you spot in my current codebase.
