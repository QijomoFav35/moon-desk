import { clockOffset } from '../shared/risk.js';
import WebSocket from 'ws';
import { HyperliquidTracker } from './hyperliquidTracker.js';
import { logStepFailure } from './safeError.js';

const BINANCE_REST = 'https://api.binance.com';
const BINANCE_FAPI = 'https://fapi.binance.com';
const COINBASE_REST = 'https://api.exchange.coinbase.com';
const KRAKEN_TICKER = 'https://api.kraken.com/0/public/Ticker';
const YAHOO_CHART = 'https://query1.finance.yahoo.com/v8/finance/chart';
const YAHOO_SEARCH = 'https://query1.finance.yahoo.com/v1/finance/search';

const WHALE_THRESHOLDS = {
  BTC: 75000,
  ETH: 50000,
  SOL: 20000,
  XRP: 20000,
  'XAU/USD': 12000,
};

const NEWS_KEYWORDS = {
  NVDA: /nvidia|nvda|gpu|semiconductor|chip|blackwell|rubin/i,
  TSLA: /tesla|tsla|musk|cybertruck|robotaxi|ev\b/i,
  PLTR: /palantir|pltr|aip|foundry|gotham|defense/i,
  AMD: /\bamd\b|advanced micro|ryzen|epyc|mi300|semiconductor|chip/i,
  META: /\bmeta\b|facebook|instagram|whatsapp|zuckerberg|reels/i,
  'XAU/USD': /gold|xau|bullion|precious|fed|inflation|treasury|metal/i,
  'XAG/USD': /silver|xag|precious|bullion|metal|commodity/i,
  BTC: /bitcoin|btc|crypto|etf|satoshi/i,
  ETH: /ethereum|eth\b|ether|layer 2|defi/i,
  SOL: /solana|sol\b|crypto|defi/i,
  XRP: /\bxrp\b|ripple|sec|crypto/i,
};

function calcMedian(nums) {
  if (!nums.length) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

export class MarketFeedHub {
  constructor(store = null) {
    this.store = store;
    this.assets = {
      BTC: this._initAsset('BTC', 'Bitcoin', 'Crypto'),
      ETH: this._initAsset('ETH', 'Ethereum', 'Crypto'),
      SOL: this._initAsset('SOL', 'Solana', 'Crypto'),
      XRP: this._initAsset('XRP', 'XRP', 'Crypto'),
      NVDA: this._initAsset('NVDA', 'Nvidia Corp.', 'Stock'),
      PLTR: this._initAsset('PLTR', 'Palantir Tech.', 'Stock'),
      AMD: this._initAsset('AMD', 'AMD Inc.', 'Stock'),
      META: this._initAsset('META', 'Meta Platforms', 'Stock'),
      TSLA: this._initAsset('TSLA', 'Tesla Inc.', 'Stock'),
      'XAU/USD': this._initAsset('XAU/USD', 'Gold Spot / Futures', 'Commodity'),
      'XAG/USD': this._initAsset('XAG/USD', 'Silver Spot / Futures', 'Commodity'),
    };
    this.globalSentiment = {
      fearGreedValue: null,
      fearGreedLabel: 'Loading',
      updatedAt: null,
    };
    this.benchmarks = {
      QQQ: { price: null, changePct: 0, ret15m: 0, ret1h: 0, trend: 'NEUTRAL' },
      DXY: { price: null, changePct: 0, ret15m: 0, ret1h: 0, trend: 'NEUTRAL' },
      US10Y: { price: null, changePct: 0, ret15m: 0, ret1h: 0, trend: 'NEUTRAL' },
      VIX: { price: null, changePct: 0, ret15m: 0, ret1h: 0, trend: 'NEUTRAL' },
      SMH: { price: null, changePct: 0, ret15m: 0, ret1h: 0, trend: 'NEUTRAL' },
      ETH_BTC: { price: null, changePct: 0, ret15m: 0, ret1h: 0, trend: 'NEUTRAL' },
    };
    this.dailyBenchmarks = { QQQ: [], SPY: [], VIX: [] };
    this.cryptoProvider = 'binance';
    this.cryptoWs = null;
    this.reconnectTimer = null;
    this.intervals = [];
    this.startedAt = Date.now();
    this.rateLimitBackoff = {};
    this.hl = new HyperliquidTracker(store);
  }

  _initAsset(symbol, name, assetClass) {
    return {
      symbol,
      name,
      assetClass,
      price: null,
      prevClose: null,
      changePct: 0,
      high24h: null,
      low24h: null,
      sessionOpen: null,
      orbHigh: null,
      orbLow: null,
      rvol: null,
      volume24h: null,
      marketState: assetClass === 'Crypto' ? '24/7 LIVE' : 'LOADING',
      fundingRate: null,
      openInterestUsd: null,
      longShortRatio: null,
      candles: [],
      candles1h: [],
      dailyCandles: [],
      orderbook: {
        bids: [],
        asks: [],
        bidTotalUsd: 0,
        askTotalUsd: 0,
        imbalance: 0,
        persistenceRatio: 1,
        spoofSuspected: false,
        source: assetClass === 'Stock' ? 'Volume Sweep Proxy' : 'L2 Orderbook',
      },
      obHistory: [],
      crossVenuePrice: null,
      venueDivergencePct: 0,
      whales: [], // newest first, capped at 40
      news: [], // latest 5 live headlines
      lastUpdate: null,
    };
  }

  async sampleClocks() {
    const sample = async url => {
      const start = Date.now();
      const response = await fetch(url, {signal:AbortSignal.timeout(4000),cache:'no-store'});
      if (!response.ok) return NaN;
      const data = await response.json();
      const end = Date.now();
      if (end-start > 3000) return NaN;
      return (data.serverTime ?? 1000*data.epoch) - (start+end)/2;
    };
    const [a,b] = await Promise.allSettled([
      sample('https://api.binance.com/api/v3/time'),
      sample('https://api.exchange.coinbase.com/time'),
    ]);
    this.clockOffsetMs = clockOffset(a.value,b.value);
  }

  async start() {
    this.intervals.push(setInterval(()=>this.sampleClocks(), 300000));
    await this.sampleClocks();
    // Detect whether Binance Global is reachable from this server region (Render/Railway US regions can return 451)
    await this._detectCryptoProvider();

    await Promise.allSettled([
      this.fetchCryptoKlinesAnd24h(),
      this.fetchKrakenCrossVenue(),
      this.fetchAll1hCandles(),
      this.fetchFuturesDerivatives(),
      this.fetchYahooAsset('NVDA', 'NVDA'),
      this.fetchYahooAsset('PLTR', 'PLTR'),
      this.fetchYahooAsset('AMD', 'AMD'),
      this.fetchYahooAsset('META', 'META'),
      this.fetchYahooAsset('TSLA', 'TSLA'),
      this.fetchYahooAsset('GC=F', 'XAU/USD'),
      this.fetchYahooAsset('SI=F', 'XAG/USD'),
      this.fetchBenchmarks(),
      this.fetchDailyModelBars(),
      this.fetchFearGreed(),
      this.fetchAllNews(),
      this.hl.start(),
    ]);

    this.connectCryptoWs();

    // Periodic polling (20s for 7 Yahoo tickers to stay comfortably under rate limits)
    this.intervals.push(
      setInterval(() => {
        this.fetchYahooAsset('NVDA', 'NVDA');
        this.fetchYahooAsset('PLTR', 'PLTR');
        this.fetchYahooAsset('AMD', 'AMD');
        this.fetchYahooAsset('META', 'META');
        this.fetchYahooAsset('TSLA', 'TSLA');
        this.fetchYahooAsset('GC=F', 'XAU/USD');
        this.fetchYahooAsset('SI=F', 'XAG/USD');
      }, 20000)
    );

    this.intervals.push(
      setInterval(() => {
        this.fetchCryptoKlinesAnd24h();
        this.fetchKrakenCrossVenue();
        this.fetchBenchmarks();
      }, 15000)
    );

    this.intervals.push(
      setInterval(() => {
        this.fetchFuturesDerivatives();
      }, 60000)
    );

    this.intervals.push(
      setInterval(() => {
        this.fetchAllNews();
        this.fetchAll1hCandles();
      }, 3 * 60 * 1000)
    );

    this.intervals.push(
      setInterval(() => {
        this.fetchFearGreed();
        this.fetchDailyModelBars();
      }, 10 * 60 * 1000)
    );
  }

  stop() {
    for (const id of this.intervals) clearInterval(id);
    this.intervals = [];
    this.hl.stop();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.cryptoWs) {
      this.cryptoWs.removeAllListeners();
      this.cryptoWs.close();
    }
  }

  async _detectCryptoProvider() {
    try {
      const res = await fetch(`${BINANCE_REST}/api/v3/ping`);
      if (res.ok) {
        this.cryptoProvider = 'binance';
        console.log('[FeedHub] Crypto provider: Binance Global');
        return;
      }
      console.warn(`[FeedHub] Binance Global returned HTTP ${res.status} — switching to Coinbase Exchange fallback`);
    } catch (e) {
      console.warn(`[FeedHub] Binance unreachable (${e.message}) — switching to Coinbase Exchange fallback`);
    }
    this.cryptoProvider = 'coinbase';
  }

  connectCryptoWs() {
    if (this.cryptoProvider === 'coinbase') {
      this._connectCoinbaseWs();
    } else {
      this._connectBinanceWs();
    }
  }

  _connectBinanceWs() {
    const streams = [
      'btcusdt@aggTrade',
      'ethusdt@aggTrade',
      'solusdt@aggTrade',
      'xrpusdt@aggTrade',
      'paxgusdt@aggTrade',
      'btcusdt@depth20@1000ms',
      'ethusdt@depth20@1000ms',
      'solusdt@depth20@1000ms',
      'xrpusdt@depth20@1000ms',
      'paxgusdt@depth20@1000ms',
    ].join('/');

    const url = `wss://stream.binance.com:9443/stream?streams=${streams}`;
    const ws = new WebSocket(url);
    this.cryptoWs = ws;

    ws.on('open', () => {
      console.log('[FeedHub] Connected to Binance live WebSocket streams');
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        const stream = msg.stream || '';
        const data = msg.data;
        if (!data) return;

        let targetSymbol = null;
        if (stream.startsWith('btcusdt')) targetSymbol = 'BTC';
        else if (stream.startsWith('ethusdt')) targetSymbol = 'ETH';
        else if (stream.startsWith('solusdt')) targetSymbol = 'SOL';
        else if (stream.startsWith('xrpusdt')) targetSymbol = 'XRP';
        else if (stream.startsWith('paxgusdt')) targetSymbol = 'XAU/USD';
        if (!targetSymbol) return;

        const asset = this.assets[targetSymbol];

        if (stream.includes('@aggTrade')) {
          const price = parseFloat(data.p);
          const qty = parseFloat(data.q);
          const usdValue = price * qty;
          const side = data.m ? 'SELL' : 'BUY';

          this._applyLiveCryptoTick(targetSymbol, price, qty, usdValue, side, data.a, data.T);
        } else if (stream.includes('@depth20')) {
          const bids = (data.bids || []).slice(0, 12).map(([p, q]) => {
            const fp = parseFloat(p);
            const fq = parseFloat(q);
            return { price: fp, qty: fq, usd: fp * fq };
          });
          const asks = (data.asks || []).slice(0, 12).map(([p, q]) => {
            const fp = parseFloat(p);
            const fq = parseFloat(q);
            return { price: fp, qty: fq, usd: fp * fq };
          });
          this._applyOrderbook(
            asset,
            bids,
            asks,
            targetSymbol === 'XAU/USD' ? 'PAXG/USD L2 Proxy' : 'Binance L2'
          );
        }
      } catch {
        // Ignore malformed frame
      }
    });

    ws.on('error', (err) => {
      console.error('[FeedHub] Binance WS error:', err.message);
    });

    ws.on('close', () => {
      console.warn('[FeedHub] Binance WS closed — reconnecting in 4s');
      this.reconnectTimer = setTimeout(() => this.connectCryptoWs(), 4000);
    });
  }

  _connectCoinbaseWs() {
    const ws = new WebSocket('wss://ws-feed.exchange.coinbase.com');
    this.cryptoWs = ws;

    ws.on('open', () => {
      console.log('[FeedHub] Connected to Coinbase Exchange live WebSocket');
      ws.send(
        JSON.stringify({
          type: 'subscribe',
          product_ids: ['BTC-USD', 'ETH-USD', 'SOL-USD', 'XRP-USD'],
          channels: ['matches', 'ticker'],
        })
      );
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        const pid = msg.product_id;
        const targetSymbol =
          pid === 'BTC-USD'
            ? 'BTC'
            : pid === 'ETH-USD'
            ? 'ETH'
            : pid === 'SOL-USD'
            ? 'SOL'
            : pid === 'XRP-USD'
            ? 'XRP'
            : null;
        if (!targetSymbol) return;

        if (msg.type === 'match' || msg.type === 'last_match') {
          const price = parseFloat(msg.price);
          const qty = parseFloat(msg.size);
          const usdValue = price * qty;
          // In Coinbase matches, side === 'sell' means maker was sell -> aggressor was BUY
          const side = msg.side === 'sell' ? 'BUY' : 'SELL';
          const ts = msg.time ? new Date(msg.time).getTime() : Date.now();
          this._applyLiveCryptoTick(targetSymbol, price, qty, usdValue, side, msg.trade_id, ts);
        } else if (msg.type === 'ticker') {
          const asset = this.assets[targetSymbol];
          const price = parseFloat(msg.price);
          const open24 = parseFloat(msg.open_24h);
          if (price && (!msg.time || Date.parse(msg.time) >= (asset.priceObservedAt || 0))) {
            asset.price = price;
            asset.priceReceivedAt = Date.now();
            asset.priceObservedAt = Date.parse(msg.time) || null;
          }
          if (open24) {
            asset.prevClose = open24;
            asset.changePct = Number((((price - open24) / open24) * 100).toFixed(2));
          }
          if (msg.high_24h) asset.high24h = parseFloat(msg.high_24h);
          if (msg.low_24h) asset.low24h = parseFloat(msg.low_24h);
          asset.lastUpdate = Date.now();
        }
      } catch {
        // ignore
      }
    });

    ws.on('error', (err) => {
      console.error('[FeedHub] Coinbase WS error:', err.message);
    });

    ws.on('close', () => {
      console.warn('[FeedHub] Coinbase WS closed — reconnecting in 4s');
      this.reconnectTimer = setTimeout(() => this.connectCryptoWs(), 4000);
    });
  }

  _applyLiveCryptoTick(targetSymbol, price, qty, usdValue, side, tradeId, ts) {
    const asset = this.assets[targetSymbol];
    if ((targetSymbol !== 'XAU/USD' || !asset.price) && ts >= (asset.priceObservedAt || 0)) {
      asset.priceObservedAt = ts;
      asset.priceReceivedAt = Date.now();
      asset.price = price;
      asset.lastUpdate = Date.now();
      if (asset.prevClose) {
        asset.changePct = Number(
          (((price - asset.prevClose) / asset.prevClose) * 100).toFixed(2)
        );
      }
      if (asset.candles.length > 0) {
        const lastC = asset.candles[asset.candles.length - 1];
        lastC.close = price;
        if (price > lastC.high) lastC.high = price;
        if (price < lastC.low) lastC.low = price;
      }
    }

    const threshold = WHALE_THRESHOLDS[targetSymbol] || 50000;
    if (usdValue >= threshold) {
      this._pushWhale(asset, {
        id: `${targetSymbol}-${tradeId || Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        symbol: targetSymbol,
        side,
        price,
        qty,
        usdValue: Math.round(usdValue),
        tag: targetSymbol === 'XAU/USD' ? 'Gold Whale (PAXG)' : 'Whale Print',
        ts: ts || Date.now(),
      });
    }
  }

  _applyOrderbook(asset, bids, asks, source) {
    const bidTotalUsd = bids.reduce((s, b) => s + b.usd, 0);
    const askTotalUsd = asks.reduce((s, a) => s + a.usd, 0);
    const total = bidTotalUsd + askTotalUsd;
    const imbalance = total > 0 ? (bidTotalUsd - askTotalUsd) / total : 0;

    // 30-second rolling orderbook persistence check to filter spoof walls
    const now = Date.now();
    asset.obHistory.push({ ts: now, imbalance });
    const cutoff = now - 30000;
    asset.obHistory = asset.obHistory.filter((h) => h.ts >= cutoff).slice(-40);

    let persistenceRatio = 1;
    let spoofSuspected = false;
    if (asset.obHistory.length >= 4 && Math.abs(imbalance) > 0.14) {
      const sign = imbalance > 0 ? 1 : -1;
      const consistent = asset.obHistory.filter(
        (h) => h.imbalance * sign > 0.12
      ).length;
      persistenceRatio = Number((consistent / asset.obHistory.length).toFixed(2));
      if (Math.abs(imbalance) > 0.25 && persistenceRatio < 0.65) {
        spoofSuspected = true;
      }
    }

    asset.orderbook = {
      receivedAt: Date.now(),
      bids,
      asks,
      bidTotalUsd: Math.round(bidTotalUsd),
      askTotalUsd: Math.round(askTotalUsd),
      imbalance,
      persistenceRatio,
      spoofSuspected,
      source,
    };
  }

  async fetchKrakenCrossVenue() {
    try {
      const res = await fetch(`${KRAKEN_TICKER}?pair=XBTUSD,ETHUSD,SOLUSD,XRPUSD`, {
        headers: { 'User-Agent': 'MoonTradeDesk/1.0' },
      });
      if (!res.ok) return;
      const json = await res.json();
      const result = json?.result || {};
      const pairs = [
        ['BTC', result.XXBTZUSD || result.XBTUSD],
        ['ETH', result.XETHZUSD || result.ETHUSD],
        ['SOL', result.SOLUSD],
        ['XRP', result.XXRPZUSD || result.XRPUSD],
      ];
      for (const [sym, info] of pairs) {
        const kPrice = info?.c?.[0] ? parseFloat(info.c[0]) : null;
        const asset = this.assets[sym];
        if (kPrice && asset?.price) {
          asset.crossVenuePrice = kPrice;
          asset.venueDivergencePct = Number(
            (Math.abs((asset.price - kPrice) / kPrice) * 100).toFixed(3)
          );
        }
      }
    } catch (err) {
      logStepFailure('FeedHub', 'fetchKrakenCrossVenue', err);
    }
  }

  _pushWhale(asset, event) {
    if (asset.whales.some((w) => w.id === event.id)) return;
    asset.whales.unshift(event);
    if (asset.whales.length > 40) asset.whales.length = 40;
  }

  async fetchCryptoKlinesAnd24h() {
    if (this.cryptoProvider === 'coinbase') {
      await Promise.allSettled([
        this._fetchCoinbaseCandlesAndBook('BTC-USD', 'BTC'),
        this._fetchCoinbaseCandlesAndBook('ETH-USD', 'ETH'),
        this._fetchCoinbaseCandlesAndBook('SOL-USD', 'SOL'),
        this._fetchCoinbaseCandlesAndBook('XRP-USD', 'XRP'),
      ]);
      return;
    }

    await Promise.allSettled([
      this._fetchBinanceKlines('BTCUSDT', 'BTC'),
      this._fetchBinanceKlines('ETHUSDT', 'ETH'),
      this._fetchBinanceKlines('SOLUSDT', 'SOL'),
      this._fetchBinanceKlines('XRPUSDT', 'XRP'),
      this._fetchBinance24h('BTCUSDT', 'BTC'),
      this._fetchBinance24h('ETHUSDT', 'ETH'),
      this._fetchBinance24h('SOLUSDT', 'SOL'),
      this._fetchBinance24h('XRPUSDT', 'XRP'),
    ]);
  }

  async _fetchWithBackoff(sourceKey, url, options = {}) {
    const state = this.rateLimitBackoff[sourceKey] || { until: 0, delayMs: 15000, limited: false };
    const now = Date.now();
    if (now < state.until) {
      return null;
    }

    const res = await fetch(url, options);
    if (res.status === 429 || res.status === 503) {
      const retryAfterSec = parseInt(res.headers.get('retry-after') || '0', 10);
      const nextDelay = retryAfterSec > 0 ? retryAfterSec * 1000 : Math.min(state.delayMs * 2, 120000);
      this.rateLimitBackoff[sourceKey] = {
        until: now + nextDelay,
        delayMs: nextDelay,
        limited: true,
        lastStatus: res.status,
      };
      logStepFailure('FeedHub', `${sourceKey} rate-limited (HTTP ${res.status}, backoff ${Math.round(nextDelay / 1000)}s)`, new Error(`HTTP ${res.status}`));
      return null;
    }

    if (res.ok && state.limited) {
      this.rateLimitBackoff[sourceKey] = { until: 0, delayMs: 15000, limited: false };
    }
    return res;
  }

  async _fetchBinanceKlines(binanceSymbol, targetSymbol) {
    try {
      const res = await this._fetchWithBackoff(
        `binance:${targetSymbol}`,
        `${BINANCE_REST}/api/v3/klines?symbol=${binanceSymbol}&interval=5m&limit=65`
      );
      if (!res) return;
      if (res.status === 451) {
        this.cryptoProvider = 'coinbase';
        return;
      }
      if (!res.ok) return;
      const rows = await res.json();
      const asset = this.assets[targetSymbol];
      asset.candles = rows.map((r) => ({
        ts: r[0],
        open: parseFloat(r[1]),
        high: parseFloat(r[2]),
        low: parseFloat(r[3]),
        close: parseFloat(r[4]),
        volume: parseFloat(r[5]),
      }));
      if (asset.candles.length > 0 && !asset.price) {
        asset.price = asset.candles[asset.candles.length - 1].close;
        asset.priceReceivedAt = Date.now();
        asset.priceObservedAt = Math.min(Date.now() + (this.clockOffsetMs || 0), asset.candles.at(-1).ts + 300000);
      }
      asset.lastUpdate = Date.now();
    } catch (e) {
      console.error(`[FeedHub] Binance klines error (${targetSymbol}):`, e.message);
    }
  }

  async _fetchBinance24h(binanceSymbol, targetSymbol) {
    try {
      const res = await fetch(`${BINANCE_REST}/api/v3/ticker/24hr?symbol=${binanceSymbol}`);
      if (!res.ok) return;
      const d = await res.json();
      const asset = this.assets[targetSymbol];
      asset.prevClose = parseFloat(d.openPrice);
      asset.changePct = Number(parseFloat(d.priceChangePercent).toFixed(2));
      asset.high24h = parseFloat(d.highPrice);
      asset.low24h = parseFloat(d.lowPrice);
      asset.volume24h = Math.round(parseFloat(d.quoteVolume));
    } catch (err) {
      logStepFailure('FeedHub', `fetchBinance24h(${targetSymbol})`, err);
    }
  }

  async _fetchCoinbaseCandlesAndBook(productId, targetSymbol) {
    try {
      const asset = this.assets[targetSymbol];
      const [cRes, bRes] = await Promise.all([
        fetch(`${COINBASE_REST}/products/${productId}/candles?granularity=300`, {
          headers: { 'User-Agent': 'MoonTradeDesk/1.0' },
        }),
        fetch(`${COINBASE_REST}/products/${productId}/book?level=2`, {
          headers: { 'User-Agent': 'MoonTradeDesk/1.0' },
        }),
      ]);

      if (cRes.ok) {
        const rows = await cRes.json();
        // Coinbase returns [time, low, high, open, close, volume] newest first
        asset.candles = rows
          .slice(0, 65)
          .reverse()
          .map((r) => ({
            ts: r[0] * 1000,
            low: Number(r[1]),
            high: Number(r[2]),
            open: Number(r[3]),
            close: Number(r[4]),
            volume: Number(r[5]),
          }));
        if (asset.candles.length > 0 && !asset.price) {
          asset.price = asset.candles[asset.candles.length - 1].close;
          asset.priceReceivedAt = Date.now();
          asset.priceObservedAt = Math.min(Date.now() + (this.clockOffsetMs || 0), asset.candles.at(-1).ts + 300000);
        }
      }

      if (bRes.ok) {
        const book = await bRes.json();
        const bids = (book.bids || []).slice(0, 12).map(([p, q]) => {
          const fp = parseFloat(p);
          const fq = parseFloat(q);
          return { price: fp, qty: fq, usd: fp * fq };
        });
        const asks = (book.asks || []).slice(0, 12).map(([p, q]) => {
          const fp = parseFloat(p);
          const fq = parseFloat(q);
          return { price: fp, qty: fq, usd: fp * fq };
        });
        this._applyOrderbook(asset, bids, asks, 'Coinbase L2');
      }
      asset.lastUpdate = Date.now();
    } catch (e) {
      console.error(`[FeedHub] Coinbase fallback error (${targetSymbol}):`, e.message);
    }
  }

  async fetchFuturesDerivatives() {
    try {
      for (const [fSym, target] of [
        ['BTCUSDT', 'BTC'],
        ['ETHUSDT', 'ETH'],
        ['SOLUSDT', 'SOL'],
        ['XRPUSDT', 'XRP'],
      ]) {
        const asset = this.assets[target];
        const [premRes, oiRes, lsRes] = await Promise.allSettled([
          fetch(`${BINANCE_FAPI}/fapi/v1/premiumIndex?symbol=${fSym}`),
          fetch(`${BINANCE_FAPI}/fapi/v1/openInterest?symbol=${fSym}`),
          fetch(
            `${BINANCE_FAPI}/futures/data/topLongShortAccountRatio?symbol=${fSym}&period=15m&limit=1`
          ),
        ]);

        if (premRes.status === 'fulfilled' && premRes.value.ok) {
          const d = await premRes.value.json();
          if (d.lastFundingRate !== undefined) {
            asset.fundingRate = parseFloat(d.lastFundingRate);
          }
        }
        if (oiRes.status === 'fulfilled' && oiRes.value.ok) {
          const d = await oiRes.value.json();
          if (d.openInterest && asset.price) {
            asset.openInterestUsd = Math.round(parseFloat(d.openInterest) * asset.price);
          }
        }
        if (lsRes.status === 'fulfilled' && lsRes.value.ok) {
          const arr = await lsRes.value.json();
          if (Array.isArray(arr) && arr[0]?.longShortRatio) {
            asset.longShortRatio = Number(parseFloat(arr[0].longShortRatio).toFixed(2));
          }
        }
      }
    } catch {
      // Optional futures derivatives
    }
  }

  async fetchYahooAsset(yahooTicker, targetSymbol) {
    try {
      const url = `${YAHOO_CHART}/${encodeURIComponent(yahooTicker)}?interval=5m&range=1d&includePrePost=true`;
      const res = await this._fetchWithBackoff(`yahoo:${targetSymbol}`, url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
      });
      if (!res || !res.ok) return;
      const json = await res.json();
      const result = json?.chart?.result?.[0];
      if (!result) return;

      const meta = result.meta || {};
      const timestamps = result.timestamp || [];
      const quote = result.indicators?.quote?.[0] || {};
      const asset = this.assets[targetSymbol];

      const candles = [];
      for (let i = 0; i < timestamps.length; i++) {
        const o = quote.open?.[i];
        const h = quote.high?.[i];
        const l = quote.low?.[i];
        const c = quote.close?.[i];
        const v = quote.volume?.[i] ?? 0;
        if (o != null && h != null && l != null && c != null) {
          candles.push({
            ts: timestamps[i] * 1000,
            open: Number(o.toFixed(4)),
            high: Number(h.toFixed(4)),
            low: Number(l.toFixed(4)),
            close: Number(c.toFixed(4)),
            volume: v,
          });
        }
      }

      if (candles.length > 0) {
        asset.candles = candles.slice(-72);
        // Compute 30-min Opening Range (first 6 five-minute bars of regular session) for equities
        if (asset.assetClass === 'Stock') {
          const regStartMs = (meta.currentTradingPeriod?.regular?.start || 0) * 1000;
          if (regStartMs > 0) {
            const orbBars = candles.filter(
              (c) => c.ts >= regStartMs && c.ts < regStartMs + 30 * 60 * 1000
            );
            if (orbBars.length >= 2) {
              asset.orbHigh = Math.max(...orbBars.map((c) => c.high));
              asset.orbLow = Math.min(...orbBars.map((c) => c.low));
            }
          }
        }
      }

      const lastBarClose = candles.length ? candles[candles.length - 1].close : null;
      const prevClose = meta.chartPreviousClose ?? meta.previousClose ?? lastBarClose ?? asset.price;

      // Determine market state cleanly first so we pick the right live price
      if (targetSymbol === 'XAU/USD' || targetSymbol === 'XAG/USD') {
        asset.marketState = 'LIVE SPOT';
      } else {
        const now = Math.floor((Date.now() + (this.clockOffsetMs || 0)) / 1000);
        const reg = meta.currentTradingPeriod?.regular;
        if (reg && now >= reg.start && now <= reg.end) {
          asset.marketState = 'REGULAR';
        } else {
          const pre = meta.currentTradingPeriod?.pre;
          const post = meta.currentTradingPeriod?.post;
          if (pre && now >= pre.start && now <= pre.end) asset.marketState = 'PRE-MARKET';
          else if (post && now >= post.start && now <= post.end) asset.marketState = 'AFTER-HOURS';
          else asset.marketState = 'CLOSED';
        }
      }

      // Align live price with Moon.com:
      // - Equities outside REGULAR hours: use latest pre/post-market candle close (or Hyperliquid xyz oracle) instead of frozen 4pm regularMarketPrice
      // - Gold (XAU/USD): rebase GC=F futures to Spot XAU/USD using Hyperliquid xyz:GOLD oracle when available
      const hlData = this.hl.getForSymbol(targetSymbol);
      let livePrice =
        asset.marketState === 'REGULAR'
          ? meta.regularMarketPrice ?? lastBarClose ?? asset.price
          : lastBarClose ?? hlData?.oraclePx ?? meta.regularMarketPrice ?? asset.price;

      let usedHlOracle = false;
      if (
        (targetSymbol === 'XAU/USD' || targetSymbol === 'XAG/USD') &&
        hlData?.oraclePx > 0 &&
        lastBarClose > 0
      ) {
        const futuresBasis = lastBarClose - hlData.oraclePx;
        const maxBasis = targetSymbol === 'XAU/USD' ? 150 : 5;
        // Rebase futures candles to Spot using Hyperliquid oracle so chart & TP/SL match spot
        if (Math.abs(futuresBasis) < maxBasis) {
          asset.candles = asset.candles.map((c) => ({
            ...c,
            open: Number((c.open - futuresBasis).toFixed(2)),
            high: Number((c.high - futuresBasis).toFixed(2)),
            low: Number((c.low - futuresBasis).toFixed(2)),
            close: Number((c.close - futuresBasis).toFixed(2)),
          }));
          livePrice = Number(hlData.oraclePx.toFixed(2));
          usedHlOracle = true;
        }
      }

      if (livePrice > 0 && (lastBarClose || meta.regularMarketPrice || hlData?.oraclePx)) {
        asset.price = livePrice;
        asset.priceReceivedAt = Date.now();
        asset.priceObservedAt =
          usedHlOracle && hlData?.updatedAt
            ? hlData.updatedAt
            : asset.marketState === 'REGULAR' && meta.regularMarketTime
            ? meta.regularMarketTime * 1000
            : Math.min(Date.now() + (this.clockOffsetMs || 0), (asset.candles.at(-1)?.ts || 0) + 300000);
      }
      asset.prevClose = prevClose;
      asset.changePct =
        prevClose > 0 ? Number((((livePrice - prevClose) / prevClose) * 100).toFixed(2)) : 0;
      asset.high24h = meta.regularMarketDayHigh ?? null;
      asset.low24h = meta.regularMarketDayLow ?? null;
      asset.sessionOpen = asset.candles.length ? asset.candles[0].open : prevClose;
      asset.volume24h = meta.regularMarketVolume ?? null;

      if (candles.length >= 12) {
        const dayVol = meta.regularMarketVolume || 0;
        const recent = candles.slice(-24);
        // Filter out Yahoo's occasional corrupted cumulative-volume spikes (>18% of full-day volume in one 5m bar)
        const cleanBars = recent.filter(
          (c) => c.volume > 0 && (dayVol <= 0 || c.volume < dayVol * 0.18)
        );
        const medianVol = calcMedian(cleanBars.map((c) => c.volume));
        const latestBar = cleanBars[cleanBars.length - 1];
        asset.rvol =
          medianVol > 0 && latestBar
            ? Number((latestBar.volume / medianVol).toFixed(2))
            : null;

        for (const bar of cleanBars.slice(-8)) {
          if (medianVol > 0 && bar.volume >= medianVol * 2.0 && bar.volume <= medianVol * 15) {
            const side = bar.close >= bar.open ? 'BUY' : 'SELL';
            const rvol = Number((bar.volume / medianVol).toFixed(1));
            const usdValue = Math.round(bar.volume * bar.close);
            this._pushWhale(asset, {
              id: `${targetSymbol}-bar-${bar.ts}`,
              symbol: targetSymbol,
              side,
              price: bar.close,
              qty: bar.volume,
              usdValue,
              tag: `Sweep ${rvol}x`,
              ts: bar.ts,
            });
          }
        }

        if (asset.assetClass === 'Stock') {
          let upVol = 0;
          let downVol = 0;
          for (const bar of cleanBars.slice(-10)) {
            if (bar.close >= bar.open) upVol += bar.volume * bar.close;
            else downVol += bar.volume * bar.close;
          }
          const tot = upVol + downVol;
          asset.orderbook = {
            bids: [],
            asks: [],
            bidTotalUsd: Math.round(upVol),
            askTotalUsd: Math.round(downVol),
            imbalance: tot > 0 ? (upVol - downVol) / tot : 0,
            source: '10-Bar Buy/Sell Flow',
          };
        }
      }

      asset.lastUpdate = Date.now();
    } catch (e) {
      console.error(`[FeedHub] Yahoo fetch error (${targetSymbol}):`, e.message);
    }
  }

  async fetchAll1hCandles() {
    await Promise.allSettled([
      this._fetchCrypto1h('BTCUSDT', 'BTC-USD', 'BTC'),
      this._fetchCrypto1h('ETHUSDT', 'ETH-USD', 'ETH'),
      this._fetchCrypto1h('SOLUSDT', 'SOL-USD', 'SOL'),
      this._fetchCrypto1h('XRPUSDT', 'XRP-USD', 'XRP'),
      this._fetchYahoo1h('NVDA', 'NVDA'),
      this._fetchYahoo1h('PLTR', 'PLTR'),
      this._fetchYahoo1h('AMD', 'AMD'),
      this._fetchYahoo1h('META', 'META'),
      this._fetchYahoo1h('TSLA', 'TSLA'),
      this._fetchYahoo1h('GC=F', 'XAU/USD'),
      this._fetchYahoo1h('SI=F', 'XAG/USD'),
    ]);
  }

  async _fetchCrypto1h(binanceSym, coinbaseSym, targetSymbol) {
    try {
      const asset = this.assets[targetSymbol];
      if (this.cryptoProvider === 'coinbase') {
        const res = await fetch(
          `${COINBASE_REST}/products/${coinbaseSym}/candles?granularity=3600`,
          { headers: { 'User-Agent': 'MoonTradeDesk/1.0' } }
        );
        if (!res.ok) return;
        const rows = await res.json();
        asset.candles1h = rows
          .slice(0, 48)
          .reverse()
          .map((r) => ({
            ts: r[0] * 1000,
            low: Number(r[1]),
            high: Number(r[2]),
            open: Number(r[3]),
            close: Number(r[4]),
            volume: Number(r[5]),
          }));
        return;
      }

      const res = await fetch(
        `${BINANCE_REST}/api/v3/klines?symbol=${binanceSym}&interval=1h&limit=48`
      );
      if (!res.ok) return;
      const rows = await res.json();
      asset.candles1h = rows.map((r) => ({
        ts: r[0],
        open: parseFloat(r[1]),
        high: parseFloat(r[2]),
        low: parseFloat(r[3]),
        close: parseFloat(r[4]),
        volume: parseFloat(r[5]),
      }));
    } catch (err) {
      logStepFailure('FeedHub', `fetchCrypto1h(${targetSymbol})`, err);
    }
  }

  async _fetchYahoo1h(yahooTicker, targetSymbol) {
    try {
      const url = `${YAHOO_CHART}/${encodeURIComponent(yahooTicker)}?interval=60m&range=5d`;
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!res.ok) return;
      const json = await res.json();
      const result = json?.chart?.result?.[0];
      if (!result) return;
      const timestamps = result.timestamp || [];
      const quote = result.indicators?.quote?.[0] || {};
      const bars = [];
      for (let i = 0; i < timestamps.length; i++) {
        const o = quote.open?.[i];
        const h = quote.high?.[i];
        const l = quote.low?.[i];
        const c = quote.close?.[i];
        const v = quote.volume?.[i] ?? 0;
        if (o != null && h != null && l != null && c != null) {
          bars.push({ ts: timestamps[i] * 1000, open: o, high: h, low: l, close: c, volume: v });
        }
      }
      if (bars.length > 0) {
        this.assets[targetSymbol].candles1h = bars.slice(-48);
      }
    } catch (err) {
      logStepFailure('FeedHub', `fetchYahoo1h(${targetSymbol})`, err);
    }
  }

  async fetchAllNews() {
    await Promise.allSettled([
      this._fetchYahooNews('NVDA', 'NVDA'),
      this._fetchYahooNews('PLTR', 'PLTR'),
      this._fetchYahooNews('AMD', 'AMD'),
      this._fetchYahooNews('META', 'META'),
      this._fetchYahooNews('TSLA', 'TSLA'),
      this._fetchYahooNews('XAU/USD', 'GC=F'),
      this._fetchYahooNews('XAG/USD', 'SI=F'),
      this._fetchGoogleRssNews('BTC', 'Bitcoin BTC price market'),
      this._fetchGoogleRssNews('ETH', 'Ethereum ETH price market'),
      this._fetchGoogleRssNews('SOL', 'Solana SOL crypto price'),
      this._fetchGoogleRssNews('XRP', 'XRP Ripple crypto price'),
    ]);
  }

  async _fetchGoogleRssNews(targetSymbol, query) {
    try {
      const url = `https://news.google.com/rss/search?q=${encodeURIComponent(
        query
      )}&hl=en-US&gl=US&ceid=US:en`;
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!res.ok) return;
      const xml = await res.text();
      const matches = [
        ...xml.matchAll(
          /<item>[\s\S]*?<title>(.*?)<\/title>[\s\S]*?<link>(.*?)<\/link>[\s\S]*?<pubDate>(.*?)<\/pubDate>/g
        ),
      ];
      const parseXmlEntities = (s) =>
        s
          .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
          .replace(/&amp;/g, '&')
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
          .replace(/&apos;/g, "'")
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>');

      const items = matches.slice(0, 5).map((m, idx) => {
        const rawTitle = parseXmlEntities(m[1]);
        const parts = rawTitle.split(' - ');
        const publisher = parts.length > 1 ? parts.pop() : 'Crypto Wire';
        const title = parts.join(' - ') || rawTitle;
        const link = parseXmlEntities(m[2]);
        const ts = Date.parse(m[3]) || Date.now();
        return {
          id: `${targetSymbol}-rss-${idx}-${ts}`,
          title,
          publisher,
          link,
          ts,
        };
      });
      if (items.length > 0) {
        this.assets[targetSymbol].news = items;
      }
    } catch (err) {
      logStepFailure('FeedHub', `fetchGoogleRssNews(${targetSymbol})`, err);
    }
  }

  async _fetchYahooNews(targetSymbol, query) {
    try {
      const url = `${YAHOO_SEARCH}?q=${encodeURIComponent(query)}&quotesCount=0&newsCount=12`;
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!res.ok) return;
      const json = await res.json();
      const kw = NEWS_KEYWORDS[targetSymbol];
      const raw = (json?.news || []).map((n) => ({
        id: n.uuid || n.link,
        title: n.title,
        publisher: n.publisher || 'Market Wire',
        link: n.link,
        ts: n.providerPublishTime ? n.providerPublishTime * 1000 : Date.now(),
      }));
      const matched = kw ? raw.filter((n) => kw.test(n.title)) : raw;
      const items = (matched.length >= 2 ? matched : raw).slice(0, 5);
      if (items.length > 0) {
        this.assets[targetSymbol].news = items;
      }
    } catch (err) {
      logStepFailure('FeedHub', `fetchYahooNews(${targetSymbol})`, err);
    }
  }

  async fetchBenchmarks() {
    await Promise.allSettled([
      this._fetchBenchmark('QQQ', 'QQQ'),
      this._fetchBenchmark('DX-Y.NYB', 'DXY'),
      this._fetchBenchmark('^TNX', 'US10Y'),
      this._fetchBenchmark('^VIX', 'VIX'),
      this._fetchBenchmark('SMH', 'SMH'),
    ]);
    this._computeEthBtcBenchmark();
  }

  _computeEthBtcBenchmark() {
    const eth = this.assets.ETH;
    const btc = this.assets.BTC;
    if (!eth?.price || !btc?.price || btc.price <= 0) return;
    const ratio = Number((eth.price / btc.price).toFixed(5));
    const eth1h = eth.candles?.length >= 13 ? eth.candles[eth.candles.length - 13].close : null;
    const btc1h = btc.candles?.length >= 13 ? btc.candles[btc.candles.length - 13].close : null;
    let ret1h = 0;
    if (eth1h > 0 && btc1h > 0) {
      const r1h = eth1h / btc1h;
      ret1h = Number((((ratio - r1h) / r1h) * 100).toFixed(2));
    }
    const changePct = Number(((eth.changePct || 0) - (btc.changePct || 0)).toFixed(2));
    let trend = 'NEUTRAL';
    if (ret1h >= 0.35) trend = 'BULLISH';
    else if (ret1h <= -0.35) trend = 'BEARISH';
    this.benchmarks.ETH_BTC = { price: ratio, changePct, ret15m: 0, ret1h, trend };
  }

  async _fetchBenchmark(yahooSym, key) {
    try {
      const url = `${YAHOO_CHART}/${encodeURIComponent(yahooSym)}?interval=5m&range=1d`;
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!res.ok) return;
      const json = await res.json();
      const result = json?.chart?.result?.[0];
      if (!result) return;
      const meta = result.meta || {};
      const closes = (result.indicators?.quote?.[0]?.close || []).filter((v) => v != null);
      const live = meta.regularMarketPrice ?? closes[closes.length - 1];
      const prev = meta.chartPreviousClose ?? meta.previousClose ?? live;
      if (!live) return;

      const c15 = closes.length >= 4 ? closes[closes.length - 4] : live;
      const c1h = closes.length >= 13 ? closes[closes.length - 13] : closes[0] || live;
      const ret15m = c15 > 0 ? Number((((live - c15) / c15) * 100).toFixed(2)) : 0;
      const ret1h = c1h > 0 ? Number((((live - c1h) / c1h) * 100).toFixed(2)) : 0;
      const changePct = prev > 0 ? Number((((live - prev) / prev) * 100).toFixed(2)) : 0;

      let trend = 'NEUTRAL';
      if (ret1h > 0.15 && ret15m >= 0) trend = 'BULLISH';
      else if (ret1h < -0.15 && ret15m <= 0) trend = 'BEARISH';

      this.benchmarks[key] = { price: live, changePct, ret15m, ret1h, trend };
    } catch (err) {
      logStepFailure('FeedHub', `fetchBenchmark(${key})`, err);
    }
  }

  async fetchDailyModelBars() {
    const fetchOne = async (yahooSym) => {
      try {
        const url = `${YAHOO_CHART}/${encodeURIComponent(yahooSym)}?interval=1d&range=6mo`;
        const res = await this._fetchWithBackoff(`yahoo-daily:${yahooSym}`, url, {
          headers: { 'User-Agent': 'Mozilla/5.0' },
        });
        if (!res || !res.ok) return [];
        const json = await res.json();
        const result = json?.chart?.result?.[0];
        if (!result) return [];
        const ts = result.timestamp || [];
        const q = result.indicators?.quote?.[0] || {};
        const bars = [];
        for (let i = 0; i < ts.length; i++) {
          if (q.open?.[i] != null && q.high?.[i] != null && q.low?.[i] != null && q.close?.[i] != null) {
            bars.push({
              ts: ts[i] * 1000,
              open: q.open[i],
              high: q.high[i],
              low: q.low[i],
              close: q.close[i],
              volume: q.volume?.[i] ?? 0,
            });
          }
        }
        return bars;
      } catch (err) {
        logStepFailure('FeedHub', `fetchDailyModelBars(${yahooSym})`, err);
        return [];
      }
    };

    const [nvda, pltr, amd, meta, tsla, qqq, spy, vix] = await Promise.all([
      fetchOne('NVDA'),
      fetchOne('PLTR'),
      fetchOne('AMD'),
      fetchOne('META'),
      fetchOne('TSLA'),
      fetchOne('QQQ'),
      fetchOne('SPY'),
      fetchOne('^VIX'),
    ]);
    if (nvda.length) this.assets.NVDA.dailyCandles = nvda;
    if (pltr.length) this.assets.PLTR.dailyCandles = pltr;
    if (amd.length) this.assets.AMD.dailyCandles = amd;
    if (meta.length) this.assets.META.dailyCandles = meta;
    if (tsla.length) this.assets.TSLA.dailyCandles = tsla;
    if (qqq.length) this.dailyBenchmarks.QQQ = qqq;
    if (spy.length) this.dailyBenchmarks.SPY = spy;
    if (vix.length) this.dailyBenchmarks.VIX = vix;
  }

  async fetchFearGreed() {
    try {
      const res = await fetch('https://api.alternative.me/fng/?limit=1');
      if (!res.ok) return;
      const json = await res.json();
      const item = json?.data?.[0];
      if (item) {
        this.globalSentiment = {
          fearGreedValue: parseInt(item.value, 10),
          fearGreedLabel: item.value_classification,
          updatedAt: Date.now(),
        };
      }
    } catch (err) {
      logStepFailure('FeedHub', 'fetchFearGreed', err);
    }
  }

  getHealth() {
    return {
      ok: true,
      uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
      cryptoProvider: this.cryptoProvider,
      feeds: Object.fromEntries(
        Object.entries(this.assets).map(([sym, a]) => [
          sym,
          {
            price: a.price,
            marketState: a.marketState,
            candles: a.candles.length,
            whales: a.whales.length,
            news: a.news.length,
            lastUpdate: a.lastUpdate,
          },
        ])
      ),
    };
  }

  getSnapshot() {
    const now = Date.now();
    const assetsWithHl = {};
    let anyStale = false;

    for (const [sym, a] of Object.entries(this.assets)) {
      const offset = this.clockOffsetMs || 0;
      const observed = a.priceObservedAt ? a.priceObservedAt - offset : a.priceReceivedAt;
      const isStale = !observed || !a.priceReceivedAt || now - a.priceReceivedAt > 90000 || now - observed > 90000 || observed > now + 5000;
      if (isStale) anyStale = true;
      assetsWithHl[sym] = {
        ...a,
        priceSourceTs: a.priceObservedAt,
        priceObservedAt: observed,
        clockOffsetMs: offset,
        stale: isStale,
        hyperliquid: this.hl.getForSymbol(sym),
      };
    }

    const rateLimitedSources = Object.entries(this.rateLimitBackoff)
      .filter(([, st]) => st.limited && now < st.until)
      .map(([k]) => k);

    return {
      ts: now,
      stale: anyStale || rateLimitedSources.length > 0,
      rateLimitedSources,
      cryptoProvider: this.cryptoProvider,
      globalSentiment: this.globalSentiment,
      benchmarks: this.benchmarks,
      dailyBenchmarks: this.dailyBenchmarks,
      assets: assetsWithHl,
    };
  }
}
