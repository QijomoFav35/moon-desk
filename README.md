# Moon Desk

A read-only research and paper trading desk for BTC, ETH, SOL, XRP, NVDA, PLTR, AMD, META, TSLA, XAU/USD and XAG/USD.

## Workspaces

- **Markets** compares the watchlist and opens a chart, positioning, depth and news for the selected symbol. Press / to search, Enter to select and Escape to exit a preview. Layout widths and density are saved locally.
- **Risk** reports entry notional, outstanding loss at stops, margin, realized and open paper P&L, closed drawdown and linear shocks. Five-minute correlations use 20 to 60 aligned returns. They are descriptive estimates.
- **Research** shows the configured historical samples and the first captured snapshot for a published setup. The replay includes up to 60 recent bars and labels capture time separately from signal creation. Reveal the outcome separately.
- **Performance** measures resolved forward signals in units of modeled loss. It excludes records without prices or a known leverage assumption. Overlapping trades can make confidence intervals optimistic.

## Decisions and costs

A configured chart rule requires aligned positioning or news. The six independent diagnostic checks are not a probability. Stale quotes, opposing alerts, restrictions and invalid sizing block confirmation. The quote clock is independent of the transport timestamp. A scenario is hypothetical and cannot be logged as a confirmed setup.

The exchange preference selects a link. The calculator models Moon fees on every view. Margin is sized down to cents using the configured per-trade loss, a 1% margin fee, leverage, stop distance and the selected round-trip slippage allowance. Net reward also deducts the gain fee. Account preferences and the paper ledger are local. Server alerts use separate server account settings. This model cannot guarantee a fill or a maximum loss. Funding, gaps and venue-specific liquidation rules can change outcomes.

The public record tracks gross movement and a separate modeled return on notional. Completed five-minute bars wholly within the signal window supplement observed quotes. If both levels are touched in one bar, the stop wins and ambiguity is recorded. Unpriced expirations stay unpriced. The record retains up to 500 entries. Historical samples are separate from forward observations. Re-run historical validation when changing the cost model or bar boundaries.

## Checks

- npm test runs offline risk, accounting, alert and server-rendered view checks.
- npm run verify includes external market feed probes.
- npm run research runs expanding-window validation on configured candidates. It does not enable strategies. The candidate universe was selected earlier, so this is exploratory validation.
- npm run build creates the production bundle.

## Data Endpoints

| Feed | Source | Fallback |
| :--- | :--- | :--- |
| Crypto Spot & L2 (`BTC`, `SOL`) | Binance WebSocket + REST | Automatic switch to Coinbase Exchange if HTTP 451 |
| Perp OI, Funding & tracked positioning | Hyperliquid `info` API (Main + `xyz`) + Leaderboard | Cached state via Upstash Redis / local JSON |
| Equities & Gold (`NVDA`, `TSLA`, `GC=F`, `QQQ`, `DXY`) | Yahoo Finance Chart & News API | — |
| Cross-Venue Sanity Check (`BTC`, `SOL`) | Kraken Public Ticker API | — |
| Crypto Headlines & Macro Sentiment | Google News RSS + Alternative.me Fear & Greed | — |

## Commands

```bash
npm ci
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
