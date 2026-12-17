export const macroSignal = {
  id: 'macro_guard',
  name: 'Market Hours, Benchmarks & Clean Volume',
  description: 'Checks US market hours for stocks, cross-exchange price agreement, wash-volume patterns, and benchmark strength.',
  updateInterval: 'Every 15 seconds',
  sources: ['Yahoo Finance (QQQ, DXY)', 'Kraken Cross-Venue Feed'],

  evaluate({ asset, benchmarks, allAssets }) {
    const { symbol, assetClass, marketState, price, candles, venueDivergencePct } = asset;
    const now = Date.now();
    if (!price || !candles || candles.length < 13) return null;

    // 1. Off-hours US stock warning
    if (assetClass === 'Stock' && marketState && marketState !== 'REGULAR') {
      return {
        asset: symbol,
        signalId: this.id,
        direction: 'avoid',
        score: 90,
        reason: `US stock markets are closed (${marketState.toLowerCase()}) — wait for the 9:30 AM ET open to avoid thin off-hours gaps.`,
        sources: this.sources,
        timestamp: now,
        meta: { marketState },
      };
    }

    // 2. High-chop ticker mute (TSLA)
    if (symbol === 'TSLA') {
      return {
        asset: symbol,
        signalId: this.id,
        direction: 'avoid',
        score: 80,
        reason: `${symbol} has been too choppy for leveraged intraday setups — safer to sit this one out.`,
        sources: this.sources,
        timestamp: now,
        meta: { chopMuted: true },
      };
    }

    // 3. Cross-venue divergence (single-exchange wick)
    if ((venueDivergencePct || 0) > 0.15) {
      return {
        asset: symbol,
        signalId: this.id,
        direction: 'avoid',
        score: 85,
        reason: `${symbol} prices disagree across exchanges right now — wait for prices to settle before trading.`,
        sources: this.sources,
        timestamp: now,
        meta: { venueDivergencePct },
      };
    }

    // 4. Wash / churn candle check on last closed candle
    const closed = candles[candles.length - 2];
    if (closed) {
      const range = Math.max(0, closed.high - closed.low);
      const body = Math.abs(closed.close - closed.open);
      const bodyRatio = range > 0 ? body / range : 0;
      const rvol = asset.rvol ?? 1;
      if (rvol >= 1.6 && bodyRatio < 0.45) {
        return {
          asset: symbol,
          signalId: this.id,
          direction: 'avoid',
          score: 74,
          reason: `Heavy volume hit ${symbol} without moving price cleanly — looks like noisy churn rather than a real breakout.`,
          sources: this.sources,
          timestamp: now,
          meta: { rvol, bodyRatio: +bodyRatio.toFixed(2) },
        };
      }
    }

    // 5. True Relative Strength vs benchmark (QQQ for equities/BTC, BTC for SOL, DXY inverse for Gold)
    const c1h = candles[candles.length - 13].close;
    const ret1h = c1h > 0 ? ((price - c1h) / c1h) * 100 : 0;
    let benchName = 'QQQ';
    let rsAlpha = ret1h - (benchmarks?.QQQ?.ret1h || 0);

    if (symbol === 'SOL' && allAssets?.BTC?.price && allAssets?.BTC?.candles?.length >= 13) {
      benchName = 'Bitcoin';
      const b1h = allAssets.BTC.candles[allAssets.BTC.candles.length - 13].close;
      const bRet = b1h > 0 ? ((allAssets.BTC.price - b1h) / b1h) * 100 : 0;
      rsAlpha = ret1h - bRet;
    } else if (symbol === 'XAU/USD') {
      benchName = 'US Dollar';
      rsAlpha = ret1h + (benchmarks?.DXY?.ret1h || 0);
    }

    if (rsAlpha >= 0.4) {
      return {
        asset: symbol,
        signalId: this.id,
        direction: 'long',
        score: Math.min(85, Math.round(55 + rsAlpha * 15)),
        reason: `${symbol} is outperforming ${benchName} over the past hour, showing real relative strength.`,
        sources: this.sources,
        timestamp: now,
        meta: { benchName, rsAlpha: +rsAlpha.toFixed(2) },
      };
    }

    if (rsAlpha <= -0.4) {
      return {
        asset: symbol,
        signalId: this.id,
        direction: 'short',
        score: Math.min(85, Math.round(55 + Math.abs(rsAlpha) * 15)),
        reason: `${symbol} is lagging behind ${benchName} over the past hour, showing clear relative weakness.`,
        sources: this.sources,
        timestamp: now,
        meta: { benchName, rsAlpha: +rsAlpha.toFixed(2) },
      };
    }

    return null;
  },
};
