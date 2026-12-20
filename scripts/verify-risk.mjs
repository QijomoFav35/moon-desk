import assert from 'node:assert/strict';
import { sizePlan, quality, resolveSignal, decisions } from '../shared/risk.js';
import { portfolio, correlation, study } from '../shared/analytics.js';
import { TrackRecordService } from '../server/trackRecord.js';
const prefs = { accountSize: 1000, riskPct: 1 };
const now = Date.now();
const signal = {
  id: 'one',
  asset: 'BTC',
  entry: 100,
  direction: 'long',
  stop: 98.6,
  target: 103.64,
  createdAt: new Date(now - 600000).toISOString(),
  expiresAt: new Date(now + 10000).toISOString(),
  feeCheck: { safeMaxLeverage: 20 },
};
const plan = sizePlan(signal, prefs);
assert.equal(plan.wagerUsd, 34.48);
assert.equal(plan.netLossUsd, 10);
assert.ok(plan.netRR < plan.grossRR);
const manual = sizePlan(signal, prefs, 1000, { margin: 100 });
assert.equal(manual.netLossUsd, 29);
assert.equal(manual.allowed, false);
assert.equal(sizePlan({ ...signal, stop: 101 }, prefs), null);
assert.equal(sizePlan(signal, prefs, 0), null);
assert.equal(sizePlan(signal, prefs, 1000, { leverage: 21 }), null);
assert.ok(sizePlan(signal, { ...prefs, slippageBps: 15 }).wagerUsd < plan.wagerUsd);
for (const direction of ['long', 'short'])
  for (let i = 1; i < 80; i++) {
    const d = direction === 'long' ? 1 : -1;
    const p = sizePlan(
      { ...signal, direction, stop: 100 - (d * i) / 10, target: 100 + (d * i) / 5 },
      prefs,
    );
    assert.ok(p.netLossUsd <= 10 && (p.leverage * i) / 10 <= 85);
  }
const asset = { price: 100, priceReceivedAt: now, priceObservedAt: now };
assert.equal(quality({ ...asset, priceObservedAt: now - 95000 }, now), 'stale');
const snap = { assets: { BTC: asset }, setups: [signal] };
assert.equal(decisions(snap, now, prefs)[0].status, 'Confirmed');
assert.equal(decisions({ ...snap, setups: [] }, now, prefs)[0].status, 'Waiting');
assert.equal(
  decisions({ ...snap, setups: [signal, { ...signal, direction: 'short' }] }, now, prefs)[0].status,
  'Blocked',
);
assert.equal(resolveSignal(signal, {}, now + 20000).exitPrice, null);
assert.ok(resolveSignal(signal, { candles: [{ ts: now - 400000, high: 108, low: 95 }] }, now).ambiguous);
assert.equal(
  resolveSignal(signal, { candles: [{ ts: now - 700000, high: 108, low: 95 }] }, now),
  undefined,
);
const ledger = new TrackRecordService(null);
await ledger.ingestSetups([signal, signal, { ...signal, id: 'two' }], snap.assets);
assert.equal(ledger.records.length, 2);
await ledger.evaluateOpenSetups({ BTC: { ...asset, price: 105 } });
assert.equal(study(ledger.records).n, 2);
assert.ok(study(ledger.records, 10).mean < study(ledger.records).mean);
assert.equal(portfolio([], {}, 1000).available, 1000);
const bars = Array.from({ length: 40 }, (_, i) => ({ ts: i * 300000, close: 100 + i * i }));
assert.equal(correlation(bars, bars).value, 1);
assert.equal(correlation(bars, []), null);
console.log('Risk, freshness, decisions, replay, outcomes and portfolio checks passed');

import { combineModulesForAsset } from '../server/modules/scoringEngine.js';
import { DeskTelegramBot } from '../server/modules/telegramBot.js';
import { walkForward } from '../server/modules/backtester.js';
const rule = {
  asset: 'BTC',
  timeframe: '1h',
  pattern: 'bos',
  outOfSample: { trades: 7, expectancyAfterCosts: 0.2 },
};
const input = {
  asset: 'BTC',
  enabledSetups: [rule],
  chartResults: [
    {
      module: 'chart',
      direction: 'long',
      reason: 'Test pattern',
      evidence: { ...signal, timeframe: '1h', pattern: 'bos', rewardRisk: 2.6 },
    },
  ],
  whaleResult: { direction: 'long', module: 'flow', reason: 'Aligned' },
};
const alert = combineModulesForAsset(input);
assert.equal(alert.riskUsd, plan.netLossUsd);
assert.equal(alert.positionUsd, plan.notionalUsd);
assert.equal(alert.netRR, plan.netRR);
const bot = new DeskTelegramBot({});
bot.isConfigured = () => false;
await bot.dispatchAlert(alert, { force: true });
assert.equal(bot.alerts.length, 0);
bot.config.mutedUntil = now + 60000;
await bot.dispatchAlert(alert);
assert.equal(bot.alerts.length, 1);
await bot.evaluateOpenAlerts({ BTC: { ...asset, price: 105, priceObservedAt: Date.now() } });
assert.equal(bot.alerts[0].status, 'hit_target');
const history = Array.from({ length: 240 }, (_, i) => ({
  open: 99,
  close: 100,
  high: 102,
  low: 98,
  ts: i * 3600000,
  volume: 1,
}));
const folds = walkForward({
  ...rule,
  candlesByTf: { '1h': history },
  paramGrid: [{ name: 'baseline', params: {} }],
});
assert.deepEqual(
  folds.map((f) => [f.startIdx, f.endIdx]),
  [
    [120, 160],
    [160, 200],
    [200, 240],
  ],
);
console.log('Alert sizing, test isolation, mute and walk-forward checks passed');

import { clockOffset } from '../shared/risk.js';
assert.equal(clockOffset(151900, 151800), 151850);
assert.equal(clockOffset(151900, 0), 0);
assert.equal(clockOffset(151900, undefined), 0);
assert.equal(clockOffset(900000, 900020), 0);
assert.equal(quality({ ...asset, priceObservedAt: now + 150000 }, now), 'clock skew');
console.log('Clock agreement and fail-closed tests passed');

import { evaluatePortfolioRisk } from '../shared/risk.js';
import {
  strategyLifecycle,
  bootstrapStats,
  portfolioVaR,
  inverseVolWeights,
  capacityModel,
  transactionCostAttribution,
} from '../shared/analytics.js';
import { SignalStabilityTracker } from '../server/signalTracker.js';
import { detectPreMoveSetup } from '../server/modules/preMoveModule.js';
import { detectScalpSetup } from '../server/modules/scalpModule.js';
import {
  computeFastMoneyPrediction,
  gradeLockedPrediction,
} from '../server/modules/fastMoneyEngine.js';

// P0 Aggregate portfolio risk limits & emergency suspension
const okPort = evaluatePortfolioRisk({ netLossUsd: 10, wagerUsd: 34.48 }, { accountSize: 1000, riskPct: 1, maxPortfolioRiskPct: 3 }, { risk: 15, available: 900, realized: 0, drawdown: 0 });
assert.equal(okPort.approved, true);
assert.equal(okPort.remainingRiskUsd, 15);

const overPort = evaluatePortfolioRisk({ netLossUsd: 20, wagerUsd: 60 }, { accountSize: 1000, riskPct: 1, maxPortfolioRiskPct: 3 }, { risk: 15, available: 900, realized: 0, drawdown: 0 });
assert.equal(overPort.approved, false);

const haltedPort = evaluatePortfolioRisk({ netLossUsd: 5, wagerUsd: 20 }, { accountSize: 1000, riskPct: 1, riskHalted: true }, { risk: 0, available: 1000, realized: 0, drawdown: 0 });
assert.equal(haltedPort.approved, false);

// P0 Signal stability & competing hypotheses detection
const tracker = new SignalStabilityTracker();
const conflictTel = tracker.update(
  { symbol: 'BTC', price: 45000 },
  {
    candidates: [
      { direction: 'short', pattern: 'liquidity_sweep', status: 'WAITING_CONFIRMATION', triggerPrice: 44800 },
      { direction: 'long', pattern: 'bos', status: 'WAITING_CONFIRMATION', triggerPrice: 45200 },
    ],
  },
  now,
);
assert.equal(conflictTel.hasConflict, true);
assert.equal(conflictTel.primaryHypothesis.direction, 'short');
assert.equal(conflictTel.alternativeHypothesis.direction, 'long');

// P1 Strategy lifecycle & bootstrap
assert.equal(strategyLifecycle({ outOfSample: { trades: 3, expectancyAfterCosts: 0.92 } }).stage, 'EXPERIMENTAL');
assert.equal(strategyLifecycle({ outOfSample: { trades: 25, expectancyAfterCosts: 0.12 } }).stage, 'HISTORICALLY_VALIDATED');
const boot = bootstrapStats([0.5, -1, 1.2, 0.8, -0.5, 1.5, 0.3, -0.8]);
assert.ok(boot.ciLow != null && boot.ciHigh > boot.ciLow && boot.mcP95Dd >= 0);

// P2 VaR, inverse-vol weights, capacity & TCA
const varRes = portfolioVaR([], {});
assert.equal(varRes.var95Usd, 0);
const invW = inverseVolWeights({ BTC: { candles: bars }, ETH: { candles: bars } });
assert.equal(invW.length, 2);
const cap = capacityModel({ hyperliquid: { dayVolUsd: 100_000_000 }, orderbook: { bidTotalUsd: 500_000, askTotalUsd: 500_000 } });
assert.equal(cap.length, 4);
const tca = transactionCostAttribution([]);
assert.equal(tca.n, 0);
console.log('P0 portfolio governance, conflict telemetry, P1 lifecycle/bootstrap, and P2 VaR/capacity/TCA checks passed');

// Pre-Move & Overnight Equity Perp tests (NVDA quiet-close + $22M 4h sharp long + OI surge + 0 news)
const nvdaQuietBars = Array.from({ length: 30 }, (_, i) => ({
  ts: Date.now() - (30 - i) * 3600000,
  open: 123.1,
  high: i >= 24 ? 123.55 : 124.4,
  low: i >= 24 ? 123.0 : 122.2,
  close: 123.28,
  volume: 1000,
}));
const nvdaPreMove = detectPreMoveSetup({
  asset: {
    symbol: 'NVDA',
    assetClass: 'Stock',
    marketState: 'POST',
    price: 123.95,
    prevClose: 123.28,
    changePct: 0.54,
    candles1h: nvdaQuietBars,
    hyperliquid: {
      markPx: 123.95,
      oraclePx: 123.28,
      basisPct: 0.54,
      oiUsd: 160_000_000,
      oiDelta4hUsd: 22_000_000,
      sharpNetDelta4hUsd: 22_000_000,
      sharpLeanPct: 68,
      sharpLongCount: 9,
      sharpShortCount: 2,
      singleWalletDominated: false,
      funding1hPct: 0.0021,
    },
  },
  optionsFlow: { NVDA: { callWall: 135, putFloor: 118, putCallVolRatio: 0.58 } },
  benchmarks: { SMH: { changePct: 0.85 } },
  newsItems: [],
});
assert.equal(nvdaPreMove.qualified, true);
assert.equal(nvdaPreMove.direction, 'long');
assert.equal(nvdaPreMove.isStealthPreNews, true);
assert.equal(nvdaPreMove.plan.mode, 'OVERNIGHT_PERP');
assert.ok(nvdaPreMove.plan.stop < nvdaPreMove.plan.entry && nvdaPreMove.plan.target > nvdaPreMove.plan.entry);

// Anti-wash guard rejects single-wallet dominated positioning
const washBlocked = detectPreMoveSetup({
  asset: {
    symbol: 'NVDA',
    assetClass: 'Stock',
    marketState: 'POST',
    price: 123.95,
    prevClose: 123.28,
    candles1h: nvdaQuietBars,
    hyperliquid: {
      markPx: 123.95,
      oiUsd: 160_000_000,
      oiDelta4hUsd: 22_000_000,
      sharpNetDelta4hUsd: 22_000_000,
      sharpLeanPct: 90,
      sharpLongCount: 2,
      sharpShortCount: 0,
      singleWalletDominated: true,
    },
  },
  newsItems: [],
});
assert.equal(washBlocked.qualified, false);
assert.equal(washBlocked.statusLabel, 'WASH GUARD');

// Rejects already-extended (>1.8% 4h move) setups so we don't chase
const extendedRejected = detectPreMoveSetup({
  asset: {
    symbol: 'NVDA',
    assetClass: 'Stock',
    marketState: 'REGULAR',
    price: 128.5,
    prevClose: 123.28,
    candles1h: nvdaQuietBars,
    hyperliquid: {
      markPx: 128.5,
      oiUsd: 160_000_000,
      oiDelta4hUsd: 22_000_000,
      sharpNetDelta4hUsd: 22_000_000,
      sharpLeanPct: 68,
      sharpLongCount: 9,
      sharpShortCount: 2,
      singleWalletDominated: false,
    },
  },
  newsItems: [],
});
assert.equal(extendedRejected.qualified, false);
assert.equal(extendedRejected.statusLabel, 'EXTENDED');
console.log('Pre-Move & Overnight Perp stealth accumulation, wash-guard, and anti-chase checks passed');

// Moon-Fee-Aware Scalp Engine tests
const scalpBars = Array.from({ length: 24 }, (_, i) => ({
  ts: Date.now() - (24 - i) * 300000,
  open: 100.3,
  high: 101.6,
  low: 100.0,
  close: 100.4,
  volume: 1000,
}));
// Last closed bar (index 22): sweeps below 100.00 to 99.65, reclaims and closes bullish at 100.12
scalpBars[22] = {
  ts: Date.now() - 600000,
  open: 100.02,
  high: 100.2,
  low: 99.65,
  close: 100.12,
  volume: 2400,
};
scalpBars[23] = { ts: Date.now() - 300000, open: 100.12, high: 100.2, low: 100.05, close: 100.15, volume: 800 };

const scalpOk = detectScalpSetup({
  asset: {
    symbol: 'SOL',
    assetClass: 'Crypto',
    price: 100.12,
    stale: false,
    venueDivergencePct: 0.02,
    candles: scalpBars,
    orderbook: { bidTotalUsd: 650000, askTotalUsd: 400000 },
  },
  eventRisk: false,
});
assert.equal(scalpOk.qualified, true);
assert.equal(scalpOk.setup.direction, 'long');
assert.equal(scalpOk.setup.patternKey, 'liq_sweep_5m');
assert.ok(scalpOk.setup.targetPct >= 1.0 && scalpOk.setup.netRR >= 1.6);

// Event risk mutes scalps immediately
const scalpMuted = detectScalpSetup({
  asset: {
    symbol: 'SOL',
    assetClass: 'Crypto',
    price: 100.12,
    stale: false,
    candles: scalpBars,
    orderbook: { bidTotalUsd: 650000, askTotalUsd: 400000 },
  },
  eventRisk: true,
});
assert.equal(scalpMuted.qualified, false);
assert.equal(scalpMuted.statusLabel, 'EVENT MUTE');

// Cross-venue divergence (>0.15%) mutes scalps immediately
const scalpDiv = detectScalpSetup({
  asset: {
    symbol: 'SOL',
    assetClass: 'Crypto',
    price: 100.12,
    stale: false,
    venueDivergencePct: 0.28,
    candles: scalpBars,
    orderbook: { bidTotalUsd: 650000, askTotalUsd: 400000 },
  },
});
assert.equal(scalpDiv.qualified, false);
assert.equal(scalpDiv.statusLabel, 'DIVERGENCE');
console.log('Moon-fee-aware Scalp Engine pattern, fee-floor, event-mute, and divergence checks passed');

// Fast Money 5-Minute Microstructure Engine tests
const fmNow = Date.now();
const fmTrades = Array.from({ length: 20 }, (_, i) => ({
  side: i % 5 === 0 ? 'A' : 'B',
  px: 10.0 + i * 0.002,
  sz: 500,
  time: fmNow - (20 - i) * 600,
}));
const fmBook = {
  bids: [
    { px: 10.039, sz: 12000 },
    { px: 10.038, sz: 9000 },
    { px: 10.037, sz: 8000 },
  ],
  asks: [
    { px: 10.041, sz: 2500 },
    { px: 10.042, sz: 3000 },
    { px: 10.043, sz: 3000 },
  ],
};
const fmCandles = Array.from({ length: 30 }, (_, i) => {
  const base = 9.92 + i * 0.004 + (i % 2 === 0 ? 0.025 : -0.018);
  return {
    ts: fmNow - (30 - i) * 60000,
    open: base,
    high: base + 0.028,
    low: base - 0.022,
    close: base + 0.012,
    volume: 10000,
  };
});
const fmPred = computeFastMoneyPrediction({
  symbol: 'HYPE',
  price: 10.04,
  trades: fmTrades,
  book: fmBook,
  candles1m: fmCandles,
  btcFlow5s: { ofi: 0.72, retPct: 0.12 },
  nowTs: fmNow,
});
assert.equal(fmPred.isActionable, true);
assert.equal(fmPred.direction, 'UP');
assert.ok(fmPred.confidencePct >= 64);
assert.ok(fmPred.recommendedLeverage >= 10 && fmPred.recommendedLeverage <= 300);
assert.ok(fmPred.bustPrice < fmPred.price && fmPred.targetPrice > fmPred.price);

// Grading: WIN vs intrabar BUSTED check
const gradedWin = gradeLockedPrediction(
  { direction: 'UP', entryPrice: 10.0, bustPrice: 9.94 },
  10.12,
  10.15,
  9.97
);
assert.equal(gradedWin.outcome, 'WIN');
assert.equal(gradedWin.busted, false);

const gradedBust = gradeLockedPrediction(
  { direction: 'UP', entryPrice: 10.0, bustPrice: 9.96 },
  10.12,
  10.15,
  9.95
);
assert.equal(gradedBust.outcome, 'BUSTED');
assert.equal(gradedBust.busted, true);
console.log('Fast Money 5m microstructure math (OFI, L2 OBI, microprice, dynamic leverage, intrabar bust grading) passed');
