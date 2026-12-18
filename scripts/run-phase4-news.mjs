import 'dotenv/config';
import {
  deduplicateHeadlines,
  checkEventRisk,
  evaluateMacroNewsForAsset,
  MacroNewsService,
} from '../server/modules/macroNewsModule.js';

function assert(cond, msg) {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function runDeterministicSelfTests() {
  // 1. Deduplication test
  const raw = [
    { title: 'Nvidia signs major chip partnership deal with enterprise partner', ts: 1000 },
    { title: 'Nvidia signs major chip partnership deal with enterprise partner today', ts: 1001 },
    { title: 'Federal Reserve holds interest rates steady at FOMC meeting', ts: 1002 },
  ];
  const { unique, removed } = deduplicateHeadlines(raw);
  assert(unique.length === 2 && removed === 1, `expected 2 unique + 1 removed, got ${unique.length}/${removed}`);

  // 2. 30-minute pre-event risk gate test
  const now = Date.UTC(2026, 11, 18, 13, 10, 0); // 20 mins before 13:30 UTC CPI
  const events = [{ title: 'US CPI m/m', scope: 'ALL', impact: 'High', ts: now + 20 * 60000 }];
  const risk = checkEventRisk(events, 'BTC', now, 30, 15);
  assert(risk.eventRisk === true, 'must flag eventRisk 20m before CPI');

  const noRisk = checkEventRisk(events, 'BTC', now - 40 * 60000, 30, 15); // 60 mins before CPI
  assert(noRisk.eventRisk === false, 'must NOT flag eventRisk 60m before CPI');

  // 3. Standardized output contract test
  const scored = [
    {
      title: 'Nvidia announces major enterprise chip supply agreement',
      publisher: 'Wire',
      link: 'https://example.com',
      ts: now - 10 * 60000,
      affectedAssets: ['NVDA', 'AMD'],
      sentiment: 'bullish',
      importance: 5,
      summary: 'Major enterprise chip supply agreement boosts NVDA revenue visibility.',
    },
  ];
  const res = evaluateMacroNewsForAsset({
    asset: 'NVDA',
    scoredHeadlines: scored,
    calendarEvents: events,
    nowTs: now,
  });
  assert(res.module === 'macro_news', 'module name');
  assert(res.direction === 'long' && res.strength === 100, 'importance 5 bullish -> long 100');
  assert(res.evidence.eventRisk === true, 'eventRisk attached in evidence');

  console.log('PASS  Deterministic Macro News self-tests (deduplication, 30m event-risk gate, strict JSON contract)');
  console.log('\nSample Macro News Module Output (deterministic importance-5 test):');
  console.log(JSON.stringify(res, null, 2));
}

async function main() {
  runDeterministicSelfTests();

  console.log('\nRunning live Economic Calendar + News ingestion...');
  const svc = new MacroNewsService();
  const events = await svc.refreshCalendar();
  await svc.refreshNews({ maxToScore: 6 });

  console.log(`Calendar high-impact events loaded: ${events.length}`);
  if (events.length > 0) {
    console.table(
      events.slice(0, 8).map((e) => ({
        dateIso: e.dateIso,
        scope: e.scope,
        impact: e.impact,
        title: e.title,
        source: e.source,
      }))
    );
  }

  console.log('News ingestion stats:', JSON.stringify(svc.lastStats));
  if (!svc.lastStats.modelConfigured) {
    console.log('Note: PRIMARY_BRIEF_API_KEY / SECONDARY_BRIEF_API_KEY are set on Render (not in local .env), so live model JSON scoring was skipped locally (zero invented data).');
  } else {
    const evaluated = svc.evaluateAll(['BTC', 'ETH', 'SOL', 'NVDA', 'TSLA', 'XAU/USD']);
    for (const [sym, out] of Object.entries(evaluated)) {
      if (out.direction !== 'none' || out.evidence.eventRisk) {
        console.log(`\nLive ${sym}:`, JSON.stringify(out, null, 2));
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
