import { logStepFailure } from './safeError.js';

// Scheduled 2026 FOMC rate decision dates (2:00 PM ET / 19:00 UTC in EST, 18:00 UTC in EDT)
const FOMC_DATES_2026 = [
  '2026-01-28',
  '2026-03-18',
  '2026-04-29',
  '2026-06-17',
  '2026-07-29',
  '2026-09-16',
  '2026-10-28',
  '2026-12-09',
];

const HIGH_IMPACT_NEWS_PATTERNS = [
  { regex: /\b(fomc|fed rate|powell|federal reserve decision)\b/i, label: 'Fed / FOMC news' },
  { regex: /\b(cpi report|inflation print|consumer price index)\b/i, label: 'US CPI inflation release' },
  { regex: /\b(nonfarm payroll|jobs report|unemployment rate)\b/i, label: 'US Jobs (NFP) release' },
  { regex: /\b(earnings beat|earnings miss|quarterly earnings|q[1-4] earnings|guidance cut)\b/i, label: 'Earnings release' },
];

function getNyParts(date = new Date()) {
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
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const hour = Number(parts.hour === '24' ? 0 : parts.hour);
  const minute = Number(parts.minute);
  const dateStr = `${parts.year}-${parts.month}-${parts.day}`;
  return { year, month, day, weekday: parts.weekday, hour, minute, dateStr };
}

function getFirstFridayOfMonth(year, month) {
  for (let d = 1; d <= 7; d++) {
    const dt = new Date(Date.UTC(year, month - 1, d, 13, 30, 0));
    if (dt.getUTCDay() === 5) return d;
  }
  return 1;
}

function approxNyEventTimestamp(year, month, day, nyHour, nyMinute) {
  // Approximate UTC offset for US Eastern (EDT Mar-Nov = UTC-4, EST = UTC-5)
  const isDst = month >= 3 && month <= 11;
  const offsetHours = isDst ? 4 : 5;
  return Date.UTC(year, month - 1, day, nyHour + offsetHours, nyMinute, 0);
}

export class EventGuardService {
  constructor() {
    this.earningsMap = {}; // { NVDA: { ts, dateStr }, TSLA: { ts, dateStr } }
    this.interval = null;
  }

  start() {
    this.refreshEarnings().catch((err) => logStepFailure('EventGuard', 'initial earnings', err));
    this.interval = setInterval(() => {
      this.refreshEarnings().catch((err) => logStepFailure('EventGuard', 'refreshEarnings', err));
    }, 6 * 60 * 60 * 1000);
  }

  stop() {
    if (this.interval) clearInterval(this.interval);
  }

  async refreshEarnings() {
    const stocks = ['NVDA', 'PLTR', 'AMD', 'META', 'TSLA'];
    for (const sym of stocks) {
      try {
        const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(
          sym
        )}?modules=calendarEvents`;
        const res = await fetch(url, {
          headers: { 'User-Agent': 'Mozilla/5.0' },
        });
        if (!res.ok) continue;
        const json = await res.json();
        const dates = json?.quoteSummary?.result?.[0]?.calendarEvents?.earnings?.earningsDate;
        if (Array.isArray(dates) && dates[0]?.raw) {
          const ts = dates[0].raw * 1000;
          this.earningsMap[sym] = {
            ts,
            dateStr: dates[0].fmt || new Date(ts).toISOString().slice(0, 10),
          };
        }
      } catch {
        // Non-blocking: macro calendar & live news checks still operate
      }
    }
  }

  getUpcomingEvents(now = Date.now()) {
    const ny = getNyParts(new Date(now));
    const events = [];

    // 1. FOMC 2:00 PM ET
    for (const d of FOMC_DATES_2026) {
      const [y, m, day] = d.split('-').map(Number);
      const ts = approxNyEventTimestamp(y, m, day, 14, 0);
      const diffHours = (ts - now) / (60 * 60 * 1000);
      if (diffHours >= -1 && diffHours <= 72) {
        events.push({
          id: `fomc-${d}`,
          title: 'FOMC Rate Decision (2:00 PM ET)',
          scope: 'ALL',
          ts,
          dateStr: d,
          minsAway: Math.round((ts - now) / 60000),
        });
      }
    }

    // 2. US Nonfarm Payrolls (First Friday of month, 8:30 AM ET)
    const firstFri = getFirstFridayOfMonth(ny.year, ny.month);
    const nfpTs = approxNyEventTimestamp(ny.year, ny.month, firstFri, 8, 30);
    const nfpDiffHours = (nfpTs - now) / (60 * 60 * 1000);
    if (nfpDiffHours >= -1 && nfpDiffHours <= 72) {
      events.push({
        id: `nfp-${ny.year}-${ny.month}`,
        title: 'US Jobs Report / NFP (8:30 AM ET)',
        scope: 'ALL',
        ts: nfpTs,
        dateStr: new Date(nfpTs).toISOString().slice(0, 10),
        minsAway: Math.round((nfpTs - now) / 60000),
      });
    }

    // 3. Stock earnings from Yahoo calendarEvents
    for (const [sym, info] of Object.entries(this.earningsMap)) {
      if (!info?.ts) continue;
      const diffHours = (info.ts - now) / (60 * 60 * 1000);
      if (diffHours >= -6 && diffHours <= 72) {
        events.push({
          id: `earnings-${sym}-${info.dateStr}`,
          title: `${sym} Quarterly Earnings (${info.dateStr})`,
          scope: sym,
          ts: info.ts,
          dateStr: info.dateStr,
          minsAway: Math.round((info.ts - now) / 60000),
        });
      }
    }

    return events.sort((a, b) => a.ts - b.ts);
  }

  /**
   * Checks whether an asset is currently inside a high-impact event blackout window.
   * Returns { blocked, title, reason, minsAway } or null.
   */
  checkAssetRisk(asset, now = Date.now()) {
    if (!asset?.symbol) return null;
    const events = this.getUpcomingEvents(now);

    for (const ev of events) {
      if (ev.scope !== 'ALL' && ev.scope !== asset.symbol) continue;

      // Earnings: block 24h before through 2h after
      if (ev.scope === asset.symbol) {
        if (ev.minsAway <= 24 * 60 && ev.minsAway >= -120) {
          const when =
            ev.minsAway > 60
              ? `in ${Math.round(ev.minsAway / 60)}h`
              : ev.minsAway > 0
              ? `in ${ev.minsAway}m`
              : 'just released';
          return {
            blocked: true,
            title: ev.title,
            minsAway: ev.minsAway,
            reason: `${asset.symbol} earnings ${when} — skip leveraged setups until post-earnings volatility settles.`,
          };
        }
      } else {
        // Macro (FOMC / NFP): block 90m before through 20m after
        if (ev.minsAway <= 90 && ev.minsAway >= -20) {
          const when = ev.minsAway > 0 ? `in ${ev.minsAway}m` : 'just hit';
          return {
            blocked: true,
            title: ev.title,
            minsAway: ev.minsAway,
            reason: `${ev.title} ${when} — wait for the initial spike to clear before entering.`,
          };
        }
      }
    }

    // Check fresh breaking news (last 45 minutes) for surprise CPI/FOMC/Earnings headlines
    const recentCutoff = now - 45 * 60 * 1000;
    for (const item of asset.news || []) {
      const pubTs = item?.publishedAt ? Date.parse(item.publishedAt) : 0;
      if (!pubTs || pubTs < recentCutoff) continue;
      const title = item.title || '';
      for (const p of HIGH_IMPACT_NEWS_PATTERNS) {
        if (p.regex.test(title)) {
          return {
            blocked: true,
            title: p.label,
            minsAway: 0,
            reason: `Breaking ${p.label} hit ${asset.symbol} within the last 45 minutes — wait for whipsaw risk to settle.`,
          };
        }
      }
    }

    return null;
  }
}
