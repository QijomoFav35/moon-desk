import { MODEL, sizePlan } from '../../shared/risk.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_CONFIG_PATH = path.resolve(__dirname, '../../config/enabledSetups.json');

const TF_EXPIRY_HOURS = { '1h': 6, '2h': 10, '4h': 16 };

export function loadEnabledSetupsConfig(configPath = DEFAULT_CONFIG_PATH) {
  try {
    if (!fs.existsSync(configPath)) return { enabled: [] };
    return JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch {
    return { enabled: [] };
  }
}

export function findEnabledSetupRule(enabledList = [], asset, timeframe, pattern) {
  return (
    enabledList.find(
      (e) => e.asset === asset && e.timeframe === timeframe && e.pattern === pattern
    ) || null
  );
}

/**
 * Computes suggested max leverage so liquidation (100% / leverage) sits strictly
 * beyond the stop loss with a 35% safety buffer.
 */
export function calcSafeMaxLeverage(entry, stop, maxCap = 20) {
  if (!entry || !stop || entry <= 0) return 2;
  const stopPct = (Math.abs(entry - stop) / entry) * 100;
  if (stopPct <= 0) return 2;
  return Math.max(2, Math.min(maxCap, Math.floor(100 / (stopPct * 1.35))));
}

/**
 * Combines the 4 standardized module outputs per asset into either:
 * - TRADE_ALERT (long/short with levels, backtest stats, max leverage, expiry)
 * - HEADS_UP (no trade levels: standalone whale cluster or importance-5 news)
 * - null (no alert)
 */
export function combineModulesForAsset({
  asset,
  chartResults = [], // array of chart_setup outputs across timeframes (1h, 2h, 4h)
  whaleResult = null,
  newsResult = null,
  enabledSetups = [],
  options = {},
}) {
  const {
    riskPct = 1,
    accountSize = 1000,
    allowDuringEventRisk = false,
    nowTs = Date.now(),
  } = options;

  const eventRisk = Boolean(newsResult?.evidence?.eventRisk);
  const whaleDir = whaleResult?.direction && whaleResult.direction !== 'none' ? whaleResult.direction : null;
  const newsDir = newsResult?.direction && newsResult.direction !== 'none' ? newsResult.direction : null;
  const newsImp = Number(newsResult?.evidence?.importance || 0);

  // 1. Find the strongest confirmed AND backtest-enabled chart setup
  const eligibleCharts = (chartResults || [])
    .filter((c) => c && c.direction !== 'none' && c.evidence?.pattern && c.evidence?.timeframe)
    .map((c) => {
      const rule = findEnabledSetupRule(
        enabledSetups,
        asset,
        c.evidence.timeframe,
        c.evidence.pattern
      );
      return rule ? { chart: c, backtest: rule } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.chart.strength - a.chart.strength);

  // 2. Check TRADE ALERT condition:
  // Confirmed backtest-enabled chart setup AND (whale cluster same dir OR news importance >= 4 same dir)
  // Blocked during eventRisk unless allowDuringEventRisk is true.
  if (!eventRisk || allowDuringEventRisk) {
    for (const item of eligibleCharts) {
      const { chart, backtest } = item;
      const dir = chart.direction;
      const whaleAgrees = whaleDir === dir;
      const newsAgrees = newsDir === dir && newsImp >= 4;

      if (whaleAgrees || newsAgrees) {
        const contributing = [chart];
        if (whaleAgrees) contributing.push(whaleResult);
        if (newsAgrees) contributing.push(newsResult);

        const { entry, stop, target, rewardRisk, timeframe, pattern } = chart.evidence;
        const suggestedMaxLeverage = calcSafeMaxLeverage(entry, stop, 20);
        const plan = sizePlan({ entry, stop, target, direction: dir, suggestedMaxLeverage }, {accountSize, riskPct});
        if (!plan?.allowed) continue;
        const riskUsd = plan.netLossUsd;
        const positionUsd = plan.notionalUsd;
        const expiryHours = TF_EXPIRY_HOURS[timeframe] || 8;
        const expiresAt = new Date(nowTs + expiryHours * 3600 * 1000).toISOString();

        const id = `ta-${asset.replace('/', '')}-${dir}-${crypto
          .createHash('sha1')
          .update(`${asset}:${dir}:${timeframe}:${pattern}:${Math.floor(nowTs / 600000)}`)
          .digest('hex')
          .slice(0, 8)}`;

        return {
          id,
          type: 'TRADE_ALERT',
          asset,
          direction: dir,
          timeframe,
          pattern,
          reasons: contributing.map((m) => m.reason),
          contributingModules: contributing.map((m) => m.module),
          entry,
          stop,
          target,
          rewardRisk,
          suggestedMaxLeverage: plan.leverage,
          netRR: plan.netRR,
          strategyVersion: MODEL,
          riskPct,
          riskUsd,
          positionUsd,
          backtest: {
            winRate: backtest.outOfSample?.winRate ?? 0,
            expectancyR: backtest.outOfSample?.expectancyAfterCosts ?? 0,
            oosTrades: backtest.outOfSample?.trades ?? 0,
          },
          expiresAt,
          createdAt: new Date(nowTs).toISOString(),
        };
      }
    }
  }

  // 3. Check HEADS-UP condition (no trade levels):
  // Standalone qualifying whale cluster OR importance-5 macro news
  const headsUpReasons = [];
  const headsUpModules = [];
  let headsUpDir = 'none';

  if (whaleDir) {
    headsUpReasons.push(whaleResult.reason);
    headsUpModules.push('whale_cluster');
    headsUpDir = whaleDir;
  }
  if (newsDir && newsImp >= 5) {
    headsUpReasons.push(newsResult.reason);
    headsUpModules.push('macro_news');
    if (headsUpDir === 'none') headsUpDir = newsDir;
  }

  if (headsUpReasons.length > 0) {
    const id = `hu-${asset.replace('/', '')}-${headsUpDir}-${crypto
      .createHash('sha1')
      .update(`${asset}:${headsUpModules.join(',')}:${Math.floor(nowTs / 600000)}`)
      .digest('hex')
      .slice(0, 8)}`;

    return {
      id,
      type: 'HEADS_UP',
      asset,
      direction: headsUpDir,
      reasons: headsUpReasons,
      contributingModules: headsUpModules,
      eventRisk,
      createdAt: new Date(nowTs).toISOString(),
    };
  }

  return null;
}
