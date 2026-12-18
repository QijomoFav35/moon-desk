/**
 * PHASE 1: DETERMINISTIC CHART SETUP MODULE
 * Zero look-ahead, pure rule-based technical structure & pattern confirmation.
 *
 * Output contract:
 * {
 *   module: 'chart_setup',
 *   asset: string,
 *   direction: 'long' | 'short' | 'none',
 *   strength: 0-100,
 *   reason: string (one plain sentence),
 *   evidence: { ... },
 *   timestamp: number
 * }
 */

export const DEFAULT_CHART_PARAMS = {
  pivotLeft: 2,
  pivotRight: 2,
  atrPeriod: 14,
  eqTolerancePct: 0.25,        // Equal highs / lows cluster tolerance (%)
  doubleTolerancePct: 0.45,    // Double top / bottom peak tolerance (%)
  minDoubleSeparation: 4,      // Minimum bars between two peaks/troughs
  consolidationBars: 8,        // Lookback bars for range/flag compression
  maxRangeAtrMult: 2.8,        // Max range height relative to ATR for flag/range
  minBodyRatio: 0.5,           // Minimum candle body/range ratio for confirmation close
  minBreakoutVolMult: 1.1,     // Volume confirmation multiplier on breakouts (when volume > 0)
  stopBufferAtr: 0.25,         // Extra ATR buffer beyond swept wick / invalidation point
  minStopPct: 0.35,            // Minimum stop distance (%) to avoid noise
  maxStopPct: 6.0,             // Maximum stop distance (%)
  minRR: 1.5,                  // Hard minimum Reward:Risk ratio
  htfEmaFast: 9,
  htfEmaSlow: 21,
  enabledPatterns: ['liquidity_sweep', 'bos', 'double_top_bottom', 'range_flag_breakout'],
};

function roundPx(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.abs(n) < 5 ? Number(n.toFixed(4)) : Number(n.toFixed(2));
}

export function calcAtr(candles, period = 14) {
  if (!candles || candles.length < 3) return 0;
  const start = Math.max(1, candles.length - period);
  let sum = 0;
  let count = 0;
  for (let i = start; i < candles.length; i++) {
    const c = candles[i];
    const pc = candles[i - 1].close;
    sum += Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
    count += 1;
  }
  return count > 0 ? sum / count : 0;
}

function calcEma(values, period) {
  if (!values || values.length === 0) return [];
  const k = 2 / (period + 1);
  const ema = [values[0]];
  for (let i = 1; i < values.length; i++) {
    ema.push(values[i] * k + ema[i - 1] * (1 - k));
  }
  return ema;
}

/**
 * Finds confirmed swing highs and swing lows strictly BEFORE the final closed candle
 * (using left/right confirmation bars so there is zero look-ahead).
 */
export function findConfirmedSwings(candles, left = 2, right = 2) {
  const highs = [];
  const lows = [];
  if (!candles || candles.length < left + right + 2) return { highs, lows };

  // Last bar is candles[candles.length - 1] (the confirmation bar being evaluated).
  // A pivot at index i is only confirmed once index i + right <= candles.length - 1.
  const maxIdx = candles.length - 1 - right;
  for (let i = left; i <= maxIdx; i++) {
    let isHigh = true;
    let isLow = true;
    const h = candles[i].high;
    const l = candles[i].low;
    for (let j = i - left; j <= i + right; j++) {
      if (j === i) continue;
      if (candles[j].high >= h) isHigh = false;
      if (candles[j].low <= l) isLow = false;
      if (!isHigh && !isLow) break;
    }
    if (isHigh) highs.push({ idx: i, price: h, ts: candles[i].ts });
    if (isLow) lows.push({ idx: i, price: l, ts: candles[i].ts });
  }
  return { highs, lows };
}

/**
 * Detects liquidity zones: equal highs/lows, recent swing highs/lows,
 * and optional exchange liquidation clusters.
 */
export function detectLiquidityZones(candles, params, liquidationClusters = null) {
  const { highs, lows } = findConfirmedSwings(candles, params.pivotLeft, params.pivotRight);

  const equalHighs = [];
  for (let i = highs.length - 1; i >= 1; i--) {
    for (let j = i - 1; j >= Math.max(0, i - 5); j--) {
      const diffPct = (Math.abs(highs[i].price - highs[j].price) / Math.max(highs[i].price, highs[j].price)) * 100;
      if (diffPct <= params.eqTolerancePct) {
        equalHighs.push({
          price: roundPx((highs[i].price + highs[j].price) / 2),
          type: 'equal_highs',
          touches: 2,
          ts: highs[i].ts,
        });
        break;
      }
    }
    if (equalHighs.length >= 3) break;
  }

  const equalLows = [];
  for (let i = lows.length - 1; i >= 1; i--) {
    for (let j = i - 1; j >= Math.max(0, i - 5); j--) {
      const diffPct = (Math.abs(lows[i].price - lows[j].price) / Math.max(lows[i].price, lows[j].price)) * 100;
      if (diffPct <= params.eqTolerancePct) {
        equalLows.push({
          price: roundPx((lows[i].price + lows[j].price) / 2),
          type: 'equal_lows',
          touches: 2,
          ts: lows[i].ts,
        });
        break;
      }
    }
    if (equalLows.length >= 3) break;
  }

  const recentSwingHighs = highs.slice(-6).map((h) => ({
    price: roundPx(h.price),
    type: 'swing_high',
    idx: h.idx,
    ts: h.ts,
  }));
  const recentSwingLows = lows.slice(-6).map((l) => ({
    price: roundPx(l.price),
    type: 'swing_low',
    idx: l.idx,
    ts: l.ts,
  }));

  const liqAbove = [];
  const liqBelow = [];
  if (liquidationClusters?.nearestShortLiq) {
    liqAbove.push({ price: roundPx(liquidationClusters.nearestShortLiq), type: 'short_liq_cluster' });
  }
  if (liquidationClusters?.nearestLongLiq) {
    liqBelow.push({ price: roundPx(liquidationClusters.nearestLongLiq), type: 'long_liq_cluster' });
  }

  return {
    swings: { highs, lows },
    equalHighs,
    equalLows,
    recentSwingHighs,
    recentSwingLows,
    liqAbove,
    liqBelow,
  };
}

/**
 * Computes higher-timeframe trend bias ('bullish' | 'bearish' | 'neutral')
 * using confirmed swing structure + EMA alignment.
 */
export function computeHtfTrend(htfCandles, params = DEFAULT_CHART_PARAMS) {
  if (!htfCandles || htfCandles.length < params.htfEmaSlow + 2) return 'neutral';
  const closes = htfCandles.map((c) => c.close);
  const fast = calcEma(closes, params.htfEmaFast).at(-1);
  const slow = calcEma(closes, params.htfEmaSlow).at(-1);
  const lastClose = closes[closes.length - 1];

  const { highs, lows } = findConfirmedSwings(htfCandles, 1, 1);
  let structBias = 'neutral';
  if (highs.length >= 2 && lows.length >= 2) {
    const h1 = highs[highs.length - 2].price;
    const h2 = highs[highs.length - 1].price;
    const l1 = lows[lows.length - 2].price;
    const l2 = lows[lows.length - 1].price;
    if (h2 > h1 && l2 > l1) structBias = 'bullish';
    else if (h2 < h1 && l2 < l1) structBias = 'bearish';
  }

  const emaBull = fast > slow && lastClose > slow;
  const emaBear = fast < slow && lastClose < slow;

  if (emaBull && structBias !== 'bearish') return 'bullish';
  if (emaBear && structBias !== 'bullish') return 'bearish';
  return 'neutral';
}

function selectOpposingTarget(direction, entry, stop, zones, minRR) {
  const risk = Math.abs(entry - stop);
  if (risk <= 0) return null;

  if (direction === 'long') {
    const pool = [
      ...zones.equalHighs,
      ...zones.recentSwingHighs,
      ...zones.liqAbove,
    ]
      .filter((z) => z.price > entry)
      .sort((a, b) => a.price - b.price);

    const best = pool.find((z) => (z.price - entry) / risk >= minRR);
    if (!best) return null;
    const rr = Number(((best.price - entry) / risk).toFixed(2));
    return { target: roundPx(best.price), targetType: best.type, rewardRisk: rr };
  }

  const pool = [
    ...zones.equalLows,
    ...zones.recentSwingLows,
    ...zones.liqBelow,
  ]
    .filter((z) => z.price < entry && z.price > 0)
    .sort((a, b) => b.price - a.price);

  const best = pool.find((z) => (entry - z.price) / risk >= minRR);
  if (!best) return null;
  const rr = Number(((entry - best.price) / risk).toFixed(2));
  return { target: roundPx(best.price), targetType: best.type, rewardRisk: rr };
}

function validateRiskAndTarget(direction, entry, rawInvalidation, atr, zones, params) {
  const stop =
    direction === 'long'
      ? roundPx(rawInvalidation - atr * params.stopBufferAtr)
      : roundPx(rawInvalidation + atr * params.stopBufferAtr);

  if (stop <= 0) return null;
  if (direction === 'long' && stop >= entry) return null;
  if (direction === 'short' && stop <= entry) return null;

  const stopPct = Number(((Math.abs(entry - stop) / entry) * 100).toFixed(2));
  if (stopPct < params.minStopPct || stopPct > params.maxStopPct) return null;

  const tgt = selectOpposingTarget(direction, entry, stop, zones, params.minRR);
  if (!tgt || tgt.rewardRisk < params.minRR) return null;

  return {
    entry: roundPx(entry),
    stop,
    stopPct,
    target: tgt.target,
    targetType: tgt.targetType,
    rewardRisk: tgt.rewardRisk,
  };
}

/**
 * Evaluates a single asset on a specific confirmation timeframe ('1h' | '2h' | '4h')
 * using ONLY candles available up to the last closed bar (zero look-ahead).
 */
export function evaluateChartSetup({
  asset,
  timeframe = '1h',
  candlesByTf,
  liquidationClusters = null,
  params: overrides = {},
}) {
  const params = { ...DEFAULT_CHART_PARAMS, ...overrides };
  const tfCandles = candlesByTf?.[timeframe] || [];
  const nowTs = tfCandles.length ? tfCandles[tfCandles.length - 1].ts : Date.now();

  const noneResult = (reason, extraEvidence = {}) => ({
    module: 'chart_setup',
    asset,
    direction: 'none',
    strength: 0,
    reason,
    evidence: { timeframe, ...extraEvidence },
    timestamp: nowTs,
  });

  if (!tfCandles || tfCandles.length < 30) {
    return noneResult(`Insufficient ${timeframe} OHLCV history for ${asset}.`);
  }

  const htfName = timeframe === '1h' ? '4h' : '1d';
  const htfCandles = candlesByTf?.[htfName] || candlesByTf?.['1d'] || [];
  const htfBias = computeHtfTrend(htfCandles, params);

  const bar = tfCandles[tfCandles.length - 1];
  const prevBar = tfCandles[tfCandles.length - 2];
  const atr = calcAtr(tfCandles, params.atrPeriod);
  if (!atr || bar.close <= 0) {
    return noneResult(`Invalid ATR or price data on ${asset} ${timeframe}.`);
  }

  const zones = detectLiquidityZones(tfCandles, params, liquidationClusters);
  const body = Math.abs(bar.close - bar.open);
  const range = Math.max(1e-9, bar.high - bar.low);
  const bodyRatio = body / range;
  const isBullClose = bar.close > bar.open;
  const isBearClose = bar.close < bar.open;

  const recentVols = tfCandles.slice(-21, -1).map((c) => c.volume || 0);
  const avgVol = recentVols.length ? recentVols.reduce((a, b) => a + b, 0) / recentVols.length : 0;
  const volMult = avgVol > 0 ? (bar.volume || 0) / avgVol : 1;

  const enabled = new Set(params.enabledPatterns || DEFAULT_CHART_PARAMS.enabledPatterns);
  const candidates = [];

  // (a) LIQUIDITY SWEEP + RECLAIM / REJECTION
  if (enabled.has('liquidity_sweep')) {
    const lowLevels = [...zones.equalLows, ...zones.recentSwingLows];
    const sweptLow = lowLevels.find(
      (z) =>
        (bar.low < z.price || prevBar.low < z.price) &&
        bar.close > z.price &&
        isBullClose &&
        bodyRatio >= params.minBodyRatio * 0.85
    );
    if (sweptLow && htfBias !== 'bearish') {
      const invalidation = Math.min(bar.low, prevBar.low);
      const levels = validateRiskAndTarget('long', bar.close, invalidation, atr, zones, params);
      if (levels) {
        candidates.push({
          pattern: 'liquidity_sweep',
          direction: 'long',
          strength: Math.min(95, Math.round(70 + (htfBias === 'bullish' ? 12 : 0) + Math.min(10, levels.rewardRisk * 3))),
          reason: `${asset} swept liquidity below $${sweptLow.price} on ${timeframe} and closed back above it, confirming a bullish reclaim toward $${levels.target}.`,
          levels,
          patternMeta: { sweptLevel: sweptLow.price, sweptType: sweptLow.type, sweepWick: roundPx(invalidation) },
        });
      }
    }

    const highLevels = [...zones.equalHighs, ...zones.recentSwingHighs];
    const sweptHigh = highLevels.find(
      (z) =>
        (bar.high > z.price || prevBar.high > z.price) &&
        bar.close < z.price &&
        isBearClose &&
        bodyRatio >= params.minBodyRatio * 0.85
    );
    if (sweptHigh && htfBias !== 'bullish') {
      const invalidation = Math.max(bar.high, prevBar.high);
      const levels = validateRiskAndTarget('short', bar.close, invalidation, atr, zones, params);
      if (levels) {
        candidates.push({
          pattern: 'liquidity_sweep',
          direction: 'short',
          strength: Math.min(95, Math.round(70 + (htfBias === 'bearish' ? 12 : 0) + Math.min(10, levels.rewardRisk * 3))),
          reason: `${asset} swept liquidity above $${sweptHigh.price} on ${timeframe} and rejected back inside, confirming a bearish setup toward $${levels.target}.`,
          levels,
          patternMeta: { sweptLevel: sweptHigh.price, sweptType: sweptHigh.type, sweepWick: roundPx(invalidation) },
        });
      }
    }
  }

  // (b) BREAK OF MARKET STRUCTURE (BOS)
  if (enabled.has('bos')) {
    const lastHigh = zones.swings.highs[zones.swings.highs.length - 1];
    const lastLow = zones.swings.lows[zones.swings.lows.length - 1];

    if (
      lastHigh &&
      prevBar.close <= lastHigh.price &&
      bar.close > lastHigh.price &&
      isBullClose &&
      bodyRatio >= params.minBodyRatio &&
      htfBias !== 'bearish'
    ) {
      const invalidation = lastLow ? lastLow.price : Math.min(bar.low, prevBar.low);
      const levels = validateRiskAndTarget('long', bar.close, invalidation, atr, zones, params);
      if (levels) {
        candidates.push({
          pattern: 'bos',
          direction: 'long',
          strength: Math.min(92, Math.round(66 + (htfBias === 'bullish' ? 12 : 0) + (volMult >= 1.2 ? 6 : 0))),
          reason: `${asset} closed above $${roundPx(lastHigh.price)} on ${timeframe} for a bullish break of market structure targeting $${levels.target}.`,
          levels,
          patternMeta: { brokenLevel: roundPx(lastHigh.price), bodyRatio: +bodyRatio.toFixed(2), volMult: +volMult.toFixed(2) },
        });
      }
    }

    if (
      lastLow &&
      prevBar.close >= lastLow.price &&
      bar.close < lastLow.price &&
      isBearClose &&
      bodyRatio >= params.minBodyRatio &&
      htfBias !== 'bullish'
    ) {
      const invalidation = lastHigh ? lastHigh.price : Math.max(bar.high, prevBar.high);
      const levels = validateRiskAndTarget('short', bar.close, invalidation, atr, zones, params);
      if (levels) {
        candidates.push({
          pattern: 'bos',
          direction: 'short',
          strength: Math.min(92, Math.round(66 + (htfBias === 'bearish' ? 12 : 0) + (volMult >= 1.2 ? 6 : 0))),
          reason: `${asset} closed below $${roundPx(lastLow.price)} on ${timeframe} for a bearish break of market structure targeting $${levels.target}.`,
          levels,
          patternMeta: { brokenLevel: roundPx(lastLow.price), bodyRatio: +bodyRatio.toFixed(2), volMult: +volMult.toFixed(2) },
        });
      }
    }
  }

  // (c) DOUBLE TOP / DOUBLE BOTTOM (Neckline Break Confirmation)
  if (enabled.has('double_top_bottom')) {
    const highs = zones.swings.highs;
    if (highs.length >= 2 && isBearClose && bodyRatio >= params.minBodyRatio * 0.85 && htfBias !== 'bullish') {
      const p2 = highs[highs.length - 1];
      const p1 = highs[highs.length - 2];
      const sep = p2.idx - p1.idx;
      const diffPct = (Math.abs(p2.price - p1.price) / Math.max(p1.price, p2.price)) * 100;
      if (sep >= params.minDoubleSeparation && diffPct <= params.doubleTolerancePct) {
        const between = tfCandles.slice(p1.idx, p2.idx + 1);
        const neckline = Math.min(...between.map((c) => c.low));
        if (prevBar.close >= neckline && bar.close < neckline) {
          const invalidation = Math.max(p1.price, p2.price);
          const levels = validateRiskAndTarget('short', bar.close, invalidation, atr, zones, params);
          if (levels) {
            candidates.push({
              pattern: 'double_top_bottom',
              direction: 'short',
              strength: Math.min(92, Math.round(68 + (htfBias === 'bearish' ? 12 : 0) + Math.min(8, levels.rewardRisk * 2))),
              reason: `${asset} confirmed a ${timeframe} double top near $${roundPx((p1.price + p2.price) / 2)} with a close below the $${roundPx(neckline)} neckline.`,
              levels,
              patternMeta: { subtype: 'double_top', peak1: roundPx(p1.price), peak2: roundPx(p2.price), neckline: roundPx(neckline) },
            });
          }
        }
      }
    }

    const lows = zones.swings.lows;
    if (lows.length >= 2 && isBullClose && bodyRatio >= params.minBodyRatio * 0.85 && htfBias !== 'bearish') {
      const t2 = lows[lows.length - 1];
      const t1 = lows[lows.length - 2];
      const sep = t2.idx - t1.idx;
      const diffPct = (Math.abs(t2.price - t1.price) / Math.max(t1.price, t2.price)) * 100;
      if (sep >= params.minDoubleSeparation && diffPct <= params.doubleTolerancePct) {
        const between = tfCandles.slice(t1.idx, t2.idx + 1);
        const neckline = Math.max(...between.map((c) => c.high));
        if (prevBar.close <= neckline && bar.close > neckline) {
          const invalidation = Math.min(t1.price, t2.price);
          const levels = validateRiskAndTarget('long', bar.close, invalidation, atr, zones, params);
          if (levels) {
            candidates.push({
              pattern: 'double_top_bottom',
              direction: 'long',
              strength: Math.min(92, Math.round(68 + (htfBias === 'bullish' ? 12 : 0) + Math.min(8, levels.rewardRisk * 2))),
              reason: `${asset} confirmed a ${timeframe} double bottom near $${roundPx((t1.price + t2.price) / 2)} with a close above the $${roundPx(neckline)} neckline.`,
              levels,
              patternMeta: { subtype: 'double_bottom', trough1: roundPx(t1.price), trough2: roundPx(t2.price), neckline: roundPx(neckline) },
            });
          }
        }
      }
    }
  }

  // (d) RANGE OR FLAG BREAKOUT
  if (enabled.has('range_flag_breakout') && tfCandles.length >= params.consolidationBars + 3) {
    const box = tfCandles.slice(-1 - params.consolidationBars, -1);
    const boxHigh = Math.max(...box.map((c) => c.high));
    const boxLow = Math.min(...box.map((c) => c.low));
    const boxHeight = boxHigh - boxLow;
    const isTightBox = boxHeight > 0 && boxHeight <= atr * params.maxRangeAtrMult;
    const volOk = avgVol === 0 || volMult >= params.minBreakoutVolMult;

    if (isTightBox && volOk && bodyRatio >= params.minBodyRatio) {
      if (isBullClose && bar.close > boxHigh && htfBias !== 'bearish') {
        const levels = validateRiskAndTarget('long', bar.close, boxLow, atr, zones, params);
        if (levels) {
          candidates.push({
            pattern: 'range_flag_breakout',
            direction: 'long',
            strength: Math.min(90, Math.round(65 + (htfBias === 'bullish' ? 12 : 0) + (volMult >= 1.4 ? 8 : 0))),
            reason: `${asset} broke upward out of a tight ${params.consolidationBars}-bar ${timeframe} range ($${roundPx(boxLow)}–$${roundPx(boxHigh)}) targeting $${levels.target}.`,
            levels,
            patternMeta: { boxLow: roundPx(boxLow), boxHigh: roundPx(boxHigh), volMult: +volMult.toFixed(2) },
          });
        }
      } else if (isBearClose && bar.close < boxLow && htfBias !== 'bullish') {
        const levels = validateRiskAndTarget('short', bar.close, boxHigh, atr, zones, params);
        if (levels) {
          candidates.push({
            pattern: 'range_flag_breakout',
            direction: 'short',
            strength: Math.min(90, Math.round(65 + (htfBias === 'bearish' ? 12 : 0) + (volMult >= 1.4 ? 8 : 0))),
            reason: `${asset} broke downward out of a tight ${params.consolidationBars}-bar ${timeframe} range ($${roundPx(boxLow)}–$${roundPx(boxHigh)}) targeting $${levels.target}.`,
            levels,
            patternMeta: { boxLow: roundPx(boxLow), boxHigh: roundPx(boxHigh), volMult: +volMult.toFixed(2) },
          });
        }
      }
    }
  }

  if (!candidates.length) {
    return noneResult(`No confirmed ${timeframe} chart pattern on ${asset} passing HTF (${htfName}: ${htfBias}) and >=${params.minRR}R checks.`, {
      htfName,
      htfBias,
      lastClose: roundPx(bar.close),
      atr: roundPx(atr),
      liquidityZones: {
        equalHighs: zones.equalHighs.map((z) => z.price),
        equalLows: zones.equalLows.map((z) => z.price),
        swingHighs: zones.recentSwingHighs.slice(-3).map((z) => z.price),
        swingLows: zones.recentSwingLows.slice(-3).map((z) => z.price),
      },
    });
  }

  candidates.sort((a, b) => b.strength - a.strength || b.levels.rewardRisk - a.levels.rewardRisk);
  const top = candidates[0];

  return {
    module: 'chart_setup',
    asset,
    direction: top.direction,
    strength: top.strength,
    reason: top.reason,
    evidence: {
      pattern: top.pattern,
      timeframe,
      htfName,
      htfBias,
      entry: top.levels.entry,
      stop: top.levels.stop,
      stopPct: top.levels.stopPct,
      target: top.levels.target,
      targetType: top.levels.targetType,
      rewardRisk: top.levels.rewardRisk,
      atr: roundPx(atr),
      ...top.patternMeta,
      liquidityZones: {
        equalHighs: zones.equalHighs.map((z) => z.price),
        equalLows: zones.equalLows.map((z) => z.price),
        swingHighs: zones.recentSwingHighs.slice(-3).map((z) => z.price),
        swingLows: zones.recentSwingLows.slice(-3).map((z) => z.price),
      },
    },
    timestamp: nowTs,
  };
}
