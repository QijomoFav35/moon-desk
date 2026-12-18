import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MODEL_FILE = path.resolve(__dirname, '../models/stock_trees.json');

let MODEL_CACHE = null;
function loadModel() {
  if (MODEL_CACHE) return MODEL_CACHE;
  if (!fs.existsSync(MODEL_FILE)) return null;
  MODEL_CACHE = JSON.parse(fs.readFileSync(MODEL_FILE, 'utf8'));
  return MODEL_CACHE;
}

function evalTree(node, feats) {
  let cur = node;
  while (Array.isArray(cur)) {
    const val = feats[cur[0]];
    cur = val <= cur[1] ? cur[2] : cur[3];
  }
  return cur;
}

function predictProb(trees, feats) {
  let raw = 0;
  for (let i = 0; i < trees.length; i++) {
    raw += evalTree(trees[i], feats);
  }
  return 1 / (1 + Math.exp(-raw));
}

function calcEmaSeries(vals, span) {
  const k = 2 / (span + 1);
  const out = [vals[0]];
  for (let i = 1; i < vals.length; i++) {
    out.push(vals[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function calcRsi(vals, period = 14) {
  if (vals.length < period + 1) return 50;
  let g = 0;
  let l = 0;
  for (let i = vals.length - period; i < vals.length; i++) {
    const d = vals[i] - vals[i - 1];
    if (d > 0) g += d;
    else l -= d;
  }
  const ag = g / period;
  const al = l / period;
  if (al === 0) return 100;
  return 100 - 100 / (1 + ag / al);
}

function calcStd(arr) {
  if (arr.length < 2) return 0;
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  const v = arr.reduce((s, x) => s + (x - mean) ** 2, 0) / (arr.length - 1);
  return Math.sqrt(v);
}

function calcMedian(arr) {
  if (!arr.length) return 1;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[m - 1] + s[m]) / 2 : s[m];
}

function buildFeatureVector(daily, dailyBenchmarks) {
  if (!daily || daily.length < 55) return null;
  const n = daily.length;
  const closes = daily.map((d) => d.close);
  const last = daily[n - 1];
  const prev = daily[n - 2];

  const ret = (k) => (closes[n - 1 - k] > 0 ? (last.close - closes[n - 1 - k]) / closes[n - 1 - k] : 0);
  const ret1 = ret(1);
  const ret3 = ret(3);
  const ret5 = ret(5);
  const ret10 = ret(10);
  const ret20 = ret(20);

  const gapPct = prev.close > 0 ? (last.open - prev.close) / prev.close : 0;
  const range = Math.max(0, last.high - last.low);
  const rangePct = last.close > 0 ? range / last.close : 0;
  const bodyRatio = range > 0 ? Math.abs(last.close - last.open) / range : 0.5;

  // ATR 14
  let trSum = 0;
  for (let i = n - 14; i < n; i++) {
    const b = daily[i];
    const pc = daily[i - 1].close;
    trSum += Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  }
  const atrPct14 = last.close > 0 ? (trSum / 14) / last.close : 0.02;

  const dailyRets = [];
  for (let i = n - 21; i < n; i++) {
    dailyRets.push((closes[i] - closes[i - 1]) / closes[i - 1]);
  }
  const std5 = calcStd(dailyRets.slice(-5));
  const std20 = calcStd(dailyRets.slice(-20));
  const volRatio = std20 > 0 ? std5 / std20 : 1;

  const vols20 = daily.slice(-20).map((d) => d.volume).filter((v) => v > 0);
  const medVol = calcMedian(vols20);
  const rvol20 = medVol > 0 && last.volume > 0 ? last.volume / medVol : 1;

  const ema9 = calcEmaSeries(closes, 9).at(-1);
  const ema21 = calcEmaSeries(closes, 21).at(-1);
  const ema50 = calcEmaSeries(closes, 50).at(-1);
  const distEma9 = (last.close - ema9) / ema9;
  const distEma21 = (last.close - ema21) / ema21;
  const distEma50 = (last.close - ema50) / ema50;
  const emaSpread = (ema9 - ema21) / ema21;
  const rsi14 = calcRsi(closes, 14);

  // Macro benchmark features (QQQ, SPY, VIX)
  const qqqC = (dailyBenchmarks?.QQQ || []).map((d) => d.close);
  const qRet = (k) =>
    qqqC.length > k && qqqC[qqqC.length - 1 - k] > 0
      ? (qqqC.at(-1) - qqqC[qqqC.length - 1 - k]) / qqqC[qqqC.length - 1 - k]
      : 0;
  const rsQqq1 = ret1 - qRet(1);
  const rsQqq5 = ret5 - qRet(5);
  const rsQqq20 = ret20 - qRet(20);

  const spyC = (dailyBenchmarks?.SPY || []).map((d) => d.close);
  const spyRet5 =
    spyC.length > 5 && spyC[spyC.length - 6] > 0
      ? (spyC.at(-1) - spyC[spyC.length - 6]) / spyC[spyC.length - 6]
      : 0;
  const rsSpy5 = ret5 - spyRet5;
  const spyEma50 = spyC.length >= 50 ? calcEmaSeries(spyC, 50).at(-1) : spyC.at(-1) || 1;
  const spyDistEma50 = spyC.length ? (spyC.at(-1) - spyEma50) / spyEma50 : 0;
  const spyRsi14 = spyC.length >= 15 ? calcRsi(spyC, 14) : 50;

  const vixC = (dailyBenchmarks?.VIX || []).map((d) => d.close);
  const vixLevel = vixC.length ? vixC.at(-1) : 18;
  const vixChg5 =
    vixC.length > 5 && vixC[vixC.length - 6] > 0
      ? (vixLevel - vixC[vixC.length - 6]) / vixC[vixC.length - 6]
      : 0;

  const dow = new Date(last.ts).getUTCDay();
  const pyDow = dow === 0 ? 6 : dow - 1; // pandas dayofweek (Mon=0..Sun=6)

  return {
    vector: [
      ret1, ret3, ret5, ret10, ret20,
      gapPct, rangePct, bodyRatio,
      rsQqq1, rsQqq5, rsQqq20, rsSpy5,
      atrPct14, volRatio, rvol20,
      distEma9, distEma21, distEma50, emaSpread, rsi14,
      vixLevel, vixChg5, spyDistEma50, spyRsi14, pyDow,
    ],
    inBullRegime: spyDistEma50 > 0 && vixLevel < 22,
  };
}

export const stockModelSignal = {
  id: 'stock_model',
  name: 'Historical Stock Pattern Model',
  description: 'Runs our trained 50-stock decision-tree models on daily volatility, relative strength, and SPY/VIX regime.',
  updateInterval: 'Every 30 minutes (daily bars)',
  sources: ['50-Stock Walk-Forward Tree Model (Native JS)', 'Yahoo Finance Daily Bars (QQQ, SPY, VIX)'],

  evaluate({ asset, dailyBenchmarks }) {
    if (asset?.assetClass !== 'Stock') return null;
    const model = loadModel();
    if (!model) return null;

    const built = buildFeatureVector(asset.dailyCandles, dailyBenchmarks);
    if (!built) return null;

    const pLong = built.inBullRegime ? predictProb(model.long.trees, built.vector) : 0;
    const pShort = predictProb(model.short.trees, built.vector);
    const now = Date.now();

    if (pLong >= pShort && pLong >= 0.5) {
      const score = Math.min(95, Math.round(pLong * 100));
      return {
        asset: asset.symbol,
        signalId: this.id,
        direction: 'long',
        score,
        reason: `Historical pattern model sees a ${score}% chance of ${asset.symbol} hitting its upside target in a healthy market regime.`,
        sources: this.sources,
        timestamp: now,
        meta: { longProb: score, shortProb: Math.round(pShort * 100), inBullRegime: built.inBullRegime },
      };
    }

    if (pShort > pLong && pShort >= 0.5) {
      const score = Math.min(95, Math.round(pShort * 100));
      return {
        asset: asset.symbol,
        signalId: this.id,
        direction: 'short',
        score,
        reason: `Historical pattern model sees a ${score}% chance of ${asset.symbol} breaking lower under elevated market stress.`,
        sources: this.sources,
        timestamp: now,
        meta: { longProb: Math.round(pLong * 100), shortProb: score, inBullRegime: built.inBullRegime },
      };
    }

    return null;
  },
};
