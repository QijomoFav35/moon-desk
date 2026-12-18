import crypto from 'crypto';
import { sizePlan } from '../../shared/risk.js';

export const DEFAULT_SCALP_PARAMS = {
  minTargetPct: 1.0, // Below 1.0% Moon's variable gain fee spikes (26%–52%), killing expectancy
  minStopPct: 0.35,
  maxStopPct: 0.7,
  minNetRR: 1.6, // Hard floor AFTER 1% open fee + variable ROI fee + slippage
  maxVenueDivergencePct: 0.15,
  expiryMinutes: 75,
  minRvolOrb: 1.35,
  vwapAtrStretch: 2.0,
};

function roundPrice(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.abs(n) < 5 ? Number(n.toFixed(4)) : Number(n.toFixed(2));
}

function calcAtr5m(candles = [], period = 14) {
  if (!Array.isArray(candles) || candles.length < period + 1) return null;
  let sum = 0;
  for (let i = candles.length - period; i < candles.length; i++) {
    const c = candles[i];
    const pc = candles[i - 1]?.close;
    if (!c || !Number.isFinite(pc)) continue;
    sum += Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
  }
  const atr = sum / period;
  return Number.isFinite(atr) && atr > 0 ? atr : null;
}

function calcRsi(closes = [], period = 14) {
  if (closes.length < period + 1) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gains += d;
    else losses -= d;
  }
  if (losses === 0) return 100;
  return Number((100 - 100 / (1 + gains / losses)).toFixed(1));
}

function calcVwap(candles = []) {
  if (!candles.length) return null;
  let pv = 0;
  let v = 0;
  for (const c of candles) {
    const tp = (c.high + c.low + c.close) / 3;
    const vol = c.volume || 1;
    pv += tp * vol;
    v += vol;
  }
  return v > 0 ? pv / v : null;
}

function bookImbalanceRatio(orderbook) {
  const bid = Number(orderbook?.bidTotalUsd || 0);
  const ask = Number(orderbook?.askTotalUsd || 0);
  if (bid <= 0 || ask <= 0) return 1.0;
  return Number((bid / ask).toFixed(2));
}

/**
 * Evaluates a candidate scalp level against Moon.com's exact fee curve
 * (1% open fee + variable ROI gain fee). Rejects micro-scalps (< 1.0% target)
 * or anything with Net R:R < minNetRR.
 */
function qualifyWithMoonFees({
  asset,
  direction,
  patternKey,
  patternLabel,
  entry,
  rawStop,
  rawTarget,
  reason,
  nowTs,
  params,
  extra = {},
}) {
  if (!entry || entry <= 0 || !rawStop || !rawTarget) return null;
  const isLong = direction === 'long';
  if (isLong && (rawStop >= entry || rawTarget <= entry)) return null;
  if (!isLong && (rawStop <= entry || rawTarget >= entry)) return null;

  const stopPct = (Math.abs(entry - rawStop) / entry) * 100;
  const targetPct = (Math.abs(rawTarget - entry) / entry) * 100;

  // Hard Moon-fee floor: reject micro-scalp targets (< 1.0%) and stops outside tight scalp range
  if (targetPct < params.minTargetPct) return null;
  if (stopPct < params.minStopPct || stopPct > params.maxStopPct) return null;

  const stop = roundPrice(rawStop);
  const target = roundPrice(rawTarget);
  const entryPx = roundPrice(entry);

  const plan = sizePlan(
    { entry: entryPx, stop, target, direction },
    { accountSize: 1000, riskPct: 1, slippageBps: 5 }
  );

  if (!plan?.allowed || !Number.isFinite(plan.netRR) || plan.netRR < params.minNetRR) {
    return null;
  }

  const expiresAt = new Date(nowTs + params.expiryMinutes * 60 * 1000).toISOString();
  const id = `sc-${asset.replace('/', '')}-${patternKey}-${direction}-${crypto
    .createHash('sha1')
    .update(`${asset}:${patternKey}:${direction}:${Math.floor(nowTs / 900000)}`)
    .digest('hex')
    .slice(0, 8)}`;

  return {
    id,
    type: 'SCALP',
    strategyVersion: 'scalp-v1',
    asset,
    direction,
    patternKey,
    pattern: patternLabel,
    timeframe: '5m',
    entry: entryPx,
    stop,
    target,
    stopPct: Number(stopPct.toFixed(2)),
    targetPct: Number(targetPct.toFixed(2)),
    grossRR: plan.grossRR,
    netRR: plan.netRR,
    suggestedMaxLeverage: plan.leverage,
    bustPrice: plan.bustPrice,
    reason,
    expiresAt,
    createdAt: new Date(nowTs).toISOString(),
    ...extra,
  };
}

/**
 * Pure deterministic Moon-Fee-Aware Scalp Detector.
 * Checks 4 fast intraday patterns on closed 5m candles:
 *  1) 5m Liquidity Sweep + Orderbook Flip
 *  2) 30m Opening Range Breakout (ORB) for regular-session US equities
 *  3) VWAP Rubber-Band Snapback (mean reversion when no news catalyst)
 *  4) Liquidation Cluster Magnet
 */
export function detectScalpSetup({
  asset,
  benchmarks = null,
  eventRisk = false,
  recentNewsCount = 0,
  nowTs = Date.now(),
  params: overrides = {},
}) {
  const params = { ...DEFAULT_SCALP_PARAMS, ...overrides };
  const sym = asset?.symbol;
  if (!sym) return null;

  const baseStatus = {
    symbol: sym,
    assetClass: asset.assetClass,
    price: roundPrice(asset.price || 0),
    qualified: false,
    setup: null,
    statusLabel: 'QUIET',
    detail: 'No fee-viable 5m scalp trigger.',
  };

  if (asset.stale || !asset.price || asset.price <= 0) {
    return { ...baseStatus, statusLabel: 'STALE', detail: 'Quote stale or unavailable.' };
  }
  if (eventRisk) {
    return { ...baseStatus, statusLabel: 'EVENT MUTE', detail: 'Scalps muted during high-impact event window.' };
  }
  if ((asset.venueDivergencePct || 0) > params.maxVenueDivergencePct) {
    return { ...baseStatus, statusLabel: 'DIVERGENCE', detail: 'Cross-venue prices disagree (>0.15%).' };
  }

  const candles = asset.candles || [];
  if (candles.length < 22) {
    return { ...baseStatus, statusLabel: 'WARMING', detail: 'Waiting for 5m candle history.' };
  }

  // Use last closed 5m candle (candles[len-2]) to avoid intra-bar repainting
  const closed = candles[candles.length - 2];
  const prior = candles.slice(-22, -2);
  const price = Number(asset.price);
  const atr5m = calcAtr5m(candles.slice(0, -1), 14) || price * 0.0025;
  const vwap = calcVwap(candles.slice(-36, -1));
  const rsi = calcRsi(candles.slice(0, -1).map((c) => c.close), 14);
  const bookRatio = bookImbalanceRatio(asset.orderbook);

  const swingHigh = Math.max(...prior.map((b) => b.high));
  const swingLow = Math.min(...prior.map((b) => b.low));
  const candidates = [];

  // 1. 5m Liquidity Sweep + Reclaim / Orderbook Flip
  const sweptLow = closed.low < swingLow && closed.close > swingLow && closed.close > closed.open;
  const sweptHigh = closed.high > swingHigh && closed.close < swingHigh && closed.close < closed.open;

  if (sweptLow && bookRatio >= 1.1) {
    const rawStop = closed.low * 0.999;
    const rawTarget = Math.max(swingHigh, price * (1 + params.minTargetPct / 100));
    const c = qualifyWithMoonFees({
      asset: sym,
      direction: 'long',
      patternKey: 'liq_sweep_5m',
      patternLabel: '5m Liquidity Sweep + Book Flip',
      entry: price,
      rawStop,
      rawTarget,
      reason: `5m swept below ${roundPrice(swingLow)} and reclaimed with bid-heavy book (${bookRatio}x).`,
      nowTs,
      params,
      extra: { bookRatio, rsi },
    });
    if (c) candidates.push(c);
  } else if (sweptHigh && bookRatio <= 0.91) {
    const rawStop = closed.high * 1.001;
    const rawTarget = Math.min(swingLow, price * (1 - params.minTargetPct / 100));
    const c = qualifyWithMoonFees({
      asset: sym,
      direction: 'short',
      patternKey: 'liq_sweep_5m',
      patternLabel: '5m Liquidity Sweep + Book Flip',
      entry: price,
      rawStop,
      rawTarget,
      reason: `5m swept above ${roundPrice(swingHigh)} and rejected with ask-heavy book (${bookRatio}x).`,
      nowTs,
      params,
      extra: { bookRatio, rsi },
    });
    if (c) candidates.push(c);
  }

  // 2. 30m Opening Range Breakout (US Equities during REGULAR session)
  if (
    asset.assetClass === 'Stock' &&
    asset.marketState === 'REGULAR' &&
    asset.orbHigh &&
    asset.orbLow &&
    (asset.rvol || 0) >= params.minRvolOrb
  ) {
    const qqqChg = benchmarks?.QQQ?.changePct ?? 0;
    const orbRange = asset.orbHigh - asset.orbLow;
    if (orbRange > 0) {
      if (closed.close > asset.orbHigh && price > asset.orbHigh && qqqChg >= -0.2) {
        const rawStop = Math.max(asset.orbHigh * 0.996, price * 0.9945);
        const rawTarget = Math.max(price + orbRange * 1.1, price * 1.013);
        const c = qualifyWithMoonFees({
          asset: sym,
          direction: 'long',
          patternKey: 'orb_5m',
          patternLabel: '30m ORB Breakout Scalp',
          entry: price,
          rawStop,
          rawTarget,
          reason: `5m broke above 30m ORB High (${roundPrice(asset.orbHigh)}) on ${asset.rvol}x RVOL.`,
          nowTs,
          params,
          extra: { rvol: asset.rvol, rsi },
        });
        if (c) candidates.push(c);
      } else if (closed.close < asset.orbLow && price < asset.orbLow && qqqChg <= 0.2) {
        const rawStop = Math.min(asset.orbLow * 1.004, price * 1.0055);
        const rawTarget = Math.min(price - orbRange * 1.1, price * 0.987);
        const c = qualifyWithMoonFees({
          asset: sym,
          direction: 'short',
          patternKey: 'orb_5m',
          patternLabel: '30m ORB Breakdown Scalp',
          entry: price,
          rawStop,
          rawTarget,
          reason: `5m broke below 30m ORB Low (${roundPrice(asset.orbLow)}) on ${asset.rvol}x RVOL.`,
          nowTs,
          params,
          extra: { rvol: asset.rvol, rsi },
        });
        if (c) candidates.push(c);
      }
    }
  }

  // 3. VWAP Rubber-Band Snapback (Mean Reversion when no breaking news catalyst)
  if (vwap && recentNewsCount === 0) {
    const distFromVwap = price - vwap;
    const distPct = (Math.abs(distFromVwap) / price) * 100;
    const atrMultiple = Math.abs(distFromVwap) / atr5m;

    if (distFromVwap < 0 && atrMultiple >= params.vwapAtrStretch && distPct >= params.minTargetPct && rsi <= 30 && closed.close > closed.open) {
      const rawStop = Math.min(closed.low * 0.9985, price * 0.9955);
      const c = qualifyWithMoonFees({
        asset: sym,
        direction: 'long',
        patternKey: 'vwap_snap_5m',
        patternLabel: 'VWAP Rubber-Band Snapback',
        entry: price,
        rawStop,
        rawTarget: vwap,
        reason: `Stretched ${atrMultiple.toFixed(1)}x ATR below Session VWAP (${roundPrice(vwap)}) with RSI ${rsi} and bullish 5m rejection.`,
        nowTs,
        params,
        extra: { vwap: roundPrice(vwap), rsi },
      });
      if (c) candidates.push(c);
    } else if (distFromVwap > 0 && atrMultiple >= params.vwapAtrStretch && distPct >= params.minTargetPct && rsi >= 70 && closed.close < closed.open) {
      const rawStop = Math.max(closed.high * 1.0015, price * 1.0045);
      const c = qualifyWithMoonFees({
        asset: sym,
        direction: 'short',
        patternKey: 'vwap_snap_5m',
        patternLabel: 'VWAP Rubber-Band Snapback',
        entry: price,
        rawStop,
        rawTarget: vwap,
        reason: `Stretched ${atrMultiple.toFixed(1)}x ATR above Session VWAP (${roundPrice(vwap)}) with RSI ${rsi} and bearish 5m rejection.`,
        nowTs,
        params,
        extra: { vwap: roundPrice(vwap), rsi },
      });
      if (c) candidates.push(c);
    }
  }

  // 4. Liquidation Cluster Magnet Scalp (Hyperliquid nearest cluster 1.0%–2.2% away)
  const liq = asset.hyperliquid?.liquidationZones;
  if (liq) {
    if (liq.nearestShortLiq && liq.shortLiqCount >= 2 && closed.close > closed.open && bookRatio >= 1.15) {
      const distPct = ((liq.nearestShortLiq - price) / price) * 100;
      if (distPct >= params.minTargetPct && distPct <= 2.2) {
        const rawStop = Math.min(closed.low * 0.9985, price * 0.9955);
        const c = qualifyWithMoonFees({
          asset: sym,
          direction: 'long',
          patternKey: 'liq_magnet_5m',
          patternLabel: 'Short-Liq Magnet Scalp',
          entry: price,
          rawStop,
          rawTarget: liq.nearestShortLiq,
          reason: `Short liquidation cluster at ${roundPrice(liq.nearestShortLiq)} (+${distPct.toFixed(1)}%) with bid pressure (${bookRatio}x).`,
          nowTs,
          params,
          extra: { bookRatio, rsi },
        });
        if (c) candidates.push(c);
      }
    }
    if (liq.nearestLongLiq && liq.longLiqCount >= 2 && closed.close < closed.open && bookRatio <= 0.87) {
      const distPct = ((price - liq.nearestLongLiq) / price) * 100;
      if (distPct >= params.minTargetPct && distPct <= 2.2) {
        const rawStop = Math.max(closed.high * 1.0015, price * 1.0045);
        const c = qualifyWithMoonFees({
          asset: sym,
          direction: 'short',
          patternKey: 'liq_magnet_5m',
          patternLabel: 'Long-Liq Magnet Scalp',
          entry: price,
          rawStop,
          rawTarget: liq.nearestLongLiq,
          reason: `Long liquidation cluster at ${roundPrice(liq.nearestLongLiq)} (-${distPct.toFixed(1)}%) with ask pressure (${bookRatio}x).`,
          nowTs,
          params,
          extra: { bookRatio, rsi },
        });
        if (c) candidates.push(c);
      }
    }
  }

  if (!candidates.length) {
    return {
      ...baseStatus,
      rsi,
      bookRatio,
      vwap: vwap ? roundPrice(vwap) : null,
      statusLabel: 'SCANNING',
      detail: `RSI ${rsi} · Book ${bookRatio}x · Waiting for >=${params.minTargetPct}% fee-viable 5m trigger.`,
    };
  }

  candidates.sort((a, b) => b.netRR - a.netRR);
  const best = candidates[0];
  return {
    symbol: sym,
    assetClass: asset.assetClass,
    price: roundPrice(price),
    rsi,
    bookRatio,
    vwap: vwap ? roundPrice(vwap) : null,
    qualified: true,
    setup: best,
    statusLabel: best.direction === 'long' ? 'SCALP LONG' : 'SCALP SHORT',
    detail: best.reason,
  };
}

export function evaluateScalpUniverse({
  assets = {},
  benchmarks = {},
  eventGuard = null,
  newsItems = [],
  nowTs = Date.now(),
}) {
  const recentCutoff = nowTs - 4 * 3600 * 1000;
  const rows = [];

  for (const asset of Object.values(assets || {})) {
    const risk = eventGuard?.checkAssetRisk ? eventGuard.checkAssetRisk(asset, nowTs) : null;
    const recentNewsCount = (newsItems || []).filter(
      (n) => n && (n.ts || 0) >= recentCutoff && ((n.assets || []).includes(asset.symbol) || n.asset === asset.symbol)
    ).length;

    const res = detectScalpSetup({
      asset,
      benchmarks,
      eventRisk: Boolean(risk?.blocked),
      recentNewsCount,
      nowTs,
    });
    if (res) rows.push(res);
  }

  rows.sort((a, b) => Number(b.qualified) - Number(a.qualified) || (b.setup?.netRR || 0) - (a.setup?.netRR || 0));
  const setups = rows.filter((r) => r.qualified && r.setup).map((r) => r.setup);

  return {
    updatedAt: nowTs,
    minTargetPct: DEFAULT_SCALP_PARAMS.minTargetPct,
    minNetRR: DEFAULT_SCALP_PARAMS.minNetRR,
    setups,
    rows,
  };
}
