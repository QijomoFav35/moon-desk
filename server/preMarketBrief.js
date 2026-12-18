import { stockModelSignal } from './signals/stockModelSignal.js';
import { logStepFailure } from './safeError.js';

function getNyClock(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = {};
  for (const p of fmt.formatToParts(date)) {
    parts[p.type] = p.value;
  }
  return {
    dateStr: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: parts.weekday,
    hour: Number(parts.hour === '24' ? 0 : parts.hour),
    minute: Number(parts.minute),
  };
}

export class PreMarketBriefService {
  constructor(store = null) {
    this.store = store;
    this.lastSentDate = null;
    this.latestBrief = null;
    this.timer = null;
  }

  async init() {
    if (this.store) {
      const saved = await this.store.load('premarket_brief_meta');
      if (saved?.lastSentDate) this.lastSentDate = saved.lastSentDate;
    }
  }

  buildBrief(snapshot) {
    if (!snapshot?.assets) return null;
    const rows = [];

    for (const asset of Object.values(snapshot.assets)) {
      const hl = asset.hyperliquid;
      if (!asset.price) continue;

      const sharpNetUsd = hl?.sharpNetUsd || 0;
      const sharpDelta4hUsd = hl?.sharpNetDelta4hUsd || 0;
      const sharpLeanPct = hl?.sharpLeanPct || 0;
      const gapPct = Number((asset.changePct || 0).toFixed(2));

      let modelVote = null;
      if (asset.assetClass === 'Stock') {
        const sig = stockModelSignal.evaluate({
          asset,
          dailyBenchmarks: snapshot.dailyBenchmarks,
        });
        if (sig) {
          modelVote = { direction: sig.direction, score: sig.score };
        }
      }

      const totalSharps = (hl?.sharpLongCount || 0) + (hl?.sharpShortCount || 0);
      const hasBreadth = totalSharps >= 5 || Math.abs(sharpNetUsd) >= 1500000;
      const sharpSide =
        !hasBreadth
          ? 'NEUTRAL'
          : sharpLeanPct >= 18
          ? 'LONG'
          : sharpLeanPct <= -18
          ? 'SHORT'
          : 'NEUTRAL';

      const convictionScore =
        (hasBreadth ? Math.abs(sharpLeanPct) * 0.8 : 0) +
        Math.min(40, Math.abs(sharpDelta4hUsd) / 250000) +
        (modelVote &&
        ((modelVote.direction === 'long' && sharpSide === 'LONG') ||
          (modelVote.direction === 'short' && sharpSide === 'SHORT'))
          ? 25
          : 0);

      rows.push({
        symbol: asset.symbol,
        assetClass: asset.assetClass,
        price: asset.price,
        gapPct,
        sharpSide,
        sharpLeanPct,
        sharpNetUsd,
        sharpDelta4hUsd,
        modelVote,
        convictionScore: Math.round(convictionScore),
      });
    }

    rows.sort((a, b) => b.convictionScore - a.convictionScore);
    const highlights = rows.filter(
      (r) => r.sharpSide !== 'NEUTRAL' || Math.abs(r.gapPct) >= 1.5 || r.modelVote
    );

    const ny = getNyClock();
    this.latestBrief = {
      generatedAt: new Date().toISOString(),
      nyDate: ny.dateStr,
      nyTime: `${String(ny.hour).padStart(2, '0')}:${String(ny.minute).padStart(2, '0')} ET`,
      lastSentDate: this.lastSentDate,
      topMover: highlights[0] || rows[0] || null,
      items: rows,
    };
    return this.latestBrief;
  }

  start(getSnapshot, onSendTelegram) {
    this.init().catch((err) => logStepFailure('PreMarketBrief', 'init', err));

    // Check every 60 seconds; auto-send at 8:30 AM ET on weekdays (Mon-Fri)
    this.timer = setInterval(async () => {
      try {
        const snap = getSnapshot();
        const brief = this.buildBrief(snap);
        if (!brief) return;

        const ny = getNyClock();
        const isWeekday = !['Sat', 'Sun'].includes(ny.weekday);
        const isBriefWindow = ny.hour === 8 && ny.minute >= 30 && ny.minute <= 35;

        if (isWeekday && isBriefWindow && this.lastSentDate !== ny.dateStr) {
          this.lastSentDate = ny.dateStr;
          brief.lastSentDate = ny.dateStr;
          if (this.store) {
            await this.store.save('premarket_brief_meta', { lastSentDate: ny.dateStr });
          }
          if (onSendTelegram) {
            await onSendTelegram(brief);
          }
        }
      } catch (err) {
        logStepFailure('PreMarketBrief', 'scheduled check', err);
      }
    }, 60 * 1000);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  getLatest(snapshot = null) {
    if (snapshot) return this.buildBrief(snapshot);
    return this.latestBrief;
  }
}
