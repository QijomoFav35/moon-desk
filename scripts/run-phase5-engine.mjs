import 'dotenv/config';
import { loadEnabledSetupsConfig, combineModulesForAsset } from '../server/modules/scoringEngine.js';
import {
  DeskTelegramBot,
  formatTradeAlertMessage,
  formatHeadsUpMessage,
} from '../server/modules/telegramBot.js';

function assert(cond, msg) {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

async function main() {
  const cfg = loadEnabledSetupsConfig();
  assert(cfg.enabled.length > 0, 'config/enabledSetups.json must contain positive OOS setups');
  const solRule = cfg.enabled.find((e) => e.asset === 'SOL' && e.timeframe === '2h' && e.pattern === 'liquidity_sweep');
  assert(solRule, 'expected SOL 2h liquidity_sweep in enabledSetups.json');

  const now = Date.now();

  // 1. Verify TRADE ALERT fires when chart is backtest-enabled AND whale cluster agrees
  const chartConfirmed = {
    module: 'chart_setup',
    asset: 'SOL',
    direction: 'long',
    strength: 86,
    reason: 'SOL swept liquidity below $54.70 on 2h and closed back above it, confirming a bullish reclaim toward $57.20.',
    evidence: {
      pattern: 'liquidity_sweep',
      timeframe: '2h',
      entry: 55.4,
      stop: 54.5,
      target: 57.2,
      rewardRisk: 2.0,
    },
    timestamp: now,
  };
  const whaleCluster = {
    module: 'whale_cluster',
    asset: 'SOL',
    direction: 'long',
    strength: 78,
    reason: '3 distinct non-MM wallets opened $2.71M in new long positions on SOL over 3h (z=4.26) while price moved only 0.5%.',
    evidence: { walletCount: 3, totalNotionalUsd: 2710000, zScore: 4.26, priceChangePct: 0.5 },
    timestamp: now,
  };
  const clearNews = {
    module: 'macro_news',
    asset: 'SOL',
    direction: 'none',
    strength: 0,
    reason: 'No high-impact news.',
    evidence: { importance: 0, eventRisk: false },
    timestamp: now,
  };

  const tradeAlert = combineModulesForAsset({
    asset: 'SOL',
    chartResults: [chartConfirmed],
    whaleResult: whaleCluster,
    newsResult: clearNews,
    enabledSetups: cfg.enabled,
    options: { riskPct: 1, accountSize: 1000, nowTs: now },
  });
  assert(tradeAlert?.type === 'TRADE_ALERT', 'must emit TRADE_ALERT');
  assert(tradeAlert.backtest.expectancyR > 0, 'must attach positive OOS expectancy');

  // 2. Verify eventRisk blocks TRADE_ALERT (falls back to HEADS_UP for standalone whale cluster)
  const blockedByEvent = combineModulesForAsset({
    asset: 'SOL',
    chartResults: [chartConfirmed],
    whaleResult: whaleCluster,
    newsResult: { ...clearNews, evidence: { importance: 0, eventRisk: true } },
    enabledSetups: cfg.enabled,
    options: { riskPct: 1, accountSize: 1000, allowDuringEventRisk: false, nowTs: now },
  });
  assert(blockedByEvent?.type === 'HEADS_UP', 'eventRisk must block TRADE_ALERT');

  // 3. Verify HEADS-UP fires on importance-5 news alone (no trade levels)
  const headsUpAlert = combineModulesForAsset({
    asset: 'NVDA',
    chartResults: [],
    whaleResult: null,
    newsResult: {
      module: 'macro_news',
      asset: 'NVDA',
      direction: 'long',
      strength: 100,
      reason: 'Major enterprise chip supply partnership announced for Nvidia.',
      evidence: { importance: 5, sentiment: 'bullish', eventRisk: false },
      timestamp: now,
    },
    enabledSetups: cfg.enabled,
    options: { nowTs: now },
  });
  assert(headsUpAlert?.type === 'HEADS_UP' && headsUpAlert.entry === undefined, 'HEADS_UP has no trade levels');

  // 4. Verify Bot cooldown, commands (/status, /watchlist, /mute, /risk), outcome logging & daily summary
  const bot = new DeskTelegramBot();
  const d1 = await bot.dispatchAlert(tradeAlert);
  const d2 = await bot.dispatchAlert(tradeAlert);
  assert(d2.sent === false && d2.reason === 'cooldown', '4h cooldown must suppress duplicate');

  const statusReply = await bot.handleCommand('/status', cfg.enabled.length);
  assert(statusReply.includes('Risk per trade'), '/status works');
  const riskReply = await bot.handleCommand('/risk 2', cfg.enabled.length);
  assert(bot.config.riskPct === 2 && riskReply.includes('2%'), '/risk works');
  await bot.handleCommand('/watchlist add DOGE', cfg.enabled.length);
  assert(bot.config.watchlist.includes('DOGE'), '/watchlist add works');
  await bot.handleCommand('/watchlist remove DOGE', cfg.enabled.length);
  assert(!bot.config.watchlist.includes('DOGE'), '/watchlist remove works');
  await bot.handleCommand('/mute 1h', cfg.enabled.length);
  assert(bot.config.mutedUntil > Date.now(), '/mute 1h works');

  // Outcome evaluation (hit target)
  const resolved = await bot.evaluateOpenAlerts({ SOL: 57.5 }, now + 3600000);
  assert(resolved === 1 && bot.alerts[0].status === 'hit_target' && bot.alerts[0].resultR === 2, 'outcome logging hit_target');

  console.log('PASS  All Phase 5 deterministic tests (TRADE_ALERT, HEADS_UP, eventRisk gate, 4h cooldown, bot commands, outcome logging)\n');
  console.log('--- SAMPLE FORMATTED TRADE ALERT ---');
  console.log(formatTradeAlertMessage(tradeAlert).replace(/<[^>]+>/g, ''));
  console.log('\n--- SAMPLE FORMATTED HEADS-UP ALERT ---');
  console.log(formatHeadsUpMessage(headsUpAlert).replace(/<[^>]+>/g, ''));
  console.log('\n--- SAMPLE DAILY SUMMARY ---');
  console.log(bot.buildDailySummary(now + 3600000).replace(/<[^>]+>/g, ''));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
