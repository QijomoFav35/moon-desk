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

function calcMedian(nums) {
  if (!nums.length) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[m - 1] + s[m]) / 2 : s[m];
}

// Per-ticker strategy profiles calibrated from fee-adjusted historical backtests
const ASSET_PROFILES = {
  BTC: {
    assetClass: 'Crypto',
    strategyId: 'PULLBACK_1H',
    strategyName: 'Pullback to Value (1h)',
    maxSafeLeverage: 20,
    minTargetPct: 2.0,
    minStopPct: 0.75,
    rrMultiplier: 2.6,
    requiresRegularHours: false,
    alertsMuted: false,
    backtestNote: 'Backtest: 58.8% win, PF 2.42, $37.65 max DD',
  },
  NVDA: {
    assetClass: 'Stock',
    strategyId: 'VOL_EXPANSION',
    strategyName: 'Vol-Expansion Breakout',
    maxSafeLeverage: 20,
    minTargetPct: 2.4,
    minStopPct: 0.85,
    rrMultiplier: 2.8,
    requiresRegularHours: true,
    alertsMuted: false,
    backtestNote: 'Backtest: 66.7% win, PF 3.21, $30.80 max DD',
  },
  'XAU/USD': {
    assetClass: 'Commodity',
    strategyId: 'VOL_EXPANSION',
    strategyName: 'Vol-Expansion Breakout',
    maxSafeLeverage: 35,
    minTargetPct: 1.4,
    minStopPct: 0.5,
    rrMultiplier: 2.8,
    requiresRegularHours: false,
    alertsMuted: false,
    backtestNote: 'Backtest: 50.0% win, PF 1.05 (strict RVOL gate)',
  },
  SOL: {
    assetClass: 'Crypto',
    strategyId: 'VOL_EXPANSION',
    strategyName: 'Vol-Expansion Breakout',
    maxSafeLeverage: 20,
    minTargetPct: 2.4,
    minStopPct: 0.85,
    rrMultiplier: 2.8,
    requiresRegularHours: false,
    alertsMuted: false,
    backtestNote: 'Backtest: PF 1.01 (requires 1.6x RVOL + 1h trend)',
  },
  TSLA: {
    assetClass: 'Stock',
    strategyId: 'CHOP_MUTED',
    strategyName: 'High-Chop Muted',
    maxSafeLeverage: 15,
    minTargetPct: 2.5,
    minStopPct: 0.9,
    rrMultiplier: 2.8,
    requiresRegularHours: true,
    alertsMuted: true,
    backtestNote: 'Backtest: negative EV across all 4 regimes — auto-alerts muted',
  },
};

export function evaluateAssetOpportunity(
  assetData,
  globalSentiment,
  wagerUsd = 100,
  benchmarks = {},
  allAssets = {}
) {
  const {
    symbol,
    price,
    prevClose,
    orbHigh,
    orbLow,
    candles,
    candles1h,
    orderbook,
    whales,
    marketState,
    fundingRate,
    hyperliquid,
  } = assetData;
  const profile = ASSET_PROFILES[symbol] || ASSET_PROFILES.BTC;

  if (!price || !candles || candles.length < 21) {
    return {
      symbol,
      assetClass: profile.assetClass,
      strategyId: profile.strategyId,
      strategyName: profile.strategyName,
      backtestNote: profile.backtestNote,
      alertEligible: false,
      filterGates: [],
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
  const ema50Arr = calcEMA(closes, Math.min(50, closes.length));
  const ema9 = ema9Arr[ema9Arr.length - 1];
  const ema21 = ema21Arr[ema21Arr.length - 1];
  const ema50 = ema50Arr[ema50Arr.length - 1];
  const closedCandle = candles[candles.length - 2] || candles[candles.length - 1];
  const vwap = calcVWAP(candles);
  const rsi = calcRSI(closes, 14);
  const atr = calcATR(candles, 14);
  const atrPct = price > 0 ? (atr / price) * 100 : 0.5;
  const vwapDiffPct = vwap > 0 ? ((price - vwap) / vwap) * 100 : 0;
  const distEma21Pct = ema21 > 0 ? Math.abs((price - ema21) / ema21) * 100 : 0;

  // Guard 1 & 4: Evaluate closed candle body efficiency & post-close retrace
  const closedRange = Math.max(0, closedCandle.high - closedCandle.low);
  const closedBody = Math.abs(closedCandle.close - closedCandle.open);
  const bodyRatio = closedRange > 0 ? Number((closedBody / closedRange).toFixed(2)) : 0;
  const closePos =
    closedRange > 0 ? Number(((closedCandle.close - closedCandle.low) / closedRange).toFixed(2)) : 0.5;

  // Robust per-bar RVOL on closed candle (median of prior 20 non-zero bars)
  const validVols = candles
    .slice(-22, -2)
    .map((c) => c.volume)
    .filter((v) => v > 0);
  const medVol = calcMedian(validVols);
  const barRvol =
    medVol > 0 && closedCandle.volume > 0
      ? Number((closedCandle.volume / medVol).toFixed(2))
      : assetData.rvol ?? 1;

  // Higher-timeframe (1h) trend
  let htfTrend = 'NEUTRAL';
  if (candles1h && candles1h.length >= 21) {
    const closes1h = candles1h.map((c) => c.close);
    const ema9_1h = calcEMA(closes1h, 9);
    const ema21_1h = calcEMA(closes1h, 21);
    const lastEma9_1h = ema9_1h[ema9_1h.length - 1];
    const lastEma21_1h = ema21_1h[ema21_1h.length - 1];
    if (lastEma9_1h > lastEma21_1h && price > lastEma21_1h) htfTrend = 'BULLISH';
    else if (lastEma9_1h < lastEma21_1h && price < lastEma21_1h) htfTrend = 'BEARISH';
  }

  const obImbalance = orderbook?.imbalance ?? 0;
  const obPersistenceRatio = orderbook?.persistenceRatio ?? 1;
  const obSpoofSuspected = Boolean(orderbook?.spoofSuspected);

  // Guard 3: Clustered whale flow (>=3 prints across >=45s) + absorption trap detector
  const cutoff = Date.now() - 15 * 60 * 1000;
  const recentWhales = (whales || []).filter((w) => w.ts >= cutoff);
  let whaleBuyUsd = 0;
  let whaleSellUsd = 0;
  let buyPriceWeighted = 0;
  let sellPriceWeighted = 0;
  let minWhaleTs = Infinity;
  let maxWhaleTs = 0;
  for (const w of recentWhales) {
    if (w.ts < minWhaleTs) minWhaleTs = w.ts;
    if (w.ts > maxWhaleTs) maxWhaleTs = w.ts;
    if (w.side === 'BUY') {
      whaleBuyUsd += w.usdValue;
      buyPriceWeighted += w.usdValue * w.price;
    } else {
      whaleSellUsd += w.usdValue;
      sellPriceWeighted += w.usdValue * w.price;
    }
  }
  const whaleTotalUsd = whaleBuyUsd + whaleSellUsd;
  const whaleDeltaRatio =
    whaleTotalUsd > 0 ? (whaleBuyUsd - whaleSellUsd) / whaleTotalUsd : 0;
  const whaleSpanMs = recentWhales.length >= 2 ? maxWhaleTs - minWhaleTs : 0;
  const avgWhaleBuyPrice = whaleBuyUsd > 0 ? buyPriceWeighted / whaleBuyUsd : null;
  const avgWhaleSellPrice = whaleSellUsd > 0 ? sellPriceWeighted / whaleSellUsd : null;

  let absorptionTrap = false;
  if (recentWhales.length >= 3 && whaleDeltaRatio > 0.35 && avgWhaleBuyPrice && price < avgWhaleBuyPrice * 0.999) {
    absorptionTrap = true;
  } else if (recentWhales.length >= 3 && whaleDeltaRatio < -0.35 && avgWhaleSellPrice && price > avgWhaleSellPrice * 1.001) {
    absorptionTrap = true;
  }

  let rawScore = 0;
  const reasons = [];
  const risks = [];

  if (ema9 > ema21) {
    rawScore += 20;
    reasons.push('Short-term trend bullish (EMA 9 > EMA 21)');
  } else if (ema9 < ema21) {
    rawScore -= 20;
    reasons.push('Short-term trend bearish (EMA 9 < EMA 21)');
  }

  if (vwapDiffPct > 0.08) {
    rawScore += 15;
    reasons.push(`Trading +${vwapDiffPct.toFixed(2)}% above session VWAP`);
  } else if (vwapDiffPct < -0.08) {
    rawScore -= 15;
    reasons.push(`Trading ${vwapDiffPct.toFixed(2)}% below session VWAP`);
  }

  if (rsi >= 50 && rsi <= 68) {
    rawScore += 14;
    reasons.push(`Healthy bullish momentum (RSI ${rsi})`);
  } else if (rsi <= 50 && rsi >= 32) {
    rawScore -= 14;
    reasons.push(`Healthy bearish momentum (RSI ${rsi})`);
  } else if (rsi > 72) {
    rawScore -= 10;
    risks.push(`RSI overbought (${rsi}) — avoid chasing longs`);
  } else if (rsi < 28) {
    rawScore += 10;
    risks.push(`RSI oversold (${rsi}) — avoid chasing shorts`);
  }

  // Guard 2: Only score persistent orderbook imbalance (>=70% over 30s)
  if (orderbook && orderbook.bids?.length > 0) {
    if (obSpoofSuspected) {
      risks.push('Orderbook wall flickering (<65% 30s persistence — possible spoof)');
    } else if (obPersistenceRatio >= 0.7) {
      if (obImbalance > 0.14) {
        rawScore += 16;
        reasons.push(`Persistent bid depth (+${(obImbalance * 100).toFixed(0)}%)`);
      } else if (obImbalance < -0.14) {
        rawScore -= 16;
        reasons.push(`Persistent ask depth (${(obImbalance * 100).toFixed(0)}%)`);
      }
    }
  }

  // Guard 3: Require clustered prints (>=3 over >=45s) and no absorption trap
  if (absorptionTrap) {
    risks.push('Whale prints failing to move price — possible absorption/distribution trap');
  } else if (recentWhales.length >= 3 && whaleSpanMs >= 45000) {
    if (whaleDeltaRatio > 0.25) {
      rawScore += 22;
      reasons.push(`Sustained whale buy flow (+${(whaleDeltaRatio * 100).toFixed(0)}%)`);
    } else if (whaleDeltaRatio < -0.25) {
      rawScore -= 22;
      reasons.push(`Sustained whale sell flow (${(whaleDeltaRatio * 100).toFixed(0)}%)`);
    }
  }

  if (htfTrend === 'BULLISH') {
    if (rawScore > 0) {
      rawScore += 18;
      reasons.push('Aligned with 1h uptrend');
    } else if (rawScore < 0) {
      rawScore += 12;
      risks.push('Counter-trend short against 1h uptrend');
    }
  } else if (htfTrend === 'BEARISH') {
    if (rawScore < 0) {
      rawScore -= 18;
      reasons.push('Aligned with 1h downtrend');
    } else if (rawScore > 0) {
      rawScore -= 12;
      risks.push('Counter-trend long against 1h downtrend');
    }
  }

  // Hyperliquid Sharp Positioning & Perp OI Confluence
  const hl = hyperliquid || {};
  const sharpTotalUsd = (hl.sharpLongUsd || 0) + (hl.sharpShortUsd || 0);
  const sharpLeanPct = hl.sharpLeanPct || 0;
  const sharpDelta4hUsd = hl.sharpNetDelta4hUsd || 0;
  const oiDelta1hUsd = hl.oiDelta1hUsd || 0;
  const hlBasisPct = hl.basisPct ?? 0;
  const hlFundingAnn = hl.fundingAnnPct ?? 0;

  // 1h asset return for Relative Strength & OI×Price Quadrant
  const c1hAgo = candles.length >= 13 ? candles[candles.length - 13].close : candles[0].close;
  const assetRet1h = c1hAgo > 0 ? Number((((price - c1hAgo) / c1hAgo) * 100).toFixed(2)) : 0;

  // True Relative Strength (RS/RW) vs Macro Benchmark
  let rsBenchmark = 'QQQ';
  let rsAlpha1h = 0;
  let benchmarkHeadwind = false;
  const qqq = benchmarks?.QQQ;
  const dxy = benchmarks?.DXY;

  if (symbol === 'NVDA' || symbol === 'TSLA') {
    rsBenchmark = 'QQQ';
    rsAlpha1h = Number((assetRet1h - (qqq?.ret1h || 0)).toFixed(2));
  } else if (symbol === 'SOL') {
    rsBenchmark = 'BTC';
    const btcCandles = allAssets?.BTC?.candles || [];
    const btcNow = allAssets?.BTC?.price || 0;
    const btc1h = btcCandles.length >= 13 ? btcCandles[btcCandles.length - 13].close : btcNow;
    const btcRet1h = btc1h > 0 ? ((btcNow - btc1h) / btc1h) * 100 : 0;
    rsAlpha1h = Number((assetRet1h - btcRet1h).toFixed(2));
  } else if (symbol === 'XAU/USD') {
    rsBenchmark = 'DXY (inv)';
    // Inverse: falling DXY is a bullish tailwind for Gold
    rsAlpha1h = Number((assetRet1h + (dxy?.ret1h || 0)).toFixed(2));
  } else {
    rsBenchmark = 'QQQ';
    rsAlpha1h = Number((assetRet1h - (qqq?.ret1h || 0)).toFixed(2));
  }

  // 4-Quadrant OI × Price Regime Classifier
  const oiDelta1hPct =
    hl.oiUsd && hl.oiUsd > 0 ? Number(((oiDelta1hUsd / hl.oiUsd) * 100).toFixed(2)) : 0;
  let oiRegime = 'BALANCED';
  let oiRegimeLabel = 'Balanced';
  if (Math.abs(assetRet1h) <= 0.35 && oiDelta1hPct >= 1.2) {
    oiRegime = 'COILED_BUILDUP';
    oiRegimeLabel = 'Coiled Build-Up';
    reasons.push(`Perp OI surging (+${oiDelta1hPct}% in 1h) on flat price — coiled catalyst build-up`);
  } else if (assetRet1h > 0.25 && oiDelta1hPct > 0.2) {
    oiRegime = 'FRESH_LONGS';
    oiRegimeLabel = 'Fresh Longs';
  } else if (assetRet1h > 0.3 && oiDelta1hPct < -0.25) {
    oiRegime = 'SHORT_COVERING';
    oiRegimeLabel = 'Short Covering';
    risks.push('Price rising while Perp OI falls — short-covering rally (avoid chasing longs)');
  } else if (assetRet1h < -0.25 && oiDelta1hPct > 0.2) {
    oiRegime = 'FRESH_SHORTS';
    oiRegimeLabel = 'Fresh Shorts';
  } else if (assetRet1h < -0.3 && oiDelta1hPct < -0.25) {
    oiRegime = 'LONG_LIQUIDATION';
    oiRegimeLabel = 'Long Washout';
  }

  // Funding Rate Squeeze Detector
  let fundingSqueeze = null;
  if (hlFundingAnn >= 35 && (vwapDiffPct < 0 || rsi > 70)) {
    fundingSqueeze = 'LONG_SQUEEZE_RISK';
    risks.push(`Extreme positive funding (${hlFundingAnn}% ann.) — crowded longs at squeeze risk`);
  } else if (hlFundingAnn <= -20 && (vwapDiffPct > 0 || rsi < 30)) {
    fundingSqueeze = 'SHORT_SQUEEZE_RISK';
    reasons.push(`Negative funding (${hlFundingAnn}% ann.) while holding bid — short-squeeze fuel`);
  }

  // 30-min Opening Range (ORB) state for Equities
  let orbState = null;
  if (orbHigh && orbLow) {
    if (price > orbHigh) {
      orbState = 'ABOVE_ORB';
      rawScore += 12;
      reasons.push(`Trading above 30m Opening Range High ($${orbHigh.toFixed(2)})`);
    } else if (price < orbLow) {
      orbState = 'BELOW_ORB';
      rawScore -= 12;
      reasons.push(`Trading below 30m Opening Range Low ($${orbLow.toFixed(2)})`);
    } else {
      orbState = 'INSIDE_ORB';
    }
  }

  if (rsAlpha1h >= 0.35) {
    rawScore += 12;
    reasons.push(`Strong Relative Strength (+${rsAlpha1h}% vs ${rsBenchmark} 1h)`);
  } else if (rsAlpha1h <= -0.35) {
    rawScore -= 12;
    reasons.push(`Relative Weakness (${rsAlpha1h}% vs ${rsBenchmark} 1h)`);
  }

  if (sharpTotalUsd >= 100000) {
    if (sharpLeanPct >= 20) {
      rawScore += 22;
      reasons.push(
        `Hyperliquid sharps leaning long (+${sharpLeanPct.toFixed(0)}%, ${hl.sharpLongCount}L/${hl.sharpShortCount}S)`
      );
    } else if (sharpLeanPct <= -20) {
      rawScore -= 22;
      reasons.push(
        `Hyperliquid sharps leaning short (${sharpLeanPct.toFixed(0)}%, ${hl.sharpLongCount}L/${hl.sharpShortCount}S)`
      );
    }
  }

  if (typeof fundingRate === 'number') {
    if (fundingRate > 0.0004) {
      risks.push(`Elevated funding (${(fundingRate * 100).toFixed(3)}%) — crowded longs`);
    } else if (fundingRate < -0.0003) {
      risks.push(`Negative funding (${(fundingRate * 100).toFixed(3)}%) — crowded shorts`);
    }
  }

  const sentimentScore = Math.max(0, Math.min(100, Math.round(50 + rawScore * 0.5)));
  let sentimentLabel = 'Neutral';
  if (sentimentScore >= 68) sentimentLabel = 'Bullish';
  else if (sentimentScore >= 57) sentimentLabel = 'Lean Bullish';
  else if (sentimentScore <= 32) sentimentLabel = 'Bearish';
  else if (sentimentScore <= 43) sentimentLabel = 'Lean Bearish';

  // Market hours & high-chop guardrails
  let guardrailWarning = null;
  const isStockClosed =
    profile.requiresRegularHours && marketState && marketState !== 'REGULAR';

  if (isStockClosed) {
    guardrailWarning = `US stock market is ${marketState} — avoid Moon.com off-hours oracle pricing and reopen gap risk.`;
    risks.unshift(guardrailWarning);
  } else if (profile.alertsMuted) {
    guardrailWarning = `${symbol} failed all 4 backtested intraday regimes (negative EV after Moon fees) — auto-alerts are muted to protect capital.`;
    risks.unshift(guardrailWarning);
  }

  const previewDirection = rawScore >= 0 ? 'UP' : 'DOWN';
  const isUpBias = previewDirection === 'UP';

  // Volatility-aware sizing tuned to backtest winners
  const stopMovePct = Math.max(profile.minStopPct, Number((atrPct * 2.0).toFixed(2)));
  const targetMovePct = Math.max(
    profile.minTargetPct,
    Number((stopMovePct * profile.rrMultiplier).toFixed(2))
  );
  const rawSafeLev = Math.floor(100 / (stopMovePct * 3.2));
  const recommendedLeverage = Math.max(5, Math.min(profile.maxSafeLeverage, rawSafeLev));

  const setup = calculatePosition({
    entryPrice: price,
    direction: previewDirection,
    wagerUsd,
    leverage: recommendedLeverage,
    stopMovePct,
    targetMovePct,
  });

  // Anti-Manipulation / Anti-Wash Integrity Checks
  const washChurnDetected = barRvol >= 1.6 && bodyRatio < 0.45;
  if (washChurnDetected) {
    risks.push(`High volume (${barRvol}x) with weak candle body (${Math.round(bodyRatio * 100)}%) — possible wash/churn`);
  }

  // Guard 4: Check if live price retraced >45% of the closed impulse bar
  let retraceFailed = false;
  if (closedBody > 0) {
    const closedIsUp = closedCandle.close > closedCandle.open;
    if (isUpBias && closedIsUp && price < closedCandle.close - closedBody * 0.45) {
      retraceFailed = true;
      risks.push('Live price retraced >45% of impulse bar — possible fakeout');
    } else if (!isUpBias && !closedIsUp && price > closedCandle.close + closedBody * 0.45) {
      retraceFailed = true;
      risks.push('Live price retraced >45% of impulse bar — possible fakeout');
    }
  }

  // Guard 5: Cross-venue price divergence (>0.15% vs Kraken on crypto)
  const venueDivergencePct = assetData.venueDivergencePct ?? 0;
  const venueDivergenceHigh = venueDivergencePct > 0.15;
  if (venueDivergenceHigh) {
    risks.push(`Cross-venue price divergence (${venueDivergencePct}% vs Kraken) — possible single-venue wick`);
  }

  // Benchmark headwind & Short-Covering exhaustion checks
  if (symbol === 'NVDA' || symbol === 'TSLA') {
    if (isUpBias && qqq?.trend === 'BEARISH' && rsAlpha1h < 0.25) benchmarkHeadwind = true;
    if (!isUpBias && qqq?.trend === 'BULLISH' && rsAlpha1h > -0.25) benchmarkHeadwind = true;
  } else if (symbol === 'SOL') {
    const btcCandles = allAssets?.BTC?.candles || [];
    const btcNow = allAssets?.BTC?.price || 0;
    const btc1h = btcCandles.length >= 13 ? btcCandles[btcCandles.length - 13].close : btcNow;
    const btcRet1h = btc1h > 0 ? ((btcNow - btc1h) / btc1h) * 100 : 0;
    if (isUpBias && btcRet1h < -0.8 && rsAlpha1h < 0.3) benchmarkHeadwind = true;
    if (!isUpBias && btcRet1h > 0.8 && rsAlpha1h > -0.3) benchmarkHeadwind = true;
  }
  const chasingExhaustion = isUpBias && oiRegime === 'SHORT_COVERING';
  if (benchmarkHeadwind) {
    risks.push(`Fighting ${rsBenchmark} macro benchmark without relative strength`);
  }

  const integrityPass =
    !washChurnDetected &&
    !obSpoofSuspected &&
    !absorptionTrap &&
    !retraceFailed &&
    !venueDivergenceHigh &&
    !benchmarkHeadwind &&
    !chasingExhaustion;

  // 4D + Integrity Custom Strategy Gate Evaluation
  const htfPass =
    (isUpBias && htfTrend === 'BULLISH') || (!isUpBias && htfTrend === 'BEARISH');
  const macroEmaPass = isUpBias ? ema21 >= ema50 : ema21 <= ema50;
  const feeFloorPass = setup.roiFeePct <= 21.5 && setup.netRR >= 1.75;
  const hoursPass = !isStockClosed && !profile.alertsMuted;

  let entryGatePass = false;
  let entryGateLabel = 'Entry Zone';

  if (profile.strategyId === 'PULLBACK_1H') {
    entryGateLabel = 'Pullback to Value';
    const inPullbackZone =
      distEma21Pct <= 0.55 &&
      (isUpBias
        ? vwapDiffPct >= -0.35 && vwapDiffPct <= 0.65 && rsi >= 42 && rsi <= 60
        : vwapDiffPct <= 0.35 && vwapDiffPct >= -0.65 && rsi >= 40 && rsi <= 58);
    const confirmBar = isUpBias
      ? closedCandle.close >= closedCandle.open && price >= ema9
      : closedCandle.close <= closedCandle.open && price <= ema9;
    entryGatePass = macroEmaPass && inPullbackZone && confirmBar;
  } else if (profile.strategyId === 'VOL_EXPANSION') {
    entryGateLabel = 'Vol Expansion (1.6x)';
    const rsiClean = isUpBias ? rsi >= 50 && rsi <= 69 : rsi <= 50 && rsi >= 31;
    const impulseBar = isUpBias
      ? closedCandle.close > closedCandle.open && bodyRatio >= 0.45 && closePos >= 0.68
      : closedCandle.close < closedCandle.open && bodyRatio >= 0.45 && closePos <= 0.32;
    entryGatePass = macroEmaPass && barRvol >= 1.6 && rsiClean && impulseBar;
  } else {
    entryGateLabel = 'Regime Filter';
    entryGatePass = false;
  }

  // Guard 6: Sharp / Perp Positioning Gate (hard veto if sharps oppose by >25%)
  let sharpGatePass = false;
  let sharpVetoed = false;
  if (sharpTotalUsd >= 100000) {
    const sharpsOpposing =
      (isUpBias && sharpLeanPct <= -25) || (!isUpBias && sharpLeanPct >= 25);
    if (sharpsOpposing) {
      sharpVetoed = true;
      risks.push(
        `VETO: Top Hyperliquid sharps are leaning ${sharpLeanPct > 0 ? 'LONG' : 'SHORT'} (${sharpLeanPct.toFixed(0)}%) against this setup`
      );
    }
    const sharpsAligned =
      (isUpBias && (sharpLeanPct >= 15 || sharpDelta4hUsd > 100000)) ||
      (!isUpBias && (sharpLeanPct <= -15 || sharpDelta4hUsd < -100000));
    sharpGatePass = !sharpVetoed && sharpsAligned;
  } else {
    // Before sharp wallet cohort has >$100K on this coin, check perp basis + OI alignment
    sharpGatePass =
      (isUpBias && (hlBasisPct >= 0 || oiDelta1hUsd >= 0)) ||
      (!isUpBias && (hlBasisPct <= 0 || oiDelta1hUsd >= 0));
  }

  // Overnight Gap Classifier + Sharp Lean Watch (does NOT fire a trade call while market is closed)
  const overnightGapPct =
    isStockClosed && prevClose > 0 && hl.markPx > 0
      ? Number((((hl.markPx - prevClose) / prevClose) * 100).toFixed(2))
      : null;

  let overnightGapType = null;
  if (overnightGapPct != null) {
    const gapSameAsSharps =
      (overnightGapPct > 0 && sharpLeanPct >= 20) ||
      (overnightGapPct < 0 && sharpLeanPct <= -20);
    if (Math.abs(overnightGapPct) >= 1.5 && gapSameAsSharps) {
      overnightGapType = 'GAP_CONTINUATION';
    } else if (Math.abs(overnightGapPct) >= 0.4 && Math.abs(overnightGapPct) < 1.2 && !gapSameAsSharps) {
      overnightGapType = 'NOISE_GAP_FADE';
    }
  }

  let overnightSharpLean = null;
  if (isStockClosed && sharpTotalUsd >= 250000 && Math.abs(sharpLeanPct) >= 25) {
    overnightSharpLean = {
      side: sharpLeanPct > 0 ? 'LONG' : 'SHORT',
      leanPct: sharpLeanPct,
      netUsd: hl.sharpNetUsd,
      delta4hUsd: sharpDelta4hUsd,
      oiUsd: hl.oiUsd,
      overnightGapPct,
      overnightGapType,
    };
  }

  const absScore = Math.abs(rawScore);
  const confidence = Math.min(95, Math.round(absScore * 0.92));
  const convictionPass = confidence >= 65;

  const filterGates = [
    { id: 'htf', label: '1h Trend Aligned', pass: htfPass },
    { id: 'sharps', label: sharpVetoed ? 'Sharps VETO' : 'Sharps / Perps Aligned', pass: sharpGatePass },
    { id: 'entry', label: entryGateLabel, pass: entryGatePass },
    { id: 'integrity', label: 'Anti-Wash / Spoof', pass: integrityPass },
    { id: 'fees', label: 'Fee Floor (<21.5% ROI)', pass: feeFloorPass },
    {
      id: 'hours',
      label: profile.alertsMuted ? 'Chop Guardrail' : 'Session & >=65% Conf',
      pass: hoursPass && convictionPass,
    },
  ];

  // HARD CAP RULE: Never emit a directional signal unless EVERY hard gate passes
  const allGatesPassed = filterGates.every((g) => g.pass);
  const direction = allGatesPassed ? previewDirection : 'STAND_ASIDE';
  const alertEligible = allGatesPassed;

  risks.push('Close within 7.5 hours to avoid Moon.com 8h+ holding fees.');

  return {
    symbol,
    assetClass: profile.assetClass,
    strategyId: profile.strategyId,
    strategyName: profile.strategyName,
    backtestNote: profile.backtestNote,
    alertEligible,
    overnightSharpLean,
    filterGates,
    direction,
    previewDirection,
    confidence,
    sentimentScore,
    sentimentLabel,
    guardrailWarning,
    indicators: {
      ema9,
      ema21,
      ema50,
      vwap,
      vwapDiffPct: Number(vwapDiffPct.toFixed(2)),
      rsi,
      atr,
      atrPct: Number(atrPct.toFixed(3)),
      barRvol,
      bodyRatio,
      htfTrend,
      assetRet1h,
      rsBenchmark,
      rsAlpha1h,
      oiRegime,
      oiRegimeLabel,
      oiDelta1hPct,
      fundingSqueeze,
      orbHigh,
      orbLow,
      orbState,
      overnightGapPct,
      overnightGapType,
      obImbalance: Number((obImbalance * 100).toFixed(1)),
      obPersistenceRatio,
      venueDivergencePct,
      integrityFlags: {
        washChurnDetected,
        obSpoofSuspected,
        absorptionTrap,
        retraceFailed,
        venueDivergenceHigh,
      },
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
