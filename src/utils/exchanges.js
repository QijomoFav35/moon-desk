export const EXCHANGES = [
  { id: 'moon', label: 'Moon.com' },
  { id: 'hyperliquid', label: 'Hyperliquid' },
  { id: 'coinbase', label: 'Coinbase' },
  { id: 'binance', label: 'Binance' },
];

export function getExchangeUrl(exchangeId, asset) {
  const sym = asset.toUpperCase();
  if (exchangeId === 'hyperliquid') {
    if (sym === 'BTC' || sym === 'SOL') return `https://app.hyperliquid.xyz/trade/${sym}`;
    if (sym === 'NVDA') return 'https://app.hyperliquid.xyz/trade/xyz:NVDA';
    if (sym === 'TSLA') return 'https://app.hyperliquid.xyz/trade/xyz:TSLA';
    return 'https://app.hyperliquid.xyz/trade/xyz:GOLD';
  }
  if (exchangeId === 'coinbase') {
    if (sym === 'BTC') return 'https://www.coinbase.com/advanced-trade/spot/BTC-USD';
    if (sym === 'SOL') return 'https://www.coinbase.com/advanced-trade/spot/SOL-USD';
    return 'https://www.coinbase.com/markets';
  }
  if (exchangeId === 'binance') {
    if (sym === 'BTC') return 'https://www.binance.com/en/trade/BTC_USDT';
    if (sym === 'SOL') return 'https://www.binance.com/en/trade/SOL_USDT';
    if (sym === 'XAU/USD') return 'https://www.binance.com/en/trade/PAXG_USDT';
    return 'https://www.binance.com/en/markets';
  }
  // Default: Moon.com
  if (sym === 'NVDA') return 'https://moon.com/stocks/nvda';
  if (sym === 'TSLA') return 'https://moon.com/stocks/tsla';
  if (sym === 'XAU/USD') return 'https://moon.com/commodities/gold';
  if (sym === 'SOL') return 'https://moon.com/crypto/sol';
  return 'https://moon.com/crypto/btc';
}

export function getExchangeLabel(exchangeId) {
  return EXCHANGES.find((e) => e.id === exchangeId)?.label || 'Moon.com';
}

/**
 * Computes beginner-friendly position sizing from account size and risk %:
 * positionSizeUsd = riskUsd / stopDistanceFraction
 */
export function calcPositionSizing({ entry, stop, accountSize = 1000, riskPct = 1 }) {
  if (!entry || !stop || entry <= 0 || stop <= 0) return null;
  const stopDistFrac = Math.abs(entry - stop) / entry;
  if (stopDistFrac <= 0.0005) return null;
  const riskUsd = accountSize * (riskPct / 100);
  const rawPositionUsd = riskUsd / stopDistFrac;
  // Cap spot/notional suggestion sensibly at accountSize * 5 for display clarity
  const positionUsd = Math.round(Math.min(rawPositionUsd, accountSize * 5));
  return {
    riskUsd: Number(riskUsd.toFixed(2)),
    positionUsd,
    stopDistPct: Number((stopDistFrac * 100).toFixed(2)),
  };
}

export function formatTimeRemaining(expiresAtIso, nowMs = Date.now()) {
  if (!expiresAtIso) return '—';
  const diff = Date.parse(expiresAtIso) - nowMs;
  if (diff <= 0) return 'Expired';
  const mins = Math.floor(diff / 60000);
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs > 0) return `${hrs}h ${remMins}m left`;
  return `${Math.max(1, mins)}m left`;
}
