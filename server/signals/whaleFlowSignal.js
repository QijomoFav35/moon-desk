export const whaleFlowSignal = {
  id: 'whale_flow',
  name: 'Big Wallet Activity',
  description: 'Tracks live positions of top profitable Hyperliquid traders and large market prints.',
  updateInterval: 'Every 3 minutes (sharps) & live ticks',
  sources: ['Hyperliquid Top Trader Positions', 'Binance / Coinbase Large Trades'],

  evaluate({ asset }) {
    const { symbol, price, whales, hyperliquid } = asset;
    const now = Date.now();
    if (!price) return null;

    const hl = hyperliquid || {};
    const sharpLong = hl.sharpLongUsd || 0;
    const sharpShort = hl.sharpShortUsd || 0;
    const sharpTotal = sharpLong + sharpShort;
    const sharpLean = hl.sharpLeanPct || 0;

    // Check recent 15-minute whale prints & absorption trap
    const cutoff = now - 15 * 60 * 1000;
    const recent = (whales || []).filter((w) => w.ts >= cutoff);
    let buyUsd = 0;
    let sellUsd = 0;
    let buyWeighted = 0;
    let sellWeighted = 0;
    for (const w of recent) {
      if (w.side === 'BUY') {
        buyUsd += w.usdValue;
        buyWeighted += w.usdValue * w.price;
      } else {
        sellUsd += w.usdValue;
        sellWeighted += w.usdValue * w.price;
      }
    }
    const whaleTotal = buyUsd + sellUsd;
    const whaleDelta = whaleTotal > 0 ? (buyUsd - sellUsd) / whaleTotal : 0;

    // Absorption / distribution trap detection
    if (recent.length >= 3 && whaleDelta > 0.35 && buyUsd > 0 && price < (buyWeighted / buyUsd) * 0.999) {
      return {
        asset: symbol,
        signalId: this.id,
        direction: 'avoid',
        score: 76,
        reason: `Big buy orders on ${symbol} are failing to push price up, which often signals a trap.`,
        sources: this.sources,
        timestamp: now,
        meta: { sharpLean, buyUsd, sellUsd, trap: true },
      };
    }
    if (recent.length >= 3 && whaleDelta < -0.35 && sellUsd > 0 && price > (sellWeighted / sellUsd) * 1.001) {
      return {
        asset: symbol,
        signalId: this.id,
        direction: 'avoid',
        score: 76,
        reason: `Big sell orders on ${symbol} are being absorbed without price dropping — risky to short.`,
        sources: this.sources,
        timestamp: now,
        meta: { sharpLean, buyUsd, sellUsd, trap: true },
      };
    }

    // Primary read: Hyperliquid top sharp trader positioning
    // Require meaningful breadth (>= 5 total sharps and >= 4 on winning side, OR >= $1.5M net lean)
    const totalSharps = (hl.sharpLongCount || 0) + (hl.sharpShortCount || 0);
    const winningCount = sharpLean > 0 ? hl.sharpLongCount || 0 : hl.sharpShortCount || 0;
    const netAbsUsd = Math.abs(sharpLong - sharpShort);
    const hasBreadth = (totalSharps >= 5 && winningCount >= 4) || netAbsUsd >= 1500000;

    if (sharpTotal >= 150000 && Math.abs(sharpLean) >= 18 && hasBreadth) {
      const isLong = sharpLean > 0;
      const score = Math.min(95, Math.round(48 + Math.abs(sharpLean) * 0.45));
      const countText = isLong
        ? `${hl.sharpLongCount} top traders long vs ${hl.sharpShortCount} short`
        : `${hl.sharpShortCount} top traders short vs ${hl.sharpLongCount} long`;
      return {
        asset: symbol,
        signalId: this.id,
        direction: isLong ? 'long' : 'short',
        score,
        reason: isLong
          ? `Big wallets are leaning long on ${symbol} (${countText}).`
          : `Big wallets are leaning short on ${symbol} (${countText}).`,
        sources: ['Hyperliquid Top Trader Positions'],
        timestamp: now,
        meta: { sharpLean, sharpLong, sharpShort, sharpDelta4h: hl.sharpNetDelta4hUsd || 0 },
      };
    }

    // Secondary read: sustained recent large prints
    if (recent.length >= 3 && Math.abs(whaleDelta) >= 0.25) {
      const isLong = whaleDelta > 0;
      const score = Math.min(82, Math.round(45 + Math.abs(whaleDelta) * 35));
      return {
        asset: symbol,
        signalId: this.id,
        direction: isLong ? 'long' : 'short',
        score,
        reason: isLong
          ? `Large buyers have been stepping into ${symbol} over the last 15 minutes.`
          : `Large sellers have been unloading ${symbol} over the last 15 minutes.`,
        sources: this.sources,
        timestamp: now,
        meta: { buyUsd, sellUsd, count: recent.length },
      };
    }

    return null;
  },
};
