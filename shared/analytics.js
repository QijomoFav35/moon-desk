import { netMove, quality } from './risk.js';

/**
 * @param {import('./contracts.js').PaperTrade[]} trades
 * @param {Record<string,import('./contracts.js').Quote>} assets
 * @param {number} equity
 */
export function portfolio(trades, assets, equity, now = Date.now()) {
  const open = trades.filter((t) => t.status === 'OPEN');
  const groups = /** @type {Record<string,number>} */ ({});
  let margin = 0,
    gross = 0,
    net = 0,
    risk = 0,
    floating = 0,
    missing = 0;
  for (const t of open) {
    const exposure = t.wagerUsd * t.leverage;
    const sign = t.direction === 'UP' ? 1 : -1;
    const asset = assets?.[t.symbol];
    const group = asset?.assetClass || 'Other';
    groups[group] = (groups[group] || 0) + exposure;
    margin += t.wagerUsd * 1.01;
    gross += exposure;
    net += exposure * sign;
    risk += t.maxLoss ?? exposure * Math.abs(t.autoLossPrice / t.entryPrice - 1) + t.wagerUsd * 0.01;
    if (!asset?.price || ['missing', 'stale', 'clock skew'].includes(quality(asset, now))) missing++;
    else
      floating += exposure * netMove(sign * (asset.price / t.entryPrice - 1), t.leverage, t.slippageBps);
  }
  let realized = 0,
    peak = 0,
    drawdown = 0;
  for (const t of trades.filter((t) => t.status !== 'OPEN').sort((a, b) => a.closedAt - b.closedAt)) {
    realized += t.realizedNetPnl || 0;
    peak = Math.max(peak, realized);
    drawdown = Math.max(drawdown, peak - realized);
  }
  return {
    open,
    gross,
    net,
    risk,
    margin,
    groups,
    floating: missing ? null : floating,
    realized,
    drawdown,
    available: Math.max(0, equity + Math.min(realized, 0) - margin),
  };
}

/**
 * @param {import('./contracts.js').Bar[]} a
 * @param {import('./contracts.js').Bar[]} b
 */
export function correlation(a, b) {
  /**
   * @param {import('./contracts.js').Bar[]} bars
   */
  function moves(bars) {
    const m = new Map();
    bars?.slice(1, -1).forEach((bar, i) => {
      if (bar.ts - bars[i].ts === 300000 && bars[i].close > 0 && bar.close > 0)
        m.set(bar.ts, Math.log(bar.close / bars[i].close));
    });
    return m;
  }
  const x = moves(a),
    y = moves(b);
  const times = [...x.keys()].filter((t) => y.has(t)).slice(-60);
  const n = times.length;
  if (n < 20) return null;
  /**
   * @param {Map<number,number>} m
   */
  const centered = (m) => {
    const mean = times.reduce((s, t) => s + (m.get(t) ?? 0), 0) / n;
    return times.map((t) => (m.get(t) ?? 0) - mean);
  };
  const dx = centered(x),
    dy = centered(y);
  /**
   * @param {number[]} u
   * @param {number[]} v
   */
  const dot = (u, v) => u.reduce((s, d, i) => s + d * v[i], 0);
  const scale = Math.sqrt(dot(dx, dx) * dot(dy, dy));
  return scale ? { value: dot(dx, dy) / scale, n } : null;
}

/**
 * @param {import('./contracts.js').Outcome[]} records
 */
export function study(records, bps = 0) {
  const sample = records
    .filter(
      /** @returns {r is import('./contracts.js').Outcome & {exitPrice:number,evidence:{leverage:number}}} */ (
        r,
      ) => r.exitPrice != null && (r.evidence?.leverage ?? 0) > 0 && r.entry > 0 && r.stop !== r.entry,
    )
    .sort((a, b) => Date.parse(a.resolvedAt) - Date.parse(b.resolvedAt));
  const returns = sample.map((r) => {
    const move = (r.exitPrice / r.entry - 1) * (r.direction === 'long' ? 1 : -1);
    const lev = r.evidence.leverage;
    return netMove(move, lev, bps) / -netMove(-Math.abs(r.stop / r.entry - 1), lev, bps);
  });
  const n = returns.length;
  if (!n) return { n };
  let gain = 0,
    loss = 0,
    peak = 0,
    dd = 0;
  for (const r of returns) {
    if (r > 0) gain += r;
    else loss -= r;
    peak = Math.max(peak, gain - loss);
    dd = Math.max(dd, peak - gain + loss);
  }
  const mean = (gain - loss) / n;
  const sd = Math.sqrt(returns.reduce((s, r) => s + (r - mean) ** 2, 0) / (n - 1));
  const downside = Math.sqrt(returns.reduce((s, r) => s + Math.min(r, 0) ** 2, 0) / n);
  return {
    n,
    mean,
    dd,
    factor: loss ? gain / loss : null,
    sharpe: sd ? mean / sd : null,
    sortino: downside ? mean / downside : null,
    interval: n >= 30 ? (1.96 * sd) / Math.sqrt(n) : null,
  };
}
