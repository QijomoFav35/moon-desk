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
    this.funnel = {
      updatedAt: null,
      marketsEvaluated: 0,
      patternsDetected: 0,
      historicalQualified: 0,
      positioningOrNewsConfirmed: 0,
      dataQualityPassed: 0,
      riskApproved: 0,
      signalsPublished: 0,
      outcomesEvaluated: 0,
      rejections: [],
    };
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

    const f = {
      updatedAt: Date.now(),
      marketsEvaluated: assets.length,
      patternsDetected: 0,
      historicalQualified: 0,
      positioningOrNewsConfirmed: 0,
      dataQualityPassed: 0,
      riskApproved: 0,
      signalsPublished: this.bot.alerts.filter((a) => a.type === 'TRADE_ALERT').length,
      outcomesEvaluated: this.bot.alerts.filter(
        (a) => a.type === 'TRADE_ALERT' && a.status !== 'open'
      ).length,
      rejections: [],
    };

    for (const sym of assets) {
      try {
        const ohlcv = await fetchMultiTimeframeOhlcv(sym);
        const now = Date.now() + (this.getMarkets?.()[sym]?.clockOffsetMs || 0);
        const lengths = { '15m':0.25, '1h':1, '2h':2, '4h':4, '1d':24 };
        const closed = Object.fromEntries(Object.entries(ohlcv).map(([key,bars]) =>
          [key, bars.filter(b => b.ts + lengths[key] * 3600000 <= now)]));

        // Diagnostic check: did ANY pattern appear across 1h/2h/4h?
        const anyRawChart = ['1h', '2h', '4h']
          .map((tf) => evaluateChartSetup({ asset: sym, timeframe: tf, candlesByTf: closed }))
          .filter((r) => r && r.direction !== 'none');
        if (anyRawChart.length > 0) f.patternsDetected += 1;

        const assetRules = enabledSetups.filter(rule => rule.asset === sym);
        const chartResults = assetRules.map(rule =>
          evaluateChartSetup({asset:sym, timeframe:rule.timeframe, candlesByTf:closed,
            params:{...rule.params, enabledPatterns:[rule.pattern]}}));
        const qualifiedCharts = chartResults.filter((r) => r && r.direction !== 'none');
        if (qualifiedCharts.length > 0) f.historicalQualified += 1;

        const whaleResult = whaleByAsset[sym] || null;
        const newsResult = newsByAsset[sym] || null;

        this.latestModules[sym] = { chartResults, whaleResult, newsResult };

        const whaleDir = whaleResult?.direction !== 'none' ? whaleResult?.direction : null;
        const newsDir =
          newsResult?.direction !== 'none' && (newsResult?.evidence?.importance || 0) >= 4
            ? newsResult.direction
            : null;
        const hasConfluence = qualifiedCharts.some(
          (c) => whaleDir === c.direction || newsDir === c.direction
        );
        if (hasConfluence) f.positioningOrNewsConfirmed += 1;

        const livePriceOk = Boolean(this.getLivePrices()[sym]);
        const eventRisk = Boolean(newsResult?.evidence?.eventRisk);
        if (hasConfluence && livePriceOk && (!eventRisk || this.bot.config.allowDuringEventRisk)) {
          f.dataQualityPassed += 1;
        }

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

        if (alert && alert.type === 'TRADE_ALERT') {
          if (livePriceOk && this.canPublish(alert)) {
            f.riskApproved += 1;
            const sent = await this.bot.dispatchAlert(alert);
            if (sent?.record) f.signalsPublished += 1;
          } else {
            f.rejections.push({ asset: sym, stage: 'risk_or_data', reason: 'Live quote missing or risk gate rejected' });
          }
        } else {
          if (alert && alert.type === 'HEADS_UP') {
            await this.bot.dispatchAlert(alert);
          }
          const stageReason =
            assetRules.length === 0
              ? 'No positive OOS strategy rules configured for this asset'
              : anyRawChart.length === 0
              ? 'No confirmed 1h/2h/4h chart pattern on latest closed bar'
              : qualifiedCharts.length === 0
              ? 'Pattern detected, but not in positive out-of-sample strategy set'
              : !hasConfluence
              ? 'Confirmed chart setup waiting for aligned whale cluster or importance>=4 news'
              : eventRisk
              ? 'Blocked by scheduled high-impact event risk window'
              : 'Filtered by engine gates';
          f.rejections.push({ asset: sym, stage: 'filter', reason: stageReason });
        }
      } catch (err) {
        logStepFailure('FourModuleOrchestrator', `scan(${sym})`, err);
        f.rejections.push({ asset: sym, stage: 'error', reason: err.message });
      }
    }

    this.funnel = f;
    this.lastScanTs = Date.now();
  }

  getFunnel() {
    return this.funnel;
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
      funnel: this.funnel,
      recentAlerts: this.bot.alerts.slice(0, 30),
    };
  }

  stop() {
    for (const id of this.timers) clearInterval(id);
    this.bot.stop();
  }
}
