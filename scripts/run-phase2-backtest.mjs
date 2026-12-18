import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { fetchMultiTimeframeOhlcv } from '../server/modules/ohlcvFetcher.js';
import { runAssetTimeframePatternGrid, DEFAULT_COSTS } from '../server/modules/backtester.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const ASSETS = ['BTC', 'ETH', 'SOL', 'XRP', 'NVDA', 'PLTR', 'AMD', 'META', 'TSLA', 'XAU/USD', 'XAG/USD'];
const TIMEFRAMES = ['1h', '2h', '4h'];
const PATTERNS = ['liquidity_sweep', 'bos', 'double_top_bottom', 'range_flag_breakout'];

// Explicit parameter grid logged in full to prevent silent overfitting
const PARAM_GRID = [
  {
    name: 'baseline_1.5R',
    params: { pivotLeft: 2, pivotRight: 2, minBodyRatio: 0.5, stopBufferAtr: 0.25, minRR: 1.5 },
  },
  {
    name: 'selective_2.0R',
    params: { pivotLeft: 2, pivotRight: 2, minBodyRatio: 0.55, stopBufferAtr: 0.3, minRR: 2.0 },
  },
  {
    name: 'wider_swings_1.8R',
    params: { pivotLeft: 3, pivotRight: 2, minBodyRatio: 0.5, stopBufferAtr: 0.35, minRR: 1.8 },
  },
];

async function main() {
  console.log('=== PHASE 2: ZERO-LOOK-AHEAD BACKTESTER (IS 65% / OOS 35%) ===');
  console.log(`Costs: ${JSON.stringify(DEFAULT_COSTS)}`);
  console.log(`Assets: ${ASSETS.length} | Timeframes: ${TIMEFRAMES.join(', ')} | Patterns: ${PATTERNS.join(', ')} | Param sets: ${PARAM_GRID.length}\n`);

  const allTriedLog = [];
  const summaryRows = [];
  const enabledSetups = [];

  for (const asset of ASSETS) {
    process.stdout.write(`Fetching history for ${asset}... `);
    const ohlcv = await fetchMultiTimeframeOhlcv(asset, { historyMode: true });
    console.log(`1h=${ohlcv['1h'].length} 2h=${ohlcv['2h'].length} 4h=${ohlcv['4h'].length} 1d=${ohlcv['1d'].length}`);

    for (const tf of TIMEFRAMES) {
      for (const pattern of PATTERNS) {
        const res = runAssetTimeframePatternGrid({
          asset,
          timeframe: tf,
          pattern,
          candlesByTf: ohlcv,
          paramGrid: PARAM_GRID,
          costs: DEFAULT_COSTS,
        });

        if (res.skipped) continue;
        allTriedLog.push(...res.tried);

        const sel = res.selected;
        if (!sel || (sel.inSample.trades === 0 && sel.outOfSample.trades === 0)) continue;

        summaryRows.push({
          asset,
          tf,
          pattern,
          paramSet: sel.paramSet,
          isTrades: sel.inSample.trades,
          isExpR: sel.inSample.expectancyAfterCosts,
          oosTrades: sel.outOfSample.trades,
          oosWinPct: `${sel.outOfSample.winRate}%`,
          oosAvgR: sel.outOfSample.avgR,
          oosExpR: sel.outOfSample.expectancyAfterCosts,
          oosMaxDdR: sel.outOfSample.maxDrawdownR,
          enabled: res.enabled ? 'YES' : 'no',
        });

        if (res.enabled) {
          enabledSetups.push({
            asset,
            timeframe: tf,
            pattern,
            paramSet: sel.paramSet,
            params: sel.params,
            inSample: sel.inSample,
            outOfSample: sel.outOfSample,
          });
        }
      }
    }
  }

  fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
  fs.mkdirSync(path.join(ROOT, 'config'), { recursive: true });

  const report = {
    generatedAt: new Date().toISOString(),
    costs: DEFAULT_COSTS,
    totalParamCombosTried: allTriedLog.length,
    enabledCount: enabledSetups.length,
    summaryRows,
  };

  fs.writeFileSync(path.join(ROOT, 'data', 'backtest_report.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(ROOT, 'data', 'backtest_param_log.json'), JSON.stringify(allTriedLog, null, 2));
  fs.writeFileSync(
    path.join(ROOT, 'config', 'enabledSetups.json'),
    JSON.stringify(
      {
        generatedAt: report.generatedAt,
        costs: DEFAULT_COSTS,
        rule: 'Only (asset, timeframe, pattern) with IS trades>=3, IS expectancy>0, OOS trades>=3, OOS expectancy>0 after costs are enabled.',
        enabled: enabledSetups,
      },
      null,
      2
    )
  );

  console.log(`\nTotal parameter combinations evaluated & logged: ${allTriedLog.length}`);
  console.log(`Enabled positive-OOS setups: ${enabledSetups.length}\n`);

  const enabledRows = summaryRows.filter((r) => r.enabled === 'YES');
  if (enabledRows.length > 0) {
    console.log('--- ENABLED FOR LIVE ALERTS (Positive IS + Positive OOS After Costs) ---');
    console.table(enabledRows);
  } else {
    console.log('No combinations passed strict positive IS + OOS expectancy after Moon.com fees.');
  }

  console.log('\n--- TOP 15 TESTED COMBINATIONS (Sorted by OOS Expectancy) ---');
  console.table(
    [...summaryRows]
      .filter((r) => r.oosTrades >= 3)
      .sort((a, b) => b.oosExpR - a.oosExpR)
      .slice(0, 15)
  );

  console.log('\nSaved:');
  console.log('  - config/enabledSetups.json');
  console.log('  - data/backtest_report.json');
  console.log('  - data/backtest_param_log.json');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
