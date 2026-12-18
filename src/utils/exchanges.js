export const EXCHANGES = [
  { id: 'moon', label: 'Moon.com' },
  { id: 'hyperliquid', label: 'Hyperliquid' },
  { id: 'coinbase', label: 'Coinbase' },
  { id: 'binance', label: 'Binance' },
];

export function getExchangeUrl(exchangeId, asset) {
  const sym = asset.toUpperCase();
  if (exchangeId === 'hyperliquid') {
    if (['BTC', 'ETH', 'SOL', 'XRP'].includes(sym)) {
      return `https://app.hyperliquid.xyz/trade/${sym}`;
    }
    if (sym === 'XAU/USD') return 'https://app.hyperliquid.xyz/trade/xyz:GOLD';
    if (sym === 'XAG/USD') return 'https://app.hyperliquid.xyz/trade/xyz:SILVER';
    return `https://app.hyperliquid.xyz/trade/xyz:${sym}`;
  }
  if (exchangeId === 'coinbase') {
    if (['BTC', 'ETH', 'SOL', 'XRP'].includes(sym)) {
      return `https://www.coinbase.com/advanced-trade/spot/${sym}-USD`;
    }
    return 'https://www.coinbase.com/markets';
  }
  if (exchangeId === 'binance') {
    if (['BTC', 'ETH', 'SOL', 'XRP'].includes(sym)) {
      return `https://www.binance.com/en/trade/${sym}_USDT`;
    }
    if (sym === 'XAU/USD') return 'https://www.binance.com/en/trade/PAXG_USDT';
    return 'https://www.binance.com/en/markets';
  }
  // Default: Moon.com
  const moonMap = {
    BTC: 'https://moon.com/crypto/bitcoin',
    ETH: 'https://moon.com/crypto/ethereum',
    SOL: 'https://moon.com/crypto/solana',
    XRP: 'https://moon.com/crypto/xrp',
    NVDA: 'https://moon.com/stocks/nvda',
    PLTR: 'https://moon.com/stocks/pltr',
    AMD: 'https://moon.com/stocks/amd',
    META: 'https://moon.com/stocks/meta',
    TSLA: 'https://moon.com/stocks/tsla',
    'XAU/USD': 'https://moon.com/commodities/gold',
    'XAG/USD': 'https://moon.com/commodities/silver',
  };
  return moonMap[sym] || 'https://moon.com/crypto/bitcoin';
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
