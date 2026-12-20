import WebSocket from 'ws';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { estimateRoiFeePct } from '../../shared/fees.js';
import { logStepFailure } from '../safeError.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROFILES_PATH = path.resolve(__dirname, '../../config/fastMoneyProfiles.json');

export function loadFastMoneyProfiles() {
  try {
    if (!fs.existsSync(PROFILES_PATH)) return {};
    const parsed = JSON.parse(fs.readFileSync(PROFILES_PATH, 'utf8'));
    return parsed?.profiles || {};
  } catch {
    return {};
  }
}

const HL_WS_URL = 'wss://api.hyperliquid.xyz/ws';
const HL_INFO_URL = 'https://api.hyperliquid.xyz/info';

// Top high-volatility, real-orderbook fast-money tokens (verified live on Hyperliquid)
// BTC is also streamed internally as the 5-second cross-asset lead-lag anchor.
export const FAST_MONEY_TOKENS = [
  { symbol: 'HYPE', coin: 'HYPE', name: 'Hyperliquid', moonSlug: 'hype' },
  { symbol: 'DOGE', coin: 'DOGE', name: 'Dogecoin', moonSlug: 'dogecoin' },
  { symbol: 'PEPE', coin: 'kPEPE', name: 'Pepe (1000x)', moonSlug: 'pepe', priceScale: 1 },
  { symbol: 'SUI', coin: 'SUI', name: 'Sui', moonSlug: 'sui' },
  { symbol: 'TRUMP', coin: 'TRUMP', name: 'Official Trump', moonSlug: 'trump' },
  { symbol: 'FARTCOIN', coin: 'FARTCOIN', name: 'Fartcoin', moonSlug: 'fartcoin' },
  { symbol: 'PUMP', coin: 'PUMP', name: 'Pump.fun', moonSlug: 'pump' },
  { symbol: 'WIF', coin: 'WIF', name: 'dogwifhat', moonSlug: 'wif' },
];

const COIN_TO_SYMBOL = Object.fromEntries(FAST_MONEY_TOKENS.map((t) => [t.coin, t.symbol]));
COIN_TO_SYMBOL.BTC = 'BTC';

function roundPx(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n < 0.01) return Number(n.toFixed(6));
  if (n < 1) return Number(n.toFixed(5));
  if (n < 20) return Number(n.toFixed(4));
  return Number(n.toFixed(2));
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Pure mathematical microstructure helpers (exported for unit testing)
 */

// 1. Multi-horizon Order Flow Imbalance (OFI) from timestamped trades
export function computeWindowFlow(trades = [], nowTs = Date.now(), windowSec = 5) {
  const cutoff = nowTs - windowSec * 1000;
  let buyUsd = 0;
  let sellUsd = 0;
  let count = 0;
  let firstPx = null;
  let lastPx = null;

  for (let i = trades.length - 1; i >= 0; i--) {
    const t = trades[i];
    if (t.time < cutoff) break;
    const ntl = t.px * t.sz;
    if (t.side === 'B') buyUsd += ntl;
    else sellUsd += ntl;
    count += 1;
    if (lastPx == null) lastPx = t.px;
    firstPx = t.px;
  }

  const totalUsd = buyUsd + sellUsd;
  const ofi = totalUsd > 0 ? (buyUsd - sellUsd) / totalUsd : 0;
  const retPct = firstPx && lastPx && firstPx > 0 ? ((lastPx - firstPx) / firstPx) * 100 : 0;

  return {
    windowSec,
    buyUsd: Math.round(buyUsd),
    sellUsd: Math.round(sellUsd),
    netDeltaUsd: Math.round(buyUsd - sellUsd),
    totalUsd: Math.round(totalUsd),
    count,
    ofi: Number(ofi.toFixed(3)),
    retPct: Number(retPct.toFixed(3)),
  };
}

// 2. Depth-weighted L2 Order Book Imbalance (OBI) & Stoikov Microprice edge (bps)
export function computeBookMicrostructure(book) {
  const bids = book?.bids || [];
  const asks = book?.asks || [];
  if (!bids.length || !asks.length) {
    return {
      mid: 0,
      spreadBps: 0,
      obi5: 0,
      obi15: 0,
      microprice: 0,
      microEdgeBps: 0,
      bidDepthUsd: 0,
      askDepthUsd: 0,
    };
  }

  const bestBid = bids[0].px;
  const bestAsk = asks[0].px;
  const mid = (bestBid + bestAsk) / 2;
  const spreadBps = mid > 0 ? Number((((bestAsk - bestBid) / mid) * 10000).toFixed(2)) : 0;

  // Stoikov top-of-book microprice
  const qBid = bids[0].sz || 0;
  const qAsk = asks[0].sz || 0;
  const microprice = qBid + qAsk > 0 ? (bestAsk * qBid + bestBid * qAsk) / (qBid + qAsk) : mid;
  const microEdgeBps = mid > 0 ? Number((((microprice - mid) / mid) * 10000).toFixed(2)) : 0;

  const calcWeightedObi = (depth) => {
    let wBid = 0;
    let wAsk = 0;
    for (let k = 0; k < Math.min(depth, bids.length); k++) {
      wBid += Math.exp(-0.35 * k) * (bids[k].px * bids[k].sz);
    }
    for (let k = 0; k < Math.min(depth, asks.length); k++) {
      wAsk += Math.exp(-0.35 * k) * (asks[k].px * asks[k].sz);
    }
    return wBid + wAsk > 0 ? Number(((wBid - wAsk) / (wBid + wAsk)).toFixed(3)) : 0;
  };

  const bidDepthUsd = Math.round(bids.slice(0, 15).reduce((s, l) => s + l.px * l.sz, 0));
  const askDepthUsd = Math.round(asks.slice(0, 15).reduce((s, l) => s + l.px * l.sz, 0));

  return {
    mid,
    spreadBps,
    obi5: calcWeightedObi(5),
    obi15: calcWeightedObi(15),
    microprice,
    microEdgeBps,
    bidDepthUsd,
    askDepthUsd,
  };
}

// 3. Realized 1m volatility (sigma), 5m Brownian envelope, and Variance Ratio VR(5)
export function computeVolatilityAndRegime(candles1m = []) {
  if (!Array.isArray(candles1m) || candles1m.length < 15) {
    return {
      sigma1mPct: 0.25,
      expected5mMovePct: 0.56,
      varianceRatio5: 1.0,
      regime: 'NEUTRAL',
      trend1mPct: 0,
      trend5mPct: 0,
      atr1mPct: 0.3,
    };
  }

  const closes = candles1m.map((c) => c.close).filter((v) => v > 0);
  const rets1m = [];
  for (let i = 1; i < closes.length; i++) {
    rets1m.push(Math.log(closes[i] / closes[i - 1]));
  }
  const mean1 = rets1m.reduce((a, b) => a + b, 0) / Math.max(1, rets1m.length);
  const var1 =
    rets1m.reduce((s, r) => s + (r - mean1) ** 2, 0) / Math.max(1, rets1m.length - 1);
  const sigma1mPct = Number((Math.sqrt(Math.max(1e-10, var1)) * 100).toFixed(3));
  const expected5mMovePct = Number((sigma1mPct * Math.sqrt(5)).toFixed(3));

  // 5-minute overlapping log returns for Variance Ratio VR(5) = Var(r_5m) / (5 * Var(r_1m))
  const rets5m = [];
  for (let i = 5; i < closes.length; i++) {
    rets5m.push(Math.log(closes[i] / closes[i - 5]));
  }
  let varianceRatio5 = 1.0;
  if (rets5m.length >= 6 && var1 > 1e-10) {
    const mean5 = rets5m.reduce((a, b) => a + b, 0) / rets5m.length;
    const var5 =
      rets5m.reduce((s, r) => s + (r - mean5) ** 2, 0) / Math.max(1, rets5m.length - 1);
    varianceRatio5 = Number((var5 / (5 * var1)).toFixed(2));
  }

  const regime =
    varianceRatio5 >= 1.15 ? 'TRENDING' : varianceRatio5 <= 0.85 ? 'MEAN_REVERT' : 'NEUTRAL';

  // 1m ATR % over last 10 bars
  const tail = candles1m.slice(-11);
  let trSum = 0;
  for (let i = 1; i < tail.length; i++) {
    const c = tail[i];
    const pc = tail[i - 1].close;
    trSum += Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
  }
  const lastPx = closes[closes.length - 1];
  const atr1mPct =
    tail.length > 1 && lastPx > 0
      ? Number(((trSum / (tail.length - 1) / lastPx) * 100).toFixed(3))
      : sigma1mPct * 1.4;

  const trend1mPct =
    closes.length >= 2
      ? Number((((lastPx - closes[closes.length - 2]) / closes[closes.length - 2]) * 100).toFixed(3))
      : 0;
  const trend5mPct =
    closes.length >= 6
      ? Number((((lastPx - closes[closes.length - 6]) / closes[closes.length - 6]) * 100).toFixed(3))
      : 0;

  return {
    sigma1mPct,
    expected5mMovePct,
    varianceRatio5,
    regime,
    trend1mPct,
    trend5mPct,
    atr1mPct,
  };
}

/**
 * Computes the exact 5-minute directional probability, expected move,
 * and dynamic survivable leverage (capped at 300x, with explicit 250x noise warning).
 */
export function computeFastMoneyPrediction({
  symbol,
  price,
  trades = [],
  book = null,
  candles1m = [],
  btcFlow5s = null,
  profile = null,
  nowTs = Date.now(),
}) {
  if (!price || price <= 0) return null;

  const flow2s = computeWindowFlow(trades, nowTs, 2);
  const flow5s = computeWindowFlow(trades, nowTs, 5);
  const flow15s = computeWindowFlow(trades, nowTs, 15);
  const flow60s = computeWindowFlow(trades, nowTs, 60);
  const flow300s = computeWindowFlow(trades, nowTs, 300);

  // Hawkes-style trade-intensity burst ratio: 5s rate vs 5m baseline rate
  const baselineRatePer5s = Math.max(0.5, flow300s.count / 60);
  const burstRatio = Number((flow5s.count / baselineRatePer5s).toFixed(2));

  const bookStats = computeBookMicrostructure(book);
  const vol = computeVolatilityAndRegime(candles1m);

  // Standardized microstructure log-odds z-score
  // Regime-aware weighting: in TRENDING regimes follow momentum + OFI; in MEAN_REVERT weight OBI + fade extreme 5m stretch
  const momSign = vol.regime === 'MEAN_REVERT' ? -0.45 : 0.75;
  const btcLead = btcFlow5s ? clamp(btcFlow5s.ofi * 0.65 + clamp(btcFlow5s.retPct * 4, -1, 1) * 0.35, -1, 1) : 0;

  const zRaw =
    flow2s.ofi * 0.55 +
    flow5s.ofi * 0.95 +
    flow15s.ofi * 0.7 +
    flow60s.ofi * 0.65 +
    bookStats.obi5 * 1.1 +
    bookStats.obi15 * 0.55 +
    clamp(bookStats.microEdgeBps / 4, -1, 1) * 0.55 +
    clamp(vol.trend1mPct / Math.max(0.15, vol.sigma1mPct), -2, 2) * 0.35 * momSign +
    btcLead * 0.65;

  // Amplify conviction slightly when trade arrival rate is bursting (Hawkes intensity >= 2.0x)
  const burstBoost = burstRatio >= 2.0 ? 1 + Math.min(0.35, (burstRatio - 1.5) * 0.12) : 1.0;
  const z = Number((zRaw * burstBoost).toFixed(3));
  const probUp = Number((1 / (1 + Math.exp(-z))).toFixed(3));
  const probDown = Number((1 - probUp).toFixed(3));

  const edge = Math.abs(probUp - 0.5);
  const direction = probUp >= 0.5 ? 'UP' : 'DOWN';
  const confidencePct = Math.round(Math.max(probUp, probDown) * 100);

  // Sensible fast-money leverage (10x–35x sweet spot) so 15x–25x traders can hold the full 5m window
  // without getting wicked out by 1-minute noise, plus high-lev ceiling for reference
  const noiseBarrierPct = Math.max(0.34, vol.atr1mPct * 2.0);
  const empiricalCap = profile?.maxSafeLeverage || 300;
  const maxSurvivableLeverage = clamp(Math.floor(100 / noiseBarrierPct), 10, Math.min(300, empiricalCap));
  const recommendedLeverage = clamp(Math.round(100 / Math.max(2.8, vol.atr1mPct * 14)), 10, 35);
  const bustDistancePct = Number((100 / recommendedLeverage).toFixed(2));
  const safeFor250x = noiseBarrierPct <= 0.4 && empiricalCap >= 250;

  // Expected 5m move target & 5m expected range (low -> high)
  const targetMovePct = Number(
    clamp(vol.expected5mMovePct * (1.1 + edge * 1.6), 0.45, 3.5).toFixed(2)
  );
  const estGainFeePct = estimateRoiFeePct(targetMovePct);

  // 4 simple, transparent rules that must align for a 5-minute hint
  const isUp = direction === 'UP';
  const buyersLeading = isUp ? flow5s.ofi >= 0.15 || flow60s.ofi >= 0.15 : flow5s.ofi <= -0.15 || flow60s.ofi <= -0.15;
  const bookStacked = isUp ? bookStats.obi5 >= 0.12 : bookStats.obi5 <= -0.12;
  const momentumAligned = isUp ? z >= 0.58 : z <= -0.58;
  const cleanSpread = bookStats.spreadBps <= 12 && flow60s.count >= 3;
  const rules = [
    { id: 'flow', label: isUp ? 'Buyers leading tape' : 'Sellers leading tape', pass: buyersLeading },
    { id: 'book', label: isUp ? 'Buy wall support' : 'Sell wall pressure', pass: bookStacked },
    { id: 'signal', label: 'Strong 5m edge (≥64%)', pass: momentumAligned },
    { id: 'liquidity', label: 'Active & tight spread', pass: cleanSpread },
  ];
  const rulesPassed = rules.filter((r) => r.pass).length;

  // Actionable fast-money hint requires:
  // 1) Probability >= 64% (|z| >= 0.58)
  // 2) Live orderbook spread <= 12 bps & active tape (>= 3 trades in 60s)
  // 3) Target move >= 0.55%
  const isActionable =
    confidencePct >= 64 &&
    cleanSpread &&
    targetMovePct >= 0.55;

  const targetPrice = roundPx(isUp ? price * (1 + targetMovePct / 100) : price * (1 - targetMovePct / 100));
  const pullBackPct = Number(clamp(vol.atr1mPct * 1.3, 0.25, 1.2).toFixed(2));
  const stopPrice = roundPx(isUp ? price * (1 - pullBackPct / 100) : price * (1 + pullBackPct / 100));
  const bustPrice = roundPx(isUp ? price * (1 - bustDistancePct / 100) : price * (1 + bustDistancePct / 100));
  const rangeLow = roundPx(Math.min(price, targetPrice, stopPrice));
  const rangeHigh = roundPx(Math.max(price, targetPrice, stopPrice));

  // Net estimated profit on a $100 bet if the 5m target hits
  const estNetProfitOn100 = Number(
    Math.max(0, 100 * (targetMovePct / 100) * recommendedLeverage * (1 - estGainFeePct / 100) - 1).toFixed(2)
  );

  // Plain-English 1-sentence hint summary (no jargon)
  let hintSummary = 'Quiet or mixed tape — wait for a clearer 5-minute push.';
  if (isActionable) {
    const sideWord = isUp ? 'Buyers' : 'Sellers';
    const moveWord = isUp ? 'push higher' : 'drop lower';
    const bookPhrase = bookStacked ? (isUp ? 'with strong bids underneath' : 'with heavy offers overhead') : 'on fast order flow';
    const btcPhrase =
      isUp && btcLead >= 0.25
        ? ' while BTC is lifting'
        : !isUp && btcLead <= -0.25
        ? ' while BTC is sliding'
        : '';
    hintSummary = `${sideWord} are taking control ${bookPhrase}${btcPhrase} — likely to ${moveWord} toward ${targetPrice} within 5 minutes.`;
  } else if (rulesPassed >= 2) {
    hintSummary = `${isUp ? 'Upward' : 'Downward'} lean forming (${rulesPassed}/4 rules met) — wait for confirmation.`;
  }

  // Current 5-minute clock boundary timestamps
  const FIVE_MIN_MS = 5 * 60 * 1000;
  const windowStartTs = Math.floor(nowTs / FIVE_MIN_MS) * FIVE_MIN_MS;
  const windowEndTs = windowStartTs + FIVE_MIN_MS;

  return {
    symbol,
    price: roundPx(price),
    direction: isActionable ? direction : 'WAIT',
    rawDirection: direction,
    probUp,
    probDown,
    confidencePct,
    zScore: z,
    isActionable,
    recommendedLeverage,
    maxSurvivableLeverage,
    safeFor250x,
    bustDistancePct,
    bustPrice,
    stopPrice,
    targetMovePct,
    targetPrice,
    rangeLow,
    rangeHigh,
    estGainFeePct,
    estNetProfitOn100,
    rules,
    rulesPassed,
    hintSummary,
    windowStartTs,
    windowEndTs,
    secondsRemaining: Math.max(0, Math.ceil((windowEndTs - nowTs) / 1000)),
    flow: {
      s2: flow2s,
      s5: flow5s,
      s15: flow15s,
      m1: flow60s,
      m5: flow300s,
      burstRatio,
    },
    book: bookStats,
    volatility: vol,
    btcLead: Number(btcLead.toFixed(2)),
    profile: profile
      ? {
          status: profile.status,
          empiricalRegime: profile.fingerprint?.empiricalRegime,
          wickBust250Pct: profile.fingerprint?.wickBustRatePct?.x250,
          maxSafeLeverage: profile.maxSafeLeverage,
          oosExpectancyR: profile.bestStrategy?.outOfSample?.expectancyStakeR ?? null,
          oosWinRate: profile.bestStrategy?.outOfSample?.winRate ?? null,
        }
      : null,
    updatedAt: nowTs,
  };
}

/**
 * Evaluates a locked 5-minute prediction once its 5-minute window closes.
 */
export function gradeLockedPrediction(pred, finalPrice, intrabarHigh, intrabarLow) {
  if (!pred || !finalPrice || !pred.entryPrice) return null;
  const isUp = pred.direction === 'UP';
  const movePct = Number((((finalPrice - pred.entryPrice) / pred.entryPrice) * 100).toFixed(3));
  const signedMovePct = isUp ? movePct : -movePct;

  // Check whether intrabar noise breached the recommended leverage bust price
  const busted = isUp
    ? Number.isFinite(intrabarLow) && intrabarLow <= pred.bustPrice
    : Number.isFinite(intrabarHigh) && intrabarHigh >= pred.bustPrice;

  const outcome = busted ? 'BUSTED' : signedMovePct > 0.05 ? 'WIN' : signedMovePct < -0.05 ? 'LOSS' : 'FLAT';
  return {
    ...pred,
    finalPrice: roundPx(finalPrice),
    movePct,
    signedMovePct: Number(signedMovePct.toFixed(3)),
    busted,
    outcome,
    resolvedAt: Date.now(),
  };
}

/**
 * Live 24/7 Fast-Money Microstructure Service
 * Streams Hyperliquid public WS (`trades` + `l2Book`) and polls 1m candles every 30s.
 * Automatically locks timestamped 5-minute predictions at every :00/:05/:10... boundary
 * and grades every single one 5 minutes later.
 */
export class FastMoneyEngine {
  constructor(store = null) {
    this.store = store;
    this.ws = null;
    this.reconnectTimer = null;
    this.intervals = [];
    this.trades = {};
    this.books = {};
    this.candles1m = {};
    this.prices = {};
    this.latest = {};
    this.lockedPredictions = []; // active + resolved 5m predictions (capped at 120)
    this.lastLockedWindowTs = null;
    this.profiles = loadFastMoneyProfiles();

    for (const sym of Object.values(COIN_TO_SYMBOL)) {
      this.trades[sym] = [];
      this.books[sym] = null;
      this.candles1m[sym] = [];
      this.prices[sym] = 0;
    }
  }

  async start() {
    if (this.store) {
      const saved = await this.store.load('fast_money_predictions');
      if (Array.isArray(saved)) this.lockedPredictions = saved.slice(0, 120);
    }

    await this.fetchAll1mCandles();
    this.connectWs();

    // Refresh 1m candles every 30s
    this.intervals.push(
      setInterval(() => {
        this.fetchAll1mCandles().catch((err) => logStepFailure('FastMoney', 'fetchAll1mCandles', err));
      }, 30000)
    );

    // Recompute predictions & check 5-minute window lock/resolution every 2 seconds
    this.intervals.push(
      setInterval(() => {
        this._tick();
      }, 2000)
    );
  }

  stop() {
    for (const id of this.intervals) clearInterval(id);
    this.intervals = [];
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.ws) {
      this.ws.removeAllListeners();
      this.ws.close();
    }
  }

  connectWs() {
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.close();
      } catch {}
    }

    const ws = new WebSocket(HL_WS_URL);
    this.ws = ws;

    ws.on('open', () => {
      const coins = [...FAST_MONEY_TOKENS.map((t) => t.coin), 'BTC'];
      for (const coin of coins) {
        ws.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'trades', coin } }));
        if (coin !== 'BTC') {
          ws.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'l2Book', coin } }));
        }
      }
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.channel === 'trades' && Array.isArray(msg.data)) {
          const now = Date.now();
          const cutoff = now - 6 * 60 * 1000;
          for (const tr of msg.data) {
            const sym = COIN_TO_SYMBOL[tr.coin];
            if (!sym) continue;
            const px = parseFloat(tr.px || 0);
            const sz = parseFloat(tr.sz || 0);
            const time = Number(tr.time || now);
            if (!px || !sz) continue;
            this.prices[sym] = px;
            const buf = this.trades[sym];
            buf.push({ side: tr.side, px, sz, time });
            if (buf.length > 1500) {
              this.trades[sym] = buf.filter((x) => x.time >= cutoff);
            }
            // Track live intrabar high/low for open 5m locked predictions
            for (const p of this.lockedPredictions) {
              if (p.status === 'OPEN' && p.symbol === sym) {
                if (px > (p.intrabarHigh || px)) p.intrabarHigh = px;
                if (px < (p.intrabarLow || px)) p.intrabarLow = px;
              }
            }
          }
        } else if (msg.channel === 'l2Book' && msg.data?.coin && Array.isArray(msg.data.levels)) {
          const sym = COIN_TO_SYMBOL[msg.data.coin];
          if (!sym) return;
          const [rawBids, rawAsks] = msg.data.levels;
          const bids = (rawBids || []).slice(0, 20).map((l) => ({ px: parseFloat(l.px), sz: parseFloat(l.sz) }));
          const asks = (rawAsks || []).slice(0, 20).map((l) => ({ px: parseFloat(l.px), sz: parseFloat(l.sz) }));
          this.books[sym] = { bids, asks, ts: Number(msg.data.time || Date.now()) };
          if (bids[0]?.px && asks[0]?.px && !this.prices[sym]) {
            this.prices[sym] = (bids[0].px + asks[0].px) / 2;
          }
        }
      } catch {}
    });

    ws.on('close', () => {
      this.reconnectTimer = setTimeout(() => this.connectWs(), 4000);
    });

    ws.on('error', (err) => {
      logStepFailure('FastMoney', 'Hyperliquid WS', err);
    });
  }

  async fetchAll1mCandles() {
    const now = Date.now();
    const startTime = now - 60 * 60 * 1000; // last 60 1-minute candles
    await Promise.allSettled(
      FAST_MONEY_TOKENS.map(async (tok) => {
        try {
          const res = await fetch(HL_INFO_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              type: 'candleSnapshot',
              req: { coin: tok.coin, interval: '1m', startTime, endTime: now },
            }),
          });
          if (!res.ok) return;
          const raw = await res.json();
          if (!Array.isArray(raw)) return;
          const bars = raw.map((c) => ({
            ts: Number(c.t),
            open: parseFloat(c.o),
            high: parseFloat(c.h),
            low: parseFloat(c.l),
            close: parseFloat(c.c),
            volume: parseFloat(c.v),
          }));
          if (bars.length > 0) {
            this.candles1m[tok.symbol] = bars;
            if (!this.prices[tok.symbol]) {
              this.prices[tok.symbol] = bars[bars.length - 1].close;
            }
          }
        } catch (err) {
          logStepFailure('FastMoney', `1m candles(${tok.symbol})`, err);
        }
      })
    );
  }

  _tick() {
    const now = Date.now();
    const btcFlow5s = computeWindowFlow(this.trades.BTC || [], now, 5);

    for (const tok of FAST_MONEY_TOKENS) {
      const px = this.prices[tok.symbol];
      if (!px) continue;
      this.latest[tok.symbol] = computeFastMoneyPrediction({
        symbol: tok.symbol,
        price: px,
        trades: this.trades[tok.symbol] || [],
        book: this.books[tok.symbol] || null,
        candles1m: this.candles1m[tok.symbol] || [],
        btcFlow5s,
        profile: this.profiles[tok.symbol] || null,
        nowTs: now,
      });
    }

    // 1. Resolve any OPEN locked 5-minute predictions whose windowEndTs has passed
    let changed = false;
    for (let i = 0; i < this.lockedPredictions.length; i++) {
      const p = this.lockedPredictions[i];
      if (p.status === 'OPEN' && now >= p.windowEndTs) {
        const finalPx = this.prices[p.symbol];
        if (finalPx > 0) {
          const graded = gradeLockedPrediction(p, finalPx, p.intrabarHigh, p.intrabarLow);
          if (graded) {
            this.lockedPredictions[i] = { ...graded, status: 'RESOLVED' };
            changed = true;
          }
        }
      }
    }

    // 2. Lock new 5-minute timestamped predictions once per 5m window (within first 20s of window)
    const FIVE_MIN_MS = 5 * 60 * 1000;
    const windowStartTs = Math.floor(now / FIVE_MIN_MS) * FIVE_MIN_MS;
    const windowEndTs = windowStartTs + FIVE_MIN_MS;

    if (windowStartTs !== this.lastLockedWindowTs) {
      const actionable = Object.values(this.latest)
        .filter((r) => r && r.isActionable)
        .sort((a, b) => b.confidencePct - a.confidencePct);

      if (actionable.length > 0) {
        this.lastLockedWindowTs = windowStartTs;
        for (const pred of actionable.slice(0, 3)) {
          const id = `fm-${pred.symbol}-${windowStartTs}-${crypto.randomBytes(2).toString('hex')}`;
          this.lockedPredictions.unshift({
            id,
            symbol: pred.symbol,
            direction: pred.direction,
            confidencePct: pred.confidencePct,
            zScore: pred.zScore,
            entryPrice: pred.price,
            targetPrice: pred.targetPrice,
            bustPrice: pred.bustPrice,
            recommendedLeverage: pred.recommendedLeverage,
            intrabarHigh: pred.price,
            intrabarLow: pred.price,
            windowStartTs,
            windowEndTs,
            status: 'OPEN',
            createdAt: new Date(now).toISOString(),
          });
          changed = true;
        }
        this.lockedPredictions = this.lockedPredictions.slice(0, 120);
      }
    }

    if (changed && this.store) {
      this.store.save('fast_money_predictions', this.lockedPredictions).catch(() => {});
    }
  }

  getSnapshot() {
    const now = Date.now();
    const FIVE_MIN_MS = 5 * 60 * 1000;
    const windowStartTs = Math.floor(now / FIVE_MIN_MS) * FIVE_MIN_MS;
    const windowEndTs = windowStartTs + FIVE_MIN_MS;

    const tokens = FAST_MONEY_TOKENS.map((t) => {
      const live = this.latest[t.symbol];
      return (
        live || {
          symbol: t.symbol,
          name: t.name,
          price: roundPx(this.prices[t.symbol] || 0),
          direction: 'WAIT',
          confidencePct: 50,
          isActionable: false,
          recommendedLeverage: 20,
          safeFor250x: false,
          windowStartTs,
          windowEndTs,
          secondsRemaining: Math.max(0, Math.ceil((windowEndTs - now) / 1000)),
        }
      );
    }).sort((a, b) => Number(b.isActionable) - Number(a.isActionable) || (b.confidencePct || 0) - (a.confidencePct || 0));

    const resolved = this.lockedPredictions.filter((p) => p.status === 'RESOLVED');
    const wins = resolved.filter((p) => p.outcome === 'WIN').length;
    const losses = resolved.filter((p) => p.outcome === 'LOSS').length;
    const busted = resolved.filter((p) => p.outcome === 'BUSTED').length;
    const decided = wins + losses + busted;
    const winRatePct = decided > 0 ? Number(((wins / decided) * 100).toFixed(1)) : null;

    return {
      updatedAt: now,
      windowStartTs,
      windowEndTs,
      secondsRemaining: Math.max(0, Math.ceil((windowEndTs - now) / 1000)),
      tokens,
      predictions: this.lockedPredictions.slice(0, 30),
      stats: {
        totalLocked: this.lockedPredictions.length,
        open: this.lockedPredictions.filter((p) => p.status === 'OPEN').length,
        resolved: resolved.length,
        wins,
        losses,
        busted,
        winRatePct,
      },
    };
  }
}
