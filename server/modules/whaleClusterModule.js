import { logStepFailure } from '../safeError.js';

const HL_INFO_URL = 'https://api.hyperliquid.xyz/info';
const HL_LEADERBOARD_URL = 'https://stats-data.hyperliquid.xyz/Mainnet/leaderboard';

export const HL_COIN_MAP = {
  BTC: { dex: null, coin: 'BTC' },
  ETH: { dex: null, coin: 'ETH' },
  SOL: { dex: null, coin: 'SOL' },
  XRP: { dex: null, coin: 'XRP' },
  NVDA: { dex: 'xyz', coin: 'xyz:NVDA' },
  PLTR: { dex: 'xyz', coin: 'xyz:PLTR' },
  AMD: { dex: 'xyz', coin: 'xyz:AMD' },
  META: { dex: 'xyz', coin: 'xyz:META' },
  TSLA: { dex: 'xyz', coin: 'xyz:TSLA' },
  'XAU/USD': { dex: 'xyz', coin: 'xyz:GOLD' },
  'XAG/USD': { dex: 'xyz', coin: 'xyz:SILVER' },
};

const COIN_TO_ASSET = Object.fromEntries(
  Object.entries(HL_COIN_MAP).map(([sym, v]) => [v.coin, sym])
);

// Known market-maker, vault, exchange, and hedger name patterns to exclude
const EXCLUDED_LABEL_RE =
  /vault|hlp|liquidity|market.?maker|\bmm\b|wintermute|jump|alameda|binance|okx|bybit|coinbase|kraken|hedg|\barb\b|bot\b|sys/i;

export const DEFAULT_WHALE_CLUSTER_PARAMS = {
  windowHours: 3,
  minWallets: 3,
  minZScore: 3.0,
  maxPriceMovePct: 1.5,
  maxWalletFillsPerWindow: 60,
  maxTwoSidedRatio: 0.35,
  maxWeeklyChurnRatio: 80,
  minFillNotionalUsd: 10000,
  // Tracked whale cohort typically represents ~4% of total venue flow;
  // used to scale trailing 30d venue hourly volume into expected cohort flow baseline.
  cohortFlowShare: 0.04,
};

async function hlPost(body) {
  const res = await fetch(HL_INFO_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Hyperliquid HTTP ${res.status}`);
  return res.json();
}

export function isExcludedWalletProfile({ displayName = '', accountValue = 0, weekVol = 0 }) {
  if (displayName && EXCLUDED_LABEL_RE.test(displayName)) return 'label_excluded';
  if (accountValue > 0 && weekVol / accountValue > DEFAULT_WHALE_CLUSTER_PARAMS.maxWeeklyChurnRatio) {
    return 'high_churn_mm';
  }
  return null;
}

/**
 * Computes trailing 30-day rolling hourly notional volume stats (mean & std)
 * from Hyperliquid 1h candleSnapshot bars + live open interest.
 */
export function compute30dVolumeBaseline(candles1h = [], openInterestUsd = 0, windowHours = 3) {
  if (!Array.isArray(candles1h) || candles1h.length < windowHours + 10) {
    return { meanWindowVolUsd: 0, stdWindowVolUsd: 0, openInterestUsd, bars: candles1h?.length || 0 };
  }

  const hourlyNotional = candles1h.map((c) => {
    const px = (parseFloat(c.h || c.high || 0) + parseFloat(c.l || c.low || 0)) / 2 || parseFloat(c.c || c.close || 0);
    const vol = parseFloat(c.v || c.volume || 0);
    return px * vol;
  });

  // Compute rolling windowHours sums across the trailing 30d
  const rollingSums = [];
  for (let i = windowHours - 1; i < hourlyNotional.length; i++) {
    let s = 0;
    for (let k = i - windowHours + 1; k <= i; k++) s += hourlyNotional[k];
    rollingSums.push(s);
  }

  const mean = rollingSums.reduce((a, b) => a + b, 0) / rollingSums.length;
  const variance =
    rollingSums.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, rollingSums.length - 1);
  const std = Math.sqrt(variance);

  return {
    meanWindowVolUsd: Math.round(mean),
    stdWindowVolUsd: Math.round(std),
    openInterestUsd: Math.round(openInterestUsd || 0),
    bars: candles1h.length,
  };
}

/**
 * PURE DETERMINISTIC CLUSTER DETECTOR (Zero Look-Ahead, Fully Testable)
 *
 * `fills` items: { wallet, displayName?, dir, side?, px, sz, time }
 * Only counts NEW opens / increases (`Open Long`, `Open Short`, `Short > Long`, `Long > Short`)
 * strictly inside [nowTs - windowHours*3600000, nowTs].
 */
export function detectWhaleCluster({
  asset,
  fills = [],
  baseline30d,
  currentPrice,
  nowTs = Date.now(),
  params: overrides = {},
}) {
  const params = { ...DEFAULT_WHALE_CLUSTER_PARAMS, ...overrides };
  const windowMs = params.windowHours * 3600 * 1000;
  const cutoffTs = nowTs - windowMs;

  const noneResult = (reason, extra = {}) => ({
    module: 'whale_cluster',
    asset,
    direction: 'none',
    strength: 0,
    reason,
    evidence: { windowHours: params.windowHours, ...extra },
    timestamp: nowTs,
  });

  if (!currentPrice || currentPrice <= 0 || !baseline30d || baseline30d.meanWindowVolUsd <= 0) {
    return noneResult(`No valid 30-day volume baseline or price for ${asset}.`);
  }

  // Group all fills inside the rolling window by wallet so we can exclude MMs & two-sided hedgers
  const byWallet = new Map();
  let ignoredPreWindow = 0;

  for (const f of fills) {
    if (!f || !f.wallet) continue;
    if (f.time < cutoffTs || f.time > nowTs) {
      ignoredPreWindow += 1;
      continue;
    }

    const notional = Math.abs(Number(f.px || 0) * Number(f.sz || 0));
    if (notional < params.minFillNotionalUsd) continue;

    const dirStr = String(f.dir || '');
    let openSide = null;
    if (dirStr === 'Open Long' || dirStr === 'Short > Long') openSide = 'long';
    else if (dirStr === 'Open Short' || dirStr === 'Long > Short') openSide = 'short';

    if (!byWallet.has(f.wallet)) {
      byWallet.set(f.wallet, {
        wallet: f.wallet,
        displayName: f.displayName || '',
        totalFills: 0,
        longNotional: 0,
        shortNotional: 0,
        earliestLongTs: Infinity,
        earliestLongPx: null,
        earliestShortTs: Infinity,
        earliestShortPx: null,
      });
    }
    const w = byWallet.get(f.wallet);
    w.totalFills += 1;

    if (openSide === 'long') {
      w.longNotional += notional;
      if (f.time < w.earliestLongTs) {
        w.earliestLongTs = f.time;
        w.earliestLongPx = Number(f.px);
      }
    } else if (openSide === 'short') {
      w.shortNotional += notional;
      if (f.time < w.earliestShortTs) {
        w.earliestShortTs = f.time;
        w.earliestShortPx = Number(f.px);
      }
    }
  }

  // Filter out market makers, vaults, exchanges, high-fill bots, and two-sided hedgers
  const excludedWallets = [];
  const longWallets = [];
  const shortWallets = [];

  for (const w of byWallet.values()) {
    if (w.displayName && EXCLUDED_LABEL_RE.test(w.displayName)) {
      excludedWallets.push({ wallet: w.wallet, reason: 'excluded_label' });
      continue;
    }
    if (w.totalFills > params.maxWalletFillsPerWindow) {
      excludedWallets.push({ wallet: w.wallet, reason: 'high_fill_count_mm' });
      continue;
    }
    const maxSide = Math.max(w.longNotional, w.shortNotional);
    const minSide = Math.min(w.longNotional, w.shortNotional);
    if (maxSide > 0 && minSide / maxSide > params.maxTwoSidedRatio) {
      excludedWallets.push({ wallet: w.wallet, reason: 'two_sided_hedger' });
      continue;
    }

    if (w.longNotional > 0 && w.longNotional > w.shortNotional) {
      longWallets.push({
        wallet: `${w.wallet.slice(0, 6)}...${w.wallet.slice(-4)}`,
        notionalUsd: Math.round(w.longNotional),
        firstTs: w.earliestLongTs,
        firstPx: w.earliestLongPx,
      });
    } else if (w.shortNotional > 0 && w.shortNotional > w.longNotional) {
      shortWallets.push({
        wallet: `${w.wallet.slice(0, 6)}...${w.wallet.slice(-4)}`,
        notionalUsd: Math.round(w.shortNotional),
        firstTs: w.earliestShortTs,
        firstPx: w.earliestShortPx,
      });
    }
  }

  const evalSide = (direction, list) => {
    if (list.length < params.minWallets) return null;
    const totalNotionalUsd = list.reduce((s, x) => s + x.notionalUsd, 0);
    const earliest = [...list].sort((a, b) => a.firstTs - b.firstTs)[0];
    const startPx = earliest?.firstPx || currentPrice;
    const priceChangePct = Number((((currentPrice - startPx) / startPx) * 100).toFixed(2));

    // Scale 30d venue rolling-window volume to expected tracked-cohort baseline
    const cohortMean = Math.max(50000, baseline30d.meanWindowVolUsd * params.cohortFlowShare);
    const cohortStd = Math.max(25000, baseline30d.stdWindowVolUsd * params.cohortFlowShare);
    const zScoreVol = Number(((totalNotionalUsd - cohortMean) / cohortStd).toFixed(2));
    const oiSharePct =
      baseline30d.openInterestUsd > 0
        ? Number(((totalNotionalUsd / baseline30d.openInterestUsd) * 100).toFixed(2))
        : 0;

    return {
      direction,
      wallets: list.sort((a, b) => b.notionalUsd - a.notionalUsd),
      walletCount: list.length,
      totalNotionalUsd,
      startPx,
      priceChangePct,
      absPriceMovePct: Math.abs(priceChangePct),
      zScoreVol,
      oiSharePct,
    };
  };

  const longCand = evalSide('long', longWallets);
  const shortCand = evalSide('short', shortWallets);
  const candidates = [longCand, shortCand]
    .filter(Boolean)
    .filter((c) => c.zScoreVol >= params.minZScore && c.absPriceMovePct < params.maxPriceMovePct)
    .sort((a, b) => b.zScoreVol - a.zScoreVol);

  if (!candidates.length) {
    return noneResult(`No qualifying ${params.windowHours}h whale cluster on ${asset}.`, {
      longWalletsFound: longWallets.length,
      shortWalletsFound: shortWallets.length,
      excludedWalletsCount: excludedWallets.length,
      ignoredPreWindowFills: ignoredPreWindow,
      baseline30d,
    });
  }

  const top = candidates[0];
  const strength = Math.min(98, Math.round(62 + Math.min(24, (top.zScoreVol - params.minZScore) * 6) + Math.min(12, (top.walletCount - params.minWallets) * 4)));
  const notionalM = (top.totalNotionalUsd / 1e6).toFixed(2);

  return {
    module: 'whale_cluster',
    asset,
    direction: top.direction,
    strength,
    reason: `${top.walletCount} distinct non-MM wallets opened $${notionalM}M in new ${top.direction} positions on ${asset} over ${params.windowHours}h (z=${top.zScoreVol}) while price moved only ${top.priceChangePct}%.`,
    evidence: {
      wallets: top.wallets,
      walletCount: top.walletCount,
      totalNotionalUsd: top.totalNotionalUsd,
      windowHours: params.windowHours,
      priceChangePct: top.priceChangePct,
      zScore: top.zScoreVol,
      oiSharePct: top.oiSharePct,
      excludedWalletsCount: excludedWallets.length,
      ignoredPreWindowFills: ignoredPreWindow,
      baseline30d,
    },
    timestamp: nowTs,
  };
}

/**
 * Live Hyperliquid Whale Cluster Service:
 * Polls 30-day hourly volume baselines, active non-MM wallets, and rolling 3h fills.
 */
export class WhaleClusterService {
  constructor(params = {}) {
    this.params = { ...DEFAULT_WHALE_CLUSTER_PARAMS, ...params };
    this.wallets = [];
    this.excludedProfilesCount = 0;
    this.baselines = {};
    this.markPrices = {};
    this.latestByAsset = {};
  }

  async loadActiveWallets(maxWallets = 60) {
    const res = await fetch(HL_LEADERBOARD_URL);
    if (!res.ok) throw new Error(`HL leaderboard HTTP ${res.status}`);
    const json = await res.json();
    const rows = json?.leaderboardRows || [];

    const kept = [];
    let excluded = 0;

    for (const r of rows) {
      const month = r.windowPerformances?.find((p) => p[0] === 'month')?.[1];
      const week = r.windowPerformances?.find((p) => p[0] === 'week')?.[1];
      const acct = parseFloat(r.accountValue || 0);
      const monthPnl = parseFloat(month?.pnl || 0);
      const monthRoi = parseFloat(month?.roi || 0);
      const weekVol = parseFloat(week?.vlm || 0);

      if (!r.ethAddress || acct < 75000 || weekVol < 150000 || monthPnl < 12000) continue;

      const excl = isExcludedWalletProfile({
        displayName: r.displayName || '',
        accountValue: acct,
        weekVol,
      });
      if (excl) {
        excluded += 1;
        continue;
      }

      kept.push({
        addr: r.ethAddress,
        displayName: r.displayName || '',
        acct,
        monthPnl,
        monthRoi,
        weekVol,
      });
    }

    const byPnl = [...kept].sort((a, b) => b.monthPnl - a.monthPnl).slice(0, Math.ceil(maxWallets * 0.65));
    const seen = new Set(byPnl.map((w) => w.addr));
    const byRoi = [...kept]
      .filter((w) => !seen.has(w.addr) && w.monthRoi >= 0.08)
      .sort((a, b) => b.monthRoi - a.monthRoi)
      .slice(0, Math.floor(maxWallets * 0.35));

    this.wallets = [...byPnl, ...byRoi];
    this.excludedProfilesCount = excluded;
    return this.wallets;
  }

  async load30dBaselines(assets = Object.keys(HL_COIN_MAP)) {
    const now = Date.now();
    const start30d = now - 30 * 24 * 3600 * 1000;

    // 1. Fetch live OI & markPx for main + xyz
    const [mainCtx, xyzCtx] = await Promise.allSettled([
      hlPost({ type: 'metaAndAssetCtxs' }),
      hlPost({ type: 'metaAndAssetCtxs', dex: 'xyz' }),
    ]);
    const oiMap = {};
    for (const res of [mainCtx, xyzCtx]) {
      if (res.status !== 'fulfilled') continue;
      const uni = res.value?.[0]?.universe || [];
      const ctxs = res.value?.[1] || [];
      for (let i = 0; i < uni.length; i++) {
        const sym = COIN_TO_ASSET[uni[i]?.name];
        if (!sym || !ctxs[i]) continue;
        const markPx = parseFloat(ctxs[i].markPx || 0);
        const oiCoins = parseFloat(ctxs[i].openInterest || 0);
        this.markPrices[sym] = markPx;
        oiMap[sym] = markPx > 0 ? markPx * oiCoins : 0;
      }
    }

    // 2. Fetch 30d 1h candleSnapshot per asset
    await Promise.allSettled(
      assets.map(async (sym) => {
        const spec = HL_COIN_MAP[sym];
        if (!spec) return;
        try {
          const candles = await hlPost({
            type: 'candleSnapshot',
            req: { coin: spec.coin, interval: '1h', startTime: start30d, endTime: now },
          });
          this.baselines[sym] = compute30dVolumeBaseline(
            Array.isArray(candles) ? candles : [],
            oiMap[sym] || 0,
            this.params.windowHours
          );
        } catch (err) {
          logStepFailure('WhaleCluster', `30d baseline(${sym})`, err);
        }
      })
    );
  }

  async scanOnce(assets = Object.keys(HL_COIN_MAP)) {
    const now = Date.now();
    const startTime = now - this.params.windowHours * 3600 * 1000;
    const fillsByAsset = Object.fromEntries(assets.map((a) => [a, []]));

    // Poll fills in polite batches of 5 wallets
    for (let i = 0; i < this.wallets.length; i += 5) {
      const batch = this.wallets.slice(i, i + 5);
      await Promise.allSettled(
        batch.map(async (w) => {
          try {
            const fills = await hlPost({
              type: 'userFillsByTime',
              user: w.addr,
              startTime,
            });
            if (!Array.isArray(fills)) return;
            for (const f of fills) {
              const sym = COIN_TO_ASSET[f.coin];
              if (!sym || !fillsByAsset[sym]) continue;
              fillsByAsset[sym].push({
                wallet: w.addr,
                displayName: w.displayName,
                dir: f.dir,
                px: parseFloat(f.px || 0),
                sz: parseFloat(f.sz || 0),
                time: Number(f.time || now),
              });
            }
          } catch {
            // Skip failed wallet politely
          }
        })
      );
    }

    const results = {};
    for (const sym of assets) {
      results[sym] = detectWhaleCluster({
        asset: sym,
        fills: fillsByAsset[sym],
        baseline30d: this.baselines[sym],
        currentPrice: this.markPrices[sym],
        nowTs: now,
        params: this.params,
      });
    }
    this.latestByAsset = results;
    return results;
  }
}
