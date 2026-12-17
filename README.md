# Moon Trade Desk

Real-time market sentiment, orderbook and whale flow monitor, fee-aware setup calculator, and paper-trading journal for `NVDA`, `TSLA`, `SOL`, `BTC`, and `XAU/USD`.

## Data Sources
- **Crypto (`BTC`, `SOL`)**: Binance live WebSocket (trades, L2 orderbook, large prints, 5m candles, futures funding, open interest, long/short ratio) with automatic fallback to Coinbase Exchange when Binance is unavailable in the host region.
- **Equities (`NVDA`, `TSLA`) & Gold (`XAU/USD`)**: Yahoo Finance 5m intraday candles, market-hours status, abnormal volume sweep detection (`RVOL >= 1.85x`), live headlines, and Binance `PAXG/USD` L2/flow proxy for Gold.
- **Crypto Headlines & Macro Sentiment**: Google News RSS and Alternative.me Fear & Greed Index.

## Local Setup
```bash
npm install
cp .env.example .env
npm run dev
```
- Frontend: `http://localhost:5173`
- Backend: `http://localhost:3001`

## Production Build
```bash
npm run build
npm start
```

## Deploy on Render
1. Push this repository to GitHub or GitLab.
2. In Render, select **New -> Blueprint** (auto-detects `render.yaml`) or create a **Web Service**:
   - Build Command: `npm install && npm run build`
   - Start Command: `npm start`
   - Health Check Path: `/api/health`
3. Set your `PRIMARY_BRIEF_*` and/or `SECONDARY_BRIEF_*` environment variables if using the Desk Brief panel.
