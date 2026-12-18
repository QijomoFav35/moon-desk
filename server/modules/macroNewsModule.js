import { logStepFailure } from '../safeError.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
const FF_CALENDAR_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
const WATCHLIST = ['BTC', 'ETH', 'SOL', 'XRP', 'NVDA', 'PLTR', 'AMD', 'META', 'TSLA', 'XAU/USD', 'XAG/USD'];
const STOCKS = ['NVDA', 'PLTR', 'AMD', 'META', 'TSLA'];

const HIGH_IMPACT_MACRO_RE =
  /\b(cpi|fomc|federal funds|fed chair|powell|non-farm|nonfarm|payroll|unemployment|core pce|ppi|gdp|interest rate|retail sales)\b/i;

function decodeXml(s = '') {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function tokenizeTitle(title = '') {
  return new Set(
    title
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3)
  );
}

function jaccard(setA, setB) {
  if (!setA.size || !setB.size) return 0;
  let inter = 0;
  for (const w of setA) if (setB.has(w)) inter += 1;
  return inter / (setA.size + setB.size - inter);
}

/**
 * Deduplicates repeated/syndicated headlines using token Jaccard similarity (>= 0.60).
 */
export function deduplicateHeadlines(items = [], threshold = 0.6) {
  const unique = [];
  const tokenSets = [];
  let removed = 0;

  for (const item of items) {
    if (!item?.title) continue;
    const tok = tokenizeTitle(item.title);
    let dup = false;
    for (const prev of tokenSets) {
      if (jaccard(tok, prev) >= threshold) {
        dup = true;
        break;
      }
    }
    if (dup) {
      removed += 1;
    } else {
      unique.push(item);
      tokenSets.push(tok);
    }
  }
  return { unique, removed };
}

/**
 * Checks whether an asset is inside the 30-minute pre-event risk window
 * (30 min before through 15 min after any high-impact macro event or its earnings).
 */
export function checkEventRisk(events = [], asset, nowTs = Date.now(), preWindowMin = 30, postWindowMin = 15) {
  for (const ev of events) {
    if (!ev?.ts) continue;
    if (ev.scope !== 'ALL' && ev.scope !== asset) continue;
    const minsUntil = (ev.ts - nowTs) / 60000;
    if (minsUntil <= preWindowMin && minsUntil >= -postWindowMin) {
      return {
        eventRisk: true,
        event: ev,
        minsUntil: Math.round(minsUntil),
        reason:
          minsUntil >= 0
            ? `Event risk: ${ev.title} in ${Math.max(1, Math.round(minsUntil))}m.`
            : `Event risk: ${ev.title} released ${Math.abs(Math.round(minsUntil))}m ago.`,
      };
    }
  }
  return { eventRisk: false, event: null, minsUntil: null, reason: null };
}

/**
 * Validates and normalizes strict JSON response from the server-side scoring model.
 */
export function normalizeScoredHeadline(raw, originalItem) {
  if (!raw || typeof raw !== 'object') return null;
  const assets = Array.isArray(raw.affectedAssets)
    ? raw.affectedAssets.map((a) => String(a).toUpperCase()).filter((a) => WATCHLIST.includes(a))
    : [];
  const sent = String(raw.sentiment || 'neutral').toLowerCase();
  const sentiment = ['bullish', 'bearish', 'neutral'].includes(sent) ? sent : 'neutral';
  const imp = Math.max(1, Math.min(5, Math.round(Number(raw.importance) || 1)));
  const summary = String(raw.summary || originalItem?.title || '').trim().slice(0, 220);

  return {
    title: originalItem?.title || summary,
    link: originalItem?.link || null,
    publisher: originalItem?.publisher || 'Wire',
    ts: originalItem?.ts || Date.now(),
    affectedAssets: assets,
    sentiment,
    importance: imp,
    summary,
  };
}

async function scoreHeadlineWithModel(item) {
  const prompt = [
    `Analyze this financial headline for a trading desk watching: ${WATCHLIST.join(', ')}.`,
    `Headline: "${item.title}" (Source: ${item.publisher || 'News'})`,
    `Return ONLY valid JSON with exact keys:`,
    `{`,
    `  "affectedAssets": ["subset of watchlist tickers directly impacted, or empty array"],`,
    `  "sentiment": "bullish" | "bearish" | "neutral",`,
    `  "importance": integer 1 to 5 (5 = major market-moving catalyst like FOMC/CPI shock, huge partnership/deal, ETF approval, major earnings beat/miss; 1 = noise),`,
    `  "summary": "one plain-English sentence explaining market impact"`,
    `}`,
  ].join('\n');

  // Primary server-side engine
  if (
    process.env.PRIMARY_BRIEF_API_KEY &&
    process.env.PRIMARY_BRIEF_ENDPOINT &&
    process.env.PRIMARY_BRIEF_MODEL
  ) {
    const url = `${process.env.PRIMARY_BRIEF_ENDPOINT.replace(/\/$/, '')}/${encodeURIComponent(
      process.env.PRIMARY_BRIEF_MODEL
    )}:generateContent?key=${encodeURIComponent(process.env.PRIMARY_BRIEF_API_KEY)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.1, responseMimeType: 'application/json' },
      }),
    });
    if (res.ok) {
      const data = await res.json();
      const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (txt) return normalizeScoredHeadline(JSON.parse(txt), item);
    }
  }

  // Secondary server-side engine fallback
  if (
    process.env.SECONDARY_BRIEF_API_KEY &&
    process.env.SECONDARY_BRIEF_ENDPOINT &&
    process.env.SECONDARY_BRIEF_MODEL
  ) {
    const res = await fetch(process.env.SECONDARY_BRIEF_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.SECONDARY_BRIEF_API_KEY}`,
      },
      body: JSON.stringify({
        model: process.env.SECONDARY_BRIEF_MODEL,
        temperature: 0.1,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: 'Return strict valid JSON only.' },
          { role: 'user', content: prompt },
        ],
      }),
    });
    if (res.ok) {
      const data = await res.json();
      const txt = data?.choices?.[0]?.message?.content;
      if (txt) return normalizeScoredHeadline(JSON.parse(txt), item);
    }
  }

  return null;
}

/**
 * Evaluates the standardized Macro News module output for a single asset.
 */
export function evaluateMacroNewsForAsset({
  asset,
  scoredHeadlines = [],
  calendarEvents = [],
  nowTs = Date.now(),
  maxHeadlineAgeHours = 6,
}) {
  const risk = checkEventRisk(calendarEvents, asset, nowTs, 30, 15);
  const cutoff = nowTs - maxHeadlineAgeHours * 3600 * 1000;

  const relevant = scoredHeadlines
    .filter((h) => h && h.ts >= cutoff && (h.affectedAssets || []).includes(asset))
    .sort((a, b) => b.importance - a.importance || b.ts - a.ts);

  const top = relevant[0] || null;
  const upcoming = calendarEvents
    .filter((e) => (e.scope === 'ALL' || e.scope === asset) && e.ts >= nowTs - 15 * 60000 && e.ts <= nowTs + 72 * 3600000)
    .slice(0, 4);

  if (!top || top.sentiment === 'neutral' || top.importance < 3) {
    return {
      module: 'macro_news',
      asset,
      direction: 'none',
      strength: 0,
      reason: risk.eventRisk
        ? risk.reason
        : `No high-impact directional macro news for ${asset} in the last ${maxHeadlineAgeHours}h.`,
      evidence: {
        importance: top?.importance || 0,
        sentiment: top?.sentiment || 'neutral',
        summary: top?.summary || null,
        headline: top?.title || null,
        link: top?.link || null,
        eventRisk: risk.eventRisk,
        eventRiskReason: risk.reason,
        upcomingEvents: upcoming,
      },
      timestamp: nowTs,
    };
  }

  const direction = top.sentiment === 'bullish' ? 'long' : 'short';
  const strength = Math.min(100, top.importance * 20);

  return {
    module: 'macro_news',
    asset,
    direction,
    strength,
    reason: top.summary,
    evidence: {
      importance: top.importance,
      sentiment: top.sentiment,
      summary: top.summary,
      headline: top.title,
      link: top.link,
      publisher: top.publisher,
      eventRisk: risk.eventRisk,
      eventRiskReason: risk.reason,
      upcomingEvents: upcoming,
    },
    timestamp: nowTs,
  };
}

export class MacroNewsService {
  constructor() {
    this.scoredCache = new Map(); // normalizedKey -> scoredHeadline
    this.calendarEvents = [];
    this.lastCalendarTs = 0;
    this.lastStats = { fetched: 0, deduplicated: 0, scoredByModel: 0, modelConfigured: false };
  }

  isModelConfigured() {
    return Boolean(
      (process.env.PRIMARY_BRIEF_API_KEY && process.env.PRIMARY_BRIEF_ENDPOINT && process.env.PRIMARY_BRIEF_MODEL) ||
        (process.env.SECONDARY_BRIEF_API_KEY && process.env.SECONDARY_BRIEF_ENDPOINT && process.env.SECONDARY_BRIEF_MODEL)
    );
  }

  async refreshCalendar() {
    const events = [];

    // 1. Faireconomy / ForexFactory public weekly macro calendar (free, no key)
    try {
      const res = await fetch(FF_CALENDAR_URL, { headers: { 'User-Agent': UA } });
      if (res.ok) {
        const rows = await res.json();
        for (const r of Array.isArray(rows) ? rows : []) {
          if (r.country !== 'USD') continue;
          const isHigh = String(r.impact || '').toLowerCase() === 'high';
          if (!isHigh && !HIGH_IMPACT_MACRO_RE.test(r.title || '')) continue;
          const ts = Date.parse(r.date);
          if (!Number.isFinite(ts)) continue;
          events.push({
            id: `ff-${ts}-${(r.title || '').slice(0, 16)}`,
            title: r.title,
            scope: 'ALL',
            impact: r.impact || 'High',
            ts,
            dateIso: new Date(ts).toISOString(),
            source: 'ForexFactory Calendar',
          });
        }
      }
    } catch (err) {
      logStepFailure('MacroNews', 'Faireconomy calendar fetch', err);
    }

    // 2. Finnhub earnings calendar if FINNHUB_API_KEY is configured
    if (process.env.FINNHUB_API_KEY) {
      try {
        const from = new Date().toISOString().slice(0, 10);
        const to = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
        const url = `https://finnhub.io/api/v1/calendar/earnings?from=${from}&to=${to}&token=${encodeURIComponent(
          process.env.FINNHUB_API_KEY
        )}`;
        const res = await fetch(url);
        if (res.ok) {
          const json = await res.json();
          for (const e of json?.earningsCalendar || []) {
            if (!STOCKS.includes(e.symbol)) continue;
            const ts = Date.parse(`${e.date}T20:00:00Z`);
            if (!Number.isFinite(ts)) continue;
            events.push({
              id: `fh-earn-${e.symbol}-${e.date}`,
              title: `${e.symbol} Quarterly Earnings`,
              scope: e.symbol,
              impact: 'High',
              ts,
              dateIso: new Date(ts).toISOString(),
              source: 'Finnhub Earnings',
            });
          }
        }
      } catch (err) {
        logStepFailure('MacroNews', 'Finnhub earnings fetch', err);
      }
    }

    this.calendarEvents = events.sort((a, b) => a.ts - b.ts);
    this.lastCalendarTs = Date.now();
    return this.calendarEvents;
  }

  async _fetchGoogleRss(query) {
    try {
      const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
      const res = await fetch(url, { headers: { 'User-Agent': UA } });
      if (!res.ok) return [];
      const xml = await res.text();
      const matches = [
        ...xml.matchAll(
          /<item>[\s\S]*?<title>(.*?)<\/title>[\s\S]*?<link>(.*?)<\/link>[\s\S]*?<pubDate>(.*?)<\/pubDate>/g
        ),
      ];
      return matches.slice(0, 10).map((m) => {
        const raw = decodeXml(m[1]);
        const parts = raw.split(' - ');
        const publisher = parts.length > 1 ? parts.pop() : 'News';
        return {
          title: parts.join(' - ') || raw,
          publisher,
          link: decodeXml(m[2]),
          ts: Date.parse(m[3]) || Date.now(),
        };
      });
    } catch {
      return [];
    }
  }

  async refreshNews({ maxToScore = 10 } = {}) {
    const raw = [];

    // 1. Optional Finnhub real-time general news (free tier: 60 calls/min)
    if (process.env.FINNHUB_API_KEY) {
      try {
        const res = await fetch(
          `https://finnhub.io/api/v1/news?category=general&token=${encodeURIComponent(
            process.env.FINNHUB_API_KEY
          )}`
        );
        if (res.ok) {
          const arr = await res.json();
          for (const n of (Array.isArray(arr) ? arr : []).slice(0, 12)) {
            if (n.headline) {
              raw.push({
                title: n.headline,
                publisher: n.source || 'Finnhub',
                link: n.url,
                ts: (n.datetime || 0) * 1000 || Date.now(),
              });
            }
          }
        }
      } catch (err) {
        logStepFailure('MacroNews', 'Finnhub news fetch', err);
      }
    }

    // 2. Always-on Google News RSS for watchlist + US macro
    const [stocksRss, cryptoRss, macroRss] = await Promise.all([
      this._fetchGoogleRss('(NVDA OR Nvidia OR PLTR OR AMD OR META OR TSLA) (deal OR partnership OR earnings OR guidance OR stock)'),
      this._fetchGoogleRss('(Bitcoin OR Ethereum OR Solana OR XRP OR Gold) (ETF OR Fed OR price OR institutional)'),
      this._fetchGoogleRss('("Federal Reserve" OR FOMC OR CPI OR "jobs report" OR "Treasury yields")'),
    ]);
    raw.push(...stocksRss, ...cryptoRss, ...macroRss);

    const { unique, removed } = deduplicateHeadlines(raw);
    const modelReady = this.isModelConfigured();
    let newlyScored = 0;

    if (modelReady) {
      for (const item of unique.slice(0, maxToScore)) {
        const key = item.title.toLowerCase().slice(0, 70);
        if (this.scoredCache.has(key)) continue;
        try {
          const scored = await scoreHeadlineWithModel(item);
          if (scored) {
            this.scoredCache.set(key, scored);
            newlyScored += 1;
          }
        } catch (err) {
          logStepFailure('MacroNews', 'headline JSON scoring', err);
        }
      }
    }

    // Trim cache to latest 150 scored items
    if (this.scoredCache.size > 150) {
      const entries = Array.from(this.scoredCache.entries()).slice(-150);
      this.scoredCache = new Map(entries);
    }

    this.lastStats = {
      fetched: raw.length,
      deduplicated: unique.length,
      duplicatesRemoved: removed,
      scoredByModel: this.scoredCache.size,
      newlyScored,
      modelConfigured: modelReady,
    };

    return Array.from(this.scoredCache.values());
  }

  evaluateAll(assets = WATCHLIST) {
    const nowTs = Date.now();
    const scored = Array.from(this.scoredCache.values());
    const out = {};
    for (const sym of assets) {
      out[sym] = evaluateMacroNewsForAsset({
        asset: sym,
        scoredHeadlines: scored,
        calendarEvents: this.calendarEvents,
        nowTs,
      });
    }
    return out;
  }
}
