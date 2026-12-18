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

/**
 * Assigns an explicit institutional strategy lifecycle stage based on holdout sample size & OOS expectancy.
 * Prevents low-N strategies (e.g. META n=3) from appearing institutionally validated.
 * @param {{inSample?:{trades?:number,avgR?:number}, outOfSample?:{trades?:number,avgR?:number,expectancyAfterCosts?:number}}} rule
 */
export function strategyLifecycle(rule) {
  const oosN = Number(rule?.outOfSample?.trades || 0);
  const oosExp = Number(rule?.outOfSample?.expectancyAfterCosts ?? rule?.outOfSample?.avgR ?? 0);
  if (oosExp <= 0) return { stage: 'SUSPENDED', label: 'Suspended (Negative OOS)', color: 'bear' };
  if (oosN < 10) return { stage: 'EXPERIMENTAL', label: `Experimental (n=${oosN} < 10)`, color: 'amber' };
  if (oosN < 20 || oosExp < 0.05) {
    return { stage: 'FORWARD_TESTING', label: 'Forward Testing (Fragile Edge)', color: 'amber' };
  }
  return { stage: 'HISTORICALLY_VALIDATED', label: 'Historically Validated', color: 'bull' };
}

/**
 * Deterministic seeded bootstrap confidence interval & Monte Carlo 95th-percentile max drawdown.
 * @param {number[]} returns
 */
export function bootstrapStats(returns = [], iterations = 250) {
  const n = returns.length;
  if (n < 5) return { n, ciLow: null, ciHigh: null, mcP95Dd: null };
  let seed = 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const means = [];
  const dds = [];
  for (let it = 0; it < iterations; it++) {
    let sum = 0;
    let eq = 0;
    let peak = 0;
    let dd = 0;
    for (let i = 0; i < n; i++) {
      const r = returns[Math.floor(rand() * n)];
      sum += r;
      eq += r;
      if (eq > peak) peak = eq;
      if (peak - eq > dd) dd = peak - eq;
    }
    means.push(sum / n);
    dds.push(dd);
  }
  means.sort((a, b) => a - b);
  dds.sort((a, b) => a - b);
  return {
    n,
    ciLow: Number(means[Math.floor(iterations * 0.025)].toFixed(3)),
    ciHigh: Number(means[Math.floor(iterations * 0.975)].toFixed(3)),
    mcP95Dd: Number(dds[Math.floor(iterations * 0.95)].toFixed(2)),
  };
}

/**
 * P2: Parametric 95% Value at Risk (VaR) & Expected Shortfall (CVaR) from aligned 5m returns.
 * @param {import('./contracts.js').PaperTrade[]} trades
 * @param {Record<string,import('./contracts.js').Quote>} assets
 */
export function portfolioVaR(trades, assets) {
  const open = (trades || []).filter((t) => t.status === 'OPEN');
  if (!open.length) return { var95Usd: 0, cvar95Usd: 0, horizonHours: 4, obs: 0 };

  let totalNotionalVar = 0;
  let minObs = Infinity;
  for (const t of open) {
    const candles = assets?.[t.symbol]?.candles || [];
    const rets = [];
    for (let i = 1; i < candles.length; i++) {
      if (candles[i - 1].close > 0 && candles[i].close > 0) {
        rets.push(Math.log(candles[i].close / candles[i - 1].close));
      }
    }
    if (rets.length < 10) continue;
    minObs = Math.min(minObs, rets.length);
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
    const sd5m = Math.sqrt(rets.reduce((s, r) => s + (r - mean) ** 2, 0) / (rets.length - 1));
    // Scale 5m sigma to 4h horizon (48 bars)
    const sd4h = sd5m * Math.sqrt(48);
    const exposure = t.wagerUsd * t.leverage;
    totalNotionalVar += exposure * sd4h;
  }

  // Normal 95% VaR = 1.645 * sigma; CVaR (Expected Shortfall) = 2.063 * sigma
  return {
    var95Usd: Number((totalNotionalVar * 1.645).toFixed(2)),
    cvar95Usd: Number((totalNotionalVar * 2.063).toFixed(2)),
    horizonHours: 4,
    obs: Number.isFinite(minObs) ? minObs : 0,
  };
}

/**
 * P2: Inverse-volatility portfolio optimization weights across active assets.
 * @param {Record<string,import('./contracts.js').Quote>} assets
 */
export function inverseVolWeights(assets) {
  const invVols = [];
  for (const [sym, a] of Object.entries(assets || {})) {
    const candles = a?.candles || [];
    if (candles.length < 15) continue;
    const rets = [];
    for (let i = 1; i < candles.length; i++) {
      if (candles[i - 1].close > 0 && candles[i].close > 0) {
        rets.push(Math.abs(Math.log(candles[i].close / candles[i - 1].close)));
      }
    }
    const avgAbs = rets.length ? rets.reduce((s, r) => s + r, 0) / rets.length : 0;
    if (avgAbs > 0) invVols.push({ symbol: sym, volPct: Number((avgAbs * 100).toFixed(3)), inv: 1 / avgAbs });
  }
  const totalInv = invVols.reduce((s, x) => s + x.inv, 0);
  if (!totalInv) return [];
  return invVols
    .map((x) => ({
      symbol: x.symbol,
      volPct: x.volPct,
      weightPct: Number(((x.inv / totalInv) * 100).toFixed(1)),
    }))
    .sort((a, b) => b.weightPct - a.weightPct);
}

/**
 * P2: Market-Impact & Capacity Model (square-root impact vs. 24h volume / depth).
 * @param {any} asset
 */
export function capacityModel(asset, sizesUsd = [1000, 10000, 50000, 250000]) {
  const dayVol = Number(asset?.hyperliquid?.dayVolUsd || asset?.volume24h || 0);
  const depthUsd = Number((asset?.orderbook?.bidTotalUsd || 0) + (asset?.orderbook?.askTotalUsd || 0));
  if (dayVol <= 0 && depthUsd <= 0) return [];
  const refLiq = Math.max(dayVol * 0.005, depthUsd || 100000);
  return sizesUsd.map((size) => {
    // Square-root market impact model: impactBps = 5 + 35 * sqrt(size / refLiq)
    const impactBps = Number((5 + 35 * Math.sqrt(size / refLiq)).toFixed(1));
    const rating = impactBps <= 12 ? 'Liquid' : impactBps <= 30 ? 'Moderate' : 'Constrained';
    return { sizeUsd: size, impactBps, rating };
  });
}

/**
 * P2: Transaction Cost Attribution (TCA) across closed paper trades.
 * @param {import('./contracts.js').PaperTrade[]} trades
 */
export function transactionCostAttribution(trades = []) {
  const closed = trades.filter((t) => t.status !== 'OPEN' && t.exitPrice != null);
  if (!closed.length) {
    return { n: 0, grossPnlUsd: 0, openFeesUsd: 0, slippageUsd: 0, roiFeesUsd: 0, netPnlUsd: 0 };
  }
  let gross = 0;
  let openFees = 0;
  let slip = 0;
  let net = 0;
  for (const t of closed) {
    const sign = t.direction === 'UP' ? 1 : -1;
    const notional = t.wagerUsd * t.leverage;
    const g = notional * sign * (Number(t.exitPrice) / t.entryPrice - 1);
    const o = t.wagerUsd * 0.01;
    const sl = notional * ((t.slippageBps || 0) / 10000);
    gross += g;
    openFees += o;
    slip += sl;
    net += t.realizedNetPnl || 0;
  }
  const roiFees = Math.max(0, gross - openFees - slip - net);
  return {
    n: closed.length,
    grossPnlUsd: Number(gross.toFixed(2)),
    openFeesUsd: Number(openFees.toFixed(2)),
    slippageUsd: Number(slip.toFixed(2)),
    roiFeesUsd: Number(roiFees.toFixed(2)),
    netPnlUsd: Number(net.toFixed(2)),
  };
}
