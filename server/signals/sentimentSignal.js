export const sentimentSignal = {
  id: 'sentiment',
  name: 'Market Mood & Positioning',
  description: 'Combines persistent order-book pressure, futures open interest flow, and funding-rate crowding.',
  updateInterval: 'Every 30 seconds',
  sources: ['Order Book Depth (30s persistent)', 'Hyperliquid Open Interest & Funding', 'Fear & Greed Index'],

  evaluate({ asset }) {
    const { symbol, price, candles, orderbook, hyperliquid } = asset;
    const now = Date.now();
    if (!price || !candles || candles.length < 13) return null;

    const hl = hyperliquid || {};
    const fundingAnn = hl.fundingAnnPct ?? 0;
    const oiUsd = hl.oiUsd || 0;
    const oiDelta1h = hl.oiDelta1hUsd || 0;
    const oiDeltaPct = oiUsd > 0 ? (oiDelta1h / oiUsd) * 100 : 0;

    const c1h = candles[candles.length - 13].close;
    const ret1h = c1h > 0 ? ((price - c1h) / c1h) * 100 : 0;

    // Guard: orderbook spoof detected
    if (orderbook?.spoofSuspected) {
      return {
        asset: symbol,
        signalId: this.id,
        direction: 'avoid',
        score: 74,
        reason: `Large orders on ${symbol} are flashing and disappearing quickly — possible fake order-book wall.`,
        sources: this.sources,
        timestamp: now,
        meta: { spoof: true, persistence: orderbook.persistenceRatio },
      };
    }

    // Guard: short-covering exhaustion (price rising while OI drops)
    if (ret1h > 0.35 && oiDeltaPct < -0.3) {
      return {
        asset: symbol,
        signalId: this.id,
        direction: 'avoid',
        score: 68,
        reason: `${symbol} is rising mostly from shorts closing out rather than fresh buying — rally may fade.`,
        sources: this.sources,
        timestamp: now,
        meta: { ret1h: +ret1h.toFixed(2), oiDeltaPct: +oiDeltaPct.toFixed(2) },
      };
    }

    // Guard: crowded long funding squeeze risk
    if (fundingAnn >= 35 && ret1h <= 0) {
      return {
        asset: symbol,
        signalId: this.id,
        direction: 'avoid',
        score: 75,
        reason: `Too many leveraged buyers are crowded into ${symbol}, creating a high risk of a sharp flush down.`,
        sources: this.sources,
        timestamp: now,
        meta: { fundingAnn },
      };
    }

    // Bullish / Bearish persistent orderbook + fresh OI
    const obImb = orderbook?.imbalance ?? 0;
    const obPersistent = (orderbook?.persistenceRatio ?? 1) >= 0.7;

    if (obPersistent && obImb > 0.16) {
      const score = Math.min(88, Math.round(52 + obImb * 45 + (oiDeltaPct > 0.2 ? 10 : 0)));
      return {
        asset: symbol,
        signalId: this.id,
        direction: 'long',
        score,
        reason: `Steady buy orders are outweighing sellers on ${symbol} with healthy positioning.`,
        sources: this.sources,
        timestamp: now,
        meta: { obImb: +(obImb * 100).toFixed(1), oiDeltaPct: +oiDeltaPct.toFixed(2) },
      };
    }

    if (obPersistent && obImb < -0.16) {
      const score = Math.min(88, Math.round(52 + Math.abs(obImb) * 45 + (oiDeltaPct > 0.2 ? 10 : 0)));
      return {
        asset: symbol,
        signalId: this.id,
        direction: 'short',
        score,
        reason: `Steady sell pressure is outweighing buyers on ${symbol} on the live order book.`,
        sources: this.sources,
        timestamp: now,
        meta: { obImb: +(obImb * 100).toFixed(1), oiDeltaPct: +oiDeltaPct.toFixed(2) },
      };
    }

    return null;
  },
};
