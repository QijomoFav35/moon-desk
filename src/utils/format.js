export { estimateRoiFeePct, calculatePosition } from '../../shared/fees.js';

export function fmtPrice(val) {
  if (val == null || Number.isNaN(val)) return '—';
  return `$${Number(val).toLocaleString('en-US', {
    minimumFractionDigits: Math.abs(val) < 5 ? 4 : 2,
    maximumFractionDigits: Math.abs(val) < 5 ? 4 : 2,
  })}`;
}

export function fmtUsd(val, showPlus = false) {
  if (val == null || Number.isNaN(val)) return '—';
  const num = Number(val);
  const sign = num < 0 ? '-' : showPlus && num > 0 ? '+' : '';
  return `${sign}$${Math.abs(num).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function fmtCompactUsd(val) {
  if (val == null || Number.isNaN(val)) return '—';
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(2)}`;
}

export function fmtTime(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function fmtShortTime(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}
