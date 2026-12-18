const BULL_NEWS_RE =
  /\b(beat|beats|surge|surges|soar|soars|rally|breakout|upgrade|upgraded|record high|raises guidance|partnership|approval|approved|inflows|bullish|buyback|contract win)\b/i;
const BEAR_NEWS_RE =
  /\b(miss|misses|plunge|plunges|crash|downgrade|downgraded|cuts guidance|lawsuit|probe|investigation|hack|outflows|selloff|warning|bearish|tariff|ban|layoffs)\b/i;

function scoreNewsTone(news = [], now = Date.now()) {
  const cutoff = now - 12 * 60 * 60 * 1000;
  let bull = 0;
  let bear = 0;
  let recentCount = 0;
  for (const item of news) {
    const ts = item.ts || (item.publishedAt ? Date.parse(item.publishedAt) : 0);
    if (ts && ts < cutoff) continue;
    recentCount += 1;
    const t = item.title || '';
    if (BULL_NEWS_RE.test(t)) bull += 1;
    if (BEAR_NEWS_RE.test(t)) bear += 1;
  }
  return { bull, bear, recentCount, netTone: bull - bear };
}

function detectSessionSweep(candles1h, price) {
  if (!candles1h || candles1h.length < 14 || !price) return null;
  // Prior session = 12 hourly bars before the last 2 bars (captures Asia / London / NY handoff range)
  const prior = candles1h.slice(-14, -2);
  const recent = candles1h.slice(-2);
  const sessionHigh = Math.max(...prior.map((c) => c.high));
  const sessionLow = Math.min(...prior.map((c) => c.low));
  if (!sessionHigh || !sessionLow || sessionHigh <= sessionLow) return null;

  const recentLow = Math.min(...recent.map((c) => c.low));
  const recentHigh = Math.max(...recent.map((c) => c.high));

  // Bullish sweep & reclaim: poked below prior session low, now trading back above it
  if (recentLow < sessionLow * 0.999 && price > sessionLow * 1.0005) {
    return {
      type: 'BULL_SWEEP',
      level: Number(sessionLow.toFixed(2)),
      sweptPx: Number(recentLow.toFixed(2)),
    };
  }
  // Bearish sweep & reject: poked above prior session high, now trading back below it
  if (recentHigh > sessionHigh * 1.001 && price < sessionHigh * 0.9995) {
    return {
      type: 'BEAR_SWEEP',
      level: Number(sessionHigh.toFixed(2)),
      sweptPx: Number(recentHigh.toFixed(2)),
    };
  }
  return null;
}

export function evaluateCatalystsForAsset({ asset, benchmarks, globalSentiment, optionsFlow }) {
  if (!asset?.symbol || !asset?.price || asset.price <= 0) return [];
  const { symbol, assetClass, price, candles, candles1h, hyperliquid, news } = asset;
  const now = Date.now();
  const hl = hyperliquid || {};
  const triggers = [];

  const totalSharps = (hl.sharpLongCount || 0) + (hl.sharpShortCount || 0);
  const hasBreadth = totalSharps >= 5 || Math.abs(hl.sharpNetUsd || 0) >= 1500000;
  const sharpLean = hasBreadth ? hl.sharpLeanPct || 0 : 0;
  const funding1h = hl.funding1hPct ?? null;
  const oiDelta4h = hl.oiDelta4hUsd || 0;
  const fg = globalSentiment?.fearGreedValue ?? null;

  const ret1h =
    candles?.length >= 13 && candles[candles.length - 13].close > 0
      ? ((price - candles[candles.length - 13].close) / candles[candles.length - 13].close) * 100
      : 0;

  // 1. Options Gamma Walls & Put/Call Flow (Stocks)
  const opt = optionsFlow?.[symbol] || asset.optionsFlow || null;
  if (assetClass === 'Stock' && opt) {
    if (opt.callWall && opt.putCallVolRatio != null) {
      const distToCallWallPct = ((opt.callWall - price) / price) * 100;
      if (distToCallWallPct >= -0.25 && distToCallWallPct <= 1.2 && opt.putCallVolRatio <= 0.72) {
        triggers.push({
          catalyst: 'Gamma Wall',
          direction: 'long',
          score: 76,
          reason: `${symbol} is pressing its $${opt.callWall} options Call Wall (P/C ${opt.putCallVolRatio}) — a clean break above can trigger a dealer gamma squeeze.`,
          meta: { callWall: opt.callWall, putFloor: opt.putFloor, pcRatio: opt.putCallVolRatio },
        });
      }
    }
    if (opt.putFloor && opt.putCallVolRatio != null) {
      const distToPutFloorPct = ((price - opt.putFloor) / price) * 100;
      if (distToPutFloorPct >= -0.25 && distToPutFloorPct <= 1.2 && opt.putCallVolRatio >= 1.25) {
        triggers.push({
          catalyst: 'Put Floor Test',
          direction: 'short',
          score: 75,
          reason: `${symbol} is testing its $${opt.putFloor} Put Floor with heavy put buying (P/C ${opt.putCallVolRatio}) — a break below risks fast downside.`,
          meta: { callWall: opt.callWall, putFloor: opt.putFloor, pcRatio: opt.putCallVolRatio },
        });
      }
    }
  }

  // 2. Coiled Spring / Squeeze Detector (Funding + OI + Crowd vs Sharps)
  if (hasBreadth && (assetClass === 'Crypto' || assetClass === 'Commodity')) {
    const crowdedShorts = (funding1h != null && funding1h <= -0.0015) || (fg != null && fg <= 26);
    const crowdedLongs = (funding1h != null && funding1h >= 0.0035) || (fg != null && fg >= 74);

    if (crowdedShorts && sharpLean >= 22 && oiDelta4h >= 0 && ret1h >= -0.35) {
      triggers.push({
        catalyst: 'Short Squeeze Brewing',
        direction: 'long',
        score: Math.min(90, Math.round(74 + Math.abs(sharpLean) * 0.15)),
        reason: `Short squeeze setup brewing on ${symbol}: crowd/funding is bearish while top sharps lean +${sharpLean}% long and OI is building.`,
        meta: { funding1h, oiDelta4h, sharpLean, fg },
      });
    } else if (crowdedLongs && sharpLean <= -22 && oiDelta4h >= 0 && ret1h <= 0.35) {
      triggers.push({
        catalyst: 'Long Trap Brewing',
        direction: 'short',
        score: Math.min(90, Math.round(74 + Math.abs(sharpLean) * 0.15)),
        reason: `Long squeeze risk on ${symbol}: funding/crowd is greedy while top sharps lean ${sharpLean}% short into rising OI.`,
        meta: { funding1h, oiDelta4h, sharpLean, fg },
      });
    }
  }

  // 3. Cross-Asset Macro Lead-Lag (US10Y, VIX, DXY, SMH, ETH/BTC)
  const us10y = benchmarks?.US10Y;
  const vix = benchmarks?.VIX;
  const dxy = benchmarks?.DXY;
  const smh = benchmarks?.SMH;
  const ethBtc = benchmarks?.ETH_BTC;

  // 3a. Stealth VIX hedging while QQQ is flat/up -> warn stocks
  if (assetClass === 'Stock' && vix?.ret1h >= 2.2 && (benchmarks?.QQQ?.ret1h ?? 0) >= -0.1) {
    triggers.push({
      catalyst: 'Stealth VIX Hedging',
      direction: 'short',
      score: 70,
      reason: `VIX is climbing (+${vix.ret1h}% 1h) even while tech holds flat — institutions are quietly hedging ahead of potential equity downside.`,
      meta: { vixRet1h: vix.ret1h, qqqRet1h: benchmarks?.QQQ?.ret1h },
    });
  }

  // 3b. US10Y + DXY dual shock -> leads Gold/Silver and high-beta tech
  if ((assetClass === 'Commodity' || assetClass === 'Stock') && us10y && dxy) {
    if (us10y.ret1h >= 0.4 && dxy.ret1h >= 0.12) {
      triggers.push({
        catalyst: 'Yields + Dollar Surge',
        direction: 'short',
        score: 72,
        reason: `US 10Y yields (+${us10y.ret1h}%) and Dollar (+${dxy.ret1h}%) are rising together — classic macro headwind for ${symbol}.`,
        meta: { us10yRet1h: us10y.ret1h, dxyRet1h: dxy.ret1h },
      });
    } else if (us10y.ret1h <= -0.4 && dxy.ret1h <= -0.12) {
      triggers.push({
        catalyst: 'Yields + Dollar Drop',
        direction: 'long',
        score: 72,
        reason: `US 10Y yields (${us10y.ret1h}%) and Dollar (${dxy.ret1h}%) are both falling — strong macro tailwind for ${symbol}.`,
        meta: { us10yRet1h: us10y.ret1h, dxyRet1h: dxy.ret1h },
      });
    }
  }

  // 3c. Semiconductor leader (SMH -> NVDA / AMD)
  if ((symbol === 'NVDA' || symbol === 'AMD') && smh?.ret1h != null) {
    const leadGap = smh.ret1h - ret1h;
    if (smh.ret1h >= 0.55 && leadGap >= 0.45) {
      triggers.push({
        catalyst: 'Semi Sector Lead',
        direction: 'long',
        score: 71,
        reason: `Semiconductors (SMH +${smh.ret1h}% 1h) are breaking higher ahead of ${symbol} — catch-up move likely.`,
        meta: { smhRet1h: smh.ret1h, ret1h: +ret1h.toFixed(2) },
      });
    } else if (smh.ret1h <= -0.55 && leadGap <= -0.45) {
      triggers.push({
        catalyst: 'Semi Sector Drag',
        direction: 'short',
        score: 71,
        reason: `Semiconductors (SMH ${smh.ret1h}% 1h) are sliding ahead of ${symbol} — sector drag likely to pull it lower.`,
        meta: { smhRet1h: smh.ret1h, ret1h: +ret1h.toFixed(2) },
      });
    }
  }

  // 3d. Crypto Alt Rotation (ETH/BTC leading SOL & XRP)
  if ((symbol === 'SOL' || symbol === 'XRP' || symbol === 'ETH') && ethBtc?.ret1h != null) {
    if (ethBtc.ret1h >= 0.55 && (benchmarks?.QQQ?.ret1h ?? 0) >= -0.3) {
      triggers.push({
        catalyst: 'Alt Rotation Tailwind',
        direction: 'long',
        score: 69,
        reason: `ETH/BTC is breaking higher (+${ethBtc.ret1h}% 1h), signaling capital rotating into altcoins like ${symbol}.`,
        meta: { ethBtcRet1h: ethBtc.ret1h },
      });
    } else if (ethBtc.ret1h <= -0.55) {
      triggers.push({
        catalyst: 'Alt Rotation Outflow',
        direction: 'short',
        score: 69,
        reason: `ETH/BTC is bleeding (${ethBtc.ret1h}% 1h), signaling defensive rotation out of altcoins like ${symbol}.`,
        meta: { ethBtcRet1h: ethBtc.ret1h },
      });
    }
  }

  // 4. News vs. Price Reaction Divergence (Mixed Sentiment Trap / Absorption)
  const tone = scoreNewsTone(news, now);
  if (tone.netTone >= 2 && ret1h <= -0.55 && sharpLean <= -10) {
    triggers.push({
      catalyst: 'Good News / Red Tape',
      direction: 'short',
      score: 77,
      reason: `Bullish headlines hit ${symbol} (${tone.bull} positive) yet price fell ${ret1h.toFixed(2)}% with sharps selling — classic institutional distribution.`,
      meta: { bullNews: tone.bull, bearNews: tone.bear, ret1h: +ret1h.toFixed(2) },
    });
  } else if (tone.netTone <= -2 && ret1h >= 0.45 && sharpLean >= 10) {
    triggers.push({
      catalyst: 'Bad News Absorption',
      direction: 'long',
      score: 77,
      reason: `Negative headlines hit ${symbol} (${tone.bear} bearish) yet price climbed +${ret1h.toFixed(2)}% as sharps absorbed panic — strong accumulation.`,
      meta: { bullNews: tone.bull, bearNews: tone.bear, ret1h: +ret1h.toFixed(2) },
    });
  }

  // 5. Institutional Session Liquidity Sweep (Asia / London / NY handoff stop-hunt reversal)
  const sweep = detectSessionSweep(candles1h, price);
  if (sweep?.type === 'BULL_SWEEP' && sharpLean >= -10) {
    triggers.push({
      catalyst: 'Session Low Sweep',
      direction: 'long',
      score: 76,
      reason: `${symbol} swept stops below the prior session low ($${sweep.level}) and snapped back inside — classic liquidity-sweep reversal.`,
      meta: sweep,
    });
  } else if (sweep?.type === 'BEAR_SWEEP' && sharpLean <= 10) {
    triggers.push({
      catalyst: 'Session High Sweep',
      direction: 'short',
      score: 76,
      reason: `${symbol} swept stops above the prior session high ($${sweep.level}) and rejected back inside — classic liquidity-sweep reversal.`,
      meta: sweep,
    });
  }

  return triggers.sort((a, b) => b.score - a.score);
}

export function collectAllCatalysts({ assets, benchmarks, globalSentiment, optionsFlow }) {
  const list = [];
  for (const asset of Object.values(assets || {})) {
    const items = evaluateCatalystsForAsset({ asset, benchmarks, globalSentiment, optionsFlow });
    for (const item of items.slice(0, 1)) {
      list.push({
        asset: asset.symbol,
        catalyst: item.catalyst,
        direction: item.direction,
        score: item.score,
        reason: item.reason,
        meta: item.meta,
      });
    }
  }
  return list.sort((a, b) => b.score - a.score);
}

export const catalystContextSignal = {
  id: 'catalyst_context',
  name: 'Anticipatory Catalysts & Divergences',
  description:
    'Spots setups before breakout using Options Gamma Walls, Funding/OI Squeeze Tension, Cross-Asset Lead-Lag (US10Y/VIX/DXY/SMH/ETH-BTC), News-vs-Price Divergence, and Session Liquidity Sweeps.',
  updateInterval: 'Every 15 seconds (options refreshed every 15 min)',
  sources: [
    'Yahoo Options Chain (Gamma Walls & P/C)',
    'Macro Lead-Lag (US10Y, VIX, DXY, SMH, ETH/BTC)',
    'Hyperliquid Funding/OI & Session Sweeps',
  ],

  evaluate({ asset, benchmarks, globalSentiment, optionsFlow }) {
    const triggers = evaluateCatalystsForAsset({
      asset,
      benchmarks,
      globalSentiment,
      optionsFlow,
    });
    if (!triggers.length) return null;
    const top = triggers[0];
    return {
      asset: asset.symbol,
      signalId: this.id,
      direction: top.direction,
      score: top.score,
      reason: top.reason,
      sources: [top.catalyst],
      timestamp: Date.now(),
      meta: {
        catalyst: top.catalyst,
        allCatalysts: triggers.map((t) => t.catalyst),
        ...top.meta,
      },
    };
  },
};
