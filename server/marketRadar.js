import { getBriefEngineStatus } from './deskBrief.js';
import { logStepFailure } from './safeError.js';

const SCAN_INTERVAL_MS = 10 * 60 * 1000;
const MANUAL_COOLDOWN_MS = 45 * 1000;

function buildRadarPrompt(assets, opportunities, globalSentiment) {
  const tickers = Object.entries(assets).map(([sym, a]) => {
    const opp = opportunities[sym] || {};
    const ind = opp.indicators || {};
    const hl = a.hyperliquid || {};
    return {
      symbol: sym,
      marketState: a.marketState,
      price: a.price,
      changePct: a.changePct,
      htf1hTrend: ind.htfTrend,
      rsAlpha1h: `${ind.rsAlpha1h}% vs ${ind.rsBenchmark}`,
      oiPriceRegime: ind.oiRegimeLabel,
      fundingSqueeze: ind.fundingSqueeze,
      orbState: ind.orbState,
      overnightGapPct: ind.overnightGapPct,
      overnightGapType: ind.overnightGapType,
      vwapDiffPct: ind.vwapDiffPct,
      rsi14: ind.rsi,
      rvol: ind.barRvol,
      perpOiUsd: hl.oiUsd,
      oiDelta1hUsd: hl.oiDelta1hUsd,
      oiDelta4hUsd: hl.oiDelta4hUsd,
      sharpLongUsd: hl.sharpLongUsd,
      sharpShortUsd: hl.sharpShortUsd,
      sharpLeanPct: hl.sharpLeanPct,
      sharpNetDelta4hUsd: hl.sharpNetDelta4hUsd,
      fundingAnnPct: hl.fundingAnnPct,
      basisPct: hl.basisPct,
      obImbalancePct: ind.obImbalance,
      whaleBuy15mUsd: ind.whaleBuyUsd,
      whaleSell15mUsd: ind.whaleSellUsd,
      integrityFlags: ind.integrityFlags,
      gatesPassed: (opp.filterGates || []).filter((g) => g.pass).length,
      totalGates: (opp.filterGates || []).length,
      alertEligible: opp.alertEligible,
      topHeadlines: (a.news || []).slice(0, 2).map((n) => n.title),
    };
  });

  return `You are a head quant desk strategist scanning 5 markets simultaneously (NVDA, TSLA, SOL, BTC, XAU/USD) for Moon.com traders.
Your job is to spot REAL emerging moves early — especially sharp Hyperliquid positioning shifts, perp OI build-ups, macro catalysts, or clean 1h+5m breakouts — while ruthlessly calling out chop, wash volume, spoof walls, or fee-drag traps.

Return ONLY valid JSON matching this exact schema:
{
  "marketRegime": "Risk-On" | "Risk-Off" | "Choppy" | "Divergent",
  "summary": "2 concise sentences explaining where real institutional positioning and momentum are actually concentrating right now",
  "standoutMoves": [
    {
      "symbol": "BTC" | "SOL" | "NVDA" | "TSLA" | "XAU/USD",
      "bias": "LONG" | "SHORT" | "WATCH",
      "urgency": "HIGH" | "MEDIUM" | "LOW",
      "trigger": "1 crisp sentence citing concrete numbers (sharp lean, OI delta, RVOL, or catalyst)",
      "keyLevel": "Specific entry/breakout or invalidation price level to watch"
    }
  ],
  "trapsToAvoid": ["1 to 3 concrete traps right now (chop, spoof, overextended RSI, off-hours oracle)"]
}

Rules:
- Only mark urgency "HIGH" when multiple real signals align (e.g. sharp positioning + OI expansion + trend or major catalyst). If markets are quiet/choppy, return 0-1 LOW/MEDIUM watch items and say so honestly.
- Never recommend trading NVDA or TSLA off-hours on Moon.com; if sharps are heavily leaning after-hours, mark bias "WATCH" with urgency "HIGH" or "MEDIUM" for the 9:30 AM ET open.

LIVE 5-MARKET SNAPSHOT (Crypto Fear & Greed: ${globalSentiment?.fearGreedValue ?? 'N/A'}):
${JSON.stringify(tickers, null, 2)}`;
}

async function callPrimary(prompt) {
  const apiKey = process.env.PRIMARY_BRIEF_API_KEY;
  const endpoint = process.env.PRIMARY_BRIEF_ENDPOINT;
  const model = process.env.PRIMARY_BRIEF_MODEL;
  if (!apiKey || !endpoint || !model) throw new Error('Primary engine not configured');

  const url = `${endpoint.replace(/\/$/, '')}/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.25, responseMimeType: 'application/json' },
    }),
  });
  if (!res.ok) throw new Error(`Primary HTTP ${res.status}`);
  const data = await res.json();
  const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!raw) throw new Error('Empty primary response');
  return { engine: 'primary', radar: JSON.parse(raw) };
}

async function callSecondary(prompt) {
  const apiKey = process.env.SECONDARY_BRIEF_API_KEY;
  const endpoint = process.env.SECONDARY_BRIEF_ENDPOINT;
  const model = process.env.SECONDARY_BRIEF_MODEL;
  if (!apiKey || !endpoint || !model) throw new Error('Secondary engine not configured');

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      temperature: 0.25,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: 'Respond strictly with valid JSON matching the schema.' },
        { role: 'user', content: prompt },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Secondary HTTP ${res.status}`);
  const data = await res.json();
  const raw = data?.choices?.[0]?.message?.content;
  if (!raw) throw new Error('Empty secondary response');
  return { engine: 'secondary', radar: JSON.parse(raw) };
}

export class MarketRadar {
  constructor(store = null) {
    this.store = store;
    this.latest = null;
    this.lastRunTs = 0;
    this.running = false;
    this.intervalId = null;
  }

  async start(getPayloadFn, onHighUrgencyFn) {
    if (this.store) {
      const saved = await this.store.load('market_radar_latest');
      if (saved && saved.radar) {
        this.latest = saved;
        this.lastRunTs = saved.scannedAt || 0;
      }
    }

    setTimeout(() => {
      this.runScan(getPayloadFn, onHighUrgencyFn, false).catch((err) =>
        logStepFailure('MarketRadar', 'initial scan', err)
      );
    }, 35000);

    this.intervalId = setInterval(() => {
      this.runScan(getPayloadFn, onHighUrgencyFn, false).catch((err) =>
        logStepFailure('MarketRadar', 'scheduled scan', err)
      );
    }, SCAN_INTERVAL_MS);
  }

  stop() {
    if (this.intervalId) clearInterval(this.intervalId);
  }

  async runScan(getPayloadFn, onHighUrgencyFn, isManual = false) {
    const status = getBriefEngineStatus();
    if (!status.primary && !status.secondary) {
      return { configured: false, latest: null };
    }
    const now = Date.now();
    if (this.running) return { configured: true, latest: this.latest, busy: true };
    if (isManual && now - this.lastRunTs < MANUAL_COOLDOWN_MS && this.latest) {
      return { configured: true, latest: this.latest, cached: true };
    }

    const payload = getPayloadFn();
    const readyCount = Object.values(payload.assets || {}).filter((a) => a.price).length;
    if (readyCount < 2) return { configured: true, latest: this.latest };

    this.running = true;
    try {
      const prompt = buildRadarPrompt(
        payload.assets,
        payload.opportunities,
        payload.globalSentiment
      );
      let result;
      if (status.primary) {
        try {
          result = await callPrimary(prompt);
        } catch (err) {
          if (status.secondary) {
            result = await callSecondary(prompt);
          } else {
            throw err;
          }
        }
      } else {
        result = await callSecondary(prompt);
      }

      this.latest = {
        ...result,
        scannedAt: Date.now(),
      };
      this.lastRunTs = Date.now();
      if (this.store) {
        await this.store.save('market_radar_latest', this.latest);
      }

      // Forward HIGH urgency standout moves to Telegram watcher if callback supplied
      if (onHighUrgencyFn && Array.isArray(result.radar?.standoutMoves)) {
        const urgent = result.radar.standoutMoves.filter((m) => m.urgency === 'HIGH');
        if (urgent.length > 0) {
          onHighUrgencyFn(urgent, result.radar.marketRegime);
        }
      }

      return { configured: true, latest: this.latest };
    } finally {
      this.running = false;
    }
  }

  getLatest() {
    return this.latest;
  }
}
