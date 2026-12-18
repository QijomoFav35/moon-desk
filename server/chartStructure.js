/**
 * Automated Institutional Chart Structure & Confirmation Engine
 * Detects real, non-repainting price-action structures across 4H, 1H, and 5m candles:
 * - Swing Highs / Swing Lows (confirmed pivot fractals)
 * - 4H & 1H Market Structure Bias (HH/HL vs LH/LL)
 * - Equal Highs (EQH) / Equal Lows (EQL) & Prior Day High/Low (PDH/PDL) Liquidity Pools
 * - Break of Structure (BOS) & Change of Character (CHoCH / MSS) on candle body close
 * - Unmitigated Fair Value Gaps (FVG) & Order Blocks (OB)
 * - 2-Stage Confirmation State Machine: "WAITING_CONFIRMATION" (stalking) vs "CONFIRMED" (ready)
 */

function aggregateTo4h(candles1h = []) {
  if (!candles1h.length) return [];
  const out = [];
  for (let i = 0; i < candles1h.length; i += 4) {
    const chunk = candles1h.slice(i, i + 4);
    if (!chunk.length) continue;
    out.push({
      ts: chunk[0].ts,
      open: chunk[0].open,
      high: Math.max(...chunk.map((c) => c.high)),
      low: Math.min(...chunk.map((c) => c.low)),
      close: chunk[chunk.length - 1].close,
      volume: chunk.reduce((s, c) => s + (c.volume || 0), 0),
    });
  }
  return out;
}

function calcAtr(candles, period = 14) {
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

function findPivots(candles, left = 2, right = 2) {
  const highs = [];
  const lows = [];
  if (!candles || candles.length < left + right + 1) return { highs, lows };

  for (let i = left; i < candles.length - right; i++) {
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

function detectHtfBias(candles) {
  if (!candles || candles.length < 6) return 'NEUTRAL';
  const { highs, lows } = findPivots(candles, 1, 1);
  if (highs.length >= 2 && lows.length >= 2) {
    const h1 = highs[highs.length - 2].price;
    const h2 = highs[highs.length - 1].price;
    const l1 = lows[lows.length - 2].price;
    const l2 = lows[lows.length - 1].price;
    if (h2 > h1 && l2 > l1) return 'BULLISH';
    if (h2 < h1 && l2 < l1) return 'BEARISH';
  }
  const first = candles[Math.max(0, candles.length - 6)].close;
  const last = candles[candles.length - 1].close;
  const pct = first > 0 ? ((last - first) / first) * 100 : 0;
  if (pct >= 0.6) return 'BULLISH';
  if (pct <= -0.6) return 'BEARISH';
  return 'NEUTRAL';
}

function findEqualLiquidityPools(pivots, tolerancePct = 0.2) {
  const pools = [];
  for (let i = pivots.length - 1; i >= 1; i--) {
    for (let j = i - 1; j >= Math.max(0, i - 4); j--) {
      const a = pivots[i].price;
      const b = pivots[j].price;
      const diffPct = (Math.abs(a - b) / Math.max(a, b)) * 100;
      if (diffPct <= tolerancePct) {
        pools.push({
          price: Number(((a + b) / 2).toFixed(2)),
          touches: 2,
          ts: pivots[i].ts,
        });
        break;
      }
    }
    if (pools.length >= 2) break;
  }
  return pools;
}

function findUnmitigatedFvgs(candles) {
  const fvgs = [];
  if (!candles || candles.length < 5) return fvgs;
  const start = Math.max(2, candles.length - 28);

  for (let i = start; i < candles.length - 1; i++) {
    const prev = candles[i - 1];
    const mid = candles[i];
    const next = candles[i + 1];
    if (!prev || !mid || !next) continue;

    // Bullish FVG: candle[i-1].high < candle[i+1].low
    if (next.low > prev.high) {
      const gapPct = ((next.low - prev.high) / mid.close) * 100;
      if (gapPct >= 0.08) {
        // Check if completely filled/mitigated by any later candle close below bottom
        let broken = false;
        for (let k = i + 2; k < candles.length; k++) {
          if (candles[k].close < prev.high) {
            broken = true;
            break;
          }
        }
        if (!broken) {
          fvgs.push({
            type: 'BULL_FVG',
            top: Number(next.low.toFixed(2)),
            bottom: Number(prev.high.toFixed(2)),
            mid: Number(((next.low + prev.high) / 2).toFixed(2)),
            idx: i,
            ts: mid.ts,
          });
        }
      }
    }

    // Bearish FVG: candle[i-1].low > candle[i+1].high
    if (prev.low > next.high) {
      const gapPct = ((prev.low - next.high) / mid.close) * 100;
      if (gapPct >= 0.08) {
        let broken = false;
        for (let k = i + 2; k < candles.length; k++) {
          if (candles[k].close > prev.low) {
            broken = true;
            break;
          }
        }
        if (!broken) {
          fvgs.push({
            type: 'BEAR_FVG',
            top: Number(prev.low.toFixed(2)),
            bottom: Number(next.high.toFixed(2)),
            mid: Number(((prev.low + next.high) / 2).toFixed(2)),
            idx: i,
            ts: mid.ts,
          });
        }
      }
    }
  }
  return fvgs.slice(-4);
}

function findOrderBlock(candles, direction) {
  if (!candles || candles.length < 8) return null;
  const atr = calcAtr(candles, 14);
  if (!atr) return null;

  // Scan recent 20 bars for strong displacement candle preceded by opposing candle
  for (let i = candles.length - 2; i >= Math.max(2, candles.length - 20); i--) {
    const imp = candles[i];
    const body = Math.abs(imp.close - imp.open);
    const range = Math.max(0.0001, imp.high - imp.low);
    const isStrong = body >= atr * 1.15 && body / range >= 0.58;
    if (!isStrong) continue;

    if (direction === 'long' && imp.close > imp.open) {
      const ob = candles[i - 1];
      if (ob && ob.close < ob.open) {
        return {
          type: 'DEMAND_OB',
          top: Number(ob.high.toFixed(2)),
          bottom: Number(ob.low.toFixed(2)),
          ts: ob.ts,
        };
      }
    } else if (direction === 'short' && imp.close < imp.open) {
      const ob = candles[i - 1];
      if (ob && ob.close > ob.open) {
        return {
          type: 'SUPPLY_OB',
          top: Number(ob.high.toFixed(2)),
          bottom: Number(ob.low.toFixed(2)),
          ts: ob.ts,
        };
      }
    }
  }
  return null;
}

function roundPx(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.abs(n) < 5 ? Number(n.toFixed(4)) : Number(n.toFixed(2));
}

/**
 * Analyzes an asset's 5m + 1H + derived 4H candles and returns:
 * {
 *   asset, htfBias4h, htfBias1h,
 *   levels: { pdh, pdl, eqh, eql, nearestResistance, nearestSupport },
 *   zones: { fvgs, demandOb, supplyOb },
 *   setup: {
 *     status: 'CONFIRMED' | 'WAITING_CONFIRMATION',
 *     pattern: string,
 *     direction: 'long' | 'short',
 *     timeframe: '1H / 5m' | '4H / 1H',
 *     triggerPrice: number | null,
 *     entry: number,
 *     stop: number,
 *     target: number,
 *     rr: number,
 *     score: number,
 *     summary: string,
 *     confirmationRule: string,
 *   } | null
 * }
 */
export function analyzeChartStructure(asset) {
  const empty = {
    asset: asset?.symbol || '',
    htfBias4h: 'NEUTRAL',
    htfBias1h: 'NEUTRAL',
    levels: {},
    zones: { fvgs: [], demandOb: null, supplyOb: null },
    setup: null,
  };
  if (!asset?.price || !asset?.candles || asset.candles.length < 25) return empty;

  const price = asset.price;
  const c5m = asset.candles;
  const c1h = asset.candles1h && asset.candles1h.length >= 16 ? asset.candles1h : [];
  const c4h = c1h.length >= 16 ? aggregateTo4h(c1h) : [];

  const htfBias4h = c4h.length >= 4 ? detectHtfBias(c4h) : 'NEUTRAL';
  const htfBias1h = c1h.length >= 8 ? detectHtfBias(c1h) : detectHtfBias(c5m.slice(-30));

  const piv1h = c1h.length >= 12 ? findPivots(c1h, 2, 2) : findPivots(c5m, 3, 3);
  const piv5m = findPivots(c5m, 2, 2);

  // Prior 24h High/Low (PDH / PDL) from 1h candles
  const prior24h = c1h.length >= 26 ? c1h.slice(-26, -2) : c5m.slice(0, -6);
  const pdh = prior24h.length ? roundPx(Math.max(...prior24h.map((c) => c.high))) : null;
  const pdl = prior24h.length ? roundPx(Math.min(...prior24h.map((c) => c.low))) : null;

  const eqhList = findEqualLiquidityPools(piv1h.highs, 0.22);
  const eqlList = findEqualLiquidityPools(piv1h.lows, 0.22);
  const eqh = eqhList[0]?.price || null;
  const eql = eqlList[0]?.price || null;

  // Nearest opposing liquidity targets (above & below current price)
  const highsAbove = [
    ...piv1h.highs.map((p) => p.price),
    ...(pdh ? [pdh] : []),
    ...(eqh ? [eqh] : []),
  ]
    .filter((lv) => lv > price * 1.008)
    .sort((a, b) => a - b);

  const lowsBelow = [
    ...piv1h.lows.map((p) => p.price),
    ...(pdl ? [pdl] : []),
    ...(eql ? [eql] : []),
  ]
    .filter((lv) => lv < price * 0.992)
    .sort((a, b) => b - a);

  const nearestResistance = highsAbove[0] ? roundPx(highsAbove[0]) : null;
  const nearestSupport = lowsBelow[0] ? roundPx(lowsBelow[0]) : null;

  const fvgs = findUnmitigatedFvgs(c5m);
  const demandOb = findOrderBlock(c5m, 'long');
  const supplyOb = findOrderBlock(c5m, 'short');

  const lastClosed = c5m[c5m.length - 2];
  const recent6 = c5m.slice(-6);
  const recentLow = Math.min(...recent6.map((c) => c.low));
  const recentHigh = Math.max(...recent6.map((c) => c.high));
  const atr5m = calcAtr(c5m, 14) || price * 0.003;

  const last5mSwingHigh = piv5m.highs.length ? piv5m.highs[piv5m.highs.length - 1].price : null;
  const last5mSwingLow = piv5m.lows.length ? piv5m.lows[piv5m.lows.length - 1].price : null;

  const candidates = [];

  // Helper to build a structural target & RR check
  const buildLongLevels = (rawStop) => {
    const stop = roundPx(rawStop - atr5m * 0.35);
    if (stop <= 0 || stop >= price * 0.996) return null;
    const risk = price - stop;
    const stopPct = (risk / price) * 100;
    if (stopPct < 0.35 || stopPct > 4.5) return null;
    const structuralTarget =
      highsAbove.find((h) => (h - price) / risk >= 2.1) || roundPx(price + risk * 2.6);
    const rr = Number(((structuralTarget - price) / risk).toFixed(2));
    return { entry: roundPx(price), stop, target: roundPx(structuralTarget), rr };
  };

  const buildShortLevels = (rawStop) => {
    const stop = roundPx(rawStop + atr5m * 0.35);
    if (stop <= price * 1.004) return null;
    const risk = stop - price;
    const stopPct = (risk / price) * 100;
    if (stopPct < 0.35 || stopPct > 4.5) return null;
    const structuralTarget =
      lowsBelow.find((l) => (price - l) / risk >= 2.1) || roundPx(price - risk * 2.6);
    if (structuralTarget <= 0) return null;
    const rr = Number(((price - structuralTarget) / risk).toFixed(2));
    return { entry: roundPx(price), stop, target: roundPx(structuralTarget), rr };
  };

  // PATTERN 1: Liquidity Sweep -> Reclaim -> CHoCH (Structure Shift)
  const keyLow = eql || pdl || (piv1h.lows.length ? piv1h.lows[piv1h.lows.length - 1].price : null);
  if (keyLow && recentLow < keyLow * 0.9995 && lastClosed.close > keyLow) {
    const lvls = buildLongLevels(recentLow);
    const chochLevel = last5mSwingHigh ? roundPx(last5mSwingHigh) : roundPx(keyLow + atr5m * 1.5);
    const chochConfirmed = lastClosed.close > chochLevel;

    if (lvls && lvls.rr >= 2.0) {
      candidates.push({
        status: chochConfirmed ? 'CONFIRMED' : 'WAITING_CONFIRMATION',
        pattern: 'Liquidity Sweep + Structure Shift (CHoCH)',
        direction: 'long',
        timeframe: '1H / 5m',
        triggerPrice: chochConfirmed ? null : chochLevel,
        ...lvls,
        score: chochConfirmed ? (htfBias4h === 'BULLISH' ? 88 : 80) : 64,
        summary: chochConfirmed
          ? `Swept liquidity below $${roundPx(keyLow)}, reclaimed the level, and confirmed a bullish CHoCH close above $${chochLevel}. Targeting opposing liquidity at $${lvls.target}.`
          : `Swept liquidity below $${roundPx(keyLow)} and reclaimed — waiting for a 5m candle body close above $${chochLevel} to confirm Long.`,
        confirmationRule: chochConfirmed
          ? `Confirmed: 5m candle closed above $${chochLevel} after sweeping $${roundPx(keyLow)} stops.`
          : `Wait for 5m body close > $${chochLevel} (invalidated if price breaks below $${lvls.stop}).`,
      });
    }
  }

  const keyHigh = eqh || pdh || (piv1h.highs.length ? piv1h.highs[piv1h.highs.length - 1].price : null);
  if (keyHigh && recentHigh > keyHigh * 1.0005 && lastClosed.close < keyHigh) {
    const lvls = buildShortLevels(recentHigh);
    const chochLevel = last5mSwingLow ? roundPx(last5mSwingLow) : roundPx(keyHigh - atr5m * 1.5);
    const chochConfirmed = lastClosed.close < chochLevel;

    if (lvls && lvls.rr >= 2.0) {
      candidates.push({
        status: chochConfirmed ? 'CONFIRMED' : 'WAITING_CONFIRMATION',
        pattern: 'Liquidity Sweep + Structure Shift (CHoCH)',
        direction: 'short',
        timeframe: '1H / 5m',
        triggerPrice: chochConfirmed ? null : chochLevel,
        ...lvls,
        score: chochConfirmed ? (htfBias4h === 'BEARISH' ? 88 : 80) : 64,
        summary: chochConfirmed
          ? `Swept stops above $${roundPx(keyHigh)}, rejected back inside, and confirmed a bearish CHoCH close below $${chochLevel}. Targeting opposing liquidity at $${lvls.target}.`
          : `Swept stops above $${roundPx(keyHigh)} and rejected — waiting for a 5m candle body close below $${chochLevel} to confirm Short.`,
        confirmationRule: chochConfirmed
          ? `Confirmed: 5m candle closed below $${chochLevel} after sweeping $${roundPx(keyHigh)} stops.`
          : `Wait for 5m body close < $${chochLevel} (invalidated if price breaks above $${lvls.stop}).`,
      });
    }
  }

  // PATTERN 2: Break of Structure (BOS) + Fair Value Gap (FVG) / Order Block Retest
  const bullFvg = [...fvgs].reverse().find((f) => f.type === 'BULL_FVG');
  if (bullFvg && (htfBias1h === 'BULLISH' || htfBias4h === 'BULLISH')) {
    const inZone = price <= bullFvg.top * 1.0015 && price >= bullFvg.bottom * 0.9985;
    const approaching = price > bullFvg.top && (price - bullFvg.top) / price <= 0.012;
    const bounceConfirmed = inZone && lastClosed.close > lastClosed.open && lastClosed.close >= bullFvg.mid;
    const lvls = buildLongLevels(Math.min(bullFvg.bottom, demandOb?.bottom || bullFvg.bottom));

    if (lvls && lvls.rr >= 2.0 && (inZone || approaching)) {
      candidates.push({
        status: bounceConfirmed ? 'CONFIRMED' : 'WAITING_CONFIRMATION',
        pattern: 'HTF Bullish BOS + FVG Retest',
        direction: 'long',
        timeframe: '4H / 1H / 5m',
        triggerPrice: bounceConfirmed ? null : bullFvg.mid,
        ...lvls,
        score: bounceConfirmed ? 84 : 62,
        summary: bounceConfirmed
          ? `1H/4H structure is bullish and price rejected off the $${bullFvg.bottom}–$${bullFvg.top} Fair Value Gap. Stop below FVG at $${lvls.stop}, target $${lvls.target}.`
          : `Bullish Fair Value Gap established at $${bullFvg.bottom}–$${bullFvg.top} (${htfBias1h} 1H structure). Waiting for pullback & bullish close inside zone.`,
        confirmationRule: bounceConfirmed
          ? `Confirmed: bullish rejection candle closed above FVG midpoint ($${bullFvg.mid}).`
          : `Wait for pullback to $${bullFvg.mid} and a bullish 5m close holding above $${bullFvg.bottom}.`,
      });
    }
  }

  const bearFvg = [...fvgs].reverse().find((f) => f.type === 'BEAR_FVG');
  if (bearFvg && (htfBias1h === 'BEARISH' || htfBias4h === 'BEARISH')) {
    const inZone = price >= bearFvg.bottom * 0.9985 && price <= bearFvg.top * 1.0015;
    const approaching = price < bearFvg.bottom && (bearFvg.bottom - price) / price <= 0.012;
    const rejectConfirmed = inZone && lastClosed.close < lastClosed.open && lastClosed.close <= bearFvg.mid;
    const lvls = buildShortLevels(Math.max(bearFvg.top, supplyOb?.top || bearFvg.top));

    if (lvls && lvls.rr >= 2.0 && (inZone || approaching)) {
      candidates.push({
        status: rejectConfirmed ? 'CONFIRMED' : 'WAITING_CONFIRMATION',
        pattern: 'HTF Bearish BOS + FVG Retest',
        direction: 'short',
        timeframe: '4H / 1H / 5m',
        triggerPrice: rejectConfirmed ? null : bearFvg.mid,
        ...lvls,
        score: rejectConfirmed ? 84 : 62,
        summary: rejectConfirmed
          ? `1H/4H structure is bearish and price rejected off the $${bearFvg.bottom}–$${bearFvg.top} Fair Value Gap. Stop above FVG at $${lvls.stop}, target $${lvls.target}.`
          : `Bearish Fair Value Gap established at $${bearFvg.bottom}–$${bearFvg.top} (${htfBias1h} 1H structure). Waiting for retest & bearish close inside zone.`,
        confirmationRule: rejectConfirmed
          ? `Confirmed: bearish rejection candle closed below FVG midpoint ($${bearFvg.mid}).`
          : `Wait for bounce to $${bearFvg.mid} and a bearish 5m close holding below $${bearFvg.top}.`,
      });
    }
  }

  // PATTERN 3: Fresh Break of Structure (BOS) with Displacement Body Close
  if (last5mSwingHigh && lastClosed.close > last5mSwingHigh && (htfBias1h === 'BULLISH' || htfBias4h === 'BULLISH')) {
    const body = Math.abs(lastClosed.close - lastClosed.open);
    const range = Math.max(0.0001, lastClosed.high - lastClosed.low);
    const strongClose = lastClosed.close > lastClosed.open && body / range >= 0.55;
    const stopAnchor = last5mSwingLow || recentLow;
    const lvls = buildLongLevels(stopAnchor);
    if (strongClose && lvls && lvls.rr >= 2.0) {
      candidates.push({
        status: 'CONFIRMED',
        pattern: 'Confirmed Break of Structure (BOS)',
        direction: 'long',
        timeframe: '1H / 5m',
        triggerPrice: null,
        ...lvls,
        score: htfBias4h === 'BULLISH' ? 82 : 76,
        summary: `Decisive candle body closed above $${roundPx(last5mSwingHigh)} swing high in line with ${htfBias1h} 1H structure. Structural stop $${lvls.stop}, liquidity target $${lvls.target}.`,
        confirmationRule: `Confirmed: full candle body close above $${roundPx(last5mSwingHigh)} with ${htfBias1h} 1H alignment.`,
      });
    }
  }

  if (last5mSwingLow && lastClosed.close < last5mSwingLow && (htfBias1h === 'BEARISH' || htfBias4h === 'BEARISH')) {
    const body = Math.abs(lastClosed.close - lastClosed.open);
    const range = Math.max(0.0001, lastClosed.high - lastClosed.low);
    const strongClose = lastClosed.close < lastClosed.open && body / range >= 0.55;
    const stopAnchor = last5mSwingHigh || recentHigh;
    const lvls = buildShortLevels(stopAnchor);
    if (strongClose && lvls && lvls.rr >= 2.0) {
      candidates.push({
        status: 'CONFIRMED',
        pattern: 'Confirmed Break of Structure (BOS)',
        direction: 'short',
        timeframe: '1H / 5m',
        triggerPrice: null,
        ...lvls,
        score: htfBias4h === 'BEARISH' ? 82 : 76,
        summary: `Decisive candle body closed below $${roundPx(last5mSwingLow)} swing low in line with ${htfBias1h} 1H structure. Structural stop $${lvls.stop}, liquidity target $${lvls.target}.`,
        confirmationRule: `Confirmed: full candle body close below $${roundPx(last5mSwingLow)} with ${htfBias1h} 1H alignment.`,
      });
    }
  }

  // Pick CONFIRMED over WAITING_CONFIRMATION, then highest score
  candidates.sort((a, b) => {
    const sA = a.status === 'CONFIRMED' ? 1 : 0;
    const sB = b.status === 'CONFIRMED' ? 1 : 0;
    if (sB !== sA) return sB - sA;
    return b.score - a.score;
  });

  return {
    asset: asset.symbol,
    htfBias4h,
    htfBias1h,
    levels: {
      pdh,
      pdl,
      eqh,
      eql,
      nearestResistance,
      nearestSupport,
    },
    zones: {
      fvgs,
      demandOb,
      supplyOb,
    },
    candidates,
    setup: candidates[0] || null,
  };
}
