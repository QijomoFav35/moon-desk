import {
  detectWhaleCluster,
  WhaleClusterService,
} from '../server/modules/whaleClusterModule.js';

function assert(cond, msg) {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function runDeterministicSelfTests() {
  const now = Date.UTC(2026, 11, 18, 12, 0, 0);
  const baseline30d = {
    meanWindowVolUsd: 25_000_000, // cohortMean @4% = $1.0M
    stdWindowVolUsd: 10_000_000,  // cohortStd @4% = $0.4M -> z>=3 needs >= $2.2M
    openInterestUsd: 500_000_000,
    bars: 720,
  };

  // 1. Valid 3-wallet stealth long cluster (z > 3, price moved +0.5% < 1.5%)
  const validFills = [
    { wallet: '0x1111111111111111111111111111111111111111', dir: 'Open Long', px: 100.0, sz: 10000, time: now - 90 * 60000 }, // $1.0M
    { wallet: '0x2222222222222222222222222222222222222222', dir: 'Open Long', px: 100.2, sz: 8000, time: now - 60 * 60000 },  // $0.8M
    { wallet: '0x3333333333333333333333333333333333333333', dir: 'Open Long', px: 100.4, sz: 9000, time: now - 20 * 60000 },  // $0.9M
    // Market maker (two-sided hedger) — MUST BE EXCLUDED
    { wallet: '0x4444444444444444444444444444444444444444', dir: 'Open Long', px: 100.1, sz: 5000, time: now - 30 * 60000 },
    { wallet: '0x4444444444444444444444444444444444444444', dir: 'Open Short', px: 100.1, sz: 4500, time: now - 25 * 60000 },
    // Vault label — MUST BE EXCLUDED
    { wallet: '0x5555555555555555555555555555555555555555', displayName: 'HLP Vault', dir: 'Open Long', px: 100.1, sz: 50000, time: now - 10 * 60000 },
    // Pre-window position (opened 5h ago) — MUST BE IGNORED
    { wallet: '0x6666666666666666666666666666666666666666', dir: 'Open Long', px: 99.0, sz: 20000, time: now - 5 * 3600000 },
  ];

  const ok = detectWhaleCluster({
    asset: 'SOL',
    fills: validFills,
    baseline30d,
    currentPrice: 100.5, // +0.5% since $100.0
    nowTs: now,
  });
  assert(ok.module === 'whale_cluster', 'module name');
  assert(ok.direction === 'long', `expected long, got ${ok.direction}`);
  assert(ok.evidence.walletCount === 3, `expected 3 wallets, got ${ok.evidence.walletCount}`);
  assert(ok.evidence.excludedWalletsCount === 2, `expected 2 excluded MM/vault, got ${ok.evidence.excludedWalletsCount}`);
  assert(ok.evidence.ignoredPreWindowFills === 1, `expected 1 ignored pre-window fill`);
  assert(ok.evidence.zScore >= 3.0, `expected z>=3, got ${ok.evidence.zScore}`);

  // 2. Price already moved >= 1.5% -> must NOT flag as stealth cluster
  const chased = detectWhaleCluster({
    asset: 'SOL',
    fills: validFills,
    baseline30d,
    currentPrice: 102.5, // +2.5% move
    nowTs: now,
  });
  assert(chased.direction === 'none', 'must reject when price already moved >= 1.5%');

  console.log('PASS  Deterministic Whale Cluster self-tests (3+ wallets, z>=3, MM/vault/hedger exclusion, pre-window ignore, <1.5% price gate)');
  console.log('\nSample Confirmed Whale Cluster Output (from deterministic test):');
  console.log(JSON.stringify(ok, null, 2));
}

async function main() {
  runDeterministicSelfTests();

  console.log('\nRunning live Hyperliquid 3h Whale Cluster scan (crypto + xyz equities/metals)...');
  const svc = new WhaleClusterService();
  const assets = ['BTC', 'ETH', 'SOL', 'XRP', 'NVDA', 'TSLA', 'XAU/USD'];

  const wallets = await svc.loadActiveWallets(30);
  console.log(`Loaded ${wallets.length} active non-MM wallets (excluded ${svc.excludedProfilesCount} vault/high-churn MM profiles).`);

  await svc.load30dBaselines(assets);
  const results = await svc.scanOnce(assets);

  const rows = assets.map((sym) => {
    const r = results[sym];
    const b = r.evidence?.baseline30d;
    return {
      asset: sym,
      direction: r.direction,
      strength: r.strength,
      wallets: r.evidence?.walletCount ?? `L:${r.evidence?.longWalletsFound || 0}/S:${r.evidence?.shortWalletsFound || 0}`,
      excludedMM: r.evidence?.excludedWalletsCount || 0,
      mean3hVolUsd: b?.meanWindowVolUsd ? `$${(b.meanWindowVolUsd / 1e6).toFixed(1)}M` : '—',
      oiUsd: b?.openInterestUsd ? `$${(b.openInterestUsd / 1e6).toFixed(1)}M` : '—',
    };
  });

  console.table(rows);

  const liveClusters = Object.values(results).filter((r) => r.direction !== 'none');
  console.log(`\nLive Qualifying Whale Clusters Right Now: ${liveClusters.length}`);
  for (const c of liveClusters) {
    console.log(JSON.stringify(c, null, 2));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
