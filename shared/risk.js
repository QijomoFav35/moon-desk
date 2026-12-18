import { calculatePosition, estimateRoiFeePct } from './fees.js';

export const MODEL = 'structure-flow-v3';
export const MAX_AGE = 90000;
/** @param {number} n */
export const cents = (n) => Math.floor(n * 100 + 1e-8) / 100;

// Translate provider time to the host timeline only with two agreeing clocks.
/**
 * @param {number} a
 * @param {number} b
 */
export function clockOffset(a, b) {
  if (
    ![a, b].every(Number.isFinite) ||
    Math.abs(a - b) > 2000 ||
    Math.max(Math.abs(a), Math.abs(b)) > 300000
  )
    return 0;
  const offset = Math.round((a + b) / 2);
  return Math.abs(offset) > 3000 ? offset : 0;
}

/**
 * @param {import('./contracts.js').Quote|undefined} asset
 * @param {number} now
 */
export function quality(asset, now) {
  const received = asset?.priceReceivedAt;
  if (!received || !asset?.price || !(asset.price > 0)) return 'missing';
  const age = now - (asset.priceObservedAt || received);
  if (age < -5000 || received > now + 5000) return 'clock skew';
  if (asset.stale || age > MAX_AGE || age < -5000 || now - received > MAX_AGE) return 'stale';
  return age > 30000 ? 'delayed' : 'live';
}

/**
 * @param {import('./contracts.js').Levels} signal
 * @param {import('./contracts.js').Budget} prefs
 * @param {number} [available]
 * @param {{leverage?:number,margin?:number}} [override]
 */
export function sizePlan(signal, prefs, available = prefs.accountSize, override = {}) {
  const { entry, stop, target, direction } = signal;
  const { accountSize, riskPct, slippageBps = 0 } = prefs;
  const sign = direction === 'long' ? 1 : direction === 'short' ? -1 : 0;
  const loss = (sign * (entry - stop)) / entry;
  const gain = (sign * (target - entry)) / entry;
  const cap = signal.feeCheck?.safeMaxLeverage ?? signal.suggestedMaxLeverage ?? 20;
  const leverage = override.leverage ?? Math.min(cap, Math.floor(0.85 / loss));
  if (
    ![entry, stop, target, accountSize, riskPct, available, leverage, cap].every(
      (n) => Number.isFinite(n) && n > 0,
    ) ||
    !(gain > 0 && loss > 0) ||
    leverage > cap ||
    leverage < 1 ||
    loss * leverage > 0.85000001 ||
    !(riskPct <= 100 && Number.isFinite(slippageBps) && slippageBps >= 0)
  )
    return null;

  const budget = cents((accountSize * riskPct) / 100);
  const slip = slippageBps / 10000;
  const margin = cents(
    override.margin ?? Math.min(available / 1.01, budget / (0.01 + leverage * (loss + slip))),
  );
  if (!(margin > 0 && Number.isFinite(margin))) return null;
  const plan = calculatePosition({
    entryPrice: entry,
    direction: sign > 0 ? 'UP' : 'DOWN',
    wagerUsd: margin,
    leverage,
    stopMovePct: loss * 100,
    targetMovePct: gain * 100,
  });
  if (!plan) return null;
  const cost = margin * leverage * slip;
  const netLossUsd = Math.ceil((margin * 0.01 + margin * leverage * loss + cost) * 100 - 1e-8) / 100;
  const netWinUsd = cents(margin * leverage * gain * (1 - plan.roiFeePct / 100) - margin * 0.01 - cost);
  const netRR = cents(netWinUsd / netLossUsd);
  return {
    ...plan,
    budget,
    entry,
    stop,
    target,
    direction,
    netLossUsd,
    netWinUsd,
    netRR,
    grossRR: cents(gain / loss),
    positionUsd: plan.notionalUsd,
    slippageBps,
    breakEvenWinRate: netRR > 0 ? 100 / (1 + netRR) : null,
    allowed: netLossUsd <= budget && margin * 1.01 <= available && netWinUsd > 0,
  };
}

/**
 * @param {number} move
 * @param {number} leverage
 */
export function netMove(move, leverage, bps = 0) {
  return (
    Math.max(-1 / leverage, move) -
    0.01 / leverage -
    bps / 10000 -
    (move > 0 ? (move * estimateRoiFeePct(move * 100)) / 100 : 0)
  );
}

/**
 * @param {import('./contracts.js').Snapshot|null} snapshot
 * @param {number} now
 * @param {import('./contracts.js').Budget} prefs
 * @param {number} available
 */
export function decisions(snapshot, now, prefs, available) {
  if (!snapshot) return [];
  return Object.entries(snapshot.assets || {}).map(([symbol, asset]) => {
    const signals = (snapshot.setups || []).filter((s) => s.asset === symbol);
    const warning = signals.find((s) => s.direction === 'avoid');
    const open = signals.filter(
      /** @returns {s is import('./contracts.js').Signal} */ (s) =>
        s.direction !== 'avoid' && Date.parse(s.expiresAt) > now,
    );
    const pending = snapshot.stalkingSetups?.find((s) => s.asset === symbol);
    const signal = open[0] || pending;
    const feed = quality(asset, now);
    const plan = signal && sizePlan(signal, prefs, available);
    const gates = snapshot.opportunities?.[symbol]?.filterGates || [];
    const conflicting =
      snapshot.conflicts?.includes(symbol) || new Set(open.map((s) => s.direction)).size > 1;
    const reason =
      warning?.reason ||
      (warning
        ? 'Restricted market'
        : feed === 'clock skew'
          ? 'Quote clock disagreement'
          : ['missing', 'stale'].includes(feed)
            ? 'Price unavailable or stale'
            : conflicting
              ? 'Opposing active strategies'
              : signal && !plan?.allowed
                ? 'Invalid levels, costs or insufficient margin'
                : null);
    const status = reason ? 'Blocked' : open.length ? 'Confirmed' : pending ? 'Forming' : 'Waiting';
    return {
      symbol,
      asset,
      signal,
      plan,
      status,
      feed,
      gates,
      reason,
      bias: signal?.direction || 'neutral',
      passed: gates.filter((g) => g.pass).length,
    };
  });
}

// Only complete bars entirely inside the life of the signal are admissible.
// Resolve ambiguous bars stop-first and mark them for sensitivity review.
/**
 * @param {import('./contracts.js').Signal} rec
 * @param {import('./contracts.js').Quote|undefined} asset
 * @param {number} now
 */
export function resolveSignal(rec, asset, now) {
  const end = Date.parse(rec.expiresAt);
  const start = Date.parse(rec.createdAt);
  const long = rec.direction === 'long';
  /**
   * @param {number} low
   * @param {number} high
   * @param {string} source
   */
  function touch(low, high, source) {
    const lost = long ? low <= rec.stop : high >= rec.stop;
    const won = long ? high >= rec.target : low <= rec.target;
    if (lost || won)
      return {
        status: lost ? 'stopped_out' : 'hit_target',
        exitPrice: lost ? rec.stop : rec.target,
        source,
        ambiguous: lost && won,
      };
  }
  for (const bar of asset?.candles || []) {
    const opened = bar.ts - (asset?.clockOffsetMs || 0);
    if (!(opened >= start && opened + 300000 <= Math.min(end, now))) continue;
    if (!(bar.low > 0 && bar.high >= bar.low)) continue;
    const hit = touch(bar.low, bar.high, '5m');
    if (hit) return hit;
  }
  const seen = asset?.priceObservedAt || asset?.priceReceivedAt;
  const valid =
    asset?.price != null &&
    asset.price > 0 &&
    !asset.stale &&
    (!seen || (seen >= start && seen <= now + 5000 && now - seen <= MAX_AGE));
  if (now >= end) {
    const priced = valid && seen && seen <= end && end - seen <= MAX_AGE;
    return {
      status: 'expired',
      exitPrice: priced ? asset.price : null,
      source: priced ? 'quote' : 'unpriced',
    };
  }
  if (valid && asset?.price && (!seen || seen <= end)) return touch(asset.price, asset.price, 'quote');
}
