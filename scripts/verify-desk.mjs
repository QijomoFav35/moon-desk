import { calculatePosition, estimateRoiFeePct } from '../shared/fees.js';
import { evaluateAssetOpportunity } from '../server/engine.js';
import { buildSetupFromSignals } from '../server/setupEngine.js';
import { SIGNAL_MODULES, runAllSignals } from '../server/signals/index.js';
import { TrackRecordService } from '../server/trackRecord.js';
import { sanitizeError } from '../server/safeError.js';

let passed = 0;
let failed = 0;

function check(name, ok, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// 1. Fee curve calibration (single source of truth)
check('Fee curve at +0.10% move', estimateRoiFeePct(0.1) === 52.49, `${estimateRoiFeePct(0.1)}%`);
check('Fee curve at +1.00% move', estimateRoiFeePct(1.0) === 21.22, `${estimateRoiFeePct(1.0)}%`);
check('Fee curve at +2.00% move', estimateRoiFeePct(2.0) === 18.23, `${estimateRoiFeePct(2.0)}%`);

// 2. Position calculator invariants
const pos = calculatePosition({
  entryPrice: 100,
  direction: 'UP',
  wagerUsd: 100,
  leverage: 20,
  stopMovePct: 1.0,
  targetMovePct: 2.5,
});
check(
  'Position calculator TP/SL/Bust ordering',
  pos.bustPrice < pos.autoLossPrice && pos.autoLossPrice < 100 && 100 < pos.autoProfitPrice,
  `Bust $${pos.bustPrice} < SL $${pos.autoLossPrice} < Entry $100 < TP $${pos.autoProfitPrice}`
);

// 3. Safe error redaction
const redacted = sanitizeError(
  new Error('Failed https://api.example.com/v1?key=SECRET123 Bearer tok_abc bot12345:XYZ_token')
);
check(
  'Safe error strips secrets and tokens',
  !redacted.includes('SECRET123') && !redacted.includes('tok_abc') && !redacted.includes('XYZ_token'),
  redacted
);

// 4. Hard-cap engine refuses to emit directional call when gates fail
// Realistic alternating uptrend candles (RSI ~62, positive ATR, clean body)
const dummyCandles = [];
let px = 100;
for (let i = 0; i < 30; i++) {
  const step = i % 2 === 0 ? -0.14 : 0.21;
  const open = px;
  const close = Number((px + step).toFixed(2));
  dummyCandles.push({
    ts: Date.now() - (30 - i) * 300000,
    open,
    high: Number((Math.max(open, close) + 0.12).toFixed(2)),
    low: Number((Math.min(open, close) - 0.1).toFixed(2)),
    close,
    volume: 1000,
  });
  px = close;
}
const lastPx = dummyCandles[dummyCandles.length - 1].close;
const opp = evaluateAssetOpportunity(
  {
    symbol: 'TSLA',
    price: 101.5,
    prevClose: 100,
    candles: dummyCandles,
    candles1h: dummyCandles,
    marketState: 'AFTER-HOURS',
    orderbook: { bids: [], asks: [], imbalance: 0 },
    whales: [],
    hyperliquid: { oiUsd: 40000000, sharpLongUsd: 0, sharpShortUsd: 0 },
  },
  { fearGreedValue: 50 },
  100
);
check(
  'Hard-cap gate blocks off-hours / chop-muted signal',
  opp.direction === 'STAND_ASIDE' && opp.alertEligible === false,
  `direction=${opp.direction}, alertEligible=${opp.alertEligible}`
);

// 4b. Phase 1 Common Signal Format & Setup Engine invariants
const sigs = runAllSignals({
  asset: {
    symbol: 'BTC',
    assetClass: 'Crypto',
    price: lastPx,
    candles: dummyCandles,
    candles1h: dummyCandles,
    marketState: '24/7 LIVE',
    orderbook: { bids: [{ price: lastPx - 0.5, qty: 10, usd: 1010 }], asks: [{ price: lastPx + 0.5, qty: 2, usd: 204 }], imbalance: 0.4, persistenceRatio: 0.9 },
    whales: [],
    hyperliquid: { oiUsd: 500000000, sharpLongUsd: 2000000, sharpShortUsd: 300000, sharpLeanPct: 74, sharpLongCount: 8, sharpShortCount: 2 },
  },
  benchmarks: { QQQ: { ret1h: 0 }, DXY: { ret1h: 0 } },
  allAssets: {},
});
check(
  'Signal modules return common format',
  SIGNAL_MODULES.length >= 4 &&
    sigs.length >= 2 &&
    sigs.every(
      (s) =>
        typeof s.asset === 'string' &&
        ['long', 'short', 'avoid'].includes(s.direction) &&
        typeof s.score === 'number' &&
        typeof s.reason === 'string' &&
        Array.isArray(s.sources) &&
        typeof s.timestamp === 'number'
    ),
  `${sigs.length} signals emitted from ${SIGNAL_MODULES.length} modules`
);

const p1Setup = buildSetupFromSignals({
  asset: {
    symbol: 'BTC',
    assetClass: 'Crypto',
    price: lastPx,
    candles: dummyCandles,
    candles1h: dummyCandles,
    marketState: '24/7 LIVE',
    orderbook: { bids: [{ price: lastPx - 0.5, qty: 10, usd: 1010 }], asks: [{ price: lastPx + 0.5, qty: 2, usd: 204 }], imbalance: 0.4, persistenceRatio: 0.9 },
    whales: [],
    hyperliquid: { oiUsd: 500000000, sharpLongUsd: 2000000, sharpShortUsd: 300000, sharpLeanPct: 74, sharpLongCount: 8, sharpShortCount: 2 },
  },
  benchmarks: { QQQ: { ret1h: 0 }, DXY: { ret1h: 0 } },
  allAssets: {},
});
check(
  'SetupEngine produces valid stop & expiry',
  Boolean(
    p1Setup &&
      p1Setup.direction === 'long' &&
      ['low', 'medium', 'high'].includes(p1Setup.confidence) &&
      p1Setup.stop < p1Setup.entry &&
      p1Setup.entry < p1Setup.target &&
      Date.parse(p1Setup.expiresAt) > Date.now() &&
      Array.isArray(p1Setup.signalsUsed)
  ),
  p1Setup ? `${p1Setup.direction} (${p1Setup.confidence}) stop=${p1Setup.stop} target=${p1Setup.target}` : 'null'
);

const noStopSetup = buildSetupFromSignals({
  asset: { symbol: 'BTC', assetClass: 'Crypto', price: 100, candles: [], candles1h: [] },
  benchmarks: {},
  allAssets: {},
});
check('SetupEngine refuses to publish without sensible stop', noStopSetup === null);

// 4c. Phase 2 TrackRecord outcome resolution (hit_target, stopped_out, expired)
const tr = new TrackRecordService(null);
await tr.ingestSetups([
  {
    id: 'test-win',
    asset: 'BTC',
    direction: 'long',
    confidence: 'high',
    reason: 'Test long target',
    entry: 100,
    stop: 98,
    target: 105,
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    createdAt: new Date().toISOString(),
  },
  {
    id: 'test-loss',
    asset: 'SOL',
    direction: 'short',
    confidence: 'medium',
    reason: 'Test short stop',
    entry: 50,
    stop: 52,
    target: 45,
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    createdAt: new Date().toISOString(),
  },
  {
    id: 'test-exp',
    asset: 'NVDA',
    direction: 'long',
    confidence: 'medium',
    reason: 'Test expired',
    entry: 130,
    stop: 125,
    target: 140,
    expiresAt: new Date(Date.now() - 1000).toISOString(),
    createdAt: new Date(Date.now() - 7200000).toISOString(),
  },
]);
await tr.evaluateOpenSetups({
  BTC: { price: 106 },
  SOL: { price: 52.5 },
  NVDA: { price: 131 },
});
const trSum = tr.getSummary();
check(
  'TrackRecord evaluates hit_target, stopped_out, and expired accurately',
  trSum.totals.wins === 1 &&
    trSum.totals.losses === 1 &&
    trSum.totals.expired === 1 &&
    trSum.totals.winRate === 50,
  `wins=${trSum.totals.wins}, losses=${trSum.totals.losses}, expired=${trSum.totals.expired}, winRate=${trSum.totals.winRate}%`
);

// 5. Live upstream data reachability checks
const liveChecks = [
  [
    'Hyperliquid Main Perps API',
    async () => {
      const r = await fetch('https://api.hyperliquid.xyz/info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
      });
      const j = await r.json();
      return r.ok && Array.isArray(j?.[0]?.universe) && j[0].universe.length > 50;
    },
  ],
  [
    'Hyperliquid xyz Perps API (NVDA/TSLA/GOLD)',
    async () => {
      const r = await fetch('https://api.hyperliquid.xyz/info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'metaAndAssetCtxs', dex: 'xyz' }),
      });
      const j = await r.json();
      const names = (j?.[0]?.universe || []).map((u) => u.name);
      return r.ok && names.includes('xyz:NVDA') && names.includes('xyz:GOLD');
    },
  ],
  [
    'Yahoo Finance Equities & Benchmarks (NVDA/QQQ)',
    async () => {
      const r = await fetch(
        'https://query1.finance.yahoo.com/v8/finance/chart/NVDA?interval=5m&range=1d',
        { headers: { 'User-Agent': 'Mozilla/5.0' } }
      );
      return r.ok;
    },
  ],
  [
    'Kraken Cross-Venue Price API',
    async () => {
      const r = await fetch('https://api.kraken.com/0/public/Ticker?pair=XBTUSD,SOLUSD');
      const j = await r.json();
      return r.ok && Boolean(j?.result?.XXBTZUSD || j?.result?.XBTUSD);
    },
  ],
  [
    'Coinbase Exchange Fallback API',
    async () => {
      const r = await fetch('https://api.exchange.coinbase.com/products/BTC-USD/ticker', {
        headers: { 'User-Agent': 'MoonTradeDesk/1.0' },
      });
      return r.ok;
    },
  ],
];

for (const [label, fn] of liveChecks) {
  try {
    const ok = await fn();
    check(label, ok);
  } catch (err) {
    check(label, false, sanitizeError(err));
  }
}

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
