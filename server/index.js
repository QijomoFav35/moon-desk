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
  const setups = buildAllSetups(snap.assets, snap.benchmarks, snap.dailyBenchmarks);
  return {
    ts: snap.ts,
    stale: snap.stale,
    rateLimitedSources: snap.rateLimitedSources,
    cryptoProvider: snap.cryptoProvider,
    briefEngines: getBriefEngineStatus(),
    telegram: telegram.getStatus(),
    marketRadar: radar.getLatest(),
    globalSentiment: snap.globalSentiment,
    benchmarks: snap.benchmarks,
    assets: snap.assets,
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
  res.json(trackRecord.getSummary());
});

app.get('/api/trends', (_req, res) => {
  res.json(trendsEngine.getSummary());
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

wss.on('connection', (ws) => {
  ws.send(JSON.stringify(buildFullPayload(100)));
});

setInterval(() => {
  const payload = buildFullPayload(100);
  if (wss.clients.size > 0) {
    const serialized = JSON.stringify(payload);
    for (const client of wss.clients) {
      if (client.readyState === 1) {
        client.send(serialized);
      }
    }
  }
}, 1500);

// 24/7 server-side Telegram monitor & Track Record evaluator (reuses common Phase 1 setups)
setInterval(() => {
  const payload = buildFullPayload(100);
  telegram.evaluateSetups(payload.setups, payload.assets);
  trackRecord
    .ingestSetups(payload.setups)
    .then(() => trackRecord.evaluateOpenSetups(payload.assets))
    .catch((err) => logStepFailure('TrackRecord', 'scheduled evaluation', err));
}, 15000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[Moon Trade Desk] Server listening on port ${PORT}`);
});

trackRecord.init().catch((err) => {
  logStepFailure('TrackRecord', 'init', err);
});

hub.start().catch((err) => {
  console.error('[FeedHub] Startup error:', err.message);
});

radar.start(
  () => buildFullPayload(100),
  (moves, regime) => telegram.sendRadarAlerts(moves, regime)
);

trendsEngine.start(() => hub.getSnapshot());
