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
