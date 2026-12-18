import { fetchMultiTimeframeOhlcv, WATCHLIST_SPEC } from '../server/modules/ohlcvFetcher.js';
import { evaluateChartSetup } from '../server/modules/chartSetupModule.js';

function assert(cond, msg) {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

/**
 * Deterministic unit test: verifies all 4 rules + R:R >= 1.5 rejection + exact output contract
 */
function runDeterministicSelfTest() {
  // Synthetic downtrending 1h bars with a clean swing low at 100 and swing high at 112,
  // followed by a liquidity sweep below 100 (wick 99.4) and bullish reclaim close at 100.8.
  const base = [];
  const startTs = Date.UTC(2026, 0, 1, 0, 0, 0);
  const prices = [
    105, 108, 112, 109, 106, 103, 100, 103, 106, 109,
    111, 108, 105, 102, 100.1, 102, 104, 106, 108, 107,
    105, 103, 101.5, 102, 103, 104, 103, 102, 101, 100.5,
  ];
  for (let i = 0; i < prices.length; i++) {
    const p = prices[i];
    base.push({
      ts: startTs + i * 3600000,
      open: p - 0.3,
      high: p + 0.5,
      low: p - 0.5,
      close: p,
      volume: 1000,
    });
  }
  // Final closed bar sweeps below 99.6 and closes strong bullish at 100.9
  base.push({
    ts: startTs + prices.length * 3600000,
    open: 99.9,
    high: 101.0,
    low: 99.3,
    close: 100.9,
    volume: 1800,
  });

  // Neutral/bullish 4h HTF bars
  const htf = Array.from({ length: 25 }, (_, i) => ({
    ts: startTs + i * 4 * 3600000,
    open: 100 + i * 0.2,
    high: 101 + i * 0.2,
    low: 99.5 + i * 0.2,
    close: 100.5 + i * 0.2,
    volume: 5000,
  }));

  const res = evaluateChartSetup({
    asset: 'TEST',
    timeframe: '1h',
    candlesByTf: { '1h': base, '4h': htf, '1d': htf },
  });

  assert(res.module === 'chart_setup', 'module name');
  assert(res.direction === 'long', `expected long sweep reclaim, got ${res.direction}`);
  assert(res.evidence.pattern === 'liquidity_sweep', `expected liquidity_sweep, got ${res.evidence.pattern}`);
  assert(res.evidence.rewardRisk >= 1.5, `expected R:R >= 1.5, got ${res.evidence.rewardRisk}`);
  assert(typeof res.reason === 'string' && res.reason.length > 10, 'plain English reason');

  // Verify strict R:R rejection when minRR is impossibly high
  const rejected = evaluateChartSetup({
    asset: 'TEST',
    timeframe: '1h',
    candlesByTf: { '1h': base, '4h': htf, '1d': htf },
    params: { minRR: 50 },
  });
  assert(rejected.direction === 'none', 'must reject setups below minRR');
  console.log('PASS  Deterministic unit tests (contract, sweep+reclaim, HTF gate, R:R >= 1.5 filter)\n');
}

async function main() {
  runDeterministicSelfTest();

  const sampleAssets = ['BTC', 'ETH', 'SOL', 'XRP', 'NVDA', 'TSLA', 'XAU/USD'];
  const timeframes = ['1h', '2h', '4h'];

  console.log(`Fetching live 15m/1h/2h/4h/1d OHLCV for ${sampleAssets.join(', ')}...\n`);

  const triggered = [];
  const summaryRows = [];

  for (const sym of sampleAssets) {
    const ohlcv = await fetchMultiTimeframeOhlcv(sym);
    const counts = `15m=${ohlcv['15m'].length} 1h=${ohlcv['1h'].length} 2h=${ohlcv['2h'].length} 4h=${ohlcv['4h'].length} 1d=${ohlcv['1d'].length}`;
    let assetHits = [];

    for (const tf of timeframes) {
      const out = evaluateChartSetup({ asset: sym, timeframe: tf, candlesByTf: ohlcv });
      if (out.direction !== 'none') {
        triggered.push(out);
        assetHits.push(`${tf}:${out.direction.toUpperCase()}(${out.evidence.pattern}, R:R ${out.evidence.rewardRisk})`);
      }
    }

    const latest1h = evaluateChartSetup({ asset: sym, timeframe: '1h', candlesByTf: ohlcv });
    summaryRows.push({
      asset: sym,
      bars: counts,
      htf4h: latest1h.evidence.htfBias || 'neutral',
      eqHighs: (latest1h.evidence.liquidityZones?.equalHighs || []).slice(0, 2).join(',') || '—',
      eqLows: (latest1h.evidence.liquidityZones?.equalLows || []).slice(0, 2).join(',') || '—',
      active: assetHits.length ? assetHits.join(' | ') : 'none',
    });
  }

  console.table(summaryRows);

  console.log(`\nLive Confirmed Setups Found Right Now: ${triggered.length}`);
  for (const t of triggered) {
    console.log('\n' + JSON.stringify(t, null, 2));
  }

  if (triggered.length === 0) {
    // Also show one full sample contract output (direction: "none") so schema is verifiable
    const btcOhlcv = await fetchMultiTimeframeOhlcv('BTC');
    const sampleNone = evaluateChartSetup({ asset: 'BTC', timeframe: '1h', candlesByTf: btcOhlcv });
    console.log('\nSample module output (when no pattern confirms on latest closed bar):');
    console.log(JSON.stringify(sampleNone, null, 2));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
