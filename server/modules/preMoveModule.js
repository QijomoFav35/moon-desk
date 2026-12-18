import crypto from 'crypto';

const STOCK_SYMBOLS = new Set(['NVDA', 'PLTR', 'AMD', 'META', 'TSLA']);
const METAL_SYMBOLS = new Set(['XAU/USD', 'XAG/USD']);

export const DEFAULT_PREMOVE_PARAMS = {
  maxPriceMove4hPct: 1.8, // Must still be coiled — haven't missed the breakout yet
  minScore: 62, // Minimum pre-move conviction score (0-100) to publish a Pre-Move setup
  squeezeRatioThreshold: 0.78, // Recent ATR / Trailing ATR <= 0.78 indicates volatility compression
  minOiDelta4hPct: 3.5, // Venue-wide 4h OI expansion % threshold
  minSharpDeltaStockUsd: 350000, // Equities / Metals 4h sharp netflow threshold
  minSharpDeltaCryptoUsd: 1500000, // Crypto majors 4h sharp netflow threshold
  minSharpLeanPct: 18, // Minimum capped sharp lean %
  minBasisPct: 0.08, // Perp premium/discount commitment %
  minRewardRisk: 1.8,
};

function roundPrice(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.abs(n) < 5 ? Number(n.toFixed(4)) : Number(n.toFixed(2));
}

function calcAtr(candles, period = 14) {
  if (!Array.isArray(candles) || candles.length < period + 1) return null;
  let sum = 0;
  for (let i = candles.length - period; i < candles.length; i++) {
    const c = candles[i];
    const pc = candles[i - 1]?.close;
    if (!c || !Number.isFinite(pc)) continue;
    sum += Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
  }
  const atr = sum / period;
  return Number.isFinite(atr) && atr > 0 ? atr : null;
}

/**
 * Computes volatility compression ("Coiled Spring"):
 * Compares recent 6-bar range volatility against trailing 24-bar baseline.
 */
export function computeCompression(candles1h = [], candles5m = []) {
  const series = candles1h?.length >= 24 ? candles1h : candles5m;
  if (!Array.isArray(series) || series.length < 18) {
    return { isCoiled: false, ratio: null, atrPct: null };
  }
  const recentAtr = calcAtr(series.slice(-7), 6);
  const baseAtr = calcAtr(series.slice(-Math.min(series.length, 30)), Math.min(24, series.length - 1));
  const lastClose = series[series.length - 1]?.close || 0;
  const atrPct = recentAtr && lastClose > 0 ? Number(((recentAtr / lastClose) * 100).toFixed(2)) : null;
  if (!recentAtr || !baseAtr || baseAtr <= 0) {
    return { isCoiled: false, ratio: null, atrPct };
  }
  const ratio = Number((recentAtr / baseAtr).toFixed(2));
  return {
    isCoiled: ratio <= DEFAULT_PREMOVE_PARAMS.squeezeRatioThreshold,
    ratio,
    atrPct,
  };
}

/**
 * Computes 4-hour price change % and 4-hour range high/low from available candles.
 */
export function compute4hWindowStats(asset) {
  const livePx = asset?.hyperliquid?.markPx || asset?.price || 0;
  const c1h = asset?.candles1h || [];
  const c5m = asset?.candles || [];

  let refPx = null;
  let rangeHigh = livePx;
  let rangeLow = livePx;

  if (c1h.length >= 5) {
    const slice = c1h.slice(-5);
    refPx = slice[0].close;
    rangeHigh = Math.max(livePx, ...slice.map((b) => b.high));
    rangeLow = Math.min(livePx, ...slice.map((b) => b.low));
  } else if (c5m.length >= 12) {
    const slice = c5m.slice(-Math.min(48, c5m.length));
    refPx = slice[0].close;
    rangeHigh = Math.max(livePx, ...slice.map((b) => b.high));
    rangeLow = Math.min(livePx, ...slice.map((b) => b.low));
  }

  const move4hPct =
    refPx && refPx > 0 && livePx > 0
      ? Number((((livePx - refPx) / refPx) * 100).toFixed(2))
      : Number((asset?.changePct || 0).toFixed(2));

  return { livePx, move4hPct, rangeHigh, rangeLow };
}

/**
 * Checks cross-asset lead-lag tailwind:
 * - NVDA / AMD -> SMH (Semiconductors)
 * - ETH / SOL / XRP -> BTC
 * - XAU/USD / XAG/USD -> inverse DXY
 */
function checkLeadLagTailwind(symbol, direction, benchmarks = {}, allAssets = {}) {
  const isLong = direction === 'long';
  if (symbol === 'NVDA' || symbol === 'AMD') {
    const smhChg = benchmarks?.SMH?.changePct;
    if (Number.isFinite(smhChg) && Math.abs(smhChg) >= 0.4) {
      const aligned = isLong ? smhChg > 0 : smhChg < 0;
      return { aligned, label: `SMH ${smhChg >= 0 ? '+' : ''}${smhChg.toFixed(2)}%` };
    }
  }
  if (symbol === 'ETH' || symbol === 'SOL' || symbol === 'XRP') {
    const btcChg = allAssets?.BTC?.changePct;
    if (Number.isFinite(btcChg) && Math.abs(btcChg) >= 0.6) {
      const aligned = isLong ? btcChg > 0 : btcChg < 0;
      return { aligned, label: `BTC ${btcChg >= 0 ? '+' : ''}${btcChg.toFixed(2)}%` };
    }
  }
  if (METAL_SYMBOLS.has(symbol)) {
    const dxyChg = benchmarks?.DXY?.changePct;
    if (Number.isFinite(dxyChg) && Math.abs(dxyChg) >= 0.25) {
      const aligned = isLong ? dxyChg < 0 : dxyChg > 0;
      return { aligned, label: `DXY ${dxyChg >= 0 ? '+' : ''}${dxyChg.toFixed(2)}%` };
    }
  }
  return { aligned: null, label: null };
}

/**
 * Pure, deterministic Pre-Move & Stealth Accumulation detector.
 * Designed to catch informed positioning BEFORE the breakout candle closes
 * (e.g. quiet equity close + sharp perp accumulation + OI surge + basis lean).
 */
export function detectPreMoveSetup({
  asset,
  optionsFlow = null,
  benchmarks = null,
  allAssets = null,
  newsItems = [],
  nowTs = Date.now(),
  params: overrides = {},
}) {
  const params = { ...DEFAULT_PREMOVE_PARAMS, ...overrides };
  if (!asset?.symbol) return null;

  const sym = asset.symbol;
  const hl = asset.hyperliquid;
  const isStock = asset.assetClass === 'Stock' || STOCK_SYMBOLS.has(sym);
  const isMetal = METAL_SYMBOLS.has(sym);
  const isAfterHoursEquity = isStock && Boolean(asset.marketState && asset.marketState !== 'REGULAR');

  const { livePx, move4hPct, rangeHigh, rangeLow } = compute4hWindowStats(asset);
  if (!livePx || livePx <= 0 || !hl) return null;

  const oiUsd = Number(hl.oiUsd || 0);
  const oiDelta4hUsd = Number(hl.oiDelta4hUsd || 0);
  const oiDelta4hPct = oiUsd > 0 ? Number(((oiDelta4hUsd / oiUsd) * 100).toFixed(2)) : 0;

  const sharpNetDelta4hUsd = Number(hl.sharpNetDelta4hUsd || 0);
  const sharpLeanPct = Number(hl.sharpLeanPct || 0);
  const sharpLongCount = Number(hl.sharpLongCount || 0);
  const sharpShortCount = Number(hl.sharpShortCount || 0);
  const totalSharps = sharpLongCount + sharpShortCount;
  const singleWalletDominated = Boolean(hl.singleWalletDominated);

  // Overnight perp-vs-close basis for equities, or perp-vs-oracle basis for 24/7 markets
  const prevClose = Number(asset.prevClose || 0);
  const overnightBasisPct =
    isStock && prevClose > 0 && hl.markPx > 0
      ? Number((((hl.markPx - prevClose) / prevClose) * 100).toFixed(2))
      : null;
  const basisPct = Number(hl.basisPct ?? 0);
  const funding1hPct = Number(hl.funding1hPct ?? 0);

  const compression = computeCompression(asset.candles1h, asset.candles);
  const stillCoiled = Math.abs(move4hPct) <= params.maxPriceMove4hPct;

  // Determine directional consensus from leading positioning inputs
  const sharpThreshold = isStock || isMetal ? params.minSharpDeltaStockUsd : params.minSharpDeltaCryptoUsd;
  const hasSharpSurge =
    !singleWalletDominated &&
    Math.abs(sharpNetDelta4hUsd) >= sharpThreshold &&
    (totalSharps >= 3 || Math.abs(sharpNetDelta4hUsd) >= sharpThreshold * 3);
  const hasStrongLean = !singleWalletDominated && Math.abs(sharpLeanPct) >= params.minSharpLeanPct && totalSharps >= 3;
  const hasOiSurge = oiDelta4hPct >= params.minOiDelta4hPct && oiDelta4hUsd >= (isStock || isMetal ? 250000 : 2000000);

  let longVotes = 0;
  let shortVotes = 0;

  if (hasSharpSurge) {
    if (sharpNetDelta4hUsd > 0) longVotes += 2;
    else shortVotes += 2;
  }
  if (hasStrongLean) {
    if (sharpLeanPct > 0) longVotes += 1;
    else shortVotes += 1;
  }
  const activeBasis = isAfterHoursEquity && overnightBasisPct != null ? overnightBasisPct : basisPct;
  if (Math.abs(activeBasis) >= params.minBasisPct) {
    if (activeBasis > 0) longVotes += 1;
    else shortVotes += 1;
  }
  if (Math.abs(funding1hPct) >= 0.0012) {
    if (funding1hPct > 0) longVotes += 0.5;
    else shortVotes += 0.5;
  }

  let direction = 'none';
  if (longVotes >= 2 && longVotes > shortVotes + 0.5) direction = 'long';
  else if (shortVotes >= 2 && shortVotes > longVotes + 0.5) direction = 'short';

  // Stealth (Pre-News) detection: check if there are 0 recent directional headlines in last 4h
  const recentCutoff = nowTs - 4 * 3600 * 1000;
  const recentNewsCount = (newsItems || []).filter(
    (n) => n && (n.ts || 0) >= recentCutoff && ((n.assets || []).includes(sym) || n.asset === sym)
  ).length;
  const isStealthPreNews = recentNewsCount === 0;

  // Options Gamma Wall & P/C Skew check (Equities)
  const opt = optionsFlow?.[sym] || null;
  let optionsNote = null;
  let wallBlocked = false;
  let optionsBoost = 0;

  if (opt && direction !== 'none') {
    const isLong = direction === 'long';
    const pc = Number(opt.putCallVolRatio);
    if (Number.isFinite(pc)) {
      if (isLong && pc <= 0.72) {
        optionsBoost += 8;
        optionsNote = `Call skew bullish (P/C ${pc})`;
      } else if (!isLong && pc >= 1.15) {
        optionsBoost += 8;
        optionsNote = `Put skew bearish (P/C ${pc})`;
      }
    }
    if (isLong && opt.callWall && opt.callWall > livePx) {
      const roomPct = ((opt.callWall - livePx) / livePx) * 100;
      if (roomPct < 0.8) {
        wallBlocked = true;
        optionsNote = `Pinned under $${opt.callWall} Call Wall (${roomPct.toFixed(1)}% room)`;
      } else {
        optionsNote = `${optionsNote ? optionsNote + ' · ' : ''}Runway to $${opt.callWall} Call Wall (+${roomPct.toFixed(1)}%)`;
      }
    } else if (!isLong && opt.putFloor && opt.putFloor < livePx) {
      const roomPct = ((livePx - opt.putFloor) / livePx) * 100;
      if (roomPct < 0.8) {
        wallBlocked = true;
        optionsNote = `Pinned above $${opt.putFloor} Put Floor (${roomPct.toFixed(1)}% room)`;
      } else {
        optionsNote = `${optionsNote ? optionsNote + ' · ' : ''}Runway to $${opt.putFloor} Put Floor (-${roomPct.toFixed(1)}%)`;
      }
    }
  }

  // Lead-Lag cross-asset check
  const tailwind = direction !== 'none' ? checkLeadLagTailwind(sym, direction, benchmarks, allAssets) : { aligned: null, label: null };

  // Compute deterministic conviction score (0-100)
  let score = 0;
  const drivers = [];

  if (direction !== 'none') {
    if (hasSharpSurge) {
      const mult = Math.min(3, Math.abs(sharpNetDelta4hUsd) / sharpThreshold);
      score += Math.round(28 + mult * 8);
      const sign = sharpNetDelta4hUsd >= 0 ? '+' : '-';
      const absM = Math.abs(sharpNetDelta4hUsd) >= 1e6
        ? `$${(Math.abs(sharpNetDelta4hUsd) / 1e6).toFixed(2)}M`
        : `$${Math.round(Math.abs(sharpNetDelta4hUsd) / 1000)}k`;
      drivers.push(`Sharps ${sign}${absM} in 4h (${sharpLongCount}L/${sharpShortCount}S)`);
    }
    if (hasOiSurge) {
      score += Math.min(22, Math.round(12 + oiDelta4hPct * 1.2));
      drivers.push(`Venue OI +${oiDelta4hPct}% in 4h`);
    }
    if (hasStrongLean) {
      score += Math.min(14, Math.round(Math.abs(sharpLeanPct) * 0.25));
      drivers.push(`Capped lean ${sharpLeanPct >= 0 ? '+' : ''}${sharpLeanPct}%`);
    }
    if ((direction === 'long' && activeBasis >= params.minBasisPct) || (direction === 'short' && activeBasis <= -params.minBasisPct)) {
      score += 10;
      drivers.push(
        isAfterHoursEquity
          ? `Perp ${activeBasis >= 0 ? '+' : ''}${activeBasis}% vs 4PM close`
          : `Perp basis ${activeBasis >= 0 ? '+' : ''}${activeBasis}%`
      );
    }
    if (compression.isCoiled) {
      score += 10;
      drivers.push(`Coiled spring (ATR ratio ${compression.ratio}x)`);
    }
    if (isStealthPreNews && (hasSharpSurge || hasOiSurge)) {
      score += 6;
      drivers.push('Stealth pre-news (0 breaking headlines)');
    }
    if (optionsBoost > 0) score += optionsBoost;
    if (tailwind.aligned === true) {
      score += 5;
      drivers.push(`Tailwind ${tailwind.label}`);
    } else if (tailwind.aligned === false) {
      score -= 8;
    }
    if (wallBlocked) score -= 18;
  }

  score = Math.max(0, Math.min(99, score));

  // Qualifying Pre-Move Setup requires:
  // - Clear direction, NOT single-wallet wash dominated, still coiled (< 1.8% move),
  // - At least one hard flow/OI surge, and score >= minScore
  const qualified =
    direction !== 'none' &&
    !singleWalletDominated &&
    stillCoiled &&
    (hasSharpSurge || hasOiSurge) &&
    !wallBlocked &&
    score >= params.minScore;

  // Build deterministic structural Entry / Invalidation Stop / Target when qualified
  let plan = null;
  if (qualified) {
    const isLong = direction === 'long';
    const atrDistPct = Math.max(0.85, Math.min(2.2, (compression.atrPct || 1.0) * 1.35));
    const structStopRaw = isLong
      ? Math.min(rangeLow * 0.997, livePx * (1 - atrDistPct / 100))
      : Math.max(rangeHigh * 1.003, livePx * (1 + atrDistPct / 100));

    // Cap max stop distance at 2.6% so leverage/risk stays sane
    const stopDistPct = Math.min(2.6, Math.max(0.8, (Math.abs(livePx - structStopRaw) / livePx) * 100));
    const stop = roundPrice(isLong ? livePx * (1 - stopDistPct / 100) : livePx * (1 + stopDistPct / 100));

    // Target: prefer Options Gamma Wall or opposing structure liquidity if >= 1.8R, else 2.4R
    let target = roundPrice(isLong ? livePx * (1 + (stopDistPct * 2.4) / 100) : livePx * (1 - (stopDistPct * 2.4) / 100));
    const wallCandidate = isLong ? opt?.callWall : opt?.putFloor;
    if (wallCandidate && ((isLong && wallCandidate > livePx) || (!isLong && wallCandidate < livePx))) {
      const wallRR = Math.abs(wallCandidate - livePx) / Math.abs(livePx - stop);
      if (wallRR >= params.minRewardRisk && wallRR <= 5.0) {
        target = roundPrice(wallCandidate);
      }
    }

    const rewardRisk = Number((Math.abs(target - livePx) / Math.max(1e-9, Math.abs(livePx - stop))).toFixed(2));
    const expiryHours = isAfterHoursEquity ? 15 : 8;
    const expiresAt = new Date(nowTs + expiryHours * 3600 * 1000).toISOString();
    const id = `pm-${sym.replace('/', '')}-${direction}-${crypto
      .createHash('sha1')
      .update(`${sym}:${direction}:${Math.floor(nowTs / 1800000)}`)
      .digest('hex')
      .slice(0, 8)}`;

    plan = {
      id,
      type: 'PRE_MOVE',
      asset: sym,
      direction,
      score,
      confidence: score >= 78 ? 'high' : 'medium',
      mode: isAfterHoursEquity ? 'OVERNIGHT_PERP' : 'PRE_MOVE_COIL',
      stealthPreNews: isStealthPreNews,
      entry: roundPrice(livePx),
      stop,
      target,
      rewardRisk,
      reason: drivers.slice(0, 3).join(' · ') + '.',
      drivers,
      optionsNote,
      expiresAt,
      createdAt: new Date(nowTs).toISOString(),
    };
  }

  return {
    symbol: sym,
    assetClass: asset.assetClass,
    isAfterHoursEquity,
    livePx: roundPrice(livePx),
    move4hPct,
    stillCoiled,
    compression,
    oiUsd,
    oiDelta4hUsd,
    oiDelta4hPct,
    sharpNetDelta4hUsd,
    sharpLeanPct,
    sharpLongCount,
    sharpShortCount,
    singleWalletDominated,
    overnightBasisPct,
    basisPct,
    funding1hPct,
    isStealthPreNews,
    recentNewsCount,
    optionsNote,
    tailwind,
    direction,
    score,
    qualified,
    drivers,
    plan,
    statusLabel: qualified
      ? isStealthPreNews
        ? 'STEALTH PRE-MOVE'
        : isAfterHoursEquity
        ? 'OVERNIGHT LEAN'
        : 'PRE-MOVE'
      : singleWalletDominated
      ? 'WASH GUARD'
      : !stillCoiled
      ? 'EXTENDED'
      : direction !== 'none'
      ? 'BUILDING'
      : 'QUIET',
  };
}

/**
 * Evaluates all markets and returns:
 * - setups: qualified Pre-Move setups sorted by score
 * - rows: per-asset pre-move telemetry for all 11 markets
 * - overnightEquities: ranked US equity perps (NVDA, TSLA, PLTR, AMD, META)
 * - isEquityAfterHours: true when US cash equities are outside REGULAR session
 */
export function evaluatePreMoveUniverse({
  assets = {},
  optionsFlow = {},
  benchmarks = {},
  newsItems = [],
  nowTs = Date.now(),
}) {
  const rows = [];
  for (const asset of Object.values(assets || {})) {
    const res = detectPreMoveSetup({
      asset,
      optionsFlow,
      benchmarks,
      allAssets: assets,
      newsItems,
      nowTs,
    });
    if (res) rows.push(res);
  }

  rows.sort((a, b) => Number(b.qualified) - Number(a.qualified) || b.score - a.score);

  const setups = rows.filter((r) => r.qualified && r.plan).map((r) => r.plan);
  const overnightEquities = rows
    .filter((r) => STOCK_SYMBOLS.has(r.symbol))
    .sort((a, b) => b.score - a.score || Math.abs(b.sharpNetDelta4hUsd) - Math.abs(a.sharpNetDelta4hUsd));
  const isEquityAfterHours = overnightEquities.some((e) => e.isAfterHoursEquity);

  return {
    updatedAt: nowTs,
    isEquityAfterHours,
    setups,
    overnightEquities,
    rows,
  };
}
