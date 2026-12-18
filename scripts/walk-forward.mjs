import { walkForward } from '../server/modules/backtester.js';
import { fetchMultiTimeframeOhlcv } from '../server/modules/ohlcvFetcher.js';
import { loadEnabledSetupsConfig } from '../server/modules/scoringEngine.js';

const { enabled, costs } = loadEnabledSetupsConfig();
const history = new Map();
for (const rule of enabled) {
  if (!history.has(rule.asset)) {
    const data = await fetchMultiTimeframeOhlcv(rule.asset, { historyMode: true });
    for (const bars of Object.values(data)) bars.pop();
    history.set(rule.asset, data);
  }
  const folds = walkForward({
    ...rule,
    candlesByTf: history.get(rule.asset),
    costs,
    paramGrid: [
      { name: rule.paramSet, params: rule.params },
      { name: 'baseline', params: {} },
    ],
  });
  console.log(
    JSON.stringify({ asset: rule.asset, timeframe: rule.timeframe, pattern: rule.pattern, folds }),
  );
}
