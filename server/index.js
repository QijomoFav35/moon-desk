import { sizePlan } from '../shared/risk.js';
import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { WebSocketServer } from 'ws';
import { MarketFeedHub } from './feeds.js';
import { evaluateAssetOpportunity } from './engine.js';
import { buildAllSetups } from './setupEngine.js';
import { getSignalCatalog } from './signals/index.js';
import { TrackRecordService } from './trackRecord.js';
import { TrendsEngine } from './trendsEngine.js';
import { EventGuardService } from './eventGuard.js';
import { PreMarketBriefService } from './preMarketBrief.js';
import { PersonalTradeTracker } from './myTrades.js';
import { OptionsFlowService } from './optionsFlow.js';
import { CatalystPulseService } from './catalystPulse.js';
import { FourModuleOrchestrator } from './modules/fourModuleOrchestrator.js';
import { evaluatePreMoveUniverse } from './modules/preMoveModule.js';
import { evaluateScalpUniverse } from './modules/scalpModule.js';
import { FastMoneyEngine } from './modules/fastMoneyEngine.js';
import { SignalStabilityTracker } from './signalTracker.js';
import { collectAllCatalysts } from './signals/catalystContextSignal.js';
import { analyzeChartStructure } from './chartStructure.js';
import { calculatePosition } from '../shared/fees.js';
import { generateDeskBrief, getBriefEngineStatus } from './deskBrief.js';
import { TelegramWatcher } from './telegramNotifier.js';
import { MarketRadar } from './marketRadar.js';
import { StateStore } from './store.js';
import { logStepFailure, sanitizeError } from './safeError.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_DIR = path.resolve(__dirname, '../dist');

const PORT = process.env.PORT || 3001;
const app = express();
app.use(cors());
app.use(express.json());

const store = new StateStore();
const hub = new MarketFeedHub(store);
const telegram = new TelegramWatcher();
const radar = new MarketRadar(store);
const trackRecord = new TrackRecordService(store);
const trendsEngine = new TrendsEngine();
const eventGuard = new EventGuardService();
const preMarketBrief = new PreMarketBriefService(store);
const myTrades = new PersonalTradeTracker(store);
const optionsFlow = new OptionsFlowService();
const catalystPulse = new CatalystPulseService();
const fastMoney = new FastMoneyEngine(store);
const signalTracker = new SignalStabilityTracker();
const v2Engine = new FourModuleOrchestrator({
  store,
  getMarkets: () => hub.getSnapshot().assets,
  canPublish: alert => {
    const market = buildFullPayload();
    return !market.conflicts.includes(alert.asset) &&
      !market.setups.some(s => s.asset === alert.asset && s.direction !== alert.direction);
  },
  getLivePrices: () => {
    const snap = hub.getSnapshot();
    const map = {};
    for (const [sym, a] of Object.entries(snap.assets || {})) {
      if (a?.price && !a.stale) map[sym] = a.price;
    }
    return map;
  },
});

function buildFullPayload(wagerUsd = 100) {
  const snap = hub.getSnapshot();
  const opportunities = {};
  for (const [sym, data] of Object.entries(snap.assets)) {
    opportunities[sym] = evaluateAssetOpportunity(
      data,
      snap.globalSentiment,
      wagerUsd,
      snap.benchmarks,
      snap.assets
    );
  }
  const liveOptions = optionsFlow.getAll();
  const assetsWithStructure = {};
  const stalkingSetups = [];
  for (const [sym, data] of Object.entries(snap.assets)) {
    const structure = analyzeChartStructure(data);
    const signalTelemetry = signalTracker.update(data, structure, snap.ts);
    assetsWithStructure[sym] = { ...data, structure, signalTelemetry };
    if (structure?.setup?.status === 'WAITING_CONFIRMATION') {
      stalkingSetups.push({
        asset: sym,
        htfBias4h: structure.htfBias4h,
        htfBias1h: structure.htfBias1h,
        signalTelemetry,
        ...structure.setup,
      });
    }
  }

  // Unified backtest-gated Home feed:
  // - Actionable directional setups come strictly from active v2Engine TRADE_ALERTs (positive OOS only)
  // - Avoid warnings (closed US markets / event risk) still come from buildAllSetups
  const legacySetups = buildAllSetups(
    assetsWithStructure,
    snap.benchmarks,
    snap.dailyBenchmarks,
    eventGuard,
    snap.globalSentiment,
    liveOptions
  );
  const avoidWarnings = legacySetups.filter((s) => s.direction === 'avoid');

  const v2OpenTrades = (v2Engine.bot.alerts || [])
    .filter(a => a.type === 'TRADE_ALERT' && a.status === 'open' && Date.parse(a.expiresAt) > snap.ts
      && !a.reasons?.some(r => r.startsWith('[TEST')) && !trackRecord.records.some(r => r.id === a.id && r.status !== 'open'))
    .map((a) => {
      const driver = catalystPulse.getCatalystForAsset(a.asset, a.direction);
      const market = assetsWithStructure[a.asset];
      const plan = sizePlan(a, {accountSize: 1000, riskPct: 1});
      if (!plan?.allowed || !market || market.stale || avoidWarnings.some(w => w.asset === a.asset)) return null;
      return {
        id: a.id,
        asset: a.asset,
        direction: a.direction,
        strategyVersion: a.strategyVersion || 'legacy',
        grossRR: plan.grossRR,
        confidence: 'high',
        pattern: `${a.pattern} (${a.timeframe})`,
        timeframe: a.timeframe,
        htfBias: `Backtest: ${a.backtest?.winRate ?? 0}% win · +${a.backtest?.expectancyR ?? 0}R OOS`,
        confirmationRule: (a.reasons || []).join(' '),
        reason: a.reasons?.[0] || `${a.asset} confirmed ${a.timeframe} ${a.pattern}`,
        entry: a.entry,
        stop: a.stop,
        target: a.target,
        expiresAt: a.expiresAt,
        createdAt: a.createdAt,
        feeCheck: {
          safeMaxLeverage: a.suggestedMaxLeverage,
          bustPrice:
            a.direction === 'long'
              ? Number((a.entry * (1 - 1 / a.suggestedMaxLeverage)).toFixed(a.entry < 5 ? 4 : 2))
              : Number((a.entry * (1 + 1 / a.suggestedMaxLeverage)).toFixed(a.entry < 5 ? 4 : 2)),
          netRR: plan.netRR,
        },
        backtest: a.backtest,
        catalystHeadline: driver || null,
        signalsUsed: (a.contributingModules || []).map((mod, idx) => ({
          signalId: mod,
          direction: a.direction,

          reason: a.reasons?.[idx] || a.reasons?.[0] || '',
          sources: [mod],
        })),
      };
    }).filter(Boolean);
  const confirmed = v2OpenTrades.filter(a => !v2OpenTrades.some(b => a.asset === b.asset && a.direction !== b.direction));

  const conflicts = [...new Set(v2OpenTrades.filter(a => !confirmed.includes(a)).map(a => a.asset))];
  const setups = [...confirmed, ...avoidWarnings];
  const upcomingCatalysts = collectAllCatalysts({
    assets: assetsWithStructure,
    benchmarks: snap.benchmarks,
    globalSentiment: snap.globalSentiment,
    optionsFlow: liveOptions,
  });
  const liveCatalystPulse = catalystPulse.getLiveIntelligence(assetsWithStructure, liveOptions);
  const preMove = evaluatePreMoveUniverse({
    assets: assetsWithStructure,
    optionsFlow: liveOptions,
    benchmarks: snap.benchmarks,
    newsItems: liveCatalystPulse?.catalysts || [],
    nowTs: snap.ts,
  });
  const scalps = evaluateScalpUniverse({
    assets: assetsWithStructure,
    benchmarks: snap.benchmarks,
    eventGuard,
    newsItems: liveCatalystPulse?.catalysts || [],
    nowTs: snap.ts,
  });

  return {
    ts: snap.ts,
    conflicts,
    funnel: v2Engine.getFunnel(),
    preMove,
    scalps,
    fastMoney: fastMoney.getSnapshot(),
    stale: snap.stale,
    rateLimitedSources: snap.rateLimitedSources,
    cryptoProvider: snap.cryptoProvider,
    briefEngines: getBriefEngineStatus(),
    telegram: telegram.getStatus(),
    marketRadar: radar.getLatest(),
    upcomingEvents: eventGuard.getUpcomingEvents(),
    upcomingCatalysts,
    catalystPulse: liveCatalystPulse,
    stalkingSetups,
    optionsFlow: liveOptions,
    preMarketBrief: preMarketBrief.getLatest(snap),
    myTrades: myTrades.getSummary(snap.assets),
    globalSentiment: snap.globalSentiment,
    benchmarks: snap.benchmarks,
    assets: assetsWithStructure,
    opportunities,
    setups,
  };
}

app.get('/api/health', (_req, res) => {
  res.json({
    ...hub.getHealth(),
    persistence: trackRecord.storageMode,
    trackRecordTotals: trackRecord.getSummary().totals,
    briefEngines: getBriefEngineStatus(),
    telegram: telegram.getStatus(),
  });
});

app.get('/api/track-record', (_req, res) => {
  res.json({
    ...trackRecord.getSummary(),
    funnel: v2Engine.getFunnel(),
  });
});

app.get('/api/trends', (_req, res) => {
  res.json(trendsEngine.getSummary());
});

app.get('/api/catalysts', (_req, res) => {
  const snap = hub.getSnapshot();
  const liveOptions = optionsFlow.getAll();
  res.json({
    updatedAt: snap.ts,
    benchmarks: snap.benchmarks,
    optionsFlow: liveOptions,
    catalysts: collectAllCatalysts({
      assets: snap.assets,
      benchmarks: snap.benchmarks,
      globalSentiment: snap.globalSentiment,
      optionsFlow: liveOptions,
    }),
  });
});

app.get('/api/patterns', (_req, res) => {
  const snap = hub.getSnapshot();
  const patterns = {};
  for (const [sym, data] of Object.entries(snap.assets)) {
    patterns[sym] = analyzeChartStructure(data);
  }
  res.json({ updatedAt: snap.ts, patterns });
});

app.get('/api/catalyst-pulse', (_req, res) => {
  const snap = hub.getSnapshot();
  res.json(catalystPulse.getLiveIntelligence(snap.assets, optionsFlow.getAll()));
});

app.get('/api/pre-move', (_req, res) => {
  const payload = buildFullPayload(100);
  res.json(payload.preMove || { setups: [], overnightEquities: [], rows: [] });
});

app.get('/api/scalps', (_req, res) => {
  const payload = buildFullPayload(100);
  res.json(payload.scalps || { setups: [], rows: [] });
});

app.get('/api/fast-money', (_req, res) => {
  res.json(fastMoney.getSnapshot());
});

app.get('/api/v2/status', (_req, res) => {
  res.json(v2Engine.getStatus());
});

app.post('/api/v2/scan', async (_req, res) => {
  try {
    await v2Engine.runScan();
    res.json({ ok: true, status: v2Engine.getStatus() });
  } catch (err) {
    res.status(502).json({ ok: false, error: sanitizeError(err) });
  }
});

app.post('/api/v2/config', async (req, res) => {
  try {
    const { riskPct, muted } = req.body || {};
    if (riskPct != null) {
      await v2Engine.bot.handleCommand(`/risk ${Number(riskPct)}`, v2Engine.enabledConfig.enabled.length);
    }
    if (typeof muted === 'boolean') {
      await v2Engine.bot.handleCommand(muted ? '/mute 4h' : '/mute off', v2Engine.enabledConfig.enabled.length);
    }
    res.json({ ok: true, status: v2Engine.getStatus() });
  } catch (err) {
    res.status(400).json({ ok: false, error: sanitizeError(err) });
  }
});

app.post('/api/v2/test-alerts', async (_req, res) => {
  try {
    const out = await v2Engine.sendTestAlerts();
    res.json({ ok: true, ...out, status: v2Engine.getStatus() });
  } catch (err) {
    res.status(502).json({ ok: false, error: sanitizeError(err) });
  }
});

app.get('/api/premarket-brief', (_req, res) => {
  res.json(preMarketBrief.getLatest(hub.getSnapshot()) || { items: [] });
});

app.post('/api/premarket-brief/send', async (_req, res) => {
  try {
    const brief = preMarketBrief.getLatest(hub.getSnapshot());
    if (!telegram.isConfigured()) {
      return res.status(400).json({ ok: false, error: 'Telegram is not configured.' });
    }
    await telegram.sendPreMarketBrief(brief);
    res.json({ ok: true, brief });
  } catch (err) {
    res.status(502).json({ ok: false, error: sanitizeError(err) });
  }
});

app.get('/api/my-trades', (_req, res) => {
  res.json(myTrades.getSummary(hub.getSnapshot().assets));
});

app.post('/api/my-trades', async (req, res) => {
  try {
    const trade = await myTrades.addTrade(req.body || {});
    res.status(201).json({ ok: true, trade, summary: myTrades.getSummary(hub.getSnapshot().assets) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/my-trades/:id/close', async (req, res) => {
  const snap = hub.getSnapshot();
  const existing = myTrades.trades.find((t) => t.id === req.params.id);
  const livePx = existing ? snap.assets?.[existing.asset]?.price : null;
  const closed = await myTrades.closeTrade(req.params.id, req.body?.exitPrice ?? livePx);
  if (!closed) return res.status(404).json({ ok: false, error: 'Trade not found' });
  res.json({ ok: true, trade: closed, summary: myTrades.getSummary(snap.assets) });
});

app.delete('/api/my-trades/:id', async (req, res) => {
  const ok = await myTrades.deleteTrade(req.params.id);
  res.json({ ok, summary: myTrades.getSummary(hub.getSnapshot().assets) });
});

app.post('/api/market-radar', async (_req, res) => {
  try {
    const out = await radar.runScan(
      () => buildFullPayload(100),
      (moves, regime) => telegram.sendRadarAlerts(moves, regime),
      true
    );
    res.json(out);
  } catch (err) {
    const safeMsg = logStepFailure('MarketRadar', 'POST /api/market-radar', err);
    res.status(502).json({ configured: true, error: safeMsg });
  }
});

app.post('/api/telegram/test', async (_req, res) => {
  try {
    if (!telegram.isConfigured()) {
      return res.status(400).json({
        ok: false,
        error: 'Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in environment variables.',
      });
    }
    await telegram.sendTestMessage();
    res.json({ ok: true });
  } catch (err) {
    res.status(502).json({ ok: false, error: sanitizeError(err) });
  }
});

app.get('/api/snapshot', (req, res) => {
  const wager = Math.max(1, Number(req.query.wager) || 100);
  res.json(buildFullPayload(wager));
});

app.get('/api/setups', (_req, res) => {
  const payload = buildFullPayload(100);
  res.json({
    updatedAt: payload.ts,
    setups: payload.setups,
  });
});

app.get('/api/signals/catalog', (_req, res) => {
  res.json({ signals: getSignalCatalog() });
});

app.post('/api/calculate', (req, res) => {
  const { entryPrice, direction, wagerUsd, leverage, stopMovePct, targetMovePct } = req.body;
  if (!entryPrice || !wagerUsd || !leverage) {
    return res.status(400).json({ error: 'Missing required parameters' });
  }
  const result = calculatePosition({
    entryPrice: Number(entryPrice),
    direction: direction === 'DOWN' ? 'DOWN' : 'UP',
    wagerUsd: Number(wagerUsd),
    leverage: Number(leverage),
    stopMovePct: Number(stopMovePct || 1),
    targetMovePct: Number(targetMovePct || 2),
  });
  res.json(result);
});

app.post('/api/desk-brief', async (req, res) => {
  try {
    const {
      symbol = 'BTC',
      wagerUsd = 100,
      leverage = null,
      engine = 'auto',
      forceRefresh = false,
    } = req.body || {};

    const snap = hub.getSnapshot();
    const asset = snap.assets[symbol];
    if (!asset || !asset.price) {
      return res.status(404).json({ error: `Live data for ${symbol} is not ready yet.` });
    }

    const opp = evaluateAssetOpportunity(
      asset,
      snap.globalSentiment,
      Number(wagerUsd) || 100,
      snap.benchmarks,
      snap.assets
    );
    let setup = opp.setup;
    if (leverage && setup) {
      setup = calculatePosition({
        entryPrice: asset.price,
        direction: opp.direction === 'STAND_ASIDE' ? opp.previewDirection : opp.direction,
        wagerUsd: Number(wagerUsd) || 100,
        leverage: Number(leverage),
        stopMovePct: setup.stopMovePct,
        targetMovePct: setup.targetMovePct,
      });
    }

    const brief = await generateDeskBrief({
      asset,
      opportunity: opp,
      setup,
      globalSentiment: snap.globalSentiment,
      engine,
      forceRefresh: Boolean(forceRefresh),
    });

    res.json(brief);
  } catch (err) {
    const safeMsg = logStepFailure('DeskBrief', 'POST /api/desk-brief', err);
    res.status(502).json({
      configured: true,
      error: safeMsg,
    });
  }
});

if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return next();
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

// Share serialized frames between subscribers. Reuse a frame for at most one second.
let frame = null;
let frameAt = 0;
function getFrame() {
  const now = Date.now();
  if (!frame || now - frameAt >= 1000) {
    frame = JSON.stringify(buildFullPayload(100));
    frameAt = now;
  }
  return frame;
}

wss.on('connection', (ws) => {
  ws.send(getFrame());
});

setInterval(() => {
  if (wss.clients.size > 0) {
    const serialized = getFrame();
    for (const client of wss.clients) {
      if (client.readyState === 1 && client.bufferedAmount < 1048576) {
        client.send(serialized);
      }
    }
  }
}, 1500);

// 24/7 server-side Telegram monitor, Track Record & Personal Trade evaluator
setInterval(() => {
  const payload = buildFullPayload(100);
  // The strategy bot owns entry and outcome notifications.
  // Also log high-conviction Pre-Move setups (tagged pre-move-v1) for forward outcome tracking
  const preMoveTracked = (payload.preMove?.setups || []).map((pm) => ({
    ...pm,
    strategyVersion: 'pre-move-v1',
    pattern: pm.stealthPreNews ? 'Stealth Pre-Move' : pm.mode === 'OVERNIGHT_PERP' ? 'Overnight Perp Lean' : 'Pre-Move Coil',
  }));
  const scalpTracked = (payload.scalps?.setups || []).map((sc) => ({
    ...sc,
    strategyVersion: 'scalp-v1',
    confidence: sc.netRR >= 2.2 ? 'high' : 'medium',
  }));
  trackRecord
    .ingestSetups([...payload.setups, ...preMoveTracked, ...scalpTracked], payload.assets, payload.opportunities)
    .then(() => trackRecord.evaluateOpenSetups(payload.assets))
    .catch((err) => logStepFailure('TrackRecord', 'scheduled evaluation', err));
  myTrades
    .evaluate(payload.assets, payload.setups, (alert) => telegram.sendMyTradeAlert(alert))
    .catch((err) => logStepFailure('PersonalTradeTracker', 'scheduled evaluation', err));
}, 15000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[Moon Trade Desk] Server listening on port ${PORT}`);
});

trackRecord.init().catch((err) => {
  logStepFailure('TrackRecord', 'init', err);
});

myTrades.init().catch((err) => {
  logStepFailure('PersonalTradeTracker', 'init', err);
});

eventGuard.start();
optionsFlow.start();
catalystPulse.start();
fastMoney.start().catch((err) => logStepFailure('FastMoney', 'start', err));
v2Engine.start().catch((err) => logStepFailure('FourModuleOrchestrator', 'start', err));

hub.start().catch((err) => {
  console.error('[FeedHub] Startup error:', err.message);
});

radar.start(
  () => buildFullPayload(100),
  (moves, regime) => telegram.sendRadarAlerts(moves, regime)
);

preMarketBrief.start(
  () => hub.getSnapshot(),
  (brief) => telegram.sendPreMarketBrief(brief)
);

trendsEngine.start(() => hub.getSnapshot());
