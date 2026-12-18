import { logStepFailure } from '../safeError.js';

const BINANCE_REST = 'https://api.binance.com';
const COINBASE_REST = 'https://api.exchange.coinbase.com';
const YAHOO_CHART = 'https://query1.finance.yahoo.com/v8/finance/chart';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';

export const WATCHLIST_SPEC = {
  BTC: { assetClass: 'Crypto', binance: 'BTCUSDT', coinbase: 'BTC-USD', yahoo: 'BTC-USD' },
  ETH: { assetClass: 'Crypto', binance: 'ETHUSDT', coinbase: 'ETH-USD', yahoo: 'ETH-USD' },
  SOL: { assetClass: 'Crypto', binance: 'SOLUSDT', coinbase: 'SOL-USD', yahoo: 'SOL-USD' },
  XRP: { assetClass: 'Crypto', binance: 'XRPUSDT', coinbase: 'XRP-USD', yahoo: 'XRP-USD' },
  NVDA: { assetClass: 'Stock', yahoo: 'NVDA' },
  PLTR: { assetClass: 'Stock', yahoo: 'PLTR' },
  AMD: { assetClass: 'Stock', yahoo: 'AMD' },
  META: { assetClass: 'Stock', yahoo: 'META' },
  TSLA: { assetClass: 'Stock', yahoo: 'TSLA' },
  'XAU/USD': { assetClass: 'Commodity', yahoo: 'GC=F' },
  'XAG/USD': { assetClass: 'Commodity', yahoo: 'SI=F' },
};

/**
 * Deterministically aggregates lower-timeframe OHLCV bars into higher timeframe buckets
 * aligned to UTC bucket boundaries (e.g., 1h -> 2h or 4h) with zero look-ahead.
 */
export function aggregateCandles(candles, bucketMs) {
  if (!Array.isArray(candles) || candles.length === 0) return [];
  const buckets = new Map();
  for (const c of candles) {
    const key = Math.floor(c.ts / bucketMs) * bucketMs;
    const existing = buckets.get(key);
    if (!existing) {
      buckets.set(key, {
        ts: key,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume || 0,
        count: 1,
      });
    } else {
      if (c.high > existing.high) existing.high = c.high;
      if (c.low < existing.low) existing.low = c.low;
      existing.close = c.close;
      existing.volume += c.volume || 0;
      existing.count += 1;
    }
  }
  return Array.from(buckets.values())
    .sort((a, b) => a.ts - b.ts)
    .map(({ count, ...bar }) => bar);
}

async function fetchBinanceKlines(symbol, interval, limit = 300) {
  const url = `${BINANCE_REST}/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Binance HTTP ${res.status}`);
  const rows = await res.json();
  return rows.map((r) => ({
    ts: Number(r[0]),
    open: parseFloat(r[1]),
    high: parseFloat(r[2]),
    low: parseFloat(r[3]),
    close: parseFloat(r[4]),
    volume: parseFloat(r[5]),
  }));
}

async function fetchCoinbaseCandles(productId, granularitySec) {
  const url = `${COINBASE_REST}/products/${productId}/candles?granularity=${granularitySec}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'MoonTradeDesk/1.0' } });
  if (!res.ok) throw new Error(`Coinbase HTTP ${res.status}`);
  const rows = await res.json();
  // Coinbase format: [time, low, high, open, close, volume] newest first
  return rows
    .reverse()
    .map((r) => ({
      ts: Number(r[0]) * 1000,
      low: Number(r[1]),
      high: Number(r[2]),
      open: Number(r[3]),
      close: Number(r[4]),
      volume: Number(r[5]),
    }));
}

async function fetchYahooCandles(ticker, interval, range) {
  const url = `${YAHOO_CHART}/${encodeURIComponent(ticker)}?interval=${interval}&range=${range}`;
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`Yahoo HTTP ${res.status}`);
  const json = await res.json();
  const result = json?.chart?.result?.[0];
  if (!result) return [];
  const ts = result.timestamp || [];
  const q = result.indicators?.quote?.[0] || {};
  const bars = [];
  for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i];
    const h = q.high?.[i];
    const l = q.low?.[i];
    const c = q.close?.[i];
    if (o != null && h != null && l != null && c != null) {
      bars.push({
        ts: ts[i] * 1000,
        open: Number(o),
        high: Number(h),
        low: Number(l),
        close: Number(c),
        volume: Number(q.volume?.[i] ?? 0),
      });
    }
  }
  return bars;
}

/**
 * Fetches OHLCV candles across 15m, 1h, 2h, 4h, and 1d for any watchlist asset.
 * Never invents data: if a source fails, logs it and returns an empty array for that timeframe.
 */
export async function fetchMultiTimeframeOhlcv(asset, { historyMode = false } = {}) {
  const spec = WATCHLIST_SPEC[asset];
  if (!spec) {
    throw new Error(`Unsupported watchlist asset: ${asset}`);
  }

  const out = { '15m': [], '1h': [], '2h': [], '4h': [], '1d': [] };

  if (spec.assetClass === 'Crypto') {
    const limit = historyMode ? 1000 : 300;
    try {
      const [c15, c1h, c2h, c4h, c1d] = await Promise.all([
        fetchBinanceKlines(spec.binance, '15m', limit),
        fetchBinanceKlines(spec.binance, '1h', limit),
        fetchBinanceKlines(spec.binance, '2h', limit),
        fetchBinanceKlines(spec.binance, '4h', limit),
        fetchBinanceKlines(spec.binance, '1d', Math.min(limit, 500)),
      ]);
      out['15m'] = c15;
      out['1h'] = c1h;
      out['2h'] = c2h;
      out['4h'] = c4h;
      out['1d'] = c1d;
      return out;
    } catch (binanceErr) {
      // Automatic fallback to Coinbase Exchange (e.g., Binance 451 on US regions)
      try {
        const [c15, c1h, c1d] = await Promise.all([
          fetchCoinbaseCandles(spec.coinbase, 900),
          fetchCoinbaseCandles(spec.coinbase, 3600),
          fetchCoinbaseCandles(spec.coinbase, 86400),
        ]);
        out['15m'] = c15;
        out['1h'] = c1h;
        out['2h'] = aggregateCandles(c1h, 2 * 3600 * 1000);
        out['4h'] = aggregateCandles(c1h, 4 * 3600 * 1000);
        out['1d'] = c1d;
        return out;
      } catch (cbErr) {
        logStepFailure('OhlcvFetcher', `${asset} crypto fallback failed`, cbErr);
        return out;
      }
    }
  }

  // Equities & Commodities via Yahoo Finance
  const range15m = historyMode ? '60d' : '15d';
  const range1h = historyMode ? '730d' : '60d';
  const range1d = historyMode ? '5y' : '1y';

  const [r15, r1h, r1d] = await Promise.allSettled([
    fetchYahooCandles(spec.yahoo, '15m', range15m),
    fetchYahooCandles(spec.yahoo, '60m', range1h),
    fetchYahooCandles(spec.yahoo, '1d', range1d),
  ]);

  if (r15.status === 'fulfilled') out['15m'] = r15.value;
  else logStepFailure('OhlcvFetcher', `${asset} 15m`, r15.reason);

  if (r1h.status === 'fulfilled') {
    out['1h'] = r1h.value;
    out['2h'] = aggregateCandles(r1h.value, 2 * 3600 * 1000);
    out['4h'] = aggregateCandles(r1h.value, 4 * 3600 * 1000);
  } else {
    logStepFailure('OhlcvFetcher', `${asset} 1h`, r1h.reason);
  }

  if (r1d.status === 'fulfilled') out['1d'] = r1d.value;
  else logStepFailure('OhlcvFetcher', `${asset} 1d`, r1d.reason);

  return out;
}
