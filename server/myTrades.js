import crypto from 'crypto';
import { logStepFailure } from './safeError.js';

const STORAGE_KEY = 'my_personal_trades_v1';
const MAX_TRADES = 100;

function calcPnlPct(trade, price) {
  if (!trade?.entry || !price) return 0;
  const raw =
    trade.direction === 'long'
      ? ((price - trade.entry) / trade.entry) * 100
      : ((trade.entry - price) / trade.entry) * 100;
  return Number(raw.toFixed(2));
}

export class PersonalTradeTracker {
  constructor(store = null) {
    this.store = store;
    this.trades = [];
    this.loaded = false;
  }

  async init() {
    if (this.store) {
      const saved = await this.store.load(STORAGE_KEY);
      if (Array.isArray(saved)) {
        this.trades = saved.slice(0, MAX_TRADES);
      }
    }
    this.loaded = true;
  }

  async _persist() {
    if (!this.store) return;
    await this.store.save(STORAGE_KEY, this.trades.slice(0, MAX_TRADES));
  }

  async addTrade({ asset, direction, entry, stop, target, leverage = null, wagerUsd = null, setupId = null }) {
    if (!asset || !entry || !stop || !target) {
      throw new Error('Missing required trade fields (asset, entry, stop, target)');
    }
    const dir = direction === 'short' ? 'short' : 'long';
    const trade = {
      id: `my-${crypto.randomBytes(4).toString('hex')}`,
      setupId: setupId || null,
      asset,
      direction: dir,
      entry: Number(entry),
      stop: Number(stop),
      target: Number(target),
      leverage: leverage ? Number(leverage) : null,
      wagerUsd: wagerUsd ? Number(wagerUsd) : null,
      status: 'open', // open | hit_target | stopped_out | closed_manual
      exitPrice: null,
      pnlPct: 0,
      thesisFlipWarned: false,
      openedAt: new Date().toISOString(),
      closedAt: null,
    };
    this.trades.unshift(trade);
    if (this.trades.length > MAX_TRADES) this.trades.length = MAX_TRADES;
    await this._persist();
    return trade;
  }

  async closeTrade(id, exitPrice = null) {
    const trade = this.trades.find((t) => t.id === id);
    if (!trade) return null;
    if (trade.status === 'open') {
      const px = exitPrice != null ? Number(exitPrice) : trade.entry;
      trade.status = 'closed_manual';
      trade.exitPrice = px;
      trade.pnlPct = calcPnlPct(trade, px);
      trade.closedAt = new Date().toISOString();
      await this._persist();
    }
    return trade;
  }

  async deleteTrade(id) {
    const before = this.trades.length;
    this.trades = this.trades.filter((t) => t.id !== id);
    if (this.trades.length !== before) {
      await this._persist();
      return true;
    }
    return false;
  }

  async evaluate(assets, setups, onAlert) {
    if (!assets) return;
    let changed = false;

    for (const t of this.trades) {
      if (t.status !== 'open') continue;
      const assetObj = assets[t.asset];
      const price = assetObj?.price;
      if (!price || price <= 0) continue;

      const isLong = t.direction === 'long';
      const pnlPct = calcPnlPct(t, price);
      t.pnlPct = pnlPct;

      const hitTarget = isLong ? price >= t.target : price <= t.target;
      const hitStop = isLong ? price <= t.stop : price >= t.stop;

      if (hitTarget || hitStop) {
        t.status = hitTarget ? 'hit_target' : 'stopped_out';
        t.exitPrice = hitTarget ? t.target : t.stop;
        t.pnlPct = calcPnlPct(t, t.exitPrice);
        t.closedAt = new Date().toISOString();
        changed = true;

        if (onAlert) {
          onAlert({
            type: hitTarget ? 'TARGET_HIT' : 'STOPPED_OUT',
            trade: t,
            livePrice: price,
          });
        }
        continue;
      }

      // Check for thesis flip (opposing high-confidence setup or sharp-money flip)
      if (!t.thesisFlipWarned) {
        const oppSetup = (setups || []).find(
          (s) =>
            s.asset === t.asset &&
            s.confidence === 'high' &&
            ((isLong && s.direction === 'short') || (!isLong && s.direction === 'long'))
        );
        const sharpLean = assetObj?.hyperliquid?.sharpLeanPct || 0;
        const sharpFlipped = (isLong && sharpLean <= -35) || (!isLong && sharpLean >= 35);

        if (oppSetup || sharpFlipped) {
          t.thesisFlipWarned = true;
          changed = true;
          if (onAlert) {
            onAlert({
              type: 'THESIS_FLIP',
              trade: t,
              livePrice: price,
              reason: oppSetup
                ? oppSetup.reason
                : `Top Hyperliquid sharps flipped ${sharpLean > 0 ? 'LONG' : 'SHORT'} (${sharpLean}% lean).`,
            });
          }
        }
      }
    }

    if (changed) {
      try {
        await this._persist();
      } catch (err) {
        logStepFailure('PersonalTradeTracker', 'persist', err);
      }
    }
  }

  getSummary(assets = null) {
    const enriched = this.trades.map((t) => {
      if (t.status === 'open' && assets?.[t.asset]?.price) {
        const livePrice = assets[t.asset].price;
        return { ...t, livePrice, pnlPct: calcPnlPct(t, livePrice) };
      }
      return t;
    });
    const open = enriched.filter((t) => t.status === 'open');
    const closed = enriched.filter((t) => t.status !== 'open');
    const wins = closed.filter((t) => t.pnlPct > 0).length;
    return {
      openCount: open.length,
      closedCount: closed.length,
      wins,
      losses: closed.length - wins,
      trades: enriched,
    };
  }
}
