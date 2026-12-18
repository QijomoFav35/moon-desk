import { fetchMultiTimeframeOhlcv } from './ohlcvFetcher.js';
import { evaluateChartSetup } from './chartSetupModule.js';
import { WhaleClusterService } from './whaleClusterModule.js';
import { MacroNewsService } from './macroNewsModule.js';
import { loadEnabledSetupsConfig, combineModulesForAsset } from './scoringEngine.js';
import { DeskTelegramBot } from './telegramBot.js';
import { logStepFailure } from '../safeError.js';

export class FourModuleOrchestrator {
  constructor({ store = null, getLivePrices = () => ({}), getMarkets = null, canPublish = () => true } = {}) {
    this.getMarkets = getMarkets;
    this.canPublish = canPublish;
    this.store = store;
    this.getLivePrices = getLivePrices;
    this.enabledConfig = loadEnabledSetupsConfig();
    this.whaleSvc = new WhaleClusterService();
    this.newsSvc = new MacroNewsService();
    this.bot = new DeskTelegramBot({ store });
    this.latestModules = {};
    this.timers = [];
    this.lastScanTs = null;
  }

  async start() {
    await this.bot.init();
    this.bot.startPolling(() => this.enabledConfig.enabled.length);

    // Warm up calendar, whale wallets & 30d baselines in background (non-blocking)
    this._bootstrap().catch((err) => logStepFailure('FourModuleOrchestrator', 'bootstrap', err));

    // Evaluate open alert outcomes every 60s
    this.timers.push(
      setInterval(() => {
        this.bot
          .evaluateOpenAlerts(this.getMarkets?.() || this.getLivePrices(), Date.now())
          .catch((err) => logStepFailure('FourModuleOrchestrator', 'evaluateOpenAlerts', err));
      }, 60 * 1000)
    );

    // Run full 4-module scan every 5 minutes
    this.timers.push(
      setInterval(() => {
        this.runScan().catch((err) => logStepFailure('FourModuleOrchestrator', 'runScan', err));
      }, 5 * 60 * 1000)
    );

    // Refresh calendar + 30d volume baselines + whale wallets every 4 hours
    this.timers.push(
      setInterval(() => {
        this._bootstrap().catch((err) => logStepFailure('FourModuleOrchestrator', 'refreshBaselines', err));
      }, 4 * 3600 * 1000)
    );
  }

  async _bootstrap() {
    const assets = this.bot.config.watchlist;
    await Promise.allSettled([
      this.newsSvc.refreshCalendar(),
      this.whaleSvc.loadActiveWallets(30).then(() => this.whaleSvc.load30dBaselines(assets)),
    ]);
    await this.runScan();
  }

  async runScan() {
    const assets = this.bot.config.watchlist;
    const enabledSetups = this.enabledConfig.enabled || [];

    const [whaleRes] = await Promise.allSettled([
      this.whaleSvc.scanOnce(assets),
      this.newsSvc.refreshNews({ maxToScore: 8 }),
    ]);

    const whaleByAsset = whaleRes.status === 'fulfilled' ? whaleRes.value : {};
    const newsByAsset = this.newsSvc.evaluateAll(assets);

    for (const sym of assets) {
      try {
        const ohlcv = await fetchMultiTimeframeOhlcv(sym);
        const now = Date.now() + (this.getMarkets?.()[sym]?.clockOffsetMs || 0);
        const lengths = { '15m':0.25, '1h':1, '2h':2, '4h':4, '1d':24 };
        const closed = Object.fromEntries(Object.entries(ohlcv).map(([key,bars]) =>
          [key, bars.filter(b => b.ts + lengths[key] * 3600000 <= now)]));
        const chartResults = enabledSetups.filter(rule => rule.asset === sym).map(rule =>
          evaluateChartSetup({asset:sym, timeframe:rule.timeframe, candlesByTf:closed,
            params:{...rule.params, enabledPatterns:[rule.pattern]}}));
        const whaleResult = whaleByAsset[sym] || null;
        const newsResult = newsByAsset[sym] || null;

        this.latestModules[sym] = { chartResults, whaleResult, newsResult };

        const alert = combineModulesForAsset({
          asset: sym,
          chartResults,
          whaleResult,
          newsResult,
          enabledSetups,
          options: {
            riskPct: this.bot.config.riskPct,
            accountSize: this.bot.config.accountSize,
            allowDuringEventRisk: this.bot.config.allowDuringEventRisk,
          },
        });

        if (alert && (alert.type !== 'TRADE_ALERT' || (this.getLivePrices()[sym] && this.canPublish(alert)))) {
          await this.bot.dispatchAlert(alert);
        }
      } catch (err) {
        logStepFailure('FourModuleOrchestrator', `scan(${sym})`, err);
      }
    }

    this.lastScanTs = Date.now();
  }

  async sendTestAlerts() {
    const prices = this.getLivePrices();
    const enabled = this.enabledConfig.enabled || [];
    const rule = enabled[0] || {
      asset: 'SOL',
      timeframe: '2h',
      pattern: 'liquidity_sweep',
      outOfSample: { winRate: 63.6, expectancyAfterCosts: 0.415, trades: 11 },
    };
    const px = prices[rule.asset] || 55.4;
    const stop = Number((px * 0.985).toFixed(px < 5 ? 4 : 2));
    const target = Number((px * 1.032).toFixed(px < 5 ? 4 : 2));

    const testTrade = combineModulesForAsset({
      asset: rule.asset,
      chartResults: [
        {
          module: 'chart_setup',
          asset: rule.asset,
          direction: 'long',
          strength: 86,
          reason: `[TEST] ${rule.asset} confirmed ${rule.timeframe} ${rule.pattern} using live price $${px}.`,
          evidence: {
            pattern: rule.pattern,
            timeframe: rule.timeframe,
            entry: px,
            stop,
            target,
            rewardRisk: 2.13,
          },
          timestamp: Date.now(),
        },
      ],
      whaleResult: {
        module: 'whale_cluster',
        asset: rule.asset,
        direction: 'long',
        strength: 75,
        reason: `[TEST] 3 distinct non-MM wallets accumulated ${rule.asset} over 3h (z=3.8) while price moved +0.4%.`,
        evidence: { walletCount: 3, zScore: 3.8, priceChangePct: 0.4 },
        timestamp: Date.now(),
      },
      newsResult: {
        module: 'macro_news',
        asset: rule.asset,
        direction: 'none',
        strength: 0,
        reason: 'Clear of scheduled event risk.',
        evidence: { importance: 0, eventRisk: false },
        timestamp: Date.now(),
      },
      enabledSetups: enabled,
      options: { riskPct: this.bot.config.riskPct, accountSize: this.bot.config.accountSize },
    });

    const testHeadsUp = combineModulesForAsset({
      asset: 'NVDA',
      chartResults: [],
      whaleResult: null,
      newsResult: {
        module: 'macro_news',
        asset: 'NVDA',
        direction: 'long',
        strength: 100,
        reason: `[TEST HEADS-UP] High-impact catalyst alert on NVDA (live price $${prices.NVDA || '—'}).`,
        evidence: { importance: 5, sentiment: 'bullish', eventRisk: false },
        timestamp: Date.now(),
      },
      enabledSetups: enabled,
      options: {},
    });

    const r1 = await this.bot.dispatchAlert(testTrade, { force: true });
    const r2 = await this.bot.dispatchAlert(testHeadsUp, { force: true });
    return { tradeAlert: r1, headsUpAlert: r2 };
  }

  getStatus() {
    return {
      lastScanTs: this.lastScanTs,
      telegramConfigured: this.bot.isConfigured(),
      enabledSetupsCount: this.enabledConfig.enabled?.length || 0,
      enabledSetups: this.enabledConfig.enabled || [],
      botConfig: this.bot.config,
      newsStats: this.newsSvc.lastStats,
      calendarEventsCount: this.newsSvc.calendarEvents.length,
      recentAlerts: this.bot.alerts.slice(0, 30),
    };
  }

  stop() {
    for (const id of this.timers) clearInterval(id);
    this.bot.stop();
  }
}
