import { evaluateChartSetup, DEFAULT_CHART_PARAMS } from './chartSetupModule.js';
import { estimateRoiFeePct } from '../../shared/fees.js';

export const DEFAULT_COSTS = {
  platform: 'moon',          // 'moon' | 'standard_perp'
  spreadBps: 6,              // 0.06% round-trip spread/slippage
  openFeePct: 1.0,           // Moon.com 1% open fee on wager (used when platform === 'moon')
  holdingFeePctPer8h: 0.25,  // Holding fee after 8h
  // Standard perp fallback costs (if platform === 'standard_perp')
  feeBpsPerSide: 4,
  fundingBpsPer8h: 1,
};

const TF_HOURS = { '15m': 0.25, '1h': 1, '2h': 2, '4h': 4, '1d': 24 };
const MAX_HOLD_BARS = { '1h': 12, '2h': 8, '4h': 6 };

/**
 * Computes net trade return in R-multiples after spread, open/close fees, ROI fee, and funding/holding cost.
 */
function computeNetR({ direction, entry, stop, exitPrice, holdHours, costs }) {
  const riskDist = Math.abs(entry - stop);
  if (!riskDist || entry <= 0) return 0;

  const spreadFrac = (costs.spreadBps || 0) / 10000;
  const effEntry = direction === 'long' ? entry * (1 + spreadFrac / 2) : entry * (1 - spreadFrac / 2);
  const effExit = direction === 'long' ? exitPrice * (1 - spreadFrac / 2) : exitPrice * (1 + spreadFrac / 2);

  const rawMove = direction === 'long' ? effExit - effEntry : effEntry - effExit;
  const rawMovePct = (rawMove / effEntry) * 100;
  const stopPct = (riskDist / entry) * 100;
  let grossR = rawMove / riskDist;

  if (costs.platform === 'moon') {
    // At 1R risk = stopPct move: open fee is 1% of wager. With safe leverage where stop = ~65% of wager,
    // 1% open fee costs ~0.015R, and ROI fee applies to positive gross profit.
    const openFeeR = (costs.openFeePct / 100) / 0.65;
    const holdBlocks = holdHours > 8 ? Math.ceil((holdHours - 8) / 8) : 0;
    const holdFeeR = holdBlocks * ((costs.holdingFeePctPer8h / 100) / 0.65);

    if (grossR > 0) {
      const roiFeePct = estimateRoiFeePct(Math.abs(rawMovePct));
      grossR = grossR * (1 - roiFeePct / 100);
    }
    return Number((grossR - openFeeR - holdFeeR).toFixed(3));
  }

  // Standard perp exchange model
  const feePct = ((costs.feeBpsPerSide || 0) * 2) / 100;
  const fundPct = Math.floor(holdHours / 8) * ((costs.fundingBpsPer8h || 0) / 100);
  const costR = stopPct > 0 ? (feePct + fundPct) / stopPct : 0;
  return Number((grossR - costR).toFixed(3));
}

export function summarizeTrades(trades) {
  if (!trades.length) {
    return {
      trades: 0,
      wins: 0,
      losses: 0,
      expired: 0,
      winRate: 0,
      avgR: 0,
      expectancyAfterCosts: 0,
      maxDrawdownR: 0,
    };
  }

  let wins = 0;
  let losses = 0;
  let expired = 0;
  let sumR = 0;
  let equity = 0;
  let peak = 0;
  let maxDd = 0;

  for (const t of trades) {
    if (t.outcome === 'hit_target') wins += 1;
    else if (t.outcome === 'stopped_out') losses += 1;
    else expired += 1;

    sumR += t.netR;
    equity += t.netR;
    if (equity > peak) peak = equity;
    const dd = peak - equity;
    if (dd > maxDd) maxDd = dd;
  }

  const profitable = trades.filter((t) => t.netR > 0).length;
  return {
    trades: trades.length,
    wins,
    losses,
    expired,
    winRate: Number(((profitable / trades.length) * 100).toFixed(1)),
    avgR: Number((sumR / trades.length).toFixed(3)),
    expectancyAfterCosts: Number((sumR / trades.length).toFixed(3)),
    maxDrawdownR: Number(maxDd.toFixed(2)),
  };
}

/**
 * Replays historical candles strictly bar-by-bar with ZERO look-ahead.
 * Evaluates a single (asset, timeframe, pattern, params) across [startIdx, endIdx).
 */
export function replaySegment({
  asset,
  timeframe,
  pattern,
  candlesByTf,
  startIdx,
  endIdx,
  params = {},
  costs = DEFAULT_COSTS,
}) {
  const tfCandles = candlesByTf?.[timeframe] || [];
  const htfName = timeframe === '1h' ? '4h' : '1d';
  const sourceTf = candlesByTf?.[htfName] ? htfName : '1d';
  const allHtf = candlesByTf?.[sourceTf] || [];
  const lastIdx = Math.min(endIdx, tfCandles.length) - 1;
  const mergedParams = { ...DEFAULT_CHART_PARAMS, ...params, enabledPatterns: [pattern] };
  const maxHold = MAX_HOLD_BARS[timeframe] || 10;
  const tfHours = TF_HOURS[timeframe] || 1;

  const trades = [];
  let nextAllowedIdx = Math.max(35, startIdx);

  for (let i = nextAllowedIdx; i < lastIdx; i++) {
    if (i < nextAllowedIdx) continue;

    // Strictly slice ONLY candles available at bar i close (zero look-ahead)
    const barTs = tfCandles[i].ts;
    const sliceTf = tfCandles.slice(Math.max(0, i - 140), i + 1);
    const sliceHtf = allHtf.filter((c) => c.ts + TF_HOURS[sourceTf] * 3600000 <= barTs + tfHours * 3600000).slice(-80);

    const sig = evaluateChartSetup({
      asset,
      timeframe,
      candlesByTf: { [timeframe]: sliceTf, [htfName]: sliceHtf, '1d': sliceHtf },
      params: mergedParams,
    });

    if (!sig || sig.direction === 'none') continue;

    const { entry, stop, target } = sig.evidence;
    const dir = sig.direction;
    let outcome = 'expired';
    let exitPrice = tfCandles[Math.min(i + maxHold, lastIdx)].close;
    let exitIdx = Math.min(i + maxHold, lastIdx);

    for (let k = i + 1; k <= Math.min(i + maxHold, lastIdx); k++) {
      const f = tfCandles[k];
      const hitStop = dir === 'long' ? f.low <= stop : f.high >= stop;
      const hitTarget = dir === 'long' ? f.high >= target : f.low <= target;

      // Conservative tie-break: if both hit in same candle, count as stopped out
      if (hitStop) {
        outcome = 'stopped_out';
        exitPrice = stop;
        exitIdx = k;
        break;
      }
      if (hitTarget) {
        outcome = 'hit_target';
        exitPrice = target;
        exitIdx = k;
        break;
      }
    }

    const holdHours = Math.max(tfHours, (exitIdx - i) * tfHours);
    const netR = computeNetR({ direction: dir, entry, stop, exitPrice, holdHours, costs });

    trades.push({
      entryTs: barTs,
      exitTs: tfCandles[exitIdx].ts,
      direction: dir,
      entry,
      stop,
      target,
      exitPrice,
      outcome,
      holdHours,
      netR,
    });

    // No overlapping trades in same asset/timeframe/pattern
    nextAllowedIdx = exitIdx + 1;
  }

  return trades;
}

/**
 * Runs chronological In-Sample (65%) / Out-of-Sample (35%) evaluation across a parameter grid.
 * Logs EVERY parameter combination tried.
 */
export function runAssetTimeframePatternGrid({
  asset,
  timeframe,
  pattern,
  candlesByTf,
  paramGrid,
  costs = DEFAULT_COSTS,
  isSplitRatio = 0.65,
}) {
  const tfCandles = candlesByTf?.[timeframe] || [];
  if (tfCandles.length < 90) {
    return { skipped: true, reason: `Only ${tfCandles.length} bars (<90 required)`, tried: [] };
  }

  const splitIdx = Math.floor(tfCandles.length * isSplitRatio);
  const tried = [];

  for (const combo of paramGrid) {
    const isTrades = replaySegment({
      asset,
      timeframe,
      pattern,
      candlesByTf,
      startIdx: 35,
      endIdx: splitIdx,
      params: combo.params,
      costs,
    });
    const oosTrades = replaySegment({
      asset,
      timeframe,
      pattern,
      candlesByTf,
      startIdx: splitIdx,
      endIdx: tfCandles.length,
      params: combo.params,
      costs,
    });

    tried.push({
      asset,
      timeframe,
      pattern,
      paramSet: combo.name,
      params: combo.params,
      inSample: summarizeTrades(isTrades),
      outOfSample: summarizeTrades(oosTrades),
    });
  }

  // Pick best candidate by In-Sample expectancy (never peek at OOS for selection!),
  // then check whether that selected parameter set actually holds positive OOS expectancy.
  const rankedByIS = [...tried].sort((a, b) => {
    const validA = a.inSample.trades >= 4 ? 1 : 0;
    const validB = b.inSample.trades >= 4 ? 1 : 0;
    if (validB !== validA) return validB - validA;
    return b.inSample.expectancyAfterCosts - a.inSample.expectancyAfterCosts;
  });

  const selected = rankedByIS[0] || null;
  const enabled = Boolean(
    selected &&
      selected.inSample.trades >= 3 &&
      selected.inSample.expectancyAfterCosts > 0 &&
      selected.outOfSample.trades >= 3 &&
      selected.outOfSample.expectancyAfterCosts > 0
  );

  return {
    skipped: false,
    barsTotal: tfCandles.length,
    splitIdx,
    selected,
    enabled,
    tried,
  };
}

/** Expanding training window with disjoint evaluation periods. */
export function walkForward(options, folds = 3) {
  const n = options.candlesByTf[options.timeframe]?.length || 0;
  const initial = Math.floor(n / 2);
  if (initial < 90 || !Number.isInteger(folds) || folds < 1 || n-initial < folds*10) return [];
  const cut = i => initial + Math.floor((n-initial)*i/folds);
  return Array.from({length:folds}, (_,i) => {
    const startIdx = cut(i), endIdx = cut(i+1);
    const ranked = options.paramGrid.map(combo => ({
      combo, train:summarizeTrades(replaySegment({...options,params:combo.params,startIdx:35,endIdx:startIdx}))
    })).filter(r => r.train.trades >= 3).sort((a,b) => b.train.avgR-a.train.avgR);
    const best = ranked[0];
    if (!best || best.train.avgR <= 0) return {startIdx,endIdx,skipped:true};
    const test = replaySegment({...options,startIdx,endIdx,params:best.combo.params});
    return {startIdx,endIdx,params:best.combo.name,train:best.train,test:summarizeTrades(test)};
  });
}
