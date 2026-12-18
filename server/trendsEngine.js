import { logStepFailure } from './safeError.js';

const BINANCE_REST = 'https://api.binance.com';
const COINBASE_REST = 'https://api.exchange.coinbase.com';
const YAHOO_CHART = 'https://query1.finance.yahoo.com/v8/finance/chart';
const REFRESH_MS = 15 * 60 * 1000;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function calcRSI(closes, idx, period = 14) {
  if (idx < period) return 50;
  let g = 0;
  let l = 0;
  for (let i = idx - period + 1; i <= idx; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) g += d;
    else l -= d;
  }
  const ag = g / period;
  const al = l / period;
  if (al === 0) return 100;
  return 100 - 100 / (1 + ag / al);
}

function fmtPct(v) {
  const n = Number(v);
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`;
}

export class TrendsEngine {
  constructor() {
    this.dailyHistory = {};
    this.hourlyHistory = {};
    this.latestTrends = [];
    this.updatedAt = null;
    this.intervalId = null;
  }

  async start(getSnapshotFn) {
    await this.refreshAll(getSnapshotFn).catch((err) =>
      logStepFailure('TrendsEngine', 'initial refresh', err)
    );
    this.intervalId = setInterval(() => {
      this.refreshAll(getSnapshotFn).catch((err) =>
        logStepFailure('TrendsEngine', 'scheduled refresh', err)
      );
    }, REFRESH_MS);
  }

  stop() {
    if (this.intervalId) clearInterval(this.intervalId);
  }

  async _fetchDailyBinance(sym, coinbaseSym) {
    try {
      const r = await fetch(`${BINANCE_REST}/api/v3/klines?symbol=${sym}&interval=1d&limit=120`);
      if (r.ok) {
        const rows = await r.json();
        return rows.map((x) => ({
          ts: x[0],
          open: +x[1],
          high: +x[2],
          low: +x[3],
          close: +x[4],
        }));
      }
    } catch {
      // fallback below
    }
    try {
      const r = await fetch(
        `${COINBASE_REST}/products/${coinbaseSym}/candles?granularity=86400`,
        { headers: { 'User-Agent': 'MoonTradeDesk/1.0' } }
      );
      if (!r.ok) return [];
      const rows = await r.json();
      return rows
        .slice(0, 120)
        .reverse()
        .map((x) => ({ ts: x[0] * 1000, low: +x[1], high: +x[2], open: +x[3], close: +x[4] }));
    } catch (err) {
      logStepFailure('TrendsEngine', `daily(${coinbaseSym})`, err);
      return [];
    }
  }

  async _fetchHourlyCrypto(sym, coinbaseSym) {
    try {
      const r = await fetch(`${BINANCE_REST}/api/v3/klines?symbol=${sym}&interval=1h&limit=500`);
      if (r.ok) {
        const rows = await r.json();
        return rows.map((x) => ({
          ts: x[0],
          open: +x[1],
          high: +x[2],
          low: +x[3],
          close: +x[4],
        }));
      }
    } catch {
      // fallback below
    }
    try {
      const r = await fetch(
        `${COINBASE_REST}/products/${coinbaseSym}/candles?granularity=3600`,
        { headers: { 'User-Agent': 'MoonTradeDesk/1.0' } }
      );
      if (!r.ok) return [];
      const rows = await r.json();
      return rows
        .slice(0, 300)
        .reverse()
        .map((x) => ({ ts: x[0] * 1000, low: +x[1], high: +x[2], open: +x[3], close: +x[4] }));
    } catch (err) {
      logStepFailure('TrendsEngine', `hourly(${coinbaseSym})`, err);
      return [];
    }
  }

  async _fetchYahoo(ticker, interval, range) {
    try {
      const url = `${YAHOO_CHART}/${encodeURIComponent(ticker)}?interval=${interval}&range=${range}`;
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!r.ok) return [];
      const j = await r.json();
      const res = j?.chart?.result?.[0];
      if (!res) return [];
      const ts = res.timestamp || [];
      const q = res.indicators?.quote?.[0] || {};
      const out = [];
      for (let i = 0; i < ts.length; i++) {
        if (q.open?.[i] != null && q.close?.[i] != null && q.high?.[i] != null && q.low?.[i] != null) {
          out.push({
            ts: ts[i] * 1000,
            open: q.open[i],
            high: q.high[i],
            low: q.low[i],
            close: q.close[i],
          });
        }
      }
      return out;
    } catch (err) {
      logStepFailure('TrendsEngine', `yahoo(${ticker},${interval})`, err);
      return [];
    }
  }

  async refreshAll(getSnapshotFn) {
    const [
      btcD, ethD, solD, xrpD, nvdaD, pltrD, amdD, metaD, tslaD, goldD, silverD,
      btcH, ethH, solH, xrpH, nvdaH, pltrH, amdH, metaH, tslaH, goldH, silverH,
    ] = await Promise.all([
      this._fetchDailyBinance('BTCUSDT', 'BTC-USD'),
      this._fetchDailyBinance('ETHUSDT', 'ETH-USD'),
      this._fetchDailyBinance('SOLUSDT', 'SOL-USD'),
      this._fetchDailyBinance('XRPUSDT', 'XRP-USD'),
      this._fetchYahoo('NVDA', '1d', '6mo'),
      this._fetchYahoo('PLTR', '1d', '6mo'),
      this._fetchYahoo('AMD', '1d', '6mo'),
      this._fetchYahoo('META', '1d', '6mo'),
      this._fetchYahoo('TSLA', '1d', '6mo'),
      this._fetchYahoo('GC=F', '1d', '6mo'),
      this._fetchYahoo('SI=F', '1d', '6mo'),
      this._fetchHourlyCrypto('BTCUSDT', 'BTC-USD'),
      this._fetchHourlyCrypto('ETHUSDT', 'ETH-USD'),
      this._fetchHourlyCrypto('SOLUSDT', 'SOL-USD'),
      this._fetchHourlyCrypto('XRPUSDT', 'XRP-USD'),
      this._fetchYahoo('NVDA', '60m', '1mo'),
      this._fetchYahoo('PLTR', '60m', '1mo'),
      this._fetchYahoo('AMD', '60m', '1mo'),
      this._fetchYahoo('META', '60m', '1mo'),
      this._fetchYahoo('TSLA', '60m', '1mo'),
      this._fetchYahoo('GC=F', '60m', '1mo'),
      this._fetchYahoo('SI=F', '60m', '1mo'),
    ]);

    this.dailyHistory = {
      BTC: btcD, ETH: ethD, SOL: solD, XRP: xrpD,
      NVDA: nvdaD, PLTR: pltrD, AMD: amdD, META: metaD, TSLA: tslaD,
      'XAU/USD': goldD, 'XAG/USD': silverD,
    };
    this.hourlyHistory = {
      BTC: btcH, ETH: ethH, SOL: solH, XRP: xrpH,
      NVDA: nvdaH, PLTR: pltrH, AMD: amdH, META: metaH, TSLA: tslaH,
      'XAU/USD': goldH, 'XAG/USD': silverH,
    };

    const snap = getSnapshotFn ? getSnapshotFn() : { assets: {} };
    this.latestTrends = this.computeTrends(snap.assets || {});
    this.updatedAt = Date.now();
  }

  computeTrends(liveAssets) {
    const trends = [];
    const todayDow = new Date().getDay();
    const todayName = WEEKDAYS[todayDow];

    for (const sym of ['BTC', 'ETH', 'SOL', 'XRP', 'NVDA', 'PLTR', 'AMD', 'META', 'TSLA', 'XAU/USD', 'XAG/USD']) {
      const daily = this.dailyHistory[sym] || [];
      const hourly = this.hourlyHistory[sym] || [];
      const live = liveAssets[sym] || {};

      // 1. Today's Weekday Tendency (last ~6mo / 120d)
      if (daily.length >= 25) {
        const sameDay = daily.filter((b) => new Date(b.ts).getDay() === todayDow);
        if (sameDay.length >= 6) {
          const upCount = sameDay.filter((b) => b.close >= b.open).length;
          const downCount = sameDay.length - upCount;
          const isUp = upCount >= downCount;
          const hits = isUp ? upCount : downCount;
          const hitRate = Math.round((hits / sameDay.length) * 100);
          const avgRet =
            sameDay.reduce((s, b) => s + ((b.close - b.open) / b.open) * 100, 0) /
            sameDay.length;

          const positiveExp = isUp ? avgRet > 0 : avgRet < 0;
          if (hitRate >= 58 && positiveExp) {
            trends.push({
              id: `${sym}-weekday-${todayDow}`,
              asset: sym,
              category: 'Day of Week',
              direction: isUp ? 'long' : 'short',
              activeNow: true,
              hitRate,
              hits,
              sampleSize: sameDay.length,
              avgMovePct: Number(avgRet.toFixed(2)),
              windowLabel: `Last ${sameDay.length} ${todayName}s`,
              headline: `${sym} has closed ${isUp ? 'green' : 'red'} on ${hitRate}% of recent ${todayName}s (${hits} of ${sameDay.length}).`,
              detail: `Average ${todayName} open-to-close move is ${fmtPct(avgRet)}.`,
            });
          }
        }
      }

      // 2. Post-Big-Day Follow-Through (after >= 2.5% move on stocks/crypto, >= 1.2% on Gold)
      if (daily.length >= 30) {
        const thresh = sym === 'XAU/USD' ? 1.2 : 2.5;
        const bigUpNext = [];
        const bigDownNext = [];
        for (let i = 0; i < daily.length - 1; i++) {
          const ret = ((daily[i].close - daily[i].open) / daily[i].open) * 100;
          const nextRet = ((daily[i + 1].close - daily[i + 1].open) / daily[i + 1].open) * 100;
          if (ret >= thresh) bigUpNext.push(nextRet);
          else if (ret <= -thresh) bigDownNext.push(nextRet);
        }

        const liveChange = live.changePct ?? 0;
        if (bigUpNext.length >= 6) {
          const contHits = bigUpNext.filter((r) => r > 0).length;
          const fadeHits = bigUpNext.length - contHits;
          const isCont = contHits >= fadeHits;
          const hits = isCont ? contHits : fadeHits;
          const hitRate = Math.round((hits / bigUpNext.length) * 100);
          const avgNext = bigUpNext.reduce((a, b) => a + b, 0) / bigUpNext.length;
          const positiveExp = isCont ? avgNext > 0 : avgNext < 0;
          if (hitRate >= 56 && positiveExp) {
            trends.push({
              id: `${sym}-post-big-up`,
              asset: sym,
              category: 'After Big Move',
              direction: isCont ? 'long' : 'short',
              activeNow: liveChange >= thresh,
              hitRate,
              hits,
              sampleSize: bigUpNext.length,
              avgMovePct: Number(avgNext.toFixed(2)),
              windowLabel: `Last ${daily.length} sessions`,
              headline: `After a +${thresh}%+ up day, ${sym} ${isCont ? 'continued higher' : 'pulled back'} the next session ${hitRate}% of the time (${hits} of ${bigUpNext.length}).`,
              detail: `Average next-session move: ${fmtPct(avgNext)}.${liveChange >= thresh ? ` Active today (${fmtPct(liveChange)}).` : ''}`,
            });
          }
        }
        if (bigDownNext.length >= 6) {
          const bounceHits = bigDownNext.filter((r) => r > 0).length;
          const dropHits = bigDownNext.length - bounceHits;
          const isBounce = bounceHits >= dropHits;
          const hits = isBounce ? bounceHits : dropHits;
          const hitRate = Math.round((hits / bigDownNext.length) * 100);
          const avgNext = bigDownNext.reduce((a, b) => a + b, 0) / bigDownNext.length;
          const positiveExp = isBounce ? avgNext > 0 : avgNext < 0;
          if (hitRate >= 56 && positiveExp) {
            trends.push({
              id: `${sym}-post-big-down`,
              asset: sym,
              category: 'After Big Move',
              direction: isBounce ? 'long' : 'short',
              activeNow: liveChange <= -thresh,
              hitRate,
              hits,
              sampleSize: bigDownNext.length,
              avgMovePct: Number(avgNext.toFixed(2)),
              windowLabel: `Last ${daily.length} sessions`,
              headline: `After a -${thresh}%+ drop, ${sym} ${isBounce ? 'bounced' : 'fell further'} the next session ${hitRate}% of the time (${hits} of ${bigDownNext.length}).`,
              detail: `Average next-session move: ${fmtPct(avgNext)}.${liveChange <= -thresh ? ` Active today (${fmtPct(liveChange)}).` : ''}`,
            });
          }
        }
      }

      // 3. Equity Overnight Gap Behavior (stocks: small gaps fill vs large gaps run)
      if (['NVDA', 'PLTR', 'AMD', 'META', 'TSLA'].includes(sym) && daily.length >= 30) {
        let smallGaps = 0;
        let smallFills = 0;
        let bigGaps = 0;
        let bigRuns = 0;
        for (let i = 1; i < daily.length; i++) {
          const prevC = daily[i - 1].close;
          const bar = daily[i];
          const gapPct = ((bar.open - prevC) / prevC) * 100;
          const absGap = Math.abs(gapPct);
          if (absGap >= 0.4 && absGap < 1.3) {
            smallGaps += 1;
            const filled = gapPct > 0 ? bar.low <= prevC : bar.high >= prevC;
            if (filled) smallFills += 1;
          } else if (absGap >= 1.5) {
            bigGaps += 1;
            const ran = gapPct > 0 ? bar.close > bar.open : bar.close < bar.open;
            if (ran) bigRuns += 1;
          }
        }
        if (smallGaps >= 6) {
          const hitRate = Math.round((smallFills / smallGaps) * 100);
          if (hitRate >= 56) {
            trends.push({
              id: `${sym}-small-gap-fill`,
              asset: sym,
              category: 'Overnight Gaps',
              direction: 'neutral',
              activeNow: false,
              hitRate,
              hits: smallFills,
              sampleSize: smallGaps,
              avgMovePct: null,
              windowLabel: `Last ${daily.length} sessions`,
              headline: `Small overnight gaps (0.4%–1.3%) on ${sym} filled back to yesterday's close ${hitRate}% of the time (${smallFills} of ${smallGaps}).`,
              detail: `Avoid chasing tiny morning gaps — wait for a pullback or fade back to prior close.`,
            });
          }
        }
        if (bigGaps >= 6) {
          const hitRate = Math.round((bigRuns / bigGaps) * 100);
          if (hitRate >= 56) {
            trends.push({
              id: `${sym}-big-gap-run`,
              asset: sym,
              category: 'Overnight Gaps',
              direction: 'long',
              activeNow: Math.abs(live.changePct ?? 0) >= 1.5,
              hitRate,
              hits: bigRuns,
              sampleSize: bigGaps,
              avgMovePct: null,
              windowLabel: `Last ${daily.length} sessions`,
              headline: `Large overnight gaps (>=1.5%) on ${sym} kept running in the gap direction ${hitRate}% of the time (${bigRuns} of ${bigGaps}).`,
              detail: `Big catalyst gaps tend to follow through after the 9:30 AM ET open rather than filling.`,
            });
          }
        }
      }

      // 4. 1h Oversold Bounce / Overbought Pullback (next 4h move)
      if (hourly.length >= 60) {
        const closes = hourly.map((h) => h.close);
        const oversoldNext = [];
        const overboughtNext = [];
        for (let i = 15; i < hourly.length - 4; i++) {
          const rsi = calcRSI(closes, i, 14);
          const futRet = ((closes[i + 4] - closes[i]) / closes[i]) * 100;
          if (rsi <= 32) {
            oversoldNext.push(futRet);
            i += 3; // avoid overlapping counts
          } else if (rsi >= 68) {
            overboughtNext.push(futRet);
            i += 3;
          }
        }
        const curRsi = calcRSI(closes, closes.length - 1, 14);

        if (oversoldNext.length >= 5) {
          const bounces = oversoldNext.filter((r) => r > 0).length;
          const hitRate = Math.round((bounces / oversoldNext.length) * 100);
          const avgRet = oversoldNext.reduce((a, b) => a + b, 0) / oversoldNext.length;
          if (hitRate >= 56 && avgRet > 0) {
            trends.push({
              id: `${sym}-1h-oversold`,
              asset: sym,
              category: 'Exhaustion Bounce',
              direction: 'long',
              activeNow: curRsi <= 34,
              hitRate,
              hits: bounces,
              sampleSize: oversoldNext.length,
              avgMovePct: Number(avgRet.toFixed(2)),
              windowLabel: `Last ${hourly.length} hourly bars`,
              headline: `When ${sym}'s 1-hour RSI dropped below 32, price bounced over the next 4 hours ${hitRate}% of the time (${bounces} of ${oversoldNext.length}).`,
              detail: `Average 4-hour move after oversold readings: ${fmtPct(avgRet)}. Current 1h RSI: ${curRsi.toFixed(1)}.`,
            });
          }
        }
        if (overboughtNext.length >= 5) {
          const drops = overboughtNext.filter((r) => r < 0).length;
          const hitRate = Math.round((drops / overboughtNext.length) * 100);
          const avgRet = overboughtNext.reduce((a, b) => a + b, 0) / overboughtNext.length;
          if (hitRate >= 56 && avgRet < 0) {
            trends.push({
              id: `${sym}-1h-overbought`,
              asset: sym,
              category: 'Exhaustion Pullback',
              direction: 'short',
              activeNow: curRsi >= 66,
              hitRate,
              hits: drops,
              sampleSize: overboughtNext.length,
              avgMovePct: Number(avgRet.toFixed(2)),
              windowLabel: `Last ${hourly.length} hourly bars`,
              headline: `When ${sym}'s 1-hour RSI rose above 68, price pulled back over the next 4 hours ${hitRate}% of the time (${drops} of ${overboughtNext.length}).`,
              detail: `Average 4-hour move after overbought readings: ${fmtPct(avgRet)}. Current 1h RSI: ${curRsi.toFixed(1)}.`,
            });
          }
        }
      }
    }

    // Sort: active right now first, then highest hit rate, then largest sample size
    return trends.sort((a, b) => {
      if (a.activeNow !== b.activeNow) return a.activeNow ? -1 : 1;
      if (b.hitRate !== a.hitRate) return b.hitRate - a.hitRate;
      return b.sampleSize - a.sampleSize;
    });
  }

  getSummary() {
    return {
      updatedAt: this.updatedAt,
      activeCount: this.latestTrends.filter((t) => t.activeNow).length,
      totalCount: this.latestTrends.length,
      trends: this.latestTrends,
    };
  }
}
