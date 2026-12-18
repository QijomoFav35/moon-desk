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
  return Number((100 - 100 / (1 + avgGain / avgLoss)).toFixed(1));
}

function calcVWAP(candles) {
  if (!candles || candles.length === 0) return 0;
  let cumPV = 0;
  let cumV = 0;
  for (const c of candles) {
    const tp = (c.high + c.low + c.close) / 3;
    const v = c.volume || 1;
    cumPV += tp * v;
    cumV += v;
  }
  return cumV > 0 ? cumPV / cumV : candles[candles.length - 1].close;
}

export const trendSignal = {
  id: 'trend',
  name: 'Price Trend',
  description: 'Compares 5-minute momentum, 1-hour trend direction, VWAP fair value, and RSI.',
  updateInterval: 'Every 15 seconds',
  sources: ['Binance / Coinbase 5m & 1h candles', 'Yahoo Finance intraday candles'],

  evaluate({ asset }) {
    const { symbol, assetClass, price, candles, candles1h, orbHigh, orbLow } = asset;
    const now = Date.now();
    const assetSources =
      assetClass === 'Crypto'
        ? ['Binance / Coinbase 5m & 1h candles']
        : ['Yahoo Finance intraday candles'];

    if (!price || !candles || candles.length < 21) {
      return null;
    }

    const closes = candles.map((c) => c.close);
    const ema9 = calcEMA(closes, 9).at(-1);
    const ema21 = calcEMA(closes, 21).at(-1);
    const vwap = calcVWAP(candles);
    const vwapDiffPct = vwap > 0 ? ((price - vwap) / vwap) * 100 : 0;
    const rsi = calcRSI(closes, 14);

    let htf = 'neutral';
    if (candles1h && candles1h.length >= 21) {
      const c1h = candles1h.map((c) => c.close);
      const e9 = calcEMA(c1h, 9).at(-1);
      const e21 = calcEMA(c1h, 21).at(-1);
      if (e9 > e21 && price > e21) htf = 'long';
      else if (e9 < e21 && price < e21) htf = 'short';
    }

    // Overextended exhaustion warning
    if (rsi >= 75) {
      return {
        asset: symbol,
        signalId: this.id,
        direction: 'avoid',
        score: 72,
        reason: `${symbol} has moved up too fast and is overbought — chasing here risks a sharp pullback.`,
        sources: assetSources,
        timestamp: now,
        meta: { rsi, vwapDiffPct: +vwapDiffPct.toFixed(2), htf },
      };
    }
    if (rsi <= 25) {
      return {
        asset: symbol,
        signalId: this.id,
        direction: 'avoid',
        score: 72,
        reason: `${symbol} has dropped too fast and is oversold — shorting here risks a sharp bounce.`,
        sources: assetSources,
        timestamp: now,
        meta: { rsi, vwapDiffPct: +vwapDiffPct.toFixed(2), htf },
      };
    }

    let bullPts = 0;
    let bearPts = 0;

    if (ema9 > ema21) bullPts += 28;
    else if (ema9 < ema21) bearPts += 28;

    if (vwapDiffPct > 0.08) bullPts += 20;
    else if (vwapDiffPct < -0.08) bearPts += 20;

    if (htf === 'long') bullPts += 32;
    else if (htf === 'short') bearPts += 32;

    if (rsi >= 50 && rsi <= 68) bullPts += 14;
    else if (rsi <= 50 && rsi >= 32) bearPts += 14;

    if (orbHigh && price > orbHigh) bullPts += 10;
    else if (orbLow && price < orbLow) bearPts += 10;

    const isLong = bullPts >= bearPts;
    const score = Math.min(100, Math.max(0, Math.round(isLong ? bullPts : bearPts)));
    const direction = isLong ? 'long' : 'short';

    let reason;
    if (isLong && htf === 'long') {
      reason =
        vwapDiffPct > 0.05
          ? `${symbol} is trending higher on both short-term and 1-hour charts above today's average price.`
          : `${symbol} is trending higher on both short-term and 1-hour charts.`;
    } else if (!isLong && htf === 'short') {
      reason =
        vwapDiffPct < -0.05
          ? `${symbol} is trending lower on both short-term and 1-hour charts below today's average price.`
          : `${symbol} is trending lower on both short-term and 1-hour charts.`;
    } else if (isLong) {
      reason = `${symbol} is edging higher short-term, though the bigger 1-hour trend is not yet aligned.`;
    } else {
      reason = `${symbol} is drifting lower short-term, though the bigger 1-hour trend is not yet aligned.`;
    }

    return {
      asset: symbol,
      signalId: this.id,
      direction,
      score,
      reason,
      sources: assetSources,
      timestamp: now,
      meta: { rsi, vwapDiffPct: +vwapDiffPct.toFixed(2), htf },
    };
  },
};
