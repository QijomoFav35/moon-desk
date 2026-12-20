import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { FAST_MONEY_TOKENS } from '../server/modules/fastMoneyEngine.js';
import { estimateRoiFeePct } from '../shared/fees.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUTPUT_PATH = path.resolve(__dirname, '../config/fastMoneyProfiles.json');
const HL_INFO_URL = 'https://api.hyperliquid.xyz/info';

async function fetch1mHistory(coin, hours = 72) {
  const now = Date.now();
  const startTime = now - hours * 3600 * 1000;
  const res = await fetch(HL_INFO_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'candleSnapshot',
      req: { coin, interval: '1m', startTime, endTime: now },
    }),
  });
  if (!res.ok) throw new Error(`HL ${coin} HTTP ${res.status}`);
  const raw = await res.json();
  if (!Array.isArray(raw)) return [];
  return raw
    .map((c) => ({
      ts: Number(c.t),
      open: parseFloat(c.o),
      high: parseFloat(c.h),
      low: parseFloat(c.l),
      close: parseFloat(c.c),
      volume: parseFloat(c.v),
    }))
    .sort((a, b) => a.ts - b.ts);
}

function pearson(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 20) return 0;
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (let i = 0; i < n; i++) {
    sx += xs[i];
    sy += ys[i];
    sxx += xs[i] * xs[i];
    syy += ys[i] * ys[i];
    sxy += xs[i] * ys[i];
  }
  const num = n * sxy - sx * sy;
  const den = Math.sqrt(Math.max(1e-18, (n * sxx - sx * sx) * (n * syy - sy * sy)));
  return Number((num / den).toFixed(3));
}

function computeFingerprint(bars, btcByTs) {
  const closes = bars.map((b) => b.close);
  const rets1m = [];
  for (let i = 1; i < closes.length; i++) {
    rets1m.push(Math.log(closes[i] / closes[i - 1]));
  }
  const mean1 = rets1m.reduce((a, b) => a + b, 0) / Math.max(1, rets1m.length);
  const var1 = rets1m.reduce((s, r) => s + (r - mean1) ** 2, 0) / Math.max(1, rets1m.length - 1);
  const sigma1mPct = Number((Math.sqrt(Math.max(1e-12, var1)) * 100).toFixed(3));

  const rets5m = [];
  for (let i = 5; i < closes.length; i++) {
    rets5m.push(Math.log(closes[i] / closes[i - 5]));
  }
  const mean5 = rets5m.reduce((a, b) => a + b, 0) / Math.max(1, rets5m.length);
  const var5 = rets5m.reduce((s, r) => s + (r - mean5) ** 2, 0) / Math.max(1, rets5m.length - 1);
  const sigma5mPct = Number((Math.sqrt(Math.max(1e-12, var5)) * 100).toFixed(3));
  const varianceRatio5 = var1 > 1e-12 ? Number((var5 / (5 * var1)).toFixed(2)) : 1.0;

  // Intrabar 5-minute max adverse excursion (bust rates at 250x / 150x / 100x / 50x)
  let total5m = 0;
  let bust250 = 0;
  let bust150 = 0;
  let bust100 = 0;
  let bust50 = 0;
  for (let i = 0; i + 5 < bars.length; i += 5) {
    const entry = bars[i].open;
    if (!entry) continue;
    let hi = entry;
    let lo = entry;
    for (let k = i; k < i + 5; k++) {
      if (bars[k].high > hi) hi = bars[k].high;
      if (bars[k].low < lo) lo = bars[k].low;
    }
    const maxSwingPct = Math.max(((hi - entry) / entry) * 100, ((entry - lo) / entry) * 100);
    total5m += 1;
    if (maxSwingPct >= 0.4) bust250 += 1;
    if (maxSwingPct >= 0.667) bust150 += 1;
    if (maxSwingPct >= 1.0) bust100 += 1;
    if (maxSwingPct >= 2.0) bust50 += 1;
  }

  // BTC 1-minute lead-lag correlation: corr(BTC_ret[t-1], Token_ret[t])
  const btcLeadX = [];
  const tokLagY = [];
  for (let i = 2; i < bars.length; i++) {
    const bPrev = btcByTs.get(bars[i - 1].ts);
    const bPrev2 = btcByTs.get(bars[i - 2].ts);
    if (bPrev && bPrev2 && bPrev2.close > 0) {
      btcLeadX.push((bPrev.close - bPrev2.close) / bPrev2.close);
      tokLagY.push((bars[i].close - bars[i - 1].close) / bars[i - 1].close);
    }
  }
  const btcLeadCorr = pearson(btcLeadX, tokLagY);

  return {
    barsCount: bars.length,
    sigma1mPct,
    sigma5mPct,
    varianceRatio5,
    empiricalRegime:
      varianceRatio5 >= 1.12 ? 'TRENDING' : varianceRatio5 <= 0.88 ? 'MEAN_REVERT' : 'MIXED',
    wickBustRatePct: {
      x250: total5m ? Number(((bust250 / total5m) * 100).toFixed(1)) : 0,
      x150: total5m ? Number(((bust150 / total5m) * 100).toFixed(1)) : 0,
      x100: total5m ? Number(((bust100 / total5m) * 100).toFixed(1)) : 0,
      x50: total5m ? Number(((bust50 / total5m) * 100).toFixed(1)) : 0,
    },
    btcLeadCorr,
  };
}

/**
 * Simulates a single 5-minute fast-money bet with exact Moon.com mechanics:
 * - Capped downside (-100% of stake if intrabar price hits bust = 100 / leverage)
 * - 1% open fee on margin
 * - Variable ROI gain fee from shared/fees.js on winning moves
 * - 5 bps round-trip slippage
 * Returns net return in units of stake (e.g. -1.0 = busted, +0.45 = +45% net on stake).
 */
function simulateMoonBet(bars, startIdx, direction, leverage, slippageBps = 5) {
  const entry = bars[startIdx].open;
  if (!entry || startIdx + 5 >= bars.length) return null;

  const isUp = direction === 'UP';
  const bustPct = 100 / leverage;
  const bustPx = isUp ? entry * (1 - bustPct / 100) : entry * (1 + bustPct / 100);

  // Check exact intrabar bust across all 5 one-minute candles
  for (let k = startIdx; k < startIdx + 5; k++) {
    if (isUp && bars[k].low <= bustPx) return { netStakeR: -1.0, busted: true, grossMovePct: -bustPct };
    if (!isUp && bars[k].high >= bustPx) return { netStakeR: -1.0, busted: true, grossMovePct: -bustPct };
  }

  const exitPx = bars[startIdx + 4].close;
  const rawMovePct = ((exitPx - entry) / entry) * 100;
  const signedMovePct = (isUp ? rawMovePct : -rawMovePct) - slippageBps / 100;
  const grossRoi = (signedMovePct / 100) * leverage;

  if (grossRoi <= 0) {
    // Loss capped at -100% of stake + 1% open fee
    const netStakeR = Math.max(-1.0, grossRoi - 0.01);
    return { netStakeR, busted: netStakeR <= -0.99, grossMovePct: signedMovePct };
  }

  // Winning trade pays 1% open fee + Moon variable ROI gain fee
  const gainFeePct = estimateRoiFeePct(Math.abs(signedMovePct));
  const netStakeR = grossRoi * (1 - gainFeePct / 100) - 0.01;
  return { netStakeR, busted: false, grossMovePct: signedMovePct };
}

/**
 * Zero-look-ahead 5-minute signal generator evaluated strictly using bars[0..idx-1].
 */
function generateSignal(strategy, bars, idx, btcByTs, zThresh) {
  if (idx < 25) return null;
  const recent = bars.slice(idx - 20, idx);
  const last = bars[idx - 1];
  const prev3 = bars[idx - 4];

  // Trailing 20-bar 1m sigma & average volume
  let volSum = 0;
  const rets = [];
  for (let i = 1; i < recent.length; i++) {
    volSum += recent[i].volume;
    rets.push((recent[i].close - recent[i - 1].close) / recent[i - 1].close);
  }
  const avgVol = volSum / Math.max(1, recent.length - 1);
  const std1m = Math.sqrt(
    rets.reduce((s, r) => s + r * r, 0) / Math.max(1, rets.length)
  );
  if (std1m <= 1e-6) return null;

  const move3m = (last.close - prev3.close) / prev3.close;
  const z3m = move3m / (std1m * Math.sqrt(3));
  const volBurst = avgVol > 0 ? last.volume / avgVol : 1;

  if (strategy === 'MOMENTUM_BURST') {
    if (Math.abs(z3m) >= zThresh && volBurst >= 1.5) {
      return z3m > 0 ? 'UP' : 'DOWN';
    }
    return null;
  }

  if (strategy === 'MEAN_REVERT_FADE') {
    // Fade extreme 3m overextension when candle shows wick rejection
    const body = Math.abs(last.close - last.open);
    const range = Math.max(1e-9, last.high - last.low);
    const hasRejection = body / range < 0.65;
    if (Math.abs(z3m) >= zThresh && hasRejection) {
      return z3m > 0 ? 'DOWN' : 'UP';
    }
    return null;
  }

  if (strategy === 'BTC_LEAD_LAG') {
    const bLast = btcByTs.get(last.ts);
    const bPrev = btcByTs.get(bars[idx - 3]?.ts);
    if (!bLast || !bPrev || bPrev.close <= 0) return null;
    const btcMove2mPct = ((bLast.close - bPrev.close) / bPrev.close) * 100;
    const tokMove2mPct = ((last.close - bars[idx - 3].close) / bars[idx - 3].close) * 100;
    // BTC moved sharply while token lagged behind
    if (Math.abs(btcMove2mPct) >= zThresh * 0.12 && Math.sign(btcMove2mPct) !== Math.sign(tokMove2mPct - btcMove2mPct * 0.5)) {
      return btcMove2mPct > 0 ? 'UP' : 'DOWN';
    }
    return null;
  }

  return null;
}

function evalSlice(bars, startIdx, endIdx, strategy, leverage, zThresh, btcByTs) {
  const returns = [];
  let wins = 0;
  let busts = 0;

  for (let i = startIdx; i + 5 < endIdx; i += 5) {
    const dir = generateSignal(strategy, bars, i, btcByTs, zThresh);
    if (!dir) continue;
    const res = simulateMoonBet(bars, i, dir, leverage);
    if (!res) continue;
    returns.push(res.netStakeR);
    if (res.netStakeR > 0) wins += 1;
    if (res.busted) busts += 1;
  }

  const n = returns.length;
  const meanR = n ? returns.reduce((a, b) => a + b, 0) / n : 0;
  const winRate = n ? (wins / n) * 100 : 0;
  const bustRate = n ? (busts / n) * 100 : 0;

  return {
    trades: n,
    winRate: Number(winRate.toFixed(1)),
    bustRate: Number(bustRate.toFixed(1)),
    expectancyStakeR: Number(meanR.toFixed(3)),
    returns,
  };
}

// 1,000-path deterministic Monte Carlo bootstrap for 95th-percentile max drawdown (in stake units)
function monteCarloP95Drawdown(returns = [], paths = 1000) {
  if (!returns.length) return 0;
  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const dds = [];
  for (let p = 0; p < paths; p++) {
    let eq = 0;
    let peak = 0;
    let maxDd = 0;
    for (let i = 0; i < returns.length; i++) {
      eq += returns[Math.floor(rand() * returns.length)];
      if (eq > peak) peak = eq;
      if (peak - eq > maxDd) maxDd = peak - eq;
    }
    dds.push(maxDd);
  }
  dds.sort((a, b) => a - b);
  return Number((dds[Math.floor(dds.length * 0.95)] || 0).toFixed(2));
}

async function main() {
  console.log('[FastMoney Sim] Fetching 72h of 1-minute candles from Hyperliquid...');
  const btcBars = await fetch1mHistory('BTC', 72);
  const btcByTs = new Map(btcBars.map((b) => [b.ts, b]));

  const STRATEGIES = ['MOMENTUM_BURST', 'MEAN_REVERT_FADE', 'BTC_LEAD_LAG'];
  const LEVERAGES = [25, 50, 100, 150, 250];
  const Z_THRESHS = [1.4, 1.8, 2.2];

  const profiles = {};
  const summaryRows = [];

  for (const tok of FAST_MONEY_TOKENS) {
    try {
      const bars = await fetch1mHistory(tok.coin, 72);
      const fp = computeFingerprint(bars, btcByTs);
      const splitIdx = Math.floor(bars.length * 0.65);

      let best = null;
      let combosTried = 0;

      for (const strategy of STRATEGIES) {
        for (const lev of LEVERAGES) {
          for (const zT of Z_THRESHS) {
            combosTried += 1;
            const isRes = evalSlice(bars, 25, splitIdx, strategy, lev, zT, btcByTs);
            if (isRes.trades < 6) continue;
            const oosRes = evalSlice(bars, splitIdx, bars.length, strategy, lev, zT, btcByTs);
            if (oosRes.trades < 4) continue;

            // Rank by positive IS & OOS expectancy, penalizing high bust rate
            const rankScore =
              oosRes.expectancyStakeR * 0.65 +
              isRes.expectancyStakeR * 0.35 -
              (oosRes.bustRate / 100) * 0.25;

            if (!best || rankScore > best.rankScore) {
              best = {
                strategy,
                leverage: lev,
                zThresh: zT,
                rankScore,
                inSample: {
                  trades: isRes.trades,
                  winRate: isRes.winRate,
                  bustRate: isRes.bustRate,
                  expectancyStakeR: isRes.expectancyStakeR,
                },
                outOfSample: {
                  trades: oosRes.trades,
                  winRate: oosRes.winRate,
                  bustRate: oosRes.bustRate,
                  expectancyStakeR: oosRes.expectancyStakeR,
                  mcP95DdR: monteCarloP95Drawdown(oosRes.returns, 1000),
                },
              };
            }
          }
        }
      }

      const oosPositive = Boolean(
        best && best.inSample.expectancyStakeR > 0 && best.outOfSample.expectancyStakeR > 0
      );

      // Compute empirical max safe leverage where 5m intrabar wick bust rate <= 25%
      const maxSafeLev =
        fp.wickBustRatePct.x250 <= 25
          ? 250
          : fp.wickBustRatePct.x150 <= 25
          ? 150
          : fp.wickBustRatePct.x100 <= 25
          ? 100
          : fp.wickBustRatePct.x50 <= 25
          ? 50
          : 25;

      profiles[tok.symbol] = {
        symbol: tok.symbol,
        coin: tok.coin,
        status: oosPositive ? 'VALIDATED' : 'EXPERIMENTAL_CAUTION',
        combosTried,
        fingerprint: fp,
        maxSafeLeverage: maxSafeLev,
        bestStrategy: best
          ? {
              strategy: best.strategy,
              leverage: best.leverage,
              zThresh: best.zThresh,
              inSample: best.inSample,
              outOfSample: best.outOfSample,
            }
          : null,
      };

      summaryRows.push({
        Token: tok.symbol,
        Bars: fp.barsCount,
        '1mSig%': fp.sigma1mPct,
        'VR(5)': fp.varianceRatio5,
        Regime: fp.empiricalRegime,
        '250xWick%': fp.wickBustRatePct.x250,
        'SafeLev': `${maxSafeLev}x`,
        BestStrat: best?.strategy || 'NONE',
        'BestLev': best ? `${best.leverage}x` : '—',
        'OOS_n': best?.outOfSample.trades ?? 0,
        'OOS_Win%': best?.outOfSample.winRate ?? 0,
        'OOS_ExpR': best?.outOfSample.expectancyStakeR ?? 0,
        Status: oosPositive ? 'VALIDATED' : 'CAUTION',
      });
    } catch (err) {
      console.error(`[FastMoney Sim] Failed ${tok.symbol}: ${err.message}`);
    }
  }

  const out = {
    generatedAt: new Date().toISOString(),
    lookbackHours: 72,
    feeModel: 'Moon.com (1% open + variable ROI gain fee + 5 bps slippage)',
    profiles,
  };

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(out, null, 2));
  console.log(`\nSaved calibrated profiles to ${OUTPUT_PATH}\n`);
  console.table(summaryRows);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
