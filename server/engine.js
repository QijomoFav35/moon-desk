import { calculatePosition } from '../shared/fees.js';

function calcEMA(values, period) {
  if (!values || values.length === 0) return [];
  const k = 2 / (period + 1);
  const ema = [values[0]];
  for (let i = 1; i < values.length; i++) {
    ema.push(values[i] * k + ema[i - 1] * (1 - k));
  }
  return ema;
}

function calcRSI(closes, period = 14) {
  if (!closes || closes.length < period + 1) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) gains += diff;
    else losses -= diff;
  }
  const avgGain = gains / period;
  const avgLoss = losses / period;
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return Number((100 - 100 / (1 + rs)).toFixed(1));
}

function calcATR(candles, period = 14) {
  if (!candles || candles.length < 2) return 0;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prevClose = candles[i - 1].close;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose)
    );
    trs.push(tr);
  }
  const slice = trs.slice(-period);
  const sum = slice.reduce((a, b) => a + b, 0);
  return slice.length ? sum / slice.length : 0;
}

function calcVWAP(candles) {
  if (!candles || candles.length === 0) return 0;
  let cumPV = 0;
  let cumV = 0;
  for (const c of candles) {
    const typical = (c.high + c.low + c.close) / 3;
    const vol = c.volume || 1;
    cumPV += typical * vol;
    cumV += vol;
  }
  return cumV > 0 ? cumPV / cumV : candles[candles.length - 1].close;
}

const ASSET_PROFILES = {
  NVDA: {
    assetClass: 'Stock',
    maxSafeLeverage: 20,
    minTargetPct: 1.8,
    minStopPct: 0.75,
    requiresRegularHours: true,
  },
  TSLA: {
    assetClass: 'Stock',
    maxSafeLeverage: 15,
    minTargetPct: 2.2,
    minStopPct: 0.9,
    requiresRegularHours: true,
  },
  SOL: {
    assetClass: 'Crypto',
    maxSafeLeverage: 25,
    minTargetPct: 1.8,
    minStopPct: 0.75,
    requiresRegularHours: false,
  },
  BTC: {
    assetClass: 'Crypto',
    maxSafeLeverage: 35,
    minTargetPct: 1.2,
    minStopPct: 0.5,
    requiresRegularHours: false,
  },
  'XAU/USD': {
    assetClass: 'Commodity',
    maxSafeLeverage: 50,
    minTargetPct: 0.85,
    minStopPct: 0.35,
    requiresRegularHours: false,
  },
};

export function evaluateAssetOpportunity(assetData, globalSentiment, wagerUsd = 100) {
  const { symbol, price, candles, candles1h, orderbook, whales, marketState, fundingRate } =
    assetData;
  const profile = ASSET_PROFILES[symbol] || ASSET_PROFILES.BTC;

  if (!price || !candles || candles.length < 15) {
    return {
      symbol,
      direction: 'STAND_ASIDE',
      confidence: 0,
      sentimentScore: 50,
      sentimentLabel: 'Warming up',
      indicators: {},
      reasons: ['Waiting for live candles and market depth to initialize.'],
      risks: [],
      guardrailWarning: null,
      setup: null,
    };
  }

  const closes = candles.map((c) => c.close);
  const ema9Arr = calcEMA(closes, 9);
  const ema21Arr = calcEMA(closes, 21);
  const ema9 = ema9Arr[ema9Arr.length - 1];
  const ema21 = ema21Arr[ema21Arr.length - 1];
  const vwap = calcVWAP(candles);
  const rsi = calcRSI(closes, 14);
  const atr = calcATR(candles, 14);
  const atrPct = price > 0 ? (atr / price) * 100 : 0.5;
  const vwapDiffPct = vwap > 0 ? ((price - vwap) / vwap) * 100 : 0;

  // Orderbook imbalance (-1 to +1)
  const obImbalance = orderbook?.imbalance ?? 0;

  // Whale flow delta over recent events (last 15 min)
  const cutoff = Date.now() - 15 * 60 * 1000;
  const recentWhales = (whales || []).filter((w) => w.ts >= cutoff);
  let whaleBuyUsd = 0;
  let whaleSellUsd = 0;
  for (const w of recentWhales) {
    if (w.side === 'BUY') whaleBuyUsd += w.usdValue;
    else whaleSellUsd += w.usdValue;
  }
  const whaleTotalUsd = whaleBuyUsd + whaleSellUsd;
  const whaleDeltaRatio =
    whaleTotalUsd > 0 ? (whaleBuyUsd - whaleSellUsd) / whaleTotalUsd : 0;

  // Composite directional score from -100 (strong bearish) to +100 (strong bullish)
  let rawScore = 0;
  const reasons = [];
  const risks = [];

  // 1. Trend & EMA alignment (up to ±25)
  if (ema9 > ema21) {
    rawScore += 22;
    reasons.push(`Short-term trend bullish (EMA 9 above EMA 21)`);
  } else if (ema9 < ema21) {
    rawScore -= 22;
    reasons.push(`Short-term trend bearish (EMA 9 below EMA 21)`);
  }

  // 2. VWAP positioning (up to ±20)
  if (vwapDiffPct > 0.08) {
    rawScore += 18;
    reasons.push(`Price trading +${vwapDiffPct.toFixed(2)}% above session VWAP`);
  } else if (vwapDiffPct < -0.08) {
    rawScore -= 18;
    reasons.push(`Price trading ${vwapDiffPct.toFixed(2)}% below session VWAP`);
  }

  // 3. RSI momentum / exhaustion (up to ±15)
  if (rsi >= 52 && rsi <= 68) {
    rawScore += 14;
    reasons.push(`Healthy bullish momentum (RSI ${rsi})`);
  } else if (rsi <= 48 && rsi >= 32) {
    rawScore -= 14;
    reasons.push(`Healthy bearish momentum (RSI ${rsi})`);
  } else if (rsi > 72) {
    rawScore -= 10;
    risks.push(`RSI overbought (${rsi}) — chasing longs carries pullback risk`);
  } else if (rsi < 28) {
    rawScore += 10;
    risks.push(`RSI oversold (${rsi}) — chasing shorts carries bounce risk`);
  }

  // 4. Orderbook imbalance (up to ±20, for assets with live depth)
  if (orderbook && orderbook.bids?.length > 0) {
    if (obImbalance > 0.14) {
      rawScore += 18;
      reasons.push(`Bid-heavy orderbook (+${(obImbalance * 100).toFixed(0)}% imbalance)`);
    } else if (obImbalance < -0.14) {
      rawScore -= 18;
      reasons.push(`Ask-heavy orderbook (${(obImbalance * 100).toFixed(0)}% imbalance)`);
    }
  }

  // 5. Whale / institutional flow (up to ±25)
  if (recentWhales.length >= 2) {
    if (whaleDeltaRatio > 0.25) {
      rawScore += 24;
      reasons.push(
        `Whale buy pressure (${recentWhales.length} large prints, +${(whaleDeltaRatio * 100).toFixed(0)}% net buy)`
      );
    } else if (whaleDeltaRatio < -0.25) {
      rawScore -= 24;
      reasons.push(
        `Whale sell pressure (${recentWhales.length} large prints, ${(whaleDeltaRatio * 100).toFixed(0)}% net sell)`
      );
    }
  }

  // 6. Higher-timeframe (1h) trend confluence (up to ±16)
  let htfTrend = 'NEUTRAL';
  if (candles1h && candles1h.length >= 21) {
    const closes1h = candles1h.map((c) => c.close);
    const ema9_1h = calcEMA(closes1h, 9);
    const ema21_1h = calcEMA(closes1h, 21);
    const lastEma9_1h = ema9_1h[ema9_1h.length - 1];
    const lastEma21_1h = ema21_1h[ema21_1h.length - 1];
    if (lastEma9_1h > lastEma21_1h && price > lastEma21_1h) {
      htfTrend = 'BULLISH';
    } else if (lastEma9_1h < lastEma21_1h && price < lastEma21_1h) {
      htfTrend = 'BEARISH';
    }
  }

  if (htfTrend === 'BULLISH') {
    if (rawScore > 0) {
      rawScore += 15;
      reasons.push('Aligned with 1h uptrend');
    } else if (rawScore < 0) {
      rawScore += 10; // dampen counter-trend short confidence
      risks.push('Counter-trend short against 1h uptrend');
    }
  } else if (htfTrend === 'BEARISH') {
    if (rawScore < 0) {
      rawScore -= 15;
      reasons.push('Aligned with 1h downtrend');
    } else if (rawScore > 0) {
      rawScore -= 10; // dampen counter-trend long confidence
      risks.push('Counter-trend long against 1h downtrend');
    }
  }

  // 7. Funding rate crowding check (for crypto)
  if (typeof fundingRate === 'number') {
    if (fundingRate > 0.0004) {
      risks.push(`Elevated positive funding (${(fundingRate * 100).toFixed(3)}%) — crowded longs`);
    } else if (fundingRate < -0.0003) {
      risks.push(`Negative funding (${(fundingRate * 100).toFixed(3)}%) — crowded shorts`);
    }
  }

  // Normalize sentiment to 0..100
  const sentimentScore = Math.max(0, Math.min(100, Math.round(50 + rawScore * 0.5)));
  let sentimentLabel = 'Neutral';
  if (sentimentScore >= 68) sentimentLabel = 'Bullish';
  else if (sentimentScore >= 57) sentimentLabel = 'Lean Bullish';
  else if (sentimentScore <= 32) sentimentLabel = 'Bearish';
  else if (sentimentScore <= 43) sentimentLabel = 'Lean Bearish';

  // Market hours guardrail for stocks
  let guardrailWarning = null;
  const isStockClosed =
    profile.requiresRegularHours && marketState && marketState !== 'REGULAR';

  if (isStockClosed) {
    guardrailWarning = `US stock market is currently ${marketState} — avoid Moon.com after-hours SEDA oracle pricing due to choppy ticks and reopen gap risk.`;
    risks.unshift(guardrailWarning);
  }

  // Determine direction & confidence
  const absScore = Math.abs(rawScore);
  const confidence = Math.min(95, Math.round(absScore * 1.05));

  let direction = 'STAND_ASIDE';
  if (!isStockClosed && absScore >= 24) {
    direction = rawScore > 0 ? 'UP' : 'DOWN';
  } else if (isStockClosed && absScore >= 24) {
    // Still compute a preview setup for study, but flag direction as STAND_ASIDE
    direction = 'STAND_ASIDE';
  }

  const previewDirection = rawScore >= 0 ? 'UP' : 'DOWN';

  // Volatility-aware sizing: stop >= 2.2x 5m ATR or asset minStopPct; target >= 2.4x stop or asset minTargetPct
  const stopMovePct = Math.max(profile.minStopPct, Number((atrPct * 2.4).toFixed(2)));
  const targetMovePct = Math.max(
    profile.minTargetPct,
    Number((stopMovePct * 2.4).toFixed(2))
  );

  // Conservative leverage: keep Bust Distance >= 3.2x stopMovePct so Auto Loss triggers long before Bust
  const rawSafeLev = Math.floor(100 / (stopMovePct * 3.2));
  const recommendedLeverage = Math.max(
    5,
    Math.min(profile.maxSafeLeverage, rawSafeLev)
  );

  const setup = calculatePosition({
    entryPrice: price,
    direction: direction === 'STAND_ASIDE' ? previewDirection : direction,
    wagerUsd,
    leverage: recommendedLeverage,
    stopMovePct,
    targetMovePct,
  });

  if (setup.roiFeePct > 25) {
    risks.push(
      `Target move (${setup.targetMovePct}%) sits in a high Moon ROI fee band (${setup.roiFeePct}%). Consider waiting for a wider swing.`
    );
  }
  risks.push('Close within 7.5 hours to avoid Moon.com 8h+ holding fees.');

  return {
    symbol,
    assetClass: profile.assetClass,
    direction,
    previewDirection,
    confidence,
    sentimentScore,
    sentimentLabel,
    guardrailWarning,
    indicators: {
      ema9,
      ema21,
      vwap,
      vwapDiffPct: Number(vwapDiffPct.toFixed(2)),
      rsi,
      atr,
      atrPct: Number(atrPct.toFixed(3)),
      htfTrend,
      obImbalance: Number((obImbalance * 100).toFixed(1)),
      whaleBuyUsd: Math.round(whaleBuyUsd),
      whaleSellUsd: Math.round(whaleSellUsd),
      whaleCount15m: recentWhales.length,
      fundingRatePct:
        typeof fundingRate === 'number'
          ? Number((fundingRate * 100).toFixed(4))
          : null,
    },
    reasons,
    risks,
    setup,
    globalFearGreed: globalSentiment,
  };
}
