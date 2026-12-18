export const eventGuardSignal = {
  id: 'event_guard',
  name: 'Earnings & Macro Event Guard',
  description: 'Blocks leveraged setups right before FOMC rate decisions, US jobs reports, stock earnings, or breaking macro headlines.',
  updateInterval: 'Every 15 seconds (calendar refreshed every 6 hours)',
  sources: ['US Macro Calendar (FOMC / NFP)', 'Yahoo Finance Earnings Calendar', 'Live Breaking News'],

  evaluate({ asset, eventGuard }) {
    if (!asset?.symbol || !eventGuard) return null;
    const risk = eventGuard.checkAssetRisk(asset, Date.now());
    if (!risk?.blocked) return null;

    return {
      asset: asset.symbol,
      signalId: this.id,
      direction: 'avoid',
      score: 92,
      reason: risk.reason,
      sources: this.sources,
      timestamp: Date.now(),
      meta: {
        eventTitle: risk.title,
        minsAway: risk.minsAway,
      },
    };
  },
};
