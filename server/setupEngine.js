import crypto from 'crypto';
import { runAllSignals } from './signals/index.js';
import { calculatePosition } from '../shared/fees.js';

const ASSET_RISK_DEFAULTS = {
  BTC: { minStopPct: 0.75, minTargetPct: 2.0, rr: 2.6, ttlMs: 4 * 60 * 60 * 1000, maxLevCap: 15 },
  ETH: { minStopPct: 0.8, minTargetPct: 2.2, rr: 2.7, ttlMs: 4 * 60 * 60 * 1000, maxLevCap: 15 },
  SOL: { minStopPct: 0.85, minTargetPct: 2.4, rr: 2.8, ttlMs: 4 * 60 * 60 * 1000, maxLevCap: 12 },
  XRP: { minStopPct: 0.9, minTargetPct: 2.5, rr: 2.8, ttlMs: 4 * 60 * 60 * 1000, maxLevCap: 12 },
  NVDA: { minStopPct: 0.85, minTargetPct: 2.4, rr: 2.8, ttlMs: 4 * 60 * 60 * 1000, maxLevCap: 10 },
  PLTR: { minStopPct: 0.95, minTargetPct: 2.6, rr: 2.8, ttlMs: 4 * 60 * 60 * 1000, maxLevCap: 10 },
  AMD: { minStopPct: 0.9, minTargetPct: 2.5, rr: 2.8, ttlMs: 4 * 60 * 60 * 1000, maxLevCap: 10 },
  META: { minStopPct: 0.8, minTargetPct: 2.2, rr: 2.7, ttlMs: 4 * 60 * 60 * 1000, maxLevCap: 10 },
  TSLA: { minStopPct: 0.9, minTargetPct: 2.5, rr: 2.8, ttlMs: 4 * 60 * 60 * 1000, maxLevCap: 10 },
  'XAU/USD': { minStopPct: 0.5, minTargetPct: 1.4, rr: 2.8, ttlMs: 4 * 60 * 60 * 1000, maxLevCap: 20 },
  'XAG/USD': { minStopPct: 0.7, minTargetPct: 2.0, rr: 2.8, ttlMs: 4 * 60 * 60 * 1000, maxLevCap: 15 },
};

// Pin active directional setups in memory until they expire, hit stop/target, or get blocked by Avoid.
// Prevents 1.5-second Home Screen flickering and keeps Home synced with Track Record.
const pinnedSetups = new Map();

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
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.abs(n) < 5 ? Number(n.toFixed(4)) : Number(n.toFixed(2));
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
export function buildSetupFromSignals({
  asset,
  benchmarks,
  dailyBenchmarks,
  allAssets,
  eventGuard,
  globalSentiment,
  optionsFlow,
}) {
  if (!asset?.symbol || !asset?.price || asset.price <= 0) return null;

  const signals = runAllSignals({
    asset,
    benchmarks,
    dailyBenchmarks,
    allAssets,
    eventGuard,
    globalSentiment,
    optionsFlow,
  });
  if (!signals.length) return null;

  const now = Date.now();
  const createdAt = new Date(now).toISOString();

  // 1. Check for strong "avoid" warnings first
  const avoidSignals = signals
    .filter((s) => s.direction === 'avoid' && s.score >= 68)
    .sort((a, b) => b.score - a.score);

  if (avoidSignals.length > 0) {
    const topAvoid = avoidSignals[0];
    const expiresAt = topAvoid.meta?.expiresAt || new Date(now + 30 * 60 * 1000).toISOString();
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

  // Hard anti-whale-trap rule: NEVER publish a setup on whale/sentiment positioning alone.
  // At least one price/structure/model/catalyst signal must independently confirm the direction.
  const PRICE_TRUTH_SIGNALS = new Set([
    'chart_structure',
    'trend',
    'catalyst_context',
    'stock_model',
    'macro_guard',
  ]);
  const hasPriceConfirmation = aligned.some((s) => PRICE_TRUTH_SIGNALS.has(s.signalId));
  if (!hasPriceConfirmation) return null;

  const avgAligned = aligned.reduce((s, x) => s + x.score, 0) / aligned.length;
  const oppPenalty = opposing.reduce((s, x) => s + x.score * 0.25, 0);
  const netScore = Math.max(0, Math.min(100, Math.round(avgAligned - oppPenalty)));

  // Reject low-confidence guesswork: require at least medium conviction (>= 63) or a confirmed chart structure pattern
  const confirmedStructure = aligned.find((s) => s.signalId === 'chart_structure');
  if (!confirmedStructure && netScore < 63) return null;
  if (netScore < 56) return null;

  // 3. Compute sensible stop & target — refuse to publish if stop cannot be validated
  const atrPct = calcAtrPct(asset.candles, asset.price, 14);
  if (atrPct == null) return null;

  const cfg = ASSET_RISK_DEFAULTS[asset.symbol] || ASSET_RISK_DEFAULTS.BTC;
  let stopPct = Math.max(cfg.minStopPct, Number((atrPct * 2.0).toFixed(2)));
  if (!Number.isFinite(stopPct) || stopPct < 0.3 || stopPct > 8.0) return null;

  const entry = roundPrice(asset.price);
  let stop = roundPrice(
    chosenDir === 'long' ? entry * (1 - stopPct / 100) : entry * (1 + stopPct / 100)
  );
  let targetPct = Math.max(cfg.minTargetPct, Number((stopPct * cfg.rr).toFixed(2)));
  let target = roundPrice(
    chosenDir === 'long' ? entry * (1 + targetPct / 100) : entry * (1 - targetPct / 100)
  );

  // If we have a CONFIRMED institutional chart pattern, anchor stop & target to real market structure
  if (confirmedStructure?.meta?.structuralStop && confirmedStructure?.meta?.structuralTarget) {
    const sStop = roundPrice(confirmedStructure.meta.structuralStop);
    const sTarget = roundPrice(confirmedStructure.meta.structuralTarget);
    const sStopPct = Number(((Math.abs(entry - sStop) / entry) * 100).toFixed(2));
    const sTargetPct = Number(((Math.abs(sTarget - entry) / entry) * 100).toFixed(2));
    const structValid =
      sStopPct >= 0.35 &&
      sStopPct <= 5.0 &&
      sTargetPct >= cfg.minTargetPct * 0.85 &&
      (chosenDir === 'long' ? sStop < entry && sTarget > entry : sStop > entry && sTarget < entry);
    if (structValid) {
      stop = sStop;
      stopPct = sStopPct;
      target = sTarget;
      targetPct = sTargetPct;
    }
  }

  // Stop-hunt & liquidation cluster guard: nudge stop slightly past nearby sweep clusters
  const recentSlice = (asset.candles || []).slice(-24);
  const swingLow = recentSlice.length ? Math.min(...recentSlice.map((c) => c.low)) : null;
  const swingHigh = recentSlice.length ? Math.max(...recentSlice.map((c) => c.high)) : null;
  const hlLiq = asset.hyperliquid?.liquidationZones || null;
  let stopAdjustedReason = null;

  if (chosenDir === 'long') {
    const candidates = [swingLow, hlLiq?.nearestLongLiq].filter(
      (lvl) => lvl && lvl < entry && Math.abs(stop - lvl) / entry <= 0.0025
    );
    if (candidates.length > 0) {
      const lowestTrap = Math.min(...candidates);
      const nudgedStop = roundPrice(lowestTrap * 0.998);
      const nudgedPct = Number((((entry - nudgedStop) / entry) * 100).toFixed(2));
      if (nudgedPct > stopPct && nudgedPct <= Math.min(5.0, stopPct * 1.45)) {
        stop = nudgedStop;
        stopPct = nudgedPct;
        stopAdjustedReason = 'Stop placed just below nearby liquidation/swing sweep zone';
      }
    }
  } else {
    const candidates = [swingHigh, hlLiq?.nearestShortLiq].filter(
      (lvl) => lvl && lvl > entry && Math.abs(stop - lvl) / entry <= 0.0025
    );
    if (candidates.length > 0) {
      const highestTrap = Math.max(...candidates);
      const nudgedStop = roundPrice(highestTrap * 1.002);
      const nudgedPct = Number((((nudgedStop - entry) / entry) * 100).toFixed(2));
      if (nudgedPct > stopPct && nudgedPct <= Math.min(5.0, stopPct * 1.45)) {
        stop = nudgedStop;
        stopPct = nudgedPct;
        stopAdjustedReason = 'Stop placed just above nearby liquidation/swing sweep zone';
      }
    }
  }

  if (!confirmedStructure?.meta?.structuralTarget) {
    targetPct = Math.max(cfg.minTargetPct, Number((stopPct * cfg.rr).toFixed(2)));
    target = roundPrice(
      chosenDir === 'long' ? entry * (1 + targetPct / 100) : entry * (1 - targetPct / 100)
    );
  }

  // Final sanity check on stop/entry/target ordering
  const validLevels =
    chosenDir === 'long'
      ? stop > 0 && stop < entry && entry < target
      : target > 0 && target < entry && entry < stop;
  if (!validLevels) return null;

  // Automatic Moon.com fee & bust-price filter:
  // Conservative leverage ceiling ensures stop triggers well before the 100%/leverage bust line.
  const levCap = cfg.maxLevCap || 15;
  const safeMaxLeverage = Math.max(2, Math.min(levCap, Math.floor(100 / (stopPct * 1.5))));
  const feeSim = calculatePosition({
    entryPrice: entry,
    direction: chosenDir === 'long' ? 'UP' : 'DOWN',
    wagerUsd: 100,
    leverage: safeMaxLeverage,
    stopMovePct: stopPct,
    targetMovePct: targetPct,
  });
  if (!feeSim || feeSim.netWinUsd <= 0 || feeSim.netRR < 1.8) {
    return null;
  }

  // Prefer confirmed chart structure, then other price-truth/catalyst signals as the headline reason
  const priceAligned = aligned.filter((s) => PRICE_TRUTH_SIGNALS.has(s.signalId));
  const primarySignal =
    confirmedStructure ||
    [...(priceAligned.length ? priceAligned : aligned)].sort((a, b) => b.score - a.score)[0];
  const ttlMs = confirmedStructure ? 6 * 60 * 60 * 1000 : cfg.ttlMs;
  const expiresAt = new Date(now + ttlMs).toISOString();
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
    pattern: confirmedStructure?.meta?.pattern || null,
    timeframe: confirmedStructure?.meta?.timeframe || null,
    htfBias: confirmedStructure?.meta
      ? `4H ${confirmedStructure.meta.htfBias4h} · 1H ${confirmedStructure.meta.htfBias1h}`
      : null,
    confirmationRule: confirmedStructure?.meta?.confirmationRule || null,
    reason: primarySignal.reason,
    buyPlan,
    exitPlan,
    entry,
    stop,
    target,
    expiresAt,
    feeCheck: {
      safeMaxLeverage,
      bustPrice: roundPrice(feeSim.bustPrice),
      netRR: feeSim.netRR,
      roiFeePct: feeSim.roiFeePct,
      openFeePct: 1,
    },
    liquidationZones: {
      nearestLongLiq: hlLiq?.nearestLongLiq || null,
      nearestShortLiq: hlLiq?.nearestShortLiq || null,
      swingLow: swingLow ? roundPrice(swingLow) : null,
      swingHigh: swingHigh ? roundPrice(swingHigh) : null,
      stopAdjustedReason,
    },
    signalsUsed: signals,
    createdAt,
  };
}

export function buildAllSetups(
  assets,
  benchmarks,
  dailyBenchmarks,
  eventGuard,
  globalSentiment,
  optionsFlow
) {
  const now = Date.now();
  const list = [];

  for (const asset of Object.values(assets || {})) {
    const sym = asset?.symbol;
    if (!sym) continue;
    const fresh = buildSetupFromSignals({
      asset,
      benchmarks,
      dailyBenchmarks,
      allAssets: assets,
      eventGuard,
      globalSentiment,
      optionsFlow,
    });

    // If an avoid warning fires, clear any pinned directional setup and show the avoid warning
    if (fresh?.direction === 'avoid') {
      pinnedSetups.delete(sym);
      list.push(fresh);
      continue;
    }

    // Check existing pinned directional setup for stop/target/expiry invalidation
    const existing = pinnedSetups.get(sym);
    if (existing) {
      const expired = now >= Date.parse(existing.expiresAt);
      const px = asset.price;
      const hitStop =
        px > 0 &&
        (existing.direction === 'long' ? px <= existing.stop : px >= existing.stop);
      const hitTarget =
        px > 0 &&
        (existing.direction === 'long' ? px >= existing.target : px <= existing.target);

      if (expired || hitStop || hitTarget) {
        pinnedSetups.delete(sym);
      } else {
        // Keep pinned setup & confidence stable; refresh live signalsUsed for Why? drawer
        if (fresh && fresh.direction === existing.direction) {
          existing.signalsUsed = fresh.signalsUsed;
        }
        list.push(existing);
        continue;
      }
    }

    if (fresh && (fresh.direction === 'long' || fresh.direction === 'short')) {
      pinnedSetups.set(sym, fresh);
      list.push(fresh);
    }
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
