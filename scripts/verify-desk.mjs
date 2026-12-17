import { calculatePosition, estimateRoiFeePct } from '../shared/fees.js';
import { evaluateAssetOpportunity } from '../server/engine.js';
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
const dummyCandles = Array.from({ length: 30 }, (_, i) => ({
  ts: Date.now() - (30 - i) * 300000,
  open: 100 + i * 0.05,
  high: 100.2 + i * 0.05,
  low: 99.8 + i * 0.05,
  close: 100.05 + i * 0.05,
  volume: 1000,
}));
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
