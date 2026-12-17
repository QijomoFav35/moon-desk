# Moon Desk

Real-time derivatives positioning monitor, fee-aware setup calculator, and paper-trading journal for `NVDA`, `TSLA`, `SOL`, `BTC`, and `XAU/USD`.

## Features

| Module | What It Does |
| :--- | :--- |
| **Hyperliquid Sharps & Perp OI** | Tracks live perp Open Interest, 1h/4h OI delta, annualized funding, mark/oracle basis, and live positions across top active leaderboard wallets for `BTC`, `SOL`, `xyz:NVDA`, `xyz:TSLA`, and `xyz:GOLD`. |
| **Hard-Cap Signal Engine** | Outputs `FLAT` unless all 6 hard gates pass simultaneously (`1h` trend, Hyperliquid sharp/perp alignment, entry trigger, anti-wash/spoof integrity, fee floor, and session/conviction floor). |
| **Anti-Manipulation Guards** | Enforces closed-candle body efficiency (`>=45%`), 30-second orderbook spoof persistence, clustered whale absorption trap detection, post-impulse retrace check, and Kraken cross-venue divergence check. |
| **Macro Benchmarks & ORB** | Tracks `QQQ` and `DXY` live for `1h` Relative Strength Alpha (`NVDA`/`TSLA` vs `QQQ`, `SOL` vs `BTC`, `XAU/USD` vs `DXY`), 30-min Opening Range (`ORB H/L`), and overnight gap classification. |
| **Desk Brief & Cross-Market Radar** | On-demand single-ticker brief (`POST /api/desk-brief`) plus automated 10-minute 5-market scan (`POST /api/market-radar`) with primary/fallback failover. |
| **24/7 Telegram Monitor** | Sends entry setups when all gates pass, `HIGH`-urgency cross-market radar shifts, and exit/invalidation/7.2h hold-limit alerts. |
| **Paper Journal** | Tracks open paper trades against live prices with exact `1%` open fee + dynamic ROI fee deductions, cumulative net equity curve, per-ticker breakdown, and CSV export. |

## Data Endpoints

| Feed | Source | Fallback |
| :--- | :--- | :--- |
| Crypto Spot & L2 (`BTC`, `SOL`) | Binance WebSocket + REST | Automatic switch to Coinbase Exchange if HTTP 451 |
| Perp OI, Funding & Sharps (All 5) | Hyperliquid `info` API (Main + `xyz`) + Leaderboard | Cached state via Upstash Redis / local JSON |
| Equities & Gold (`NVDA`, `TSLA`, `GC=F`, `QQQ`, `DXY`) | Yahoo Finance Chart & News API | — |
| Cross-Venue Sanity Check (`BTC`, `SOL`) | Kraken Public Ticker API | — |
| Crypto Headlines & Macro Sentiment | Google News RSS + Alternative.me Fear & Greed | — |

## Commands

```bash
npm install
cp .env.example .env
npm run verify      # Runs math, hard-cap, secret-redaction, and live upstream checks (PASS/FAIL)
npm run dev         # Frontend (5173) + Backend (3001)
npm run build       # Production Vite bundle -> dist/
npm start           # Production single-service server (serves dist/ + /api/* + /ws)
```

## Safety & Guardrails
- **Read-only decision support**: Does not place automated trades or connect to trading accounts.
- **Secret redaction**: All background job errors pass through `server/safeError.js` to strip tokens, keys, and query parameters before logging.
- **State persistence**: Supports Upstash Redis REST (`UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`) so OI deltas, 4h sharp deltas, and latest radar scans survive Render redeploys; falls back to local `data/state.json` in dev.

## Known Limits
- Free public Yahoo Finance intraday candles can occasionally report delayed or missing volume bars; outlier filtering is applied, but equities do not expose free public L2 orderbooks.
- Paper journal trades are stored in browser `localStorage` (export via CSV to back up across browsers).
- Internal reviews and live simulations have been performed; this tool is for research and paper testing only and does not guarantee trading profits.
