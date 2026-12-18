import crypto from 'crypto';
import { runAllSignals } from './signals/index.js';

const ASSET_RISK_DEFAULTS = {
  BTC: { minStopPct: 0.75, minTargetPct: 2.0, rr: 2.6, ttlMs: 4 * 60 * 60 * 1000 },
  SOL: { minStopPct: 0.85, minTargetPct: 2.4, rr: 2.8, ttlMs: 4 * 60 * 60 * 1000 },
  NVDA: { minStopPct: 0.85, minTargetPct: 2.4, rr: 2.8, ttlMs: 4 * 60 * 60 * 1000 },
  TSLA: { minStopPct: 0.9, minTargetPct: 2.5, rr: 2.8, ttlMs: 4 * 60 * 60 * 1000 },
  'XAU/USD': { minStopPct: 0.5, minTargetPct: 1.4, rr: 2.8, ttlMs: 4 * 60 * 60 * 1000 },
};

function calcAtrPct(candles, price, period = 14) {
  if (!candles || candles.length < period + 1 || !price || price <= 0) return null;
  let sum = 0;
  for (let i = candles.length - period; i < candles.length; i++) {
    const c = candles[i];
    const pc = candles[i - 1].close;
    sum += Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
  }
  const atr = sum / period;
  if (!Number.isFinite(atr) || atr <= 0) return null;
  return (atr / price) * 100;
}

function roundPrice(val) {
  return Number(val.toFixed(2));
}

function scoreToConfidence(score) {
  if (score >= 75) return 'high';
  if (score >= 63) return 'medium';
  return 'low';
}

const CONFIDENCE_RANK = { high: 3, medium: 2, low: 1 };

/**
 * Combines modular signal outputs into a standardized Setup object:
 * { id, asset, direction, confidence, reason, entry, stop, target, expiresAt, signalsUsed, createdAt }
 *
 * Hard invariant:
 * - Every directional ("long" | "short") setup MUST have a sensible stop and an expiry.
 *   If a sensible stop cannot be computed, the setup is NOT published (returns null).
 * - "avoid" warnings carry no trade levels (entry/stop/target are null) and always have an expiry.
 */
export function buildSetupFromSignals({ asset, benchmarks, dailyBenchmarks, allAssets }) {
  if (!asset?.symbol || !asset?.price || asset.price <= 0) return null;

  const signals = runAllSignals({ asset, benchmarks, dailyBenchmarks, allAssets });
  if (!signals.length) return null;

  const now = Date.now();
  const createdAt = new Date(now).toISOString();

  // 1. Check for strong "avoid" warnings first
  const avoidSignals = signals
    .filter((s) => s.direction === 'avoid' && s.score >= 68)
    .sort((a, b) => b.score - a.score);

  if (avoidSignals.length > 0) {
    const topAvoid = avoidSignals[0];
    const expiresAt = new Date(now + 30 * 60 * 1000).toISOString();
    return {
      id: `avoid-${asset.symbol.replace('/', '')}-${Math.floor(now / 60000)}`,
      asset: asset.symbol,
      direction: 'avoid',
      confidence: scoreToConfidence(topAvoid.score),
      reason: topAvoid.reason,
      entry: null,
      stop: null,
      target: null,
      expiresAt,
      signalsUsed: signals,
      createdAt,
    };
  }

  // 2. Tally directional signals
  const longs = signals.filter((s) => s.direction === 'long');
  const shorts = signals.filter((s) => s.direction === 'short');

  // Require at least 2 agreeing signals and no strong majority opposition
  let chosenDir = null;
  let aligned = [];
  let opposing = [];

  if (longs.length >= 2 && longs.length > shorts.length) {
    chosenDir = 'long';
    aligned = longs;
    opposing = shorts;
  } else if (shorts.length >= 2 && shorts.length > longs.length) {
    chosenDir = 'short';
    aligned = shorts;
    opposing = longs;
  } else {
    return null;
  }

  const avgAligned = aligned.reduce((s, x) => s + x.score, 0) / aligned.length;
  const oppPenalty = opposing.reduce((s, x) => s + x.score * 0.25, 0);
  const netScore = Math.max(0, Math.min(100, Math.round(avgAligned - oppPenalty)));

  if (netScore < 52) return null;

  // 3. Compute sensible stop & target — refuse to publish if stop cannot be validated
  const atrPct = calcAtrPct(asset.candles, asset.price, 14);
  if (atrPct == null) return null;

  const cfg = ASSET_RISK_DEFAULTS[asset.symbol] || ASSET_RISK_DEFAULTS.BTC;
  const stopPct = Math.max(cfg.minStopPct, Number((atrPct * 2.0).toFixed(2)));
  if (!Number.isFinite(stopPct) || stopPct < 0.3 || stopPct > 8.0) return null;

  const targetPct = Math.max(cfg.minTargetPct, Number((stopPct * cfg.rr).toFixed(2)));
  const entry = roundPrice(asset.price);
  const stop = roundPrice(
    chosenDir === 'long' ? entry * (1 - stopPct / 100) : entry * (1 + stopPct / 100)
  );
  const target = roundPrice(
    chosenDir === 'long' ? entry * (1 + targetPct / 100) : entry * (1 - targetPct / 100)
  );

  // Final sanity check on stop/entry/target ordering
  const validLevels =
    chosenDir === 'long'
      ? stop > 0 && stop < entry && entry < target
      : target > 0 && target < entry && entry < stop;
  if (!validLevels) return null;

  // Pick the highest-scoring aligned signal's plain-English reason
  const primarySignal = [...aligned].sort((a, b) => b.score - a.score)[0];
  const expiresAt = new Date(now + cfg.ttlMs).toISOString();
  const shortHash = crypto
    .createHash('sha1')
    .update(`${asset.symbol}:${chosenDir}:${Math.floor(now / 300000)}`)
    .digest('hex')
    .slice(0, 8);

  const entryLow = roundPrice(entry * 0.9985);
  const entryHigh = roundPrice(entry * 1.0015);
  const buyPlan =
    chosenDir === 'long'
      ? `Buy near $${entryLow.toLocaleString()}–$${entryHigh.toLocaleString()} while price stays above $${stop.toLocaleString()}.`
      : `Sell/Short near $${entryLow.toLocaleString()}–$${entryHigh.toLocaleString()} while price stays below $${stop.toLocaleString()}.`;
  const exitPlan =
    chosenDir === 'long'
      ? `Take profit at $${target.toLocaleString()} (+${targetPct}%), cut loss at $${stop.toLocaleString()} (-${stopPct}%), or exit before expiry.`
      : `Take profit at $${target.toLocaleString()} (+${targetPct}%), cut loss at $${stop.toLocaleString()} (-${stopPct}%), or exit before expiry.`;

  return {
    id: `setup-${asset.symbol.replace('/', '')}-${shortHash}`,
    asset: asset.symbol,
    direction: chosenDir,
    confidence: scoreToConfidence(netScore),
    reason: primarySignal.reason,
    buyPlan,
    exitPlan,
    entry,
    stop,
    target,
    expiresAt,
    signalsUsed: signals,
    createdAt,
  };
}

export function buildAllSetups(assets, benchmarks, dailyBenchmarks) {
  const list = [];
  for (const asset of Object.values(assets || {})) {
    const setup = buildSetupFromSignals({ asset, benchmarks, dailyBenchmarks, allAssets: assets });
    if (setup) list.push(setup);
  }
  // Sort: highest confidence first, directional opportunities before avoid warnings, newest first
  return list.sort((a, b) => {
    const dirRankA = a.direction === 'avoid' ? 0 : 1;
    const dirRankB = b.direction === 'avoid' ? 0 : 1;
    if (dirRankB !== dirRankA) return dirRankB - dirRankA;
    const confDiff = (CONFIDENCE_RANK[b.confidence] || 0) - (CONFIDENCE_RANK[a.confidence] || 0);
    if (confDiff !== 0) return confDiff;
    return Date.parse(b.createdAt) - Date.parse(a.createdAt);
  });
}
