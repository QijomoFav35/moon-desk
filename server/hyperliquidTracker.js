import { logStepFailure } from './safeError.js';

const HL_INFO_URL = 'https://api.hyperliquid.xyz/info';
const HL_LEADERBOARD_URL = 'https://stats-data.hyperliquid.xyz/Mainnet/leaderboard';

const HL_SYMBOL_MAP = {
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

const COIN_TO_DESK = {
  BTC: 'BTC',
  ETH: 'ETH',
  SOL: 'SOL',
  XRP: 'XRP',
  'xyz:NVDA': 'NVDA',
  'xyz:PLTR': 'PLTR',
  'xyz:AMD': 'AMD',
  'xyz:META': 'META',
  'xyz:TSLA': 'TSLA',
  'xyz:GOLD': 'XAU/USD',
  'xyz:SILVER': 'XAG/USD',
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

export class HyperliquidTracker {
  constructor(store = null) {
    this.store = store;
    this.data = {};
    this.oiHistory = {};
    this.sharpNetHistory = {};
    this.sharpWallets = [];
    this.intervals = [];
    this.lastSharpScanTs = null;

    for (const sym of Object.keys(HL_SYMBOL_MAP)) {
      this.data[sym] = {
        coin: HL_SYMBOL_MAP[sym].coin,
        markPx: null,
        oraclePx: null,
        basisPct: null,
        oiUsd: null,
        oiDelta1hUsd: null,
        oiDelta4hUsd: null,
        funding1hPct: null,
        fundingAnnPct: null,
        dayVolUsd: null,
        sharpLongUsd: 0,
        sharpShortUsd: 0,
        sharpNetUsd: 0,
        sharpNetDelta4hUsd: 0,
        sharpLongCount: 0,
        sharpShortCount: 0,
        sharpLeanPct: 0,
        sharpsScanned: 0,
        topPositions: [],
        liquidationZones: {
          nearestLongLiq: null,
          nearestShortLiq: null,
          longLiqCount: 0,
          shortLiqCount: 0,
        },
        updatedAt: null,
      };
      this.oiHistory[sym] = [];
      this.sharpNetHistory[sym] = [];
    }
  }

  async start() {
    // Hydrate persisted OI & sharp net history across restarts/deploys
    if (this.store) {
      const savedOi = await this.store.load('hl_oi_history');
      if (savedOi && typeof savedOi === 'object') {
        for (const sym of Object.keys(this.oiHistory)) {
          if (Array.isArray(savedOi[sym])) this.oiHistory[sym] = savedOi[sym];
        }
      }
      const savedSharp = await this.store.load('hl_sharp_net_history');
      if (savedSharp && typeof savedSharp === 'object') {
        for (const sym of Object.keys(this.sharpNetHistory)) {
          if (Array.isArray(savedSharp[sym])) this.sharpNetHistory[sym] = savedSharp[sym];
        }
      }
    }

    await this.pollMarketCtxs();

    this._refreshLeaderboardAndPositions().catch((err) => {
      logStepFailure('Hyperliquid', 'initial sharp scan', err);
    });

    this.intervals.push(
      setInterval(() => {
        this.pollMarketCtxs();
      }, 30000)
    );

    this.intervals.push(
      setInterval(() => {
        this.pollSharpPositions().catch((err) =>
          logStepFailure('Hyperliquid', 'pollSharpPositions', err)
        );
      }, 3 * 60 * 1000)
    );

    this.intervals.push(
      setInterval(() => {
        this.refreshLeaderboard().catch((err) =>
          logStepFailure('Hyperliquid', 'refreshLeaderboard', err)
        );
      }, 6 * 60 * 60 * 1000)
    );
  }

  stop() {
    for (const id of this.intervals) clearInterval(id);
    this.intervals = [];
  }

  async _refreshLeaderboardAndPositions() {
    await this.refreshLeaderboard();
    await this.pollSharpPositions();
  }

  async pollMarketCtxs() {
    const now = Date.now();
    await Promise.allSettled([
      this._pollDexCtx(null, now),
      this._pollDexCtx('xyz', now),
    ]);
    if (this.store) {
      await this.store.save('hl_oi_history', this.oiHistory);
    }
  }

  async _pollDexCtx(dex, now) {
    try {
      const payload = dex ? { type: 'metaAndAssetCtxs', dex } : { type: 'metaAndAssetCtxs' };
      const resp = await hlPost(payload);
      const uni = resp?.[0]?.universe || [];
      const ctxs = resp?.[1] || [];

      for (let i = 0; i < uni.length; i++) {
        const coin = uni[i]?.name;
        const deskSym = COIN_TO_DESK[coin];
        if (!deskSym) continue;
        const ctx = ctxs[i];
        if (!ctx) continue;

        const markPx = parseFloat(ctx.markPx || 0);
        const oraclePx = parseFloat(ctx.oraclePx || 0);
        const oiCoins = parseFloat(ctx.openInterest || 0);
        const oiUsd = markPx > 0 ? Math.round(oiCoins * markPx) : null;
        const funding = parseFloat(ctx.funding || 0);
        const dayVolUsd = Math.round(parseFloat(ctx.dayNtlVlm || 0));
        const basisPct =
          oraclePx > 0 && markPx > 0
            ? Number((((markPx - oraclePx) / oraclePx) * 100).toFixed(4))
            : null;

        const entry = this.data[deskSym];
        entry.markPx = markPx || entry.markPx;
        entry.oraclePx = oraclePx || entry.oraclePx;
        entry.basisPct = basisPct;
        entry.oiUsd = oiUsd;
        entry.funding1hPct = Number((funding * 100).toFixed(5));
        entry.fundingAnnPct = Number((funding * 24 * 365 * 100).toFixed(1));
        entry.dayVolUsd = dayVolUsd;
        entry.updatedAt = now;

        if (oiUsd != null) {
          const hist = this.oiHistory[deskSym];
          hist.push({ ts: now, oiUsd });
          const cutoff = now - 4.5 * 60 * 60 * 1000;
          this.oiHistory[deskSym] = hist.filter((h) => h.ts >= cutoff);

          const h1 = this._findClosestPoint(this.oiHistory[deskSym], now - 60 * 60 * 1000);
          const h4 = this._findClosestPoint(this.oiHistory[deskSym], now - 4 * 60 * 60 * 1000);
          entry.oiDelta1hUsd = h1 ? oiUsd - h1.oiUsd : 0;
          entry.oiDelta4hUsd = h4 ? oiUsd - h4.oiUsd : 0;
        }
      }
    } catch (err) {
      console.error(`[Hyperliquid] metaAndAssetCtxs (${dex || 'main'}) error:`, err.message);
    }
  }

  _findClosestPoint(history, targetTs) {
    if (!history || history.length < 2) return null;
    // Return oldest point if history hasn't reached targetTs yet (so delta reflects session build-up)
    if (history[0].ts > targetTs) return history[0];
    let best = history[0];
    for (const pt of history) {
      if (pt.ts <= targetTs) best = pt;
      else break;
    }
    return best;
  }

  async refreshLeaderboard() {
    try {
      const res = await fetch(HL_LEADERBOARD_URL);
      if (!res.ok) return;
      const json = await res.json();
      const rows = json?.leaderboardRows || [];

      // Select top 65 active, consistently profitable traders:
      // 40 largest monthly-PnL whales + 25 high-ROI mid-size specialists (captures xyz: equity perp sharps)
      const parsed = rows.map((r) => {
        const month = r.windowPerformances?.find((p) => p[0] === 'month')?.[1];
        const week = r.windowPerformances?.find((p) => p[0] === 'week')?.[1];
        const acct = parseFloat(r.accountValue || 0);
        const monthPnl = parseFloat(month?.pnl || 0);
        const monthRoi = parseFloat(month?.roi || 0);
        const weekVol = parseFloat(week?.vlm || 0);
        return {
          addr: r.ethAddress,
          acct,
          monthPnl,
          monthRoi,
          weekVol,
        };
      });

      const whales = parsed
        .filter(
          (c) =>
            c.addr &&
            c.acct >= 150000 &&
            c.monthPnl >= 25000 &&
            c.monthRoi >= 0.03 &&
            c.weekVol >= 250000
        )
        .sort((a, b) => b.monthPnl - a.monthPnl)
        .slice(0, 40);

      const seen = new Set(whales.map((w) => w.addr));
      const specialists = parsed
        .filter(
          (c) =>
            c.addr &&
            !seen.has(c.addr) &&
            c.acct >= 75000 &&
            c.monthPnl >= 12000 &&
            c.monthRoi >= 0.08 &&
            c.weekVol >= 150000 &&
            c.weekVol / Math.max(1, c.acct) <= 80
        )
        .sort((a, b) => b.monthRoi - a.monthRoi)
        .slice(0, 25);

      const candidates = [...whales, ...specialists];

      if (candidates.length > 0) {
        this.sharpWallets = candidates.map((c) => c.addr);
        console.log(
          `[Hyperliquid] Loaded ${this.sharpWallets.length} active sharp wallets (${whales.length} whales + ${specialists.length} specialists)`
        );
      }
    } catch (err) {
      console.error('[Hyperliquid] Leaderboard fetch error:', err.message);
    }
  }

  async pollSharpPositions() {
    if (!this.sharpWallets.length) return;
    const now = Date.now();
    const agg = {};
    for (const sym of Object.keys(HL_SYMBOL_MAP)) {
      agg[sym] = {
        longUsd: 0,
        shortUsd: 0,
        longCount: 0,
        shortCount: 0,
        positions: [],
      };
    }

    // Batch 5 wallets at a time to stay polite with Hyperliquid rate limits
    const batchSize = 5;
    for (let i = 0; i < this.sharpWallets.length; i += batchSize) {
      const batch = this.sharpWallets.slice(i, i + batchSize);
      await Promise.allSettled(
        batch.map(async (addr) => {
          const [mainRes, xyzRes] = await Promise.allSettled([
            hlPost({ type: 'clearinghouseState', user: addr }),
            hlPost({ type: 'clearinghouseState', user: addr, dex: 'xyz' }),
          ]);

          const states = [];
          if (mainRes.status === 'fulfilled') states.push(mainRes.value);
          if (xyzRes.status === 'fulfilled') states.push(xyzRes.value);

          for (const st of states) {
            for (const ap of st?.assetPositions || []) {
              const p = ap?.position;
              if (!p) continue;
              const deskSym = COIN_TO_DESK[p.coin];
              if (!deskSym) continue;
              const szi = parseFloat(p.szi || 0);
              const val = Math.abs(parseFloat(p.positionValue || 0));
              if (!szi || val < 5000) continue;

              const side = szi > 0 ? 'LONG' : 'SHORT';
              const bucket = agg[deskSym];
              if (side === 'LONG') {
                bucket.longUsd += val;
                bucket.longCount += 1;
              } else {
                bucket.shortUsd += val;
                bucket.shortCount += 1;
              }
              const liqPx = parseFloat(p.liquidationPx || 0);
              bucket.positions.push({
                wallet: `${addr.slice(0, 6)}...${addr.slice(-4)}`,
                side,
                usdValue: Math.round(val),
                entryPx: parseFloat(p.entryPx || 0),
                liquidationPx: Number.isFinite(liqPx) && liqPx > 0 ? Number(liqPx.toFixed(2)) : null,
                unrealizedPnl: Math.round(parseFloat(p.unrealizedPnl || 0)),
              });
            }
          }
        })
      );
    }

    for (const [sym, bucket] of Object.entries(agg)) {
      const entry = this.data[sym];
      const total = bucket.longUsd + bucket.shortUsd;
      const net = Math.round(bucket.longUsd - bucket.shortUsd);

      // Cap each wallet's contribution at $500k so one giant hedger/predator can't fake 95% consensus
      const MAX_WALLET_VOTE_USD = 500000;
      let cappedLong = 0;
      let cappedShort = 0;
      let largestWalletUsd = 0;
      for (const pos of bucket.positions) {
        if (pos.usdValue > largestWalletUsd) largestWalletUsd = pos.usdValue;
        const vote = Math.min(pos.usdValue, MAX_WALLET_VOTE_USD);
        if (pos.side === 'LONG') cappedLong += vote;
        else cappedShort += vote;
      }
      const cappedTotal = cappedLong + cappedShort;
      const cappedNet = cappedLong - cappedShort;
      const maxWalletSharePct =
        total > 0 ? Number(((largestWalletUsd / total) * 100).toFixed(1)) : 0;

      const domSide = cappedNet >= 0 ? 'LONG' : 'SHORT';
      const domPositions = bucket.positions.filter((p) => p.side === domSide);
      const domNetPnl = domPositions.reduce((s, p) => s + (p.unrealizedPnl || 0), 0);
      const domInProfitCount = domPositions.filter((p) => (p.unrealizedPnl || 0) > 0).length;
      const domInProfitPct =
        domPositions.length > 0
          ? Math.round((domInProfitCount / domPositions.length) * 100)
          : 0;

      entry.sharpLongUsd = Math.round(bucket.longUsd);
      entry.sharpShortUsd = Math.round(bucket.shortUsd);
      entry.sharpNetUsd = net;
      entry.sharpLongCount = bucket.longCount;
      entry.sharpShortCount = bucket.shortCount;
      entry.sharpLeanPct =
        cappedTotal > 0 ? Number(((cappedNet / cappedTotal) * 100).toFixed(1)) : 0;
      entry.maxWalletSharePct = maxWalletSharePct;
      entry.singleWalletDominated = maxWalletSharePct > 60 && domPositions.length < 4;
      entry.dominantSideNetPnl = Math.round(domNetPnl);
      entry.dominantInProfitPct = domInProfitPct;
      entry.sharpsScanned = this.sharpWallets.length;
      entry.topPositions = bucket.positions
        .sort((a, b) => b.usdValue - a.usdValue)
        .slice(0, 5);

      const refPx = entry.markPx || entry.oraclePx || 0;
      const longLiqs = bucket.positions
        .filter((x) => x.side === 'LONG' && x.liquidationPx && refPx > 0 && x.liquidationPx < refPx && x.liquidationPx > refPx * 0.75)
        .sort((a, b) => b.liquidationPx - a.liquidationPx);
      const shortLiqs = bucket.positions
        .filter((x) => x.side === 'SHORT' && x.liquidationPx && refPx > 0 && x.liquidationPx > refPx && x.liquidationPx < refPx * 1.25)
        .sort((a, b) => a.liquidationPx - b.liquidationPx);
      entry.liquidationZones = {
        nearestLongLiq: longLiqs[0]?.liquidationPx || null,
        nearestShortLiq: shortLiqs[0]?.liquidationPx || null,
        longLiqCount: longLiqs.length,
        shortLiqCount: shortLiqs.length,
      };

      const hist = this.sharpNetHistory[sym];
      hist.push({ ts: now, net });
      const cutoff = now - 4.5 * 60 * 60 * 1000;
      this.sharpNetHistory[sym] = hist.filter((h) => h.ts >= cutoff);
      const ref4h = this._findClosestPoint(this.sharpNetHistory[sym], now - 4 * 60 * 60 * 1000);
      entry.sharpNetDelta4hUsd = ref4h ? net - ref4h.net : 0;
    }

    this.lastSharpScanTs = now;
    if (this.store) {
      await this.store.save('hl_sharp_net_history', this.sharpNetHistory);
    }
  }

  getForSymbol(sym) {
    return this.data[sym] || null;
  }

  getAll() {
    return this.data;
  }
}
