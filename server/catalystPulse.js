import { logStepFailure } from './safeError.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
const REFRESH_MS = 5 * 60 * 1000;

const TICKER_MATCHERS = [
  { sym: 'NVDA', re: /\b(nvda|nvidia|blackwell|rubin|cuda|jensen huang)\b/i },
  { sym: 'PLTR', re: /\b(pltr|palantir|karp|foundry|gotham)\b/i },
  { sym: 'AMD', re: /\b(amd|advanced micro|lisa su|mi300|mi350|epyc)\b/i },
  { sym: 'META', re: /\b(meta platforms|\bmeta\b|zuckerberg|instagram|whatsapp)\b/i },
  { sym: 'TSLA', re: /\b(tsla|tesla|elon musk|robotaxi|cybertruck|fsd)\b/i },
  { sym: 'BTC', re: /\b(btc|bitcoin|spot bitcoin|microstrategy|etf inflows)\b/i },
  { sym: 'ETH', re: /\b(eth\b|ethereum|ether etf|vitalik)\b/i },
  { sym: 'SOL', re: /\b(sol\b|solana)\b/i },
  { sym: 'XRP', re: /\b(xrp|ripple)\b/i },
  { sym: 'XAU/USD', re: /\b(gold|bullion|xau|precious metals|central bank gold)\b/i },
  { sym: 'XAG/USD', re: /\b(silver|xag)\b/i },
];

const CATALYST_TAG_RULES = [
  { re: /\b(partner|partnership|agreement|deal|contract|supply|alliance|buys chips|chip order)\b/i, tag: 'Deal / Partnership', impact: 'high' },
  { re: /\b(fomc|fed rate|powell|cpi|inflation|jobs report|payroll|tariff|trade deal|treasury)\b/i, tag: 'Macro Catalyst', impact: 'high' },
  { re: /\b(approval|approved|etf|sec|regulation|lawsuit|settlement)\b/i, tag: 'Regulatory / ETF', impact: 'high' },
  { re: /\b(guidance|earnings|upgrade|downgrade|price target|buyback|split)\b/i, tag: 'Earnings / Guidance', impact: 'medium' },
  { re: /\b(unusual|whale|inflows|outflows|short squeeze|accumulation|surge|breakout)\b/i, tag: 'Flow / Momentum', impact: 'medium' },
];

const BULL_RE = /\b(partner|deal|contract|agreement|approval|approved|inflows|upgrade|beat|raises|surge|rally|buyback|breakout|record|bullish)\b/i;
const BEAR_RE = /\b(miss|cut|cuts|downgrade|lawsuit|probe|tariff|ban|outflows|hack|plunge|warning|bearish|selloff|investigation)\b/i;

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

function classifyCatalyst(title) {
  let tag = 'Market Driver';
  let impact = 'medium';
  for (const rule of CATALYST_TAG_RULES) {
    if (rule.re.test(title)) {
      tag = rule.tag;
      impact = rule.impact;
      break;
    }
  }
  const bull = BULL_RE.test(title);
  const bear = BEAR_RE.test(title);
  const tone = bull && !bear ? 'bullish' : bear && !bull ? 'bearish' : 'mixed';
  const assets = TICKER_MATCHERS.filter((m) => m.re.test(title)).map((m) => m.sym);
  return { tag, impact, tone, assets: assets.length ? assets : ['MACRO'] };
}

export class CatalystPulseService {
  constructor() {
    this.items = [];
    this.updatedAt = null;
    this.timer = null;
  }

  start() {
    this.refresh().catch((err) => logStepFailure('CatalystPulse', 'initial refresh', err));
    this.timer = setInterval(() => {
      this.refresh().catch((err) => logStepFailure('CatalystPulse', 'scheduled refresh', err));
    }, REFRESH_MS);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  async _fetchGoogleRss(query, sourceLabel) {
    try {
      const url = `https://news.google.com/rss/search?q=${encodeURIComponent(
        query
      )}&hl=en-US&gl=US&ceid=US:en`;
      const res = await fetch(url, { headers: { 'User-Agent': UA } });
      if (!res.ok) return [];
      const xml = await res.text();
      const matches = [
        ...xml.matchAll(
          /<item>[\s\S]*?<title>(.*?)<\/title>[\s\S]*?<link>(.*?)<\/link>[\s\S]*?<pubDate>(.*?)<\/pubDate>/g
        ),
      ];
      return matches.slice(0, 12).map((m) => {
        const rawTitle = decodeXml(m[1]);
        const parts = rawTitle.split(' - ');
        const publisher = parts.length > 1 ? parts.pop() : sourceLabel;
        const title = parts.join(' - ') || rawTitle;
        const link = decodeXml(m[2]);
        const ts = Date.parse(m[3]) || Date.now();
        const cls = classifyCatalyst(title);
        return {
          id: `cat-${ts}-${title.slice(0, 24)}`,
          title,
          publisher,
          link,
          ts,
          sourceType: sourceLabel,
          ...cls,
        };
      });
    } catch (err) {
      logStepFailure('CatalystPulse', `rss(${sourceLabel})`, err);
      return [];
    }
  }

  async _fetchHnTopic(term) {
    try {
      const url = `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(
        term
      )}&tags=story&hitsPerPage=4`;
      const res = await fetch(url, { headers: { 'User-Agent': UA } });
      if (!res.ok) return [];
      const json = await res.json();
      const cutoff = Date.now() - 36 * 60 * 60 * 1000;
      return (json?.hits || [])
        .filter((h) => h.title && (h.created_at_i || 0) * 1000 >= cutoff && (h.points || 0) >= 8)
        .map((h) => {
          const ts = (h.created_at_i || 0) * 1000;
          const cls = classifyCatalyst(h.title);
          return {
            id: `hn-${h.objectID}`,
            title: h.title,
            publisher: `Tech Forum (${h.points || 0} pts · ${h.num_comments || 0} comments)`,
            link: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
            ts,
            sourceType: 'Forum Chatter',
            ...cls,
          };
        });
    } catch {
      return [];
    }
  }

  async refresh() {
    const [deals, cryptoDeals, macro, hnNvda, hnBtc] = await Promise.all([
      this._fetchGoogleRss(
        '(NVDA OR Nvidia OR PLTR OR Palantir OR AMD OR META OR TSLA OR Tesla) (partnership OR deal OR contract OR agreement OR chips OR guidance)',
        'Deal Wire'
      ),
      this._fetchGoogleRss(
        '(Bitcoin OR Ethereum OR Solana OR XRP OR Gold OR Silver) (ETF OR inflows OR partnership OR institutional OR Fed)',
        'Crypto & Metals Wire'
      ),
      this._fetchGoogleRss(
        '("Federal Reserve" OR FOMC OR "US CPI" OR "Treasury yields" OR "US tariffs") (stocks OR S&P OR bitcoin OR gold)',
        'Macro Wire'
      ),
      this._fetchHnTopic('Nvidia'),
      this._fetchHnTopic('Bitcoin'),
    ]);

    const seen = new Set();
    const combined = [...deals, ...cryptoDeals, ...macro, ...hnNvda, ...hnBtc]
      .filter((item) => {
        // Drop off-topic items that don't mention any tracked ticker or US macro keyword
        const isTracked = !item.assets.includes('MACRO');
        const isRealMacro = /\b(fed|fomc|powell|cpi|inflation|treasury|yields|tariff|payroll|jobs report|s&p|nasdaq|wall street)\b/i.test(
          item.title
        );
        if (!isTracked && !isRealMacro) return false;
        const key = item.title.toLowerCase().slice(0, 55);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => {
        const impA = a.impact === 'high' ? 1 : 0;
        const impB = b.impact === 'high' ? 1 : 0;
        if (impB !== impA) return impB - impA;
        return b.ts - a.ts;
      })
      .slice(0, 24);

    this.items = combined;
    this.updatedAt = Date.now();
  }

  /**
   * Cross-references incoming deal/macro catalysts with live unusual accumulation
   * (4h sharp-wallet dollar surge, OI surge, options call/put skew).
   */
  getLiveIntelligence(assets = {}, optionsFlow = {}) {
    const unusualFlows = [];
    for (const asset of Object.values(assets || {})) {
      const hl = asset.hyperliquid;
      if (!hl || !asset.price) continue;
      const delta4h = hl.sharpNetDelta4hUsd || 0;
      const oi4h = hl.oiDelta4hUsd || 0;
      const opt = optionsFlow?.[asset.symbol];

      if (Math.abs(delta4h) >= 400000 && !hl.singleWalletDominated) {
        const side = delta4h > 0 ? 'ACCUMULATING LONG' : 'LOADING SHORT';
        unusualFlows.push({
          asset: asset.symbol,
          side,
          direction: delta4h > 0 ? 'long' : 'short',
          delta4hUsd: delta4h,
          oi4hUsd: oi4h,
          summary: `Unusual 4h positioning on ${asset.symbol}: ${
            delta4h > 0 ? '+' : '-'
          }$${(Math.abs(delta4h) / 1e6).toFixed(2)}M sharp shift${
            opt?.putCallVolRatio ? ` · Options P/C ${opt.putCallVolRatio}` : ''
          }.`,
        });
      }
    }

    return {
      updatedAt: this.updatedAt,
      unusualFlows: unusualFlows.sort((a, b) => Math.abs(b.delta4hUsd) - Math.abs(a.delta4hUsd)),
      catalysts: this.items,
    };
  }

  getCatalystForAsset(symbol, direction = null) {
    // Only attach a headline that specifically mentions this asset AND does not contradict trade direction
    const matches = this.items.filter((i) => i.assets.includes(symbol));
    if (!matches.length) return null;
    if (direction === 'long') {
      return matches.find((i) => i.tone !== 'bearish') || null;
    }
    if (direction === 'short') {
      return matches.find((i) => i.tone !== 'bullish') || null;
    }
    return matches[0];
  }
}
